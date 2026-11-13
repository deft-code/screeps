import type { MyPowerCreep } from "powercreep";
import { defaultRewalker } from "Rewalker";
import { spawnLoad } from "spawnload";
import { regenLevel } from "regen";
import { kRenewMargin, kTicksPerRoom } from "renewbank";

// The startup quest: a power creep (an operator) helps a young room get up
// to speed (MyPowerCreep.questStartup; Startup's `operator = '<name>'`).
// One tick of it, questStartup(me, roomName, opts), answers a status string.
//
// Outside the ladder, every tick:
//   - Renew: once ticks to live fall under the walk home (route rooms x
//     kTicksPerRoom) plus kRenewMargin, or under kRenewedTTL while standing
//     in the renew room, she walks to the power spawn there and renews
//     (MyPowerCreep.runRenew), latched (memory.startq.renew) until she has
//     kRenewedTTL or more. A power bank nearer than that walk is renewed
//     at instead (MyPowerCreep.renewDue, renewbank.ts: intel, then the
//     radar), unless she has under kBankOpsFloor ops and home has ops. The renew room is opts.home when it has a power
//     spawn of ours in view, else her own home room when it has one; with
//     neither she works on without renewing. The hold never stops
//     this trip: it only keeps her from setting out again.
//   - In the home room: energy aboard goes into the home storage; with
//     under kHomeOpsBelow ops aboard and kHomeOpsFloor or more in the home
//     storage or terminal she tops up to kHomeOpsLoad (so OPERATE_SPAWN is
//     affordable from the start); then, while opts.hold is set (a guarded
//     route room), she waits there; else she walks to the target room.
//   - GENERATE_OPS on any tick no other power was used, while off cooldown,
//     under kOpsKeep ops aboard, with room in the store and powers allowed
//     where she stands. An opportunistic cast, not a rung: it needs no walk.
//
// In the target room she follows a task (memory.startq.task) to completion,
// and with none walks the ladder top-down and takes the first rung that
// applies:
//   enable  the room's controller has no power enabled: enableRoom (range 1).
//           Every power needs it in a room with a controller.
//   regen   PWR_REGEN_SOURCE on the mined source (creeps of ours beside it
//           that mine faster than it refills, see mined()) whose
//           regen effect lapses soonest, once the effect
//           has no more than the walk there (Rewalker plan cost, range 3,
//           cached kTravelPace ticks) plus kRegenLead ticks left and the
//           power's cooldown is over by then. Cooldown 100 against an
//           effect of 300 keeps two sources up. Pre-empts any lower task the
//           tick it falls due (the only exception to the commitment: a
//           haul cycle is long enough to let the effect lapse).
//   spawn   PWR_OPERATE_SPAWN (100 ops) on a busy spawn of ours: spawnLoad
//           (spawnload.ts) of kSpawnBusyLoad or more, or spawning with
//           kBigSpawnTicks or more left; only while its effect has no more
//           than the walk plus kCastLead ticks left.
//   extn    PWR_OPERATE_EXTENSION (2 ops) from the nearest of the storage,
//           the terminal and the containers (range 3) while the extensions miss at least
//           half of what one cast fills (the power's share of their
//           capacity) and that store holds it.
//   haul    one hauler cycle: load once from the nearest dropped pile,
//           tombstone, ruin or source container (else the storage or
//           terminal, only when something below needs energy), then deliver
//           until the energy is gone: spawn and extensions, towers with
//           kTowerFree room, sink containers with kSinkFree room, the
//           storage (not back into the store it came from).
//   idle    nothing applies: wait kIdleTicks within 3 of the storage (or
//           the controller) and look again.
// A task whose target is gone, which can no longer complete, or which is
// older than kTaskMax ticks is dropped and the ladder walked again; a target
// the Rewalker finds no walk to ends the task and is passed over by the
// haul rung for kBlockTicks. Tasks live in the target room: outside it the
// task is dropped and nothing is picked. There is no reaction to hostiles
// (an operator has no PWR_SHIELD to lean on) beyond the route watch: at home
// she waits out opts.hold, and on the road she stops in the room before one
// opts.gate names (the renew trip only while kGateSlack ticks are to spare).
//
// Ops: only energy is ever handed over, so ops stay aboard. Energy loads
// leave room for ops: a load is at most the free space less what ops still
// lack of kOpsKeep (energyRoom), and a dropped pile larger than that is left
// to the room's haulers (pickup takes a whole pile).

// Arrive at a source this many ticks before its regen effect lapses.
const kRegenLead = 10;
// Cast spawn operation this many ticks before the effect lapses.
const kCastLead = 10;
// A walk cost (Rewalker plan) is reused for this many ticks.
const kTravelPace = 10;
// A spawn is busy at this spawnLoad (0..1) or more...
const kSpawnBusyLoad = 0.5;
// ...or while spawning a creep with this many ticks left (a 10+ part body).
const kBigSpawnTicks = 30;
// Ops aboard GENERATE_OPS stops at, and the room energy loads leave for them.
const kOpsKeep = 500;
// In the home room: top up to kHomeOpsLoad ops when under kHomeOpsBelow
// aboard and the home storage or terminal holds kHomeOpsFloor or more.
const kHomeOpsBelow = 200;
const kHomeOpsLoad = 400;
const kHomeOpsFloor = 2000;
// Renew trip: ticks a route room costs on the walk home (kTicksPerRoom)
// and the margin on top (kRenewMargin) are renewbank.ts's.
// With fewer ops aboard than this (and ops to be had at home) the renew is
// taken at the power spawn, power bank or not: the trip home is her only
// way to more ops than she generates.
const kBankOpsFloor = 100;
// A renew trip waits at a gate (a guarded room ahead) only while ticks to
// live stay this far over the bare walk home.
const kGateSlack = 100;
// Rewalker.getRouteDist answers this (its kNoRouteDist) for a room findRoute
// cannot reach: a failed route, budgeted as kMaxRouteRooms, not a real walk.
const kNoRouteDist = 100;
const kMaxRouteRooms = 10;
// Renewed: ticks to live she renews up to in the renew room (renew gives
// the full POWER_CREEP_LIFE_TIME).
export const kRenewedTTL = 4000;
// Smallest load worth a pick-up.
const kMinLoad = 50;
// A source container is worth a trip from this much energy.
const kMinCont = 200;
// Towers and sink containers are delivered to with this much room.
const kTowerFree = 200;
const kSinkFree = 200;
// Tasks dropped after this many ticks, done or not.
const kTaskMax = 200;
// Ticks an idle task lasts before the ladder is walked again.
const kIdleTicks = 5;

type TaskKind = "enable" | "regen" | "spawn" | "extn" | "haul" | "idle";
const kRank: { [k in TaskKind]: number } = { enable: 0, regen: 1, spawn: 2, extn: 3, haul: 4, idle: 5 };

interface Task {
    k: TaskKind
    // Target object (source, spawn, store, pick-up).
    id?: string
    // Tick the task was taken.
    at: number
    // haul: loaded and delivering.
    unload?: boolean
    // haul: the load came from the storage or terminal (not delivered back).
    fromStore?: boolean
}

export interface StartupQuestMemory {
    // The room the stored task belongs to.
    room?: string
    task?: Task
    // Renew trip latched.
    renew?: boolean
    // The renew trip was set out on for a power bank (renewbank.ts).
    rb?: boolean
    // Running totals: casts per kind, ops generated, energy delivered.
    n?: { [what: string]: number }
}

declare global {
    interface PowerCreepMemory {
        startq?: StartupQuestMemory
    }
}

export interface StartupQuestOpts {
    // The mission's home room: renews there (when it has a power spawn) and
    // tops up ops from its stores.
    home: string
    // Why not to set out from home (a guarded route room), or null to go.
    hold?: string | null
    // On the road: the next room on the way from pos to dest she must not
    // enter yet (an armed player creep was just seen there), or null
    // (Mission.gated, routewatch.gated).
    gate?: (pos: RoomPosition, dest: string) => string | null
}

export function startupMemory(me: MyPowerCreep): StartupQuestMemory {
    const mem = me.memory;
    return mem.startq = mem.startq || {};
}

function count(mem: StartupQuestMemory, what: string, n = 1) {
    const tally = mem.n = mem.n || {};
    tally[what] = (tally[what] || 0) + n;
}

function opsOf(me: MyPowerCreep): number {
    return me.store?.[RESOURCE_OPS] || 0;
}

// Ticks the object's effect of `power` has left; 0 when none.
export function effectLeft(obj: RoomObject, power: PowerConstant): number {
    // A PWR_SHIELD rampart's effect comes as {power, level, ticksRemaining}
    // with no `effect` field (shard2, 12 Nov 2026; the engine inserts it
    // that way), so both names are read.
    const e = _.find(obj.effects || [], x => (x.effect ?? (x as { power?: number }).power) === power);
    return e ? e.ticksRemaining : 0;
}

// Powers work here: a room with a controller needs it enabled.
function powersAllowed(room: Room | null): boolean {
    return !!room && (!room.controller || room.controller.isPowerEnabled);
}

// Space for energy that still leaves ops room to reach kOpsKeep.
function energyRoom(me: MyPowerCreep): number {
    return Math.max(0, me.free - Math.max(0, kOpsKeep - opsOf(me)));
}

// --- walk cost --------------------------------------------------------------

const travelCache = new Map<string, { at: number, cost: number }>();

// Ticks to walk within `range` of pos (a power creep steps a tile a tick on
// any terrain: the "swamp" class), from a plan reused kTravelPace ticks.
// Infinity when the plan does not get there.
function travel(me: MyPowerCreep, pos: RoomPosition, range: number): number {
    const from = me.pos!;
    if (from.inRangeTo(pos, range)) return 0;
    const key = `${me.name}:${pos.roomName}:${pos.x}:${pos.y}:${range}`;
    const hit = travelCache.get(key);
    if (hit && Game.time - hit.at < kTravelPace) return hit.cost;
    const plan = defaultRewalker().planBetween(from, pos, range, "swamp");
    const cost = plan.goal === ERR_NO_PATH ? Infinity : plan.cost;
    travelCache.set(key, { at: Game.time, cost });
    return cost;
}

// --- unreachable targets ------------------------------------------------------

// A target the Rewalker found no walk to (ERR_NO_PATH) is passed over by the
// haul rung for kBlockTicks: picked by range, it would otherwise be picked
// again the next tick and walked at for kTaskMax ticks.
const kBlockTicks = 100;
const blocked = new Map<string, number>();

function reachable(o: { id: string }): boolean {
    const until = blocked.get(o.id);
    if (until === undefined) return true;
    if (until > Game.time) return false;
    blocked.delete(o.id);
    return true;
}

// walkTo, and on ERR_NO_PATH the target blocked and the task done.
function walk(me: MyPowerCreep, target: RoomObject & { id: string }, range: number, s: string): Step {
    if (me.walkTo(target.pos, range) !== ERR_NO_PATH) return { s };
    blocked.set(target.id, Game.time + kBlockTicks);
    return { s: `${s}: no path`, done: true };
}

// --- the rungs: each answers a task or null ------------------------------------

function pickEnable(me: MyPowerCreep, room: Room): Task | null {
    const ctrl = room.controller;
    if (!ctrl?.my || ctrl.isPowerEnabled) return null;
    return { k: "enable", id: ctrl.id, at: Game.time };
}

// Worth a regen: the creeps of ours beside the source mine faster than it
// refills by itself (their WORK x HARVEST_POWER over capacity / 300; five
// WORK on a 3000 source gain nothing from more energy), and, while no regen
// runs on it, they do draw it down at that pace (what is left is no more
// than the pace times the ticks to its regeneration; a full one counts).
// The second test is for a stalled miner: W5N1's spawnminer, its container
// full, left 1620 of 3000 at the regeneration (12 Nov 2026). It is not
// asked of a source under regen, which six WORK cannot keep at the pace
// (16.7 a tick comes in at level 2), or the effect would be let lapse.
function mined(src: Source): boolean {
    const work = _.sum(src.pos.findInRange(FIND_MY_CREEPS, 1), c => c.getActiveBodyparts(WORK));
    if (work * HARVEST_POWER <= src.energyCapacity / ENERGY_REGEN_TIME) return false;
    if (effectLeft(src, PWR_REGEN_SOURCE)) return true;
    const ticks = src.ticksToRegeneration || ENERGY_REGEN_TIME;
    return src.energy <= src.energyCapacity * ticks / ENERGY_REGEN_TIME;
}

// The mined source whose regen falls due (see the header), soonest first.
function regenDue(me: MyPowerCreep, room: Room): Source | null {
    if (!me.hasPower(PWR_REGEN_SOURCE) || !powersAllowed(room)) return null;
    const cd = me.powerCooldown(PWR_REGEN_SOURCE);
    let best: Source | null = null;
    let bestLeft = Infinity;
    for (const src of room.find(FIND_SOURCES)) {
        // Noted for the miners' bodies (regen.ts remembers the level over
        // the gap between two casts; job.srcer.ts, job.spawnminer.ts).
        regenLevel(src);
        const left = effectLeft(src, PWR_REGEN_SOURCE);
        // Cheap tests first: the walk cost is a plan.
        if (left >= bestLeft || !mined(src)) continue;
        const t = travel(me, src.pos, 3);
        if (!isFinite(t) || left > t + kRegenLead || cd > t + kRegenLead) continue;
        best = src;
        bestLeft = left;
    }
    return best;
}

function pickRegen(me: MyPowerCreep, room: Room): Task | null {
    const src = regenDue(me, room);
    return src ? { k: "regen", id: src.id, at: Game.time } : null;
}

function spawnBusy(spawn: StructureSpawn): boolean {
    if (spawn.spawning && spawn.spawning.remainingTime >= kBigSpawnTicks) return true;
    return spawnLoad(spawn) >= kSpawnBusyLoad;
}

function pickSpawn(me: MyPowerCreep, room: Room): Task | null {
    if (!me.hasPower(PWR_OPERATE_SPAWN) || !powersAllowed(room)) return null;
    if (opsOf(me) < me.opsCost(PWR_OPERATE_SPAWN)) return null;
    const cd = me.powerCooldown(PWR_OPERATE_SPAWN);
    for (const spawn of room.findStructs(STRUCTURE_SPAWN) as StructureSpawn[]) {
        if (!spawn.my || !spawnBusy(spawn)) continue;
        const t = travel(me, spawn.pos, 3);
        if (!isFinite(t) || effectLeft(spawn, PWR_OPERATE_SPAWN) > t + kCastLead || cd > t + kCastLead) continue;
        return { k: "spawn", id: spawn.id, at: Game.time };
    }
    return null;
}

// Energy the extensions miss, and what one cast fills (the power's share
// of their capacity at her level).
function extnNeed(me: MyPowerCreep, room: Room): [number, number] {
    let missing = 0;
    let cap = 0;
    for (const e of room.findStructs(STRUCTURE_EXTENSION) as StructureExtension[]) {
        if (!e.my) continue;
        missing += e.store.getFreeCapacity(RESOURCE_ENERGY) || 0;
        cap += e.store.getCapacity(RESOURCE_ENERGY) || 0;
    }
    const share = (POWER_INFO[PWR_OPERATE_EXTENSION] as { effect: number[] }).effect[me.powerLevel(PWR_OPERATE_EXTENSION) - 1] || 0;
    return [missing, Math.floor(cap * share)];
}

type ExtnStore = StructureStorage | StructureTerminal | StructureContainer;

// The nearest store the power can fill the extensions from. By range: the
// storage first sent her 35 tiles from W5N1's spawn for every cast, with a
// source container holding 1500 two tiles from where she stood, and the
// extensions were full again before she got there.
function extnStore(me: MyPowerCreep, room: Room, want: number): ExtnStore | null {
    const stores: ExtnStore[] = (room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[]).filter(k => k.store.energy >= want);
    for (const s of [room.storage, room.terminal]) {
        if (s?.my && s.store.energy >= want) stores.push(s);
    }
    return me.pos!.findClosestByRange(stores);
}

function pickExtn(me: MyPowerCreep, room: Room): Task | null {
    if (!me.powerReady(PWR_OPERATE_EXTENSION) || !powersAllowed(room)) return null;
    const [missing, fill] = extnNeed(me, room);
    if (!fill || missing < fill / 2) return null;
    const from = extnStore(me, room, Math.min(missing, fill));
    return from ? { k: "extn", id: from.id, at: Game.time } : null;
}

type Pickup = Resource | Tombstone | Ruin | StructureContainer | StructureStorage | StructureTerminal;
type Drop = StructureSpawn | StructureExtension | StructureTower | StructureContainer | StructureStorage;

// Where energy aboard goes (see the header); `fromStore`: not the storage.
function haulDest(me: MyPowerCreep, room: Room, fromStore: boolean, needOnly = false): Drop | null {
    const pos = me.pos!;
    if (room.energyAvailable < room.energyCapacityAvailable) {
        const pool = (room.findStructs(STRUCTURE_SPAWN, STRUCTURE_EXTENSION) as (StructureSpawn | StructureExtension)[])
            .filter(s => s.my && (s.store.getFreeCapacity(RESOURCE_ENERGY) || 0) > 0 && reachable(s));
        const s = pos.findClosestByRange(pool);
        if (s) return s;
    }
    const towers = (room.findStructs(STRUCTURE_TOWER) as StructureTower[])
        .filter(t => t.my && (t.store.getFreeCapacity(RESOURCE_ENERGY) || 0) >= kTowerFree && reachable(t));
    const tower = pos.findClosestByRange(towers);
    if (tower) return tower;
    const sinks = (room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[])
        .filter(k => k.mode === "sink" && k.store.getFreeCapacity(RESOURCE_ENERGY) >= kSinkFree && reachable(k));
    const sink = pos.findClosestByRange(sinks);
    if (sink) return sink;
    if (needOnly || fromStore) return null;
    const st = room.storage;
    return st?.my && st.store.getFreeCapacity(RESOURCE_ENERGY) > 0 ? st : null;
}

function pickupEnergy(p: Pickup): number {
    return p instanceof Resource ? p.amount : p.store.energy;
}

// The nearest loose energy or source container worth a trip, else the
// storage or terminal when something besides the storage needs energy.
function haulSource(me: MyPowerCreep, room: Room): Pickup | null {
    const space = energyRoom(me);
    if (space < kMinLoad) return null;
    const loose: Pickup[] = [
        ...room.find(FIND_DROPPED_RESOURCES, { filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= kMinLoad && r.amount <= space }),
        ...room.find(FIND_TOMBSTONES, { filter: t => t.store.energy >= kMinLoad }),
        ...room.find(FIND_RUINS, { filter: t => t.store.energy >= kMinLoad }),
        ...(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[]).filter(k => k.mode === "src" && k.store.energy >= kMinCont),
    ];
    const near = me.pos!.findClosestByRange(loose.filter(reachable));
    if (near) return near;
    for (const s of [room.storage, room.terminal]) {
        if (s?.my && s.store.energy >= kMinLoad) return s;
    }
    return null;
}

function isStore(p: Pickup): boolean {
    return p instanceof StructureStorage || p instanceof StructureTerminal;
}

function pickHaul(me: MyPowerCreep, room: Room): Task | null {
    if ((me.store?.energy || 0) > 0) {
        return haulDest(me, room, false) ? { k: "haul", at: Game.time, unload: true } : null;
    }
    const src = haulSource(me, room);
    if (!src) return null;
    const fromStore = isStore(src);
    if (!haulDest(me, room, fromStore)) return null;
    return { k: "haul", id: src.id, at: Game.time, fromStore };
}

const kLadder: ((me: MyPowerCreep, room: Room) => Task | null)[] = [pickEnable, pickRegen, pickSpawn, pickExtn, pickHaul];

function pick(me: MyPowerCreep, room: Room): Task {
    for (const rung of kLadder) {
        const task = rung(me, room);
        if (task) return task;
    }
    return { k: "idle", at: Game.time };
}

// --- the tasks: a status, and done when finished or no longer possible ----------

interface Step {
    s: string
    done?: boolean
    // Done by an intent issued this tick. The room shows its result only
    // next tick (the effect, the cooldown, the energy gone), so the ladder
    // is not walked again until then: it would take the same rung once more
    // (enableRoom was sent twice, and a regen picked again on the tick of
    // its cast would have stood out the whole cooldown to cast it again).
    acted?: boolean
}

function xyOf(o: RoomObject): string {
    return `${o.pos.x},${o.pos.y}`;
}

// Walk within `range` and cast `power`'s wrapper once ready; done on the cast.
function cast(me: MyPowerCreep, mem: StartupQuestMemory, label: string, target: RoomObject, range: number,
    power: PowerConstant, act: () => ScreepsReturnCode): Step {
    if (!me.inRangeTo(target, range)) {
        return walk(me, target as RoomObject & { id: string }, range, `${label} ${xyOf(target)}: walking`);
    }
    if (!powersAllowed(me.room)) return { s: `${label}: powers off here`, done: true };
    const cd = me.powerCooldown(power);
    if (cd > 0) return { s: `${label}: cooldown ${cd}` };
    if (me.intents.has("power")) return { s: `${label}: busy` };
    const err = act();
    if (err !== OK) {
        me.log("startup quest:", label, "at", target, "failed", err);
        return { s: `${label}: failed ${err}`, done: true };
    }
    count(mem, label);
    return { s: `${label} ${xyOf(target)}: cast`, done: true, acted: true };
}

function runEnable(me: MyPowerCreep, mem: StartupQuestMemory, room: Room): Step {
    const ctrl = room.controller;
    if (!ctrl?.my || ctrl.isPowerEnabled) return { s: "enabled", done: true };
    if (!me.isNearTo(ctrl)) {
        me.walkTo(ctrl.pos, 1);
        return { s: "enable: to controller" };
    }
    const err = me.enableRoom(ctrl);
    if (err !== OK) {
        me.log("startup quest: enableRoom failed", err);
        return { s: `enable: failed ${err}`, done: true };
    }
    count(mem, "enable");
    return { s: "enable: done", done: true, acted: true };
}

function runRegen(me: MyPowerCreep, mem: StartupQuestMemory, task: Task): Step {
    const src = Game.getObjectById(task.id as Id<Source>);
    if (!src || !me.hasPower(PWR_REGEN_SOURCE)) return { s: "regen: gone", done: true };
    // Running already (her own cast seen a tick late, or someone else's):
    // nothing to wait out the cooldown for.
    if (effectLeft(src, PWR_REGEN_SOURCE) > travel(me, src.pos, 3) + kRegenLead) return { s: "regen: running", done: true };
    return cast(me, mem, "regen", src, 3, PWR_REGEN_SOURCE, () => me.regenSource(src));
}

function runSpawn(me: MyPowerCreep, mem: StartupQuestMemory, task: Task): Step {
    const spawn = Game.getObjectById(task.id as Id<StructureSpawn>);
    if (!spawn || !me.hasPower(PWR_OPERATE_SPAWN)) return { s: "spawn: gone", done: true };
    if (opsOf(me) < me.opsCost(PWR_OPERATE_SPAWN)) return { s: "spawn: short of ops", done: true };
    // Someone else cast it meanwhile.
    if (effectLeft(spawn, PWR_OPERATE_SPAWN) > travel(me, spawn.pos, 3) + kCastLead) return { s: "spawn: operated", done: true };
    return cast(me, mem, "spawn", spawn, 3, PWR_OPERATE_SPAWN, () => me.operateSpawn(spawn));
}

function runExtn(me: MyPowerCreep, mem: StartupQuestMemory, task: Task, room: Room): Step {
    const from = Game.getObjectById(task.id as Id<ExtnStore>);
    if (!from || !me.hasPower(PWR_OPERATE_EXTENSION)) return { s: "extn: gone", done: true };
    if (opsOf(me) < me.opsCost(PWR_OPERATE_EXTENSION)) return { s: "extn: short of ops", done: true };
    const [missing, fill] = extnNeed(me, room);
    if (!fill || missing < fill / 2) return { s: "extn: filled", done: true };
    if (from.store.energy < Math.min(missing, fill)) return { s: "extn: store short", done: true };
    return cast(me, mem, "extn", from, 3, PWR_OPERATE_EXTENSION, () => me.operateExtension(from));
}

function runHaul(me: MyPowerCreep, mem: StartupQuestMemory, task: Task, room: Room): Step {
    const energy = me.store?.energy || 0;
    if (!task.unload) {
        const src = task.id ? Game.getObjectById(task.id as Id<Pickup>) : null;
        const space = energyRoom(me);
        const avail = src ? pickupEnergy(src) : 0;
        if (!src || avail <= 0 || space < kMinLoad || (src instanceof Resource && avail > space)) {
            // Gone or emptied by someone else: deliver what is aboard, if anything.
            if (!energy) return { s: "haul: pick-up gone", done: true };
            task.unload = true;
        } else if (!me.isNearTo(src)) {
            const what = src instanceof Resource ? "pile" : src instanceof Tombstone ? "tombstone" : src instanceof Ruin ? "ruin" : src.structureType;
            return walk(me, src, 1, `haul: to ${what} ${xyOf(src)}`);
        } else {
            if (src instanceof Resource) {
                if (!me.intents.canPickup()) return { s: "haul: busy" };
                me.pickup(src);
            } else {
                if (!me.intents.canWithdraw()) return { s: "haul: busy" };
                me.withdraw(src, RESOURCE_ENERGY, Math.min(space, avail));
            }
            // The load is aboard next tick; deliver from then on.
            task.unload = true;
            return { s: `haul: loading ${Math.min(space, avail)}` };
        }
    }
    if (!energy) return { s: "haul: delivered", done: true };
    const dest = haulDest(me, room, !!task.fromStore);
    if (!dest) return { s: "haul: nowhere to deliver", done: true };
    if (!me.isNearTo(dest)) {
        // With energy aboard a blocked destination is just skipped next tick.
        const st = walk(me, dest, 1, `haul: to ${dest.structureType} ${xyOf(dest)}`);
        return { s: st.s };
    }
    if (!me.intents.canTransfer()) return { s: "haul: busy" };
    const amount = Math.min(energy, (dest.store as StoreDefinition).getFreeCapacity(RESOURCE_ENERGY) || 0);
    if (me.transfer(dest, RESOURCE_ENERGY, amount) === OK) count(mem, "hauled", amount);
    return { s: `haul: into ${dest.structureType} ${xyOf(dest)}`, done: amount >= energy, acted: true };
}

function runIdle(me: MyPowerCreep, task: Task, room: Room): Step {
    const anchor = room.storage || room.controller;
    if (anchor) me.walkTo(anchor.pos, 3);
    return { s: "idle", done: Game.time - task.at >= kIdleTicks };
}

function runTask(me: MyPowerCreep, mem: StartupQuestMemory, task: Task, room: Room): Step {
    switch (task.k) {
        case "enable": return runEnable(me, mem, room);
        case "regen": return runRegen(me, mem, task);
        case "spawn": return runSpawn(me, mem, task);
        case "extn": return runExtn(me, mem, task, room);
        case "haul": return runHaul(me, mem, task, room);
        case "idle": return runIdle(me, task, room);
        // A kind from an older build, read back from memory.
        default: return { s: `unknown task ${task.k}`, done: true };
    }
}

// --- home and renew -----------------------------------------------------------------

export function powerSpawnIn(roomName: string): StructurePowerSpawn | undefined {
    const room = Game.rooms[roomName];
    return room && _.find(room.findStructs(STRUCTURE_POWER_SPAWN) as StructurePowerSpawn[], s => s.my);
}

// Where she renews: opts.home with a power spawn of ours, else her own home
// with one; null when neither has one (she works on: a renew trip to a room
// without a power spawn would only park her there until she runs out).
function renewRoom(me: MyPowerCreep, opts: StartupQuestOpts): string | null {
    if (powerSpawnIn(opts.home)) return opts.home;
    const own = me.homeName;
    return own && powerSpawnIn(own) ? own : null;
}

// Ticks to live under which she leaves for the renew room. Only a failed
// route (Rewalker's kNoRouteDist) is capped at kMaxRouteRooms; a real long
// route is budgeted in full.
export function renewBelow(here: string, renewAt: string): number {
    if (here === renewAt) return kRenewedTTL;
    const dist = defaultRewalker().getRouteDist(here, renewAt);
    const rooms = dist >= kNoRouteDist ? kMaxRouteRooms : dist;
    return rooms * kTicksPerRoom + kRenewMargin;
}

// Wait out a gate where she stands, off the border tile (a creep left on an
// exit tile is carried across the border next tick).
function gateWait(me: MyPowerCreep, pos: RoomPosition, s: string): string {
    if (pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49) me.walkTo(new RoomPosition(25, 25, pos.roomName), 22);
    return s;
}

// The home store she would take ops from, if any holds enough.
function opsStore(home: Room | undefined): StructureStorage | StructureTerminal | undefined {
    return home && _.find([home.storage, home.terminal], s => !!s?.my && (s.store[RESOURCE_OPS] || 0) >= kHomeOpsFloor) as StructureStorage | StructureTerminal | undefined;
}

// May this renew be taken at a power bank? Not with so few ops aboard that
// the home stores are wanted (kBankOpsFloor).
function bankOk(me: MyPowerCreep, opts: StartupQuestOpts): boolean {
    if (opsOf(me) >= kBankOpsFloor) return true;
    if (!me.hasPower(PWR_OPERATE_SPAWN) && !me.hasPower(PWR_OPERATE_EXTENSION)) return true;
    return !opsStore(Game.rooms[opts.home]);
}

// In the home room before setting out: energy into the storage, ops topped
// up. A status while busy with that, else null.
function atHome(me: MyPowerCreep, home: Room): string | null {
    const energy = me.store?.energy || 0;
    const storage = home.storage?.my ? home.storage : undefined;
    if (energy && storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (!me.isNearTo(storage)) {
            me.walkTo(storage.pos, 1);
            return "home: to storage";
        }
        if (me.intents.canTransfer()) me.transfer(storage, RESOURCE_ENERGY, Math.min(energy, storage.store.getFreeCapacity(RESOURCE_ENERGY)));
        return "home: unloading energy";
    }
    const ops = opsOf(me);
    if (ops >= kHomeOpsBelow || me.free <= 0) return null;
    if (!me.hasPower(PWR_OPERATE_SPAWN) && !me.hasPower(PWR_OPERATE_EXTENSION)) return null;
    const from = opsStore(home);
    if (!from) return null;
    if (!me.isNearTo(from)) {
        me.walkTo(from.pos, 1);
        return `home: to ${from.structureType} for ops`;
    }
    if (!me.intents.canWithdraw()) return "home: busy";
    const amount = Math.min(kHomeOpsLoad - ops, me.free);
    me.withdraw(from, RESOURCE_OPS, amount);
    return `home: taking ${amount} ops`;
}

// GENERATE_OPS when nothing else used the power intent (see the header).
function idleOps(me: MyPowerCreep, mem: StartupQuestMemory) {
    if (me.intents.has("power") || !me.powerReady(PWR_GENERATE_OPS)) return;
    if (!powersAllowed(me.room)) return;
    const gain = (POWER_INFO[PWR_GENERATE_OPS] as { effect: number[] }).effect[me.powerLevel(PWR_GENERATE_OPS) - 1] || 0;
    if (opsOf(me) >= kOpsKeep || me.free < gain) return;
    if (me.generateOps() === OK) count(mem, "ops", gain);
}

// --- one tick --------------------------------------------------------------------------

export function questStartup(me: MyPowerCreep, roomName: string, opts: StartupQuestOpts): string {
    const pos = me.pos;
    if (!pos) return "not spawned";
    const mem = startupMemory(me);
    if (mem.room !== roomName) {
        delete mem.task;
        mem.room = roomName;
    }
    const ret = step(me, mem, pos, roomName, opts);
    idleOps(me, mem);
    return ret;
}

function step(me: MyPowerCreep, mem: StartupQuestMemory, pos: RoomPosition, roomName: string, opts: StartupQuestOpts): string {
    const here = pos.roomName;
    const ttl = me.ticksToLive;
    const renewAt = renewRoom(me, opts);
    if (mem.renew && (ttl >= kRenewedTTL || !renewAt)) delete mem.renew;
    // Due under the walk home, or earlier for a power bank nearer than
    // home (MyPowerCreep.renewDue, renewbank.ts).
    const due = !!renewAt && me.renewDue(renewAt, renewBelow(here, renewAt), bankOk(me, opts));
    if (due && !mem.renew) {
        mem.renew = true;
        delete mem.task;
    }
    // A trip set out on for a bank that is gone is over, unless the walk
    // home is due by now.
    const banked = !!me.memory.rbank;
    if (mem.renew && mem.rb && !banked && !due) delete mem.renew;
    if (banked && mem.renew) mem.rb = true;
    else delete mem.rb;
    if (mem.renew && renewAt) {
        // The renew trip waits at a gate too, but only while the walk home
        // still fits with kGateSlack to spare.
        const dest = me.renewRoom(renewAt);
        const gate = here !== dest && ttl > renewBelow(here, renewAt) - kRenewMargin + kGateSlack ? opts.gate?.(pos, dest) : null;
        if (gate) return gateWait(me, pos, `renew: gated at ${gate}`);
        return me.runRenew(renewAt);
    }

    const room = Game.rooms[roomName];
    if (here !== roomName || !room) {
        // Tasks live in the room: one that stepped out (a walk cut through
        // a neighbour) is picked afresh on the way back in, and nothing is
        // picked from outside, so the hold below always has its say.
        delete mem.task;
        if (here === opts.home || here === renewAt) {
            const home = Game.rooms[here];
            const busy = home && atHome(me, home);
            if (busy) return busy;
            if (opts.hold) return `held: ${opts.hold}`;
        }
        const gate = opts.gate?.(pos, roomName);
        if (gate) return gateWait(me, pos, `gated at ${gate}`);
        me.walkRoom(roomName);
        return `to ${roomName}`;
    }
    return follow(me, mem, room);
}

// The stored task, else a fresh pick; a finished task makes room for one
// more pick and step this tick.
function follow(me: MyPowerCreep, mem: StartupQuestMemory, room: Room): string {
    let ret = "";
    for (let i = 0; i < 2; i++) {
        let task = mem.task;
        if (task && Game.time - task.at > kTaskMax) {
            me.log("startup quest: dropping stale task", JSON.stringify(task));
            task = undefined;
        }
        // Regen falls due under a lower task: it goes first.
        if (task && kRank[task.k] > kRank.regen) {
            const regen = pickRegen(me, room);
            if (regen) task = regen;
        }
        if (!task) task = pick(me, room);
        mem.task = task;
        const st = runTask(me, mem, task, room);
        ret = `${task.k}: ${st.s}`;
        if (!st.done) return ret;
        delete mem.task;
        // An idle spell ends without a second look this tick, and so does
        // a task that ended on an intent (Step.acted).
        if (task.k === "idle" || st.acted) return ret;
    }
    return ret;
}
