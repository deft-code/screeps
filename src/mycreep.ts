// MyCreep: the wrapper for one of my creeps, keyed by name, and the role
// registry that picks a job class for a name (@register / @registerAs). The
// wrapper exists from the egg (Mission.layEgg) on: `c` is null until the
// creep spawns, the Task2 lifecycle (run / init / start / after, memory.task2)
// runs while it lives, and Mission.runCreeps drops the wrapper (unget) when
// it dies.
//
// MyCreep extends TCreep (tcreep.ts) and fills the MyBaseCreep contract
// (mybasecreep.ts): per-tick intents, intent-tracking wrappers for every
// Creep action, home and birth rooms, Rewalker walks. The intents record is
// the Creep's own `tick.intents`, which the legacy roles on Creep.prototype
// (creep.role.ts) share, so a wrapper call and a legacy goXxx see each
// other's work.
import * as debug from "debug";
import { NullStrat } from "strat";
import { TCreep } from "tcreep";
import { IntentLog, issue, issueWork, MyBaseCreep, walkRoom, walkTo } from "mybasecreep";
import { defaultRewalker, WalkOptions, WalkReturnCode } from "Rewalker";
import { Intents, transferEnergyOf, workEnergyOf } from "intents";

interface Task2Memory {
    name: string
    id?: number
    args: (string | number)[]
}

declare global {
    interface CreepMemory {
        task2?: Task2Memory
        debug?: number
    }
}

export type Task2Ret = "again" | "start" | "wait" | false;

// Persist a resumable task in memory.task2. Arguments are JSON-cloned; the
// first argument that is a game object (has a string `id`) is stored by id and
// runTask swaps the live object back in (or restarts when it is gone).
// Decisions a creep may take in one tick: start() (or a per-tick step) is
// re-run while it answers "again" or "start", this many times at most.
const kPasses = 3;

// MyCreep.sharePull: the least a giver must hold over a pulling creep,
// per WORK part of the giver, before it shares (a third of the gap).
const kShareGap = 12;

export function task(prototype: any, name: string, desc: PropertyDescriptor) {
    const _name = "_task_" + name;
    const orig = desc.value;
    prototype[_name] = orig;
    // Set on the descriptor, not the prototype: TypeScript's __decorate
    // re-defines the method with this descriptor afterwards, so a wrapper
    // written straight to prototype[name] was thrown away (every @task
    // until 14 Oct 2026, see taskbroken).
    desc.value = function (this: any, ...args: any[]) {
        const mem: Task2Memory = { name, args: [] };
        args.forEach((arg, i) => {
            if (mem.id === undefined && arg && typeof arg === "object" && typeof arg.id === "string") {
                mem.id = i + 1;
                mem.args.push(arg.id);
                return;
            }
            mem.args.push(arg);
        });
        mem.args = JSON.parse(JSON.stringify(mem.args));
        this.memory.task2 = mem;
        return orig.apply(this, args);
    };
    return desc;
}

// What every @task was in practice until 14 Oct 2026: nothing. The
// decorator above wrote its wrapper to the prototype and returned no
// descriptor, so __decorate put the original method back and no task ever
// persisted; every job re-entered start() each tick. Jobs are moved back
// to @task one at a time, each checked for what its resume path skips
// (the flee, retarget and room checks its start() makes every tick), see
// docs/known-issues.md.
export function taskbroken(prototype: any, name: string, desc: PropertyDescriptor) { }

const mycreeps = new Map<string, MyCreep>();
const myroles = new Map<string, typeof MyCreep>();

// The registered job class for a role name ("paver"), or null.
export function getRoleClass(role: string): typeof MyCreep | null {
    return myroles.get(role.toLowerCase()) || null;
}

export function getRoleName(name: string): string {
    return _.first(_.words(name)).toLowerCase();
}

export function get<T extends MyCreep>(name: string): T {
    return getMyCreep(name) as T;
}

export function unget(name: string): boolean {
    return mycreeps.delete(name);
}

export function getMyCreep(name: string): MyCreep {
    if (mycreeps.has(name)) {
        return mycreeps.get(name)!;
    }
    const mycreep = makeCreep(name);
    mycreeps.set(name, mycreep);
    return mycreep;
}

function makeCreep(name: string): MyCreep {
    const role = getRoleName(name);
    const klass = myroles.get(role);
    if (!klass) {
        debug.log("Missing Role!", role);
        return new MyCreep(name);
    }
    return new klass(name);
}

export function registerAs(name: string) {
    return function(klass: typeof MyCreep) {
        return register_inner(klass, name);
    }
}

export function register(klass: typeof MyCreep) {
    const name = klass.name.toLowerCase();
    register_inner(klass, klass.name.toLowerCase());
}

function register_inner(klass: typeof MyCreep, name: string) {
    if (myroles.has(name)) {
        debug.log("Double Registry!!!", name);
        return;
    }
    myroles.set(name, klass);

}

// The swamp hop (idleSwampHop). The engine applies a tick's drop before it
// charges the tick's step with fatigue (processor/intents/creeps: drop,
// transfer, withdraw, pickup, ... run first; movement.execute reads the
// store afterwards), so a creep that drops its load and steps in the same
// tick takes the step with empty CARRY parts, and picks the pile up from
// one tile on the tick after.
//
// The pickup is MyCreep.before(): it runs ahead of the job's tick, and it
// shows the job the load as already aboard (fakeStore), so no state machine
// ever reads the empty store of the tick in between and turns round to
// reload. The job then runs as on any tick. What the pickup tick cannot do
// is hop again: a drop only takes what the creep held when the tick began,
// and a pickup and a step in one tick is charged for the full load. So a
// step onto more swamp is cancelled on that tick (the creep stands, and
// hops on the next: one swamp tile per two ticks, where a loaded CARRY,
// CARRY, MOVE body needs ten), while a step onto plain ground or a road
// goes ahead loaded and costs what it always does.

// No hop with an armed hostile this near: a creep in reach of a keeper or
// a chaser should be walking (or fleeing), not standing to pick up.
const kHopClear = 5;
// After a hop whose step did not happen (another creep on the tile) the
// creep walks loaded for this many ticks: dropping and picking up behind a
// blocker gains nothing, and the Rewalker only sees a creep as stuck while
// it keeps trying to step (pioneer1 hopped in place for ten ticks behind a
// creep resting in a swamp, Nov 2026).
const kHopBlocked = 5;
// A pile left on an exit tile by a hop that lost its step is kept in mind
// this many ticks while the creep is in the room next door.
const kHopReturn = 3;
// Fatigue a part adds per swamp step, and an unboosted MOVE part removes
// per tick.
const kSwampFatigue = 10;
const kMoveFatigue = 2;
// dx, dy by direction constant (1 = TOP, clockwise).
const kDirX = [0, 0, 1, 1, 1, 0, -1, -1, -1];
const kDirY = [0, -1, -1, 0, 1, 1, 1, 0, -1];

declare global {
    interface CreepMemory {
        // The tile the creep dropped `res` on to hop a swamp tile
        // (idleSwampHop), until before() has picked it up again; `n` is
        // the amount dropped.
        hop?: { x: number, y: number, room: string, res: ResourceConstant, at: number, n?: number }
        // No hop before this tick: the last one's step was blocked.
        hopwait?: number
        // "<tick>:<why>" of the last step onto swamp the hop was refused
        // for (idleSwampHop), for watching it work.
        hopno?: string
    }
}

// Ticks a swamp step costs a creep of `heavy` weighing parts whose MOVE
// parts remove `power` fatigue a tick: the step and the rest after it.
function swampTicks(heavy: number, power: number): number {
    return Math.max(1, Math.ceil(heavy * kSwampFatigue / power));
}

// A boost's multiplier on a part (BOOSTS[part][boost][effect]), 1 unboosted.
function boostOf(part: BodyPartDefinition, effect: string): number {
    if (!part.boost) return 1;
    const table = BOOSTS as unknown as { [type: string]: { [boost: string]: { [effect: string]: number } } };
    return table[part.type]?.[part.boost as string]?.[effect] || 1;
}

export class MyCreep extends TCreep implements MyBaseCreep {
    constructor(name: string) { super(name); }

    // For an egg or a corpse (no Creep this tick): the legacy roles' record
    // lives on the Creep, so there is none to share.
    private readonly _intents = new IntentLog();

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        return [null, []];
    }

    priority = 0;

    protected lookup(): Creep | undefined {
        return Game.creeps[this.name];
    }

    // Typed as the Creep for the job code, which only runs while it exists
    // (run() returns false otherwise); null at runtime for an egg or corpse,
    // as TAnyCreep.c. `exists` says which.
    get c(): Creep {
        return this.resolve() as Creep;
    }

    // As before the wrappers: the live creep's position, throwing for an egg.
    get pos(): RoomPosition {
        return this.c.pos;
    }

    get my(): boolean {
        return true;
    }

    toString(): string {
        if(this.memory.nest === 'egg') {
            if(_.isNumber(this.memory.egg)) return `egg${this.memory.egg}:${this.name}`;
            return `egg:${this.name}`;
        }
        return `<a href="/a/#!/room/${Game.shard.name}/${this.pos.roomName}">${this.name}</a>`;
    }

    get role(): string {
        return getRoleName(this.name);
    }

    get memory(): CreepMemory {
        return Memory.creeps[this.name];
    }

    // Eggs count as a full life so population maths (Mission.nCreeps) keep working.
    get ticksToLive(): number {
        return this.c?.ticksToLive || CREEP_LIFE_TIME;
    }

    // The room the creep was spawned in (spawn.ts writes memory.home as the
    // egg hatches; "egg" until then).
    get birthName(): string | undefined {
        const home = this.memory?.home;
        return home && home !== "egg" ? home : undefined;
    }

    // The room the creep works for; JobCreep answers the mission's.
    get homeName(): string | undefined {
        return this.birthName;
    }

    // --- intents and the Creep actions, each recording its intent on OK ------------

    get intents(): Intents {
        const c = this.c;
        if (c) return (c as unknown as { intents: Intents }).intents;
        return this._intents.current;
    }

    // One step in a direction. No moveTo or moveByPath: walks go through
    // the Rewalker (walkTo / walkRoom).
    moveDir(direction: DirectionConstant): ScreepsReturnCode {
        const err = this.c.move(direction);
        if (err === OK) this.intents.setMove(direction);
        else this.dlog("move", "failed", err);
        return err;
    }

    // The pulled creep's half of a pull: step onto the puller's tile. The
    // move intent is the direction to the puller, `pulled` its name.
    pullBy(puller: Creep): ScreepsReturnCode {
        const c = this.c;
        const err = c.move(puller);
        if (err === OK) this.intents.setPulled(puller, c.pos);
        else this.dlog("pullBy", puller.name, "failed", err);
        return err;
    }

    // How this creep's walks are planned and followed (Rewalker
    // WalkOptions): the defaults. A job overrides it (the fighters answer
    // mybasecreep.ts fighterWalk).
    walkOptions(): WalkOptions | null {
        return null;
    }

    // walkOptions() with memory.rewalksk (keeper rooms without their keeper
    // layer: Skhunter and the others sent at the keepers set it) folded in
    // as ignoreSK. Public for the helpers that plan or flee with the
    // creep's options (averse.ts).
    walkOpts(): WalkOptions | null {
        const opts = this.walkOptions();
        if (!this.memory.rewalksk) return opts;
        return { ...opts, ignoreSK: true };
    }

    // Walk toward pos with the Rewalker, on walkOpts(): OK within range, a
    // direction while stepping, else an error.
    walkTo(pos: RoomPosition, range = 1): WalkReturnCode {
        return walkTo(this, pos, range, this.walkOpts());
    }

    // Toward the middle of a room until inside its 20-range core.
    walkRoom(roomName: string, range = 20): WalkReturnCode {
        return walkRoom(this, roomName, range, this.walkOpts());
    }

    withdraw(target: Structure | Tombstone | Ruin, resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        return issue(this, "withdraw", () => this.c.withdraw(target, resource, amount), target);
    }

    transfer(target: AnyCreep | Structure, resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        const c = this.c;
        const err = c.transfer(target, resource, amount);
        if (err === OK) this.intents.setTransfer(target, transferEnergyOf(c, target, resource, amount));
        else this.dlog("transfer", "failed", err);
        return err;
    }

    pickup(resource: Resource): ScreepsReturnCode {
        return issue(this, "pickup", () => this.c.pickup(resource), resource);
    }

    drop(resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        return issue(this, "drop", () => this.c.drop(resource, amount), resource);
    }

    say(message: string, toPublic = false): ScreepsReturnCode {
        return issue(this, "say", () => this.c.say(message, toPublic), message);
    }

    suicide(): ScreepsReturnCode {
        return this.c.suicide();
    }

    attack(target: AnyCreep | Structure): ScreepsReturnCode {
        return issue(this, "melee", () => this.c.attack(target), target);
    }

    heal(target: AnyCreep): ScreepsReturnCode {
        return issue(this, "melee", () => this.c.heal(target), target);
    }

    rangedAttack(target: AnyCreep | Structure): ScreepsReturnCode {
        return issue(this, "range", () => this.c.rangedAttack(target), target);
    }

    rangedMassAttack(): ScreepsReturnCode {
        return issue(this, "range", () => this.c.rangedMassAttack());
    }

    rangedHeal(target: AnyCreep): ScreepsReturnCode {
        return issue(this, "range", () => this.c.rangedHeal(target), target);
    }

    harvest(target: Source | Mineral | Deposit): ScreepsReturnCode {
        return issueWork(this, () => this.c.harvest(target), target, workEnergyOf(this.c, "harvest", target));
    }

    build(site: ConstructionSite): ScreepsReturnCode {
        return issueWork(this, () => this.c.build(site), site, workEnergyOf(this.c, "build", site));
    }

    repair(target: Structure): ScreepsReturnCode {
        return issueWork(this, () => this.c.repair(target), target, workEnergyOf(this.c, "repair", target));
    }

    dismantle(target: Structure): ScreepsReturnCode {
        return issueWork(this, () => this.c.dismantle(target), target);
    }

    upgradeController(controller: StructureController): ScreepsReturnCode {
        return issueWork(this, () => this.c.upgradeController(controller) as ScreepsReturnCode, controller,
            workEnergyOf(this.c, "upgrade", controller));
    }

    // The CLAIM actions share the claim slot (they conflict with nothing;
    // Declaimer.fire reads it). generateSafeMode is not tracked.

    attackController(controller: StructureController): ScreepsReturnCode {
        return issue(this, "claim", () => this.c.attackController(controller), controller);
    }

    claimController(controller: StructureController): ScreepsReturnCode {
        return issue(this, "claim", () => this.c.claimController(controller) as ScreepsReturnCode, controller);
    }

    reserveController(controller: StructureController): ScreepsReturnCode {
        return issue(this, "claim", () => this.c.reserveController(controller) as ScreepsReturnCode, controller);
    }

    generateSafeMode(controller: StructureController): ScreepsReturnCode {
        return this.c.generateSafeMode(controller);
    }

    signController(controller: StructureController, text: string): ScreepsReturnCode {
        return this.c.signController(controller, text);
    }

    // Pull `target` along. A pull only works when the pulled creep moves
    // toward the puller the same tick, so when it is one of ours and has
    // not moved yet, its pullBy(this.c) is issued here too; one that
    // already moved this tick is left to its own step.
    pull(target: Creep): ScreepsReturnCode {
        const err = this.c.pull(target);
        if (err !== OK) {
            this.dlog("pull", "failed", err);
            return err;
        }
        this.intents.setPull(target);
        if (target.my) {
            const pulled = getMyCreep(target.name);
            if (pulled.intents.canMove()) pulled.pullBy(this.c);
            else this.dlog("pull", target.name, "already moved this tick");
        }
        return err;
    }

    notifyWhenAttacked(enabled: boolean): ScreepsReturnCode {
        return this.c.notifyWhenAttacked(enabled);
    }

    cancelOrder(method: string): ScreepsReturnCode {
        return this.c.cancelOrder(method);
    }

    // --- the swamp hop ---------------------------------------------------------------

    // The tick the creep last picked its hop pile back up (hopRetrieve).
    private hopTick = -1;
    // No hop on this tick: the step is a shuffle, not a walk (set by
    // JobCreep.stepOffEdge: one step in from a border tile is never worth
    // a drop and a pickup).
    noHopTick = -1;
    // Why hopPlan last refused a step onto swamp ("" for a step that was
    // never a candidate); idleSwampHop notes it in memory.hopno.
    private hopWhy = "";
    private noHop(why: string): null {
        this.hopWhy = why;
        return null;
    }

    // What a hop would drop for a step in direction `dir`, or null when the
    // step is not one to hop: not onto swamp, onto an exit tile (the creep
    // is in the next room a tick later and the pile is not), a built road
    // or a tile a creep stands on; from a container's tile (the drop
    // lands in the container); the walk's last step (it stops there, and
    // fatigue costs a standing creep nothing); with an armed hostile
    // within kHopClear; or when the load is not what slows the creep: the
    // hop must beat the loaded step, and costs the lighter step's ticks,
    // two at least. Energy, or with an armed hostile in the room the
    // largest stack aboard, whatever it is (one drop a tick).
    private hopPlan(dir: DirectionConstant): ResourceConstant | null {
        this.hopWhy = "";
        const c = this.c;
        const pos = c.pos;
        const used = c.store.getUsedCapacity();
        if (!used) return this.noHop("");
        const x = pos.x + kDirX[dir];
        const y = pos.y + kDirY[dir];
        if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return this.noHop("");
        if (!(c.room.getTerrain().get(x, y) & TERRAIN_MASK_SWAMP)) return this.noHop("");
        const hostiles = c.room.hostiles || [];
        if (_.any(hostiles, h => pos.inRangeTo(h, kHopClear))) return this.noHop("hostile");
        // A creep that will still be on the tile blocks the step, and a
        // blocked hop is a tick and a pickup for nothing (from an exit tile
        // it is worse: the creep is carried back to the other room and has
        // to return for its pile). Someone else's creep, or one of ours
        // that is resting or spawning, stays; one of ours with no fatigue
        // is taken to be walking ahead in the same file (a convoy refused
        // 22 hops in ten minutes while every creep ahead counted), and
        // hopwait covers the times it is not.
        // From an exit tile any creep ahead blocks: fedex3 hopped off
        // W5N3's border tile at a waiting fedex, bounced back to W4N3 and
        // left 1,646 energy behind (Nov 2026).
        const ahead = c.room.lookForAt(LOOK_CREEPS, x, y);
        const onEdge = pos.x <= 0 || pos.x >= 49 || pos.y <= 0 || pos.y >= 49;
        if (ahead.length && onEdge) return this.noHop("blocked");
        if (_.any(ahead, o => !o.my || o.fatigue > 0 || o.spawning)) return this.noHop("blocked");
        if (defaultRewalker().walkSteps(c) <= 1) return this.noHop("laststep");
        if (_.any(c.room.lookForAt(LOOK_STRUCTURES, x, y), st => st.structureType === STRUCTURE_ROAD)) return this.noHop("");
        if (_.any(pos.lookFor(LOOK_STRUCTURES), st => st.structureType === STRUCTURE_CONTAINER)) return this.noHop("container");

        let res: ResourceConstant = RESOURCE_ENERGY;
        if (hostiles.length) res = _.max(Object.keys(c.store) as ResourceConstant[], r => c.store[r]);
        const amount = c.store[res] || 0;
        if (amount <= 0) return this.noHop("noenergy");

        // Parts that weigh: everything but MOVE and empty CARRY. Boosts
        // count: a boosted MOVE removes more, a boosted CARRY holds more.
        const live = c.body.filter(part => part.hits > 0);
        const power = _.sum(live, part => part.type === MOVE ? kMoveFatigue * boostOf(part, "fatigue") : 0);
        if (!power) return this.noHop("nomove");
        const carries = live.filter(part => part.type === CARRY);
        const perCarry = _.sum(carries, part => CARRY_CAPACITY * boostOf(part, "capacity")) / (carries.length || 1);
        const heavy = c.body.filter(part => part.type !== MOVE && part.type !== CARRY).length;
        const loaded = swampTicks(heavy + Math.ceil(used / perCarry), power);
        const hopped = Math.max(2, swampTicks(heavy + Math.ceil((used - amount) / perCarry), power));
        return loaded > hopped ? res : this.noHop(`light${loaded}/${hopped}`);
    }

    // Call after the tick's move is decided (a job's after()), ahead of any
    // nom: `this.idleSwampHop() || c.idleNom()`. When the creep is about to
    // step onto a swamp tile with a load that slows it (hopPlan), drop the
    // load so the step is weightless; before() picks it up next tick. True
    // when the hop used the tick's drop or pickup, so the nom neither picks
    // something else up into the hop nor replaces the hop's own pickup.
    //
    // On the tick the pile came back (hopRetrieve) nothing can be dropped:
    // a step onto swamp that would be worth a hop is cancelled instead, so
    // the creep stands this tick and hops the next.
    idleSwampHop(): boolean {
        const c = this.c;
        const intents = this.intents;
        const mem = this.memory;
        if (mem.hopwait !== undefined && mem.hopwait <= Game.time) delete mem.hopwait;
        const retrieved = this.hopTick === Game.time;
        const dir = intents.move;
        // A tick that hands energy over, loads or works is not a walking tick.
        const walking = !!dir && c.fatigue <= 0 && intents.canTransfer() && intents.canWork()
            && (retrieved || intents.canWithdraw()) && mem.hopwait === undefined
            && this.noHopTick !== Game.time;
        if (!walking) {
            // Worth a note when the step it takes anyway is a loaded one
            // onto swamp: which guard stood the hop down.
            if (dir && dir > 0 && !retrieved && c.fatigue <= 0 && this.hopPlan(dir)) {
                mem.hopno = `${Game.time}:busy T${+intents.canTransfer()}W${+intents.canWork()}D${+intents.canWithdraw()}H${+(mem.hopwait === undefined)}`;
            }
            return retrieved;
        }
        const res = this.hopPlan(dir!);
        if (!res && this.hopWhy) mem.hopno = `${Game.time}:${this.hopWhy}`;
        if (retrieved) {
            if (res && c.cancelOrder("move") === OK) intents.move = undefined;
            return true;
        }
        if (!res || !intents.canDrop()) return false;
        if (this.drop(res) !== OK) return false;
        mem.hop = { x: c.pos.x, y: c.pos.y, room: c.pos.roomName, res, at: Game.time, n: c.store[res] || 0 };
        return true;
    }

    // before(): pick the hop's pile up from the tile it was dropped on
    // (beside the creep now, or under it when the step was blocked) and
    // show the job the load as aboard (fakeStore). True when it did. The
    // pile is given up only when it is gone or out of reach; however many
    // ticks the creep was not run, it is picked up on the first tick it is
    // (from the next room, see kHopReturn, on the tick it is back).
    hopRetrieve(): boolean {
        const hop = this.memory.hop;
        if (!hop) return false;
        const c = this.c;
        const pos = c.pos;
        // In another room: a hop off an exit tile whose step lost the tile
        // to another creep, and the border carried the creep back. The
        // walk returns it onto the pile's tile; keep the note that long.
        // Meanwhile the job is shown the load as aboard, or an empty
        // fedex turns for home instead of stepping back to its pile.
        if (hop.room !== pos.roomName && Game.time - hop.at <= kHopReturn) {
            if (hop.n) this.fakeStore(hop.res, Math.min(hop.n, c.store.getFreeCapacity()));
            return false;
        }
        delete this.memory.hop;
        if (hop.room !== pos.roomName || !pos.inRangeTo(hop.x, hop.y, 1)) return false;
        // Still on the tile: the step was blocked.
        if (pos.x === hop.x && pos.y === hop.y) this.memory.hopwait = Game.time + kHopBlocked;
        const free = c.store.getFreeCapacity();
        if (free <= 0) return false;
        const pile = _.find(c.room.lookForAt(LOOK_RESOURCES, hop.x, hop.y), r => r.resourceType === hop.res);
        if (!pile) return false;
        if (this.pickup(pile) !== OK) return false;
        this.fakeStore(hop.res, Math.min(pile.amount, free));
        this.hopTick = Game.time;
        return true;
    }

    // Show `add` more of `res` in the creep's store for the rest of this
    // tick: what a pickup issued this tick will have put there by the next.
    // The engine's Store answers getUsedCapacity and getFreeCapacity from
    // the server's data, whatever is written to the object, so the creep's
    // `store` and `carry` are shadowed with a stand-in that answers from
    // the faked contents (the Creep object lasts one tick; nothing is put
    // back). The API's own checks still see the real store: a transfer
    // issued on this tick is refused or dropped by the engine, a build,
    // repair or upgrade runs after the pickup and goes through.
    fakeStore(res: ResourceConstant, add: number) {
        const c = this.c;
        const real = c.store;
        const contents: { [res: string]: number } = {};
        for (const r of Object.keys(real) as ResourceConstant[]) contents[r] = real[r];
        contents[res] = (contents[res] || 0) + add;
        const capacity = real.getCapacity() || 0;
        const total = _.sum(contents);
        const fake: { [key: string]: unknown } = { ...contents };
        Object.defineProperties(fake, {
            getCapacity: { value: () => capacity },
            getUsedCapacity: { value: (r?: ResourceConstant) => r ? (contents[r] || 0) : total },
            getFreeCapacity: { value: () => capacity - total },
        });
        Object.defineProperty(c, "store", { value: fake, configurable: true });
        Object.defineProperty(c, "carry", { value: fake, configurable: true });
    }

    // The energy this creep is expected to hold next tick: what it holds
    // now, less what this tick's work intent spends (a harvest adds) and
    // what its transfer intent sends (intents.ts workEnergy,
    // transferEnergy), within 0 and its capacity. What other creeps hand
    // it, and its own withdraw or pickup, are not counted.
    get nextEnergy(): number {
        const c = this.c;
        if (!c) return 0;
        const i = this.intents;
        const e = c.store.energy - (i.workEnergy || 0) - (i.transferEnergy || 0);
        return Math.max(0, Math.min(e, c.store.getCapacity(RESOURCE_ENERGY) || 0));
    }

    // Room for energy next tick: capacity less nextEnergy.
    get nextFree(): number {
        const c = this.c;
        if (!c) return 0;
        return (c.store.getCapacity(RESOURCE_ENERGY) || 0) - this.nextEnergy;
    }

    // Run `give` (a transfer of energy into this creep) with its store
    // reading nextEnergy, so a transfer sized to nextFree passes the API's
    // check. The API refuses a transfer over the target's room as it reads
    // the target's `store` (utils.calcResources sums it); the engine then
    // caps the transfer at the room the target has when it lands, and a
    // creep's transfers are processed before its own work, so the amount
    // over the room it has now arrives only when this creep is processed
    // first. The spawn's renewRefill (creep.role.ts) debits the same way.
    // The store is put back afterwards.
    receive<T>(give: () => T): T {
        const store = this.c.store as unknown as { energy?: number };
        const was = store.energy;
        store.energy = Math.min(was || 0, this.nextEnergy);
        try {
            return give();
        } finally {
            if (was === undefined) delete store.energy;
            else store.energy = was;
        }
    }

    // --- the lifecycle ------------------------------------------------------------

    eggRun() {
        this.log("Spoiled Egg!");
    }

    // Energy this creep will take as a hand-out from a passing hauler
    // (Trucker.idleShare, Fedex.donate, the fedex quest): a creep with WORK
    // parts takes whatever it has room for next tick (nextFree; the giver
    // hands it in through receive()), anything else takes none. Jobs
    // override it to refuse at the wrong time or place (Thoreater, Farmer
    // at home, Pioneer away).
    donatable(): number {
        const c = this.c;
        if (!c || !c.getActiveBodyparts(WORK)) return 0;
        return this.nextFree;
    }

    // --- energy sharing between neighbours -------------------------------------------
    // A pile-up of workers or upgraders where one of them reaches the energy
    // shares it out: a creep that pulls (pullsShare), has worked this tick
    // and is at most half full takes a third of the gap from the adjacent
    // shareable creep holding the most energy over its own, when that is
    // over kShareGap per WORK part of the giver. Both sides are counted at
    // nextEnergy (the puller after this tick's work), and the transfer goes
    // in through receive(), so the engine takes the larger amount. The
    // transfer is the giver's intent, so it gives once a tick whoever asks.
    // A giver whose job runs later in the tick and transfers anyway
    // overrides the share (the engine's last intent wins).

    // Whether a neighbour that pulls may take energy from this creep this
    // tick. None by default; the jobs that hold energy near work say yes
    // while their transfer slot is free (canShare).
    get shareable(): boolean { return false; }

    // Whether this creep pulls energy from shareable neighbours after a tick
    // it worked (sharePull, from run()).
    pullsShare(): boolean { return false; }

    // The shareable answer of the givers: alive and the transfer slot free.
    protected canShare(): boolean {
        return !!this.c && this.intents.canTransfer();
    }

    // Take a third of the gap from the adjacent shareable creep with the
    // most energy over ours, if that is over kShareGap per WORK part of the
    // giver. Only after a work intent (build, repair, upgrade...), never on
    // a tick this creep withdraws or picks up, and not while it holds over
    // half its capacity or over its capacity less 2 per WORK part. The gap
    // counts both at nextEnergy, and the amount is capped by our nextFree,
    // so a puller far smaller than its giver takes what it holds, not a
    // third of the giver's load.
    sharePull(): boolean {
        const c = this.c;
        const intents = this.intents;
        if (intents.canWork() || !intents.canWithdraw() || !intents.canPickup()) return false;
        const cap = c.store.getCapacity(RESOURCE_ENERGY) || 0;
        const work = c.getActiveBodyparts(WORK);
        const held = c.store.energy;
        if (!cap || !work || held > cap - 2 * work || held > cap / 2) return false;
        const mine = this.nextEnergy;
        let giver: MyCreep | null = null;
        let gap = 0;
        for (const o of c.pos.findInRange(FIND_MY_CREEPS, 1)) {
            if (o.name === c.name || o.spawning || o.store.energy - mine <= gap) continue;
            const peer = getMyCreep(o.name);
            if (!peer.shareable) continue;
            const g = peer.nextEnergy - mine;
            if (g <= gap || g <= kShareGap * o.getActiveBodyparts(WORK)) continue;
            giver = peer;
            gap = g;
        }
        if (!giver) return false;
        const amount = Math.min(Math.floor(gap / 3), this.nextFree);
        if (amount <= 0) return false;
        const from = giver;
        const err = this.receive(() => from.transfer(c, RESOURCE_ENERGY, amount));
        if (err === OK) this.dlog("share pull", amount, "from", from.name);
        return err === OK;
    }

    spawningRun() {}

    // The per-tick hook, called by run() before the stored task
    // (memory.task2) is resumed: the place for whatever must happen every
    // tick whatever the task is doing (a flee, a swing at an adjacent
    // enemy, mode tracking), and for jobs without task locks the whole of
    // the per-tick logic, start() left to return "wait". Return false to
    // say the task in flight is the wrong one for the situation: run()
    // drops it and decides afresh through start() this tick (a guard
    // locked on healing when an armed enemy walks in, a crow whose capture
    // flipped mode). Not for a flee: a fled task should resume once the
    // danger is gone (Warboy's fleeing flag), not be forgotten.
    // Ahead of everything else each tick (run() calls it first): put the
    // creep's view of itself right before the job reads it. Here, a hop
    // pile dropped last tick is picked up and shown as aboard
    // (hopRetrieve), so the job never acts on the empty store in between.
    before() {
        this.hopRetrieve();
    }

    init(): boolean { return true }
    start(): Task2Ret {
        this.c.run();
        this.c.after();
        return "wait";
    }
    after() { }

    // For a job that keeps its per-tick logic in init() rather than start()
    // (no task locks to persist yet; Skvulture was the first, Oct 2026): run
    // `step` the way run() runs start(), up to kPasses passes while it
    // answers "again" or "start" (a walk that arrives answers "start", so
    // the next decision follows in the same tick). The last answer.
    perTick(step: () => Task2Ret): Task2Ret {
        let loops = kPasses;
        let ret: Task2Ret = "again";
        while ((ret === "again" || ret === "start") && loops > 0) {
            loops--;
            ret = step();
        }
        return ret;
    }

    run(): boolean {
        if (!this.c) {
            return false;
        }
        this.before();

        // Only an explicit false: an init() that forgets to return must not
        // quietly switch persistence off for its job.
        if (this.init() === false) delete this.memory.task2;
        // Resume the task; "start" (none, or it ended) decides afresh.
        this.perTick(() => {
            const ret = this.runTask();
            if (ret !== "start") return ret;
            delete this.memory.task2;
            return this.start();
        });
        this.after();
        if (this.pullsShare()) this.sharePull();
        return true;
    }

    runTask(): Task2Ret {
        const task = this.memory.task2;
        if (!task) return "start";

        const taskFunc = (<any>this)[task.name] as Function;
        if (!_.isFunction(taskFunc)) return "start";

        const args = task.args.slice() as any[];
        if (task.id) {
            const obj = Game.getObjectById(args[task.id - 1]);
            if (!obj) return "start";
            args[task.id - 1] = obj;
        }
        return taskFunc.apply(this, args);
    }

    delete() {
        mycreeps.delete(this.name);
    }
}
