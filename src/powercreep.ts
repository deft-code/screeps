// Power creeps on the TAnyCreep wrapper (tanycreep.ts, docs/tcreep-design.md).
//
//   TPowerCreep        any power creep: powers, level, class; inspection only
//   EnemyPowerCreep    someone else's, id-keyed, kept by the enemy registry (enemy.ts)
//   MyPowerCreep       one of mine, keyed by name, there whether or not it is
//                      spawned: every PowerCreep intent with intent tracking,
//                      one wrapper per power, home and birth rooms, Rewalker
//                      walks, spawning and renewing, and the quests: swipe
//                      (swipe.ts), fedex (fedexquest.ts), startup
//                      (newroomquest.ts), bait (baitquest.ts), operate
//                      (operatequest.ts)
//
// getPowerCreep(name) hands out the MyPowerCreep for a name (one per global;
// `exists` says whether the account has it), myPowerCreeps() lists mine.
//
// The 2019 prototype-extension roles (HarleyQuinn, Heimdall, Genesis,
// Magellan) were removed in Sept 2026; docs/legacy-systems.md and git history
// before that rewrite have them. Worth remembering from them: a power creep
// must be renewed at a power spawn or power bank before ticksToLive runs
// out; powers only work in rooms whose controller has power enabled
// (enableRoom, once per room, adjacent); PWR_GENERATE_OPS ran whenever idle
// and off cooldown. Behaviour belongs to services such as ms.furiosa.ts.
import type { DebugMemory } from "debug";
import { WalkOptions, WalkReturnCode } from "Rewalker";
import { CreepKind, TAnyCreep } from "tanycreep";
import { IntentLog, issue, MyBaseCreep, walkRoom, walkTo } from "mybasecreep";
import { Intents, transferEnergyOf } from "intents";
import * as swipe from "swipe";
import { FedexQuestOpts, questFedex } from "fedexquest";
import { questNewroom, NewroomQuestOpts } from "newroomquest";
import { BaitQuestOpts, questBait } from "baitquest";
import { questOperate } from "operatequest";
import { renewDue, renewRoomOf, runBankRenew } from "renewbank";
import { minSwipePrice, swipeWorth, unitValue } from "swipeworth";

declare global {
    interface PowerCreepMemory {
        debug?: number
        // Room of the power spawn this creep was last spawned at (MyPowerCreep.spawn).
        birth?: string
        // Room the creep works for; set by a service, else the birth room.
        // Before Nov 2026 spawn() wrote the birth room here.
        home?: string
        // The mission driving this creep and the tick it last said so
        // (MyPowerCreep.recruit); stale after kRecruitTTL ticks.
        recruit?: { by: string, at: number }
        // Consecutive shields cast with a hostile in range (questFedex).
        shields?: number
    }
}

// A recruit stamp (MyPowerCreep.recruit) counts this many ticks: the
// recruiting mission renews it every tick it runs, and a tick or two missed
// to the CPU gate must not hand the creep back to its own service mid-walk.
const kRecruitTTL = 3;
// PWR_SHIELD spends energy from the creep's own store, not ops
// (POWER_INFO[PWR_SHIELD].energy; not in the typings).
const kShieldEnergy = 100;
// questFedex stands in its shield while a hostile is in range, for at most
// this many shields in a row; then it walks on and takes the fire.
const kMaxShields = 3;

export abstract class TPowerCreep extends TAnyCreep<PowerCreep> {
    readonly kind: CreepKind = "powerCreep";

    get className(): PowerClassConstant | undefined {
        return this.c?.className;
    }

    get level(): number {
        return this.c?.level ?? 0;
    }

    get powers(): PowerCreepPowers {
        return this.c?.powers ?? {};
    }

    // Standing in a room somewhere (an unspawned one of mine has no room).
    get spawned(): boolean {
        return !!this.c?.room;
    }

    get onThisShard(): boolean {
        const c = this.c;
        return !!c && (!c.shard || c.shard === Game.shard.name);
    }

    get deleteTime(): number | undefined {
        return this.c?.deleteTime;
    }

    // Wall-clock ms until spawn is allowed again; 0 when it may spawn now.
    get spawnCooldown(): number {
        const at = this.c?.spawnCooldownTime;
        return at ? Math.max(0, at - Date.now()) : 0;
    }

    hasPower(power: PowerConstant): boolean {
        return this.powers[power] !== undefined;
    }

    powerLevel(power: PowerConstant): number {
        return this.powers[power]?.level || 0;
    }

    powerCooldown(power: PowerConstant): number {
        return this.powers[power]?.cooldown || 0;
    }

    // Ops a use of the power costs at its level (POWER_INFO ops, a number or
    // per level); 0 for a free power or one the creep lacks.
    opsCost(power: PowerConstant): number {
        const info = POWER_INFO[power] as { ops?: number | number[] };
        return (_.isArray(info.ops) ? info.ops[this.powerLevel(power) - 1] : info.ops) || 0;
    }

    // Usable now: known, off cooldown, and (when the power needs it) enough ops.
    powerReady(power: PowerConstant): boolean {
        if (!this.hasPower(power) || this.powerCooldown(power) > 0) return false;
        const ops = this.opsCost(power);
        return !ops || (this.store?.[RESOURCE_OPS] || 0) >= ops;
    }

    // The room's controller has power enabled for us (needed to use powers there).
    get roomPowerEnabled(): boolean {
        return !!this.room?.controller?.isPowerEnabled;
    }
}

// Someone else's power creep: as EnemyCreep (tcreep.ts).
export class EnemyPowerCreep extends TPowerCreep {
    private readonly _id: Id<PowerCreep>;
    private _pos: RoomPosition;
    private readonly _mem: DebugMemory = {};

    constructor(c: PowerCreep) {
        super(c.name);
        this._id = c.id;
        this._pos = new RoomPosition(c.pos.x, c.pos.y, c.pos.roomName);
    }

    protected lookup(): PowerCreep | null {
        const c = Game.getObjectById(this._id);
        if (!c || c.my) return null;
        this._pos = c.pos;
        return c;
    }

    get id(): Id<PowerCreep> {
        return this._id;
    }

    get my(): boolean {
        return false;
    }

    get pos(): RoomPosition {
        return this.c?.pos ?? this._pos;
    }

    get roomName(): string {
        return this.pos.roomName;
    }

    get xy(): number {
        const pos = this.pos;
        return pos.x * 100 + pos.y;
    }

    get memory(): DebugMemory {
        return this._mem;
    }

    delete(): void { }

    toString(): string {
        const c = this.c;
        if (c) return `<a href="/a/#!/room/${Game.shard.name}/${c.pos.roomName}">${this.owner}:${this.name}</a>`;
        return `[enemy power creep ${this.name} last ${this.roomName} ${Game.time - this.lastSeen} ago]`;
    }
}

// One of mine. Game.powerCreeps holds every one of the account's, spawned or
// not, so `c` resolves even while the creep is off the map (`spawned` false,
// `pos` null) and `exists` is false only for a name the account does not have.
export class MyPowerCreep extends TPowerCreep implements MyBaseCreep {
    private readonly _intents = new IntentLog();

    protected lookup(): PowerCreep | undefined {
        return Game.powerCreeps[this.name];
    }

    get my(): boolean {
        return true;
    }

    get memory(): PowerCreepMemory {
        return Memory.powerCreeps[this.name] = Memory.powerCreeps[this.name] || {};
    }

    get intents(): Intents {
        return this._intents.current;
    }

    // Room of the power spawn it was last spawned at (spawn() records it).
    get birthName(): string | undefined {
        return this.memory.birth || this.memory.home;
    }

    // The room it works for: memory.home when a service set one, else birth.
    get homeName(): string | undefined {
        return this.memory.home || this.birthName;
    }

    get home(): Room | undefined {
        return this.homeName ? Game.rooms[this.homeName] : undefined;
    }

    // --- lifecycle -----------------------------------------------------------

    // Spawn at a power spawn and remember its room as the birth room (and as
    // home, when none is set).
    spawn(ps: StructurePowerSpawn): ScreepsReturnCode {
        const err = this.tryc.spawn(ps);
        if (err === OK) {
            this.memory.birth = ps.room.name;
            if (!this.memory.home) this.memory.home = ps.room.name;
        }
        return err;
    }

    // Spawn at a power spawn of ours in `roomName` once the spawn cooldown
    // (wall-clock) is over. A status string; `spawned` says it went out.
    // Shared by the services and missions that bring a power creep out
    // (ms.furiosa.ts, Startup's operator).
    spawnIn(roomName: string): { spawned: boolean, status: string } {
        const cd = this.spawnCooldown;
        if (cd > 0) return { spawned: false, status: `spawn cooldown ${Math.ceil(cd / 1000)}s` };
        const room = Game.rooms[roomName];
        const ps = room && _.find(room.findStructs(STRUCTURE_POWER_SPAWN) as StructurePowerSpawn[], s => s.my);
        if (!ps) return { spawned: false, status: `no power spawn in ${roomName}` };
        const err = this.spawn(ps);
        if (err === OK) return { spawned: true, status: `spawned at ${ps.pos}` };
        return { spawned: false, status: `spawn failed ${err} at ${ps.pos}` };
    }

    renew(target: StructurePowerSpawn | StructurePowerBank): ScreepsReturnCode {
        return this.tryc.renew(target);
    }

    upgrade(power: PowerConstant): ScreepsReturnCode {
        return issue(this, "upgrade", () => this.tryc.upgrade(power), power);
    }

    rename(name: string): ScreepsReturnCode {
        return this.tryc.rename(name);
    }

    // Schedule (or with cancel=true undo) the account-level deletion.
    delete(cancel = false): ScreepsReturnCode {
        return this.tryc.delete(cancel);
    }

    suicide(): ScreepsReturnCode {
        return this.tryc.suicide();
    }

    notifyWhenAttacked(enabled: boolean): ScreepsReturnCode {
        return this.tryc.notifyWhenAttacked(enabled);
    }

    cancelOrder(method: string): ScreepsReturnCode {
        return this.tryc.cancelOrder(method);
    }

    // --- powers ----------------------------------------------------------------

    // One power a tick: the `power` intent. The wrappers below pass the
    // target type each power takes; usePower itself takes anything.
    usePower(power: PowerConstant, target?: RoomObject): ScreepsReturnCode {
        return issue(this, "power", () => this.tryc.usePower(power, target), power);
    }

    enableRoom(controller: StructureController): ScreepsReturnCode {
        return this.tryc.enableRoom(controller);
    }

    generateOps(): ScreepsReturnCode {
        return this.usePower(PWR_GENERATE_OPS);
    }

    operateSpawn(spawn: StructureSpawn): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_SPAWN, spawn);
    }

    operateTower(tower: StructureTower): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_TOWER, tower);
    }

    operateStorage(storage: StructureStorage): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_STORAGE, storage);
    }

    operateLab(lab: StructureLab): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_LAB, lab);
    }

    operateExtension(from: StructureStorage | StructureTerminal | StructureContainer): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_EXTENSION, from);
    }

    operateObserver(observer: StructureObserver): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_OBSERVER, observer);
    }

    operateTerminal(terminal: StructureTerminal): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_TERMINAL, terminal);
    }

    disruptSpawn(spawn: StructureSpawn): ScreepsReturnCode {
        return this.usePower(PWR_DISRUPT_SPAWN, spawn);
    }

    disruptTower(tower: StructureTower): ScreepsReturnCode {
        return this.usePower(PWR_DISRUPT_TOWER, tower);
    }

    disruptSource(source: Source): ScreepsReturnCode {
        return this.usePower(PWR_DISRUPT_SOURCE, source);
    }

    shield(): ScreepsReturnCode {
        return this.usePower(PWR_SHIELD);
    }

    regenSource(source: Source): ScreepsReturnCode {
        return this.usePower(PWR_REGEN_SOURCE, source);
    }

    regenMineral(mineral: Mineral): ScreepsReturnCode {
        return this.usePower(PWR_REGEN_MINERAL, mineral);
    }

    disruptTerminal(terminal: StructureTerminal): ScreepsReturnCode {
        return this.usePower(PWR_DISRUPT_TERMINAL, terminal);
    }

    operatePower(powerSpawn: StructurePowerSpawn): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_POWER, powerSpawn);
    }

    fortify(target: StructureRampart | StructureWall): ScreepsReturnCode {
        return this.usePower(PWR_FORTIFY, target);
    }

    operateController(controller: StructureController): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_CONTROLLER, controller);
    }

    operateFactory(factory: StructureFactory): ScreepsReturnCode {
        return this.usePower(PWR_OPERATE_FACTORY, factory);
    }

    // --- movement --------------------------------------------------------------

    // One step; the move intent is the direction. No moveTo or moveByPath:
    // walks go through the Rewalker (walkTo / walkRoom).
    moveDir(direction: DirectionConstant): ScreepsReturnCode {
        const err = this.tryc.move(direction);
        if (err === OK) this.intents.setMove(direction);
        else this.dlog("move", "failed", err);
        return err;
    }

    // The defaults (MyBaseCreep.walkOptions).
    walkOptions(): WalkOptions | null {
        return null;
    }

    // Walk toward pos; OK once within range, a direction while moving, else an error.
    walkTo(pos: RoomPosition, range = 1): WalkReturnCode {
        return walkTo(this, pos, range, this.walkOptions());
    }

    // Toward the middle of a room until inside its 20-range core.
    walkRoom(roomName: string, range = 20): WalkReturnCode {
        return walkRoom(this, roomName, range, this.walkOptions());
    }

    // --- resources -------------------------------------------------------------

    withdraw(target: Structure | Tombstone | Ruin, resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        return issue(this, "withdraw", () => this.tryc.withdraw(target, resource, amount), target);
    }

    transfer(target: AnyCreep | Structure, resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        const c = this.tryc;
        const err = c.transfer(target, resource, amount);
        if (err === OK) this.intents.setTransfer(target, transferEnergyOf(c, target, resource, amount));
        else this.dlog("transfer", "failed", err);
        return err;
    }

    pickup(resource: Resource): ScreepsReturnCode {
        return issue(this, "pickup", () => this.tryc.pickup(resource), resource);
    }

    drop(resource: ResourceConstant, amount?: number): ScreepsReturnCode {
        return issue(this, "drop", () => this.tryc.drop(resource, amount), resource);
    }

    say(message: string, toPublic = false): ScreepsReturnCode {
        return issue(this, "say", () => this.tryc.say(message, toPublic), message);
    }

    // --- shield -----------------------------------------------------------------

    // Our own rampart on the creep's tile (a shield still standing), or null.
    get shieldHere(): StructureRampart | null {
        const pos = this.pos;
        if (!pos || !this.room) return null;
        const r = _.find(pos.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_RAMPART) as StructureRampart | undefined;
        return r?.my ? r : null;
    }

    // Armed hostile creeps (room.hostiles: keepers and invaders included)
    // within `range` of the creep.
    hostilesNear(range = 3): Creep[] {
        const pos = this.pos;
        const room = this.room;
        if (!pos || !room) return [];
        return (room.hostiles || []).filter(h => pos.inRangeTo(h, range));
    }

    // Raise PWR_SHIELD (a rampart of 5,000 hits a level on the creep's own
    // tile for 50 ticks, 100 energy from its store, 20 ticks of cooldown)
    // when an armed hostile creep is within `range`. No movement, and the
    // shield only covers the tile: the caller decides whether to stay on
    // it. True when it went up this tick. It cannot go up over a rampart
    // already there, without the power or the energy, with the tick's power
    // intent spent, or in a room whose controller has no power enabled
    // (rooms without a controller, keeper rooms and highways, always allow
    // powers).
    idleShield(range = 3): boolean {
        if (!this.hostilesNear(range).length) return false;
        if (this.intents.has("power") || !this.powerReady(PWR_SHIELD)) return false;
        if ((this.store?.energy || 0) < kShieldEnergy) return false;
        const ctrl = this.room!.controller;
        if (ctrl && !ctrl.isPowerEnabled) return false;
        if (_.any(this.pos!.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_RAMPART)) return false;
        const err = this.shield();
        if (err !== OK) this.dlog("shield failed", err);
        return err === OK;
    }

    // --- recruiting ---------------------------------------------------------------

    // A mission takes the creep over for a quest by stamping it every tick
    // it drives it (memory.recruit); the service that otherwise runs the
    // creep (ms.furiosa.ts) stands back while the stamp is fresh. False
    // when another mission holds a fresh stamp.
    recruit(by: string): boolean {
        const other = this.recruitedBy;
        if (other && other !== by) return false;
        this.memory.recruit = { by, at: Game.time };
        return true;
    }

    // The mission whose recruit stamp is fresh, or null.
    get recruitedBy(): string | null {
        const r = this.memory.recruit;
        if (!r) return null;
        if (r.at + kRecruitTTL < Game.time) {
            delete this.memory.recruit;
            return null;
        }
        return r.by;
    }

    // --- fedex: carry energy from one room's storage to another (fedexquest.ts) ---

    // The shared fedex quest with a power creep's extras: renew at any own
    // power spawn passed, raise the shield when an armed hostile other than
    // a Source Keeper comes within 3, and stand in a shield of ours while
    // one stays in range (kMaxShields shields in a row at most; once the
    // last has run out it walks on). A status string.
    questFedex(destRoom: string, srcRoom: string, opts: FedexQuestOpts = {}): string {
        this.idleRenew();
        // Source Keepers do not count: they never follow, so walking on is
        // the way out of their reach.
        const threatened = _.any(this.hostilesNear(), h => !h.keeper);
        const mem = this.memory;
        if (!threatened) {
            delete mem.shields;
        } else {
            // The rampart only exists from the next tick, on the tile the
            // power was used on: a step this tick would leave it behind.
            const raised = (mem.shields || 0) < kMaxShields && this.idleShield();
            if (raised) mem.shields = (mem.shields || 0) + 1;
            if (raised || this.shieldHere) return `shielded (${mem.shields || 0}/${kMaxShields})`;
        }
        return questFedex(this, destRoom, srcRoom, opts);
    }

    // --- startup: an operator boosts a young room (newroomquest.ts) ---------------

    // The startup quest's ladder in `roomName` (enable power, regen sources,
    // operate the spawn and extensions, haul), its renew trips to opts.home
    // and the opportunistic GENERATE_OPS. A status string.
    questNewroom(roomName: string, opts: NewroomQuestOpts): string {
        return questNewroom(this, roomName, opts);
    }

    // --- bait: draw an armed hostile's fire from shield to shield (baitquest.ts) ---

    // The bait quest in `roomName`: enable power, wait at the bait range of
    // the nearest armed hostile, shield when one reaches her, fortify the
    // shield, hop to a tile just out of reach each time the shield power is ready, and
    // the trips home to renew, heal and reload (opts.home). A status string.
    questBait(roomName: string, opts: BaitQuestOpts): string {
        return questBait(this, roomName, opts);
    }

    // --- operate: keep a room's factory and labs under their powers (operatequest.ts) ---

    // The operate quest in `roomName`: enable power, PWR_OPERATE_FACTORY
    // while the room's FactoryPlan aims at a leveled product,
    // PWR_OPERATE_LAB on the labs running the reaction, ops generated,
    // fetched and banked. `hint`: a tile to wait on (the quest flag's). A
    // status string.
    questOperate(roomName: string, hint: RoomPosition | null = null): string {
        return questOperate(this, roomName, hint);
    }

    // --- renew ------------------------------------------------------------------

    // Renew at a power spawn of ours or a power bank we happen to stand
    // next to; no movement. Power creeps live 5000 ticks per renew and die
    // when TTL runs out. Renew is not an intent slot (it conflicts with
    // nothing), so a second call in a tick just renews again.
    idleRenew(): boolean {
        const room = this.room;
        if (!room) return false;
        const ps = _.find(room.findStructs(STRUCTURE_POWER_SPAWN) as StructurePowerSpawn[], s => s.my && this.isNearTo(s))
            || _.find(room.findStructs(STRUCTURE_POWER_BANK) as StructurePowerBank[], s => this.isNearTo(s));
        if (!ps) return false;
        return this.renew(ps) === OK;
    }

    // Is a renew trip due? `below` is the caller's threshold (ticks to
    // live) for the trip to the power spawn in `roomName`; true under it,
    // and earlier once a power bank nearer than that power spawn has been
    // found and committed to (renewbank.ts: intel first, then the radar).
    // `bank` false: the power spawn only. runRenew makes the trip.
    renewDue(roomName: string, below: number, bank = true): boolean {
        return renewDue(this, roomName, below, bank);
    }

    // The room runRenew(roomName) is headed for: the committed power
    // bank's, else `roomName`.
    renewRoom(roomName: string): string {
        return renewRoomOf(this, roomName);
    }

    // Walk to the power bank committed to by renewDue, else to the power
    // spawn in `roomName` (default: the home room), and renew there.
    // Returns a status string.
    runRenew(roomName = this.homeName): string {
        if (!roomName) return "renew: no home room";
        const pos = this.pos;
        if (!pos) return "renew: not spawned";
        const banked = runBankRenew(this, roomName);
        if (banked) return banked;
        // The power spawn is the target from wherever she is, one walk all
        // the way: a walk to the room first ends in the corner she comes
        // in by (see walkRoom in mybasecreep.ts).
        const room = Game.rooms[roomName];
        const ps = room && _.find(room.findStructs(STRUCTURE_POWER_SPAWN) as StructurePowerSpawn[], s => s.my);
        if (!ps) {
            if (room) return `renew: no power spawn in ${roomName}`;
            this.walkRoom(roomName);
            return `renew: to ${roomName}`;
        }
        if (!pos.isNearTo(ps)) {
            this.walkTo(ps.pos, 1);
            return pos.roomName === roomName ? "renew: to power spawn" : `renew: to ${roomName}`;
        }
        const err = this.renew(ps);
        return err === OK ? "renewed" : `renew failed ${err}`;
    }

    // --- swipe: loot a room's structures and haul home (swipe.ts) ----------------

    // The shared swipe quest, choosing targets by the value of what they hold
    // (a power creep's store is small and its life long), renewing at any
    // own power spawn passed on the way and grabbing what lies within reach
    // (swipe.nomNearby) when it is worth the trip and at least the minimum
    // swipe price a unit: energy is always worth the trip but not worth a
    // slot of a 2,600 store on the way to a storage ruin. A status string, or
    // false once the creep is empty and the target room has nothing left
    // worth the trip (swipeworth.ts, priced for homeRoom).
    questSwipe(targetRoom: string, homeRoom: string): string | false {
        this.idleRenew();
        const worth = swipeWorth(homeRoom);
        const ret = swipe.questSwipe(this, targetRoom, homeRoom, worth, "value");
        const floor = minSwipePrice(homeRoom);
        swipe.nomNearby(this, r => worth(r) && unitValue(r) >= floor);
        return ret;
    }
}

// Registry: one wrapper per name for the life of the global, for my power
// creeps only (foreign ones are enemy.ts's). The wrapper exists whether the
// account has the creep or not; `exists` says.
const powerCreeps = new Map<string, MyPowerCreep>();
export function getPowerCreep(name: string): MyPowerCreep {
    let t = powerCreeps.get(name);
    if (!t) {
        t = new MyPowerCreep(name);
        powerCreeps.set(name, t);
    }
    return t;
}

// All of my power creeps, spawned or not.
export function myPowerCreeps(): MyPowerCreep[] {
    return _.keys(Game.powerCreeps).map(getPowerCreep);
}
