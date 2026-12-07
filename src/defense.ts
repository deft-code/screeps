import type { Mission } from "mission";
import { Service } from "process";
import { unget } from "mycreep";
import { kGuardDef, kWolfDef, maxLevel, spawnPool } from "spawnold";
import { kBlindHold } from "job.creep";
import * as routes from "routes";
import * as debug from "debug";
// The roles laid here by name.
import "job.guard";
import "job.wolf";

// Remote defence for the Farm family (Farm, GrowFarm, Remote, ClaimedRemote;
// Dec 2026). One entry point, defend(mission), called every tick from the
// mission's run(), with vision of its room or without. It replaced Farm's
// mini at 10 hostile ticks, guard at 30 and wolf at 300, each at whatever
// size the pool afforded and laid on a shrinking pace, and the `outhealed`
// rule that sent nothing against an NPC group healing 30 a tick or more:
// in the events of 2 Dec 2026 the minis died without a kill and the small
// guards and wolves came one at a time.
//
// An event starts at the first sighting of an armed creep that is no keeper
// in the mission room and ends once the room has had none for kClearTicks
// (kBlindHold while the room is out of sight). Within it:
//   threat  what was seen last (armed creeps plus the healers with them):
//           dps (30 per active ATTACK, 10 per RANGED_ATTACK), heal (12 per
//           HEAL), boosts counted, total hits, count, NPC or not; kept for
//           kBlindHold ticks while the room is out of sight;
//   need    damage a tick to send: max(heal x 1.5 + hits / 150, dps x 0.75),
//           times 1.5 per level over 1;
//   batch   what is sent at a level, from kResponseTicks hostile ticks on
//           (strat.ts thostiles) while the threat is still there: the
//           defenders already about the room count first, then guards and
//           wolves of other missions whose own room has been clear for
//           kClearTicks are taken over (recruit), then the rest is laid as
//           eggs: up to kMaxGuards guards, then wolves, kMaxDefenders new
//           members at most, each as large as the need asks and the spawn
//           room's capacity allows (memory.size; the eggs wait for a pool
//           that holds the body, JobRole.sizedSpawn);
//   failure every member of the batch dead while the threat is still
//           there, or kStallTicks in the room without the threat's hits
//           going down: the next level, never one that failed this event,
//           and a new batch less the power still alive;
//   outmatched  past kMaxLevel, or the power there, the recruits and
//           the best eggs (guards then wolves, or wolves only, at the
//           largest level the spawn pool builds) cannot reach the need:
//           nothing is laid until
//           kOutmatchedHold ticks after the first sighting (NPC groups die
//           of age 1,500 ticks after they come), the civilians keep
//           waiting outside (JobCreep.holdOutside).
// At the end of an event the batch's unhatched eggs are purged, the level
// goes back to 1, and the survivors become recruitable by other missions.
//
// Two missions on one room: the first to call defend() in a tick leads and
// lays; the other only watches (its status shows `def:by <leader>`). The
// power counted for a room is every guard, wolf, coyote and pup whose
// mission works that room, whoever laid it.
//
// State: Memory.missions[name].def (DefenseMem), so a global reset loses
// nothing. Batch members are kept by creep id once hatched (names are
// reused the moment a creep dies), by egg name before.

// Hostile ticks (strat.ts ratchet) before a batch is laid: the old mini's
// threshold. A pass through the room is left alone.
const kResponseTicks = 10;
// Ticks without an armed creep in sight that end an event; also how long a
// room must have been clear before its defenders may be recruited.
const kClearTicks = 50;
// A batch that has been in the room this long without the threat's total
// hits going down has failed.
const kStallTicks = 300;
const kMaxLevel = 4;
// Need grows by this factor per level.
const kEscalate = 1.5;
const kMaxGuards = 2;
const kMaxDefenders = 4;
// A wolf smaller than this is not worth its spawn time.
const kMinWolf = 4;
// A remainder under this share of the need gets no creep of its own once
// something else answers it: need 60 against a pool whose largest guard is
// level 5 laid a level 5 and a level 1, and the level 1 met the Invader
// alone and died (E7N6, 3 Dec 2026). The need carries its own margins.
const kSlack = 0.2;
// Gathering: how close the ready members stand before they go in, and how
// long they wait for that once all have hatched.
const kGatherRange = 8;
const kGatherWait = 60;
// Ticks from a batch's forming during which it waits for every member
// before the ready ones may go in alone.
const kGatherAll = 200;
// Ticks from the first sighting during which an outmatched room gets nothing.
const kOutmatchedHold = 1500;
// ...and at least this long from the moment it is found outmatched (an
// event that has already lasted past the hold).
const kOutmatchedMin = 300;
// Recruiting: within this many rooms by route, with ticks to live over
// kRecruitTtlBase + kRecruitTtlPerRoom per room of the walk.
const kRecruitRange = 3;
const kRecruitTtlBase = 150;
const kRecruitTtlPerRoom = 50;
// The roles counted as a room's defence, and those that may be recruited.
const kPowerRoles = ["guard", "wolf", "coyote", "pup"];
const kRecruitRoles = ["guard", "wolf"];

declare global {
    interface RoomMemory {
        // Last tick an armed creep that is no keeper was in sight here
        // (strat.ts legacyInit; never cleared).
        armedAt?: number
    }
}

export interface Threat {
    dps: number
    heal: number
    hits: number
    count: number
    npc: boolean
    // Tick it was measured.
    seen: number
}

interface BatchMem {
    level: number
    // Tick it was formed.
    at: number
    // Its eggs not yet hatched, by name.
    eggs: string[]
    // Its creeps, by id: hatched eggs, recruits, defenders already there.
    ids: string[]
    // A member has been alive.
    seen?: boolean
    // First tick a member stood in the mission room, and the threat's hits then.
    arrived?: number
    hits?: number
    // First tick every member had hatched (gathering).
    full?: number
}

export interface DefenseMem {
    level: number
    // Levels whose batch failed in this event.
    failed: number[]
    // First and last sighting of an armed creep in this event; first is
    // undefined between events.
    first?: number
    last?: number
    threat?: Threat
    // The hostile-tick gate was passed in this event.
    respond?: boolean
    batch?: BatchMem
    // Outmatched: nothing is laid before this tick.
    hold?: number
    // Last tick the batch was gathering: its fighters wait outside the
    // room (JobCreep.gatherHold) until they can go in together.
    gather?: number
}

// What a creep's active parts of `type` deliver a tick, boosts counted.
function partPower(c: Creep, type: BodyPartConstant, power: number, effect: string): number {
    let out = 0;
    for (const p of c.body) {
        if (p.type !== type || !p.hits) continue;
        const b = p.boost && (BOOSTS as any)[type]?.[p.boost];
        out += power * (b?.[effect] || 1);
    }
    return out;
}

export function creepDps(c: Creep): number {
    return partPower(c, ATTACK, ATTACK_POWER, "attack") + partPower(c, RANGED_ATTACK, RANGED_ATTACK_POWER, "rangedAttack");
}

export function creepHeal(c: Creep): number {
    return partPower(c, HEAL, HEAL_POWER, "heal");
}

// Enemy creeps in `room` that are no keepers, from the room itself: the
// room.enemies/hostiles lists are empty on a tick shed skips strat.init
// (low bucket), and an event must not end for that.
function roomEnemies(room: Room): Creep[] {
    return room.find(FIND_HOSTILE_CREEPS).filter(c => !c.keeper);
}

// The armed creeps in `room` that are no keepers, plus the healers among
// the other enemies; null when none is armed.
export function measureThreat(room: Room): Threat | null {
    const enemies = roomEnemies(room);
    const armed = enemies.filter(e => e.hostile);
    if (!armed.length) return null;
    const healers = enemies.filter(e => !e.hostile && creepHeal(e) > 0);
    const all = [...armed, ...healers];
    return {
        dps: _.sum(all, creepDps),
        heal: _.sum(all, creepHeal),
        hits: _.sum(all, e => e.hits),
        count: all.length,
        npc: _.all(all, e => e.owner.username === "Invader"),
        seen: Game.time,
    };
}

export function needAt(threat: Threat, level: number): number {
    const base = Math.max(threat.heal * 1.5 + threat.hits / 150, threat.dps * 0.75);
    return base * Math.pow(kEscalate, level - 1);
}

// A guard, wolf, coyote or pup of ours, with the room its mission works.
interface Defender {
    name: string
    id: string
    role: string
    mission: string
    room: string
    dps: number
    c: Creep
}

let defTick = -1;
let defList: Defender[] = [];
// Every defender of ours, once a tick for all the missions.
function defenders(): Defender[] {
    if (defTick === Game.time) return defList;
    defTick = Game.time;
    defList = [];
    for (const name in Game.creeps) {
        const m = /^([a-z]+)\d+$/.exec(name);
        if (!m || !_.contains(kPowerRoles, m[1])) continue;
        const c = Game.creeps[name];
        const mission = Service.getType<Mission>(c.memory.mission);
        if (!mission || mission.dead || !mission.roomName) continue;
        defList.push({ name, id: c.id, role: m[1], mission: mission.name, room: mission.roomName, dps: creepDps(c), c });
    }
    return defList;
}

// Room -> the mission that last led its defence, and when.
const leaders = new Map<string, { name: string, tick: number }>();

function defMem(mission: Mission, create: boolean): DefenseMem | null {
    const mmem = mission.memory;
    if (!mmem) return null;
    if (!mmem.def && create) mmem.def = { level: 1, failed: [] };
    return mmem.def || null;
}

// The threat is there now: seen this tick, or, out of sight, within kBlindHold.
function threatLive(mem: DefenseMem, visible: boolean): boolean {
    if (!mem.threat || mem.last === undefined) return false;
    return visible ? mem.last === Game.time : Game.time - mem.last <= kBlindHold;
}

// The one entry point: see the header.
export function defend(mission: Mission): void {
    const now = Game.time;
    const room = mission.room;
    const threat = room ? measureThreat(room) : null;
    let mem = defMem(mission, !!threat);
    if (!mem) return;
    if (threat) {
        mem.threat = threat;
        mem.last = now;
        if (mem.first === undefined) mem.first = now;
    }
    // A hold that ran out: the next sighting starts over at level 1.
    if (mem.hold !== undefined && now >= mem.hold) {
        delete mem.hold;
        mem.level = 1;
        mem.failed = [];
    }
    if (mem.first === undefined) {
        if (mem.hold === undefined) delete mission.memory.def;
        return;
    }
    const quiet = now - (mem.last ?? now);
    if (quiet >= kClearTicks && (room || quiet > kBlindHold)) {
        endEvent(mission, mem);
        return;
    }

    // Two missions on one room: the first this tick leads.
    const lead = leaders.get(mission.roomName);
    if (lead && lead.name !== mission.name && lead.tick >= now - 1) return;
    leaders.set(mission.roomName, { name: mission.name, tick: now });

    if (!threatLive(mem, !!room)) return;
    if (!mem.respond) {
        if ((Memory.rooms[mission.roomName]?.thostiles || 0) < kResponseTicks) return;
        mem.respond = true;
    }
    if (mem.hold !== undefined) return;

    // A batch whose eggs all went unhatched (purged by hand) is no batch.
    if (mem.batch && batchVoid(mission, mem.batch)) delete mem.batch;
    if (mem.batch && batchFailed(mission, mem, mem.batch, !!room)) {
        debug.log(mission.name, "defence batch L" + mem.batch.level, "failed against", describeThreat(mem.threat!));
        mem.failed.push(mem.batch.level);
        mem.level = Math.max(mem.level, mem.batch.level + 1);
        delete mem.batch;
    }
    while (_.contains(mem.failed, mem.level)) mem.level++;
    if (mem.level > kMaxLevel) {
        outmatch(mission, mem, `level ${kMaxLevel} failed`);
        return;
    }
    if (!mem.batch) formBatch(mission, mem);
    if (mem.batch && gathering(mission, mem, mem.batch)) mem.gather = now;
}

// The batch's fighters wait outside the room: while a member is still an
// egg or spawning and those ready do not answer the need by themselves,
// then until the ready ones stand together (within kGatherRange in one
// room, or kGatherWait ticks at most). Two level 5 guards against an
// Invader pair with 60 heal went in 100 ticks apart, 50 damage each, and
// the first died for 176 hits of damage (E5N7, tick 80838, 3 Dec 2026).
function gathering(mission: Mission, mem: DefenseMem, batch: BatchMem): boolean {
    if (!mem.threat) return false;
    const alive = batchMembers(mission, batch);
    const ready = alive.filter(c => !c.spawning);
    const need = needAt(mem.threat, batch.level) * (1 - kSlack);
    // While a member is still an egg or in the spawn, and the batch is
    // young, nobody goes in, whatever the ready ones add up to: the batch
    // was sized as a whole. Two Invaders in E8N9 (110 dps) met a 400-hit
    // wolf and one guard whose 90 dps answered the need on paper while the
    // third member was hatching; the wolf died in 20 ticks and the batch
    // failed (tick 118299, 5 Dec 2026).
    const pending = batch.eggs.length > 0 || alive.length > ready.length;
    if (pending && Game.time - batch.at <= kGatherAll) {
        delete batch.full;
        return true;
    }
    if (_.sum(ready, creepDps) >= need) return false;
    if (pending) {
        delete batch.full;
        return true;
    }
    if (ready.length < 2) return false;
    if (batch.full === undefined) batch.full = Game.time;
    if (Game.time - batch.full > kGatherWait) return false;
    if (_.all(ready, c => c.pos.roomName === mission.roomName)) return false;
    const lead = ready[0];
    return !_.all(ready, c => c.pos.roomName === lead.pos.roomName && c.pos.getRangeTo(lead) <= kGatherRange);
}

function describeThreat(t: Threat): string {
    return `${t.count} creeps dps:${Math.round(t.dps)} heal:${Math.round(t.heal)} hits:${t.hits}${t.npc ? " npc" : ""}`;
}

// Eggs that hatched become ids; eggs no longer in the mission (purged) go.
// The living members, as creeps.
function batchMembers(mission: Mission, batch: BatchMem): Creep[] {
    const eggs = mission.memory.eggs;
    const left: string[] = [];
    for (const name of batch.eggs) {
        const c = Game.creeps[name];
        if (c && c.memory.mission === mission.name) {
            batch.ids.push(c.id);
        } else if (_.contains(eggs, name)) {
            left.push(name);
        }
    }
    batch.eggs = left;
    // A member still works this room, whichever mission it belongs to (a
    // second mission on the room keeps its own).
    const here = new Set(defenders().filter(d => d.room === mission.roomName).map(d => d.id));
    const alive: Creep[] = [];
    for (const id of batch.ids) {
        if (!here.has(id)) continue;
        const c = Game.getObjectById(id as Id<Creep>);
        if (c) alive.push(c);
    }
    if (alive.length) batch.seen = true;
    return alive;
}

// Nothing ever hatched and no egg is left.
function batchVoid(mission: Mission, batch: BatchMem): boolean {
    batchMembers(mission, batch);
    return !batch.seen && !batch.eggs.length;
}

// Every member dead while the threat is still there, or kStallTicks in the
// room without the threat's hits going down (needs sight of the room).
function batchFailed(mission: Mission, mem: DefenseMem, batch: BatchMem, visible: boolean): boolean {
    const alive = batchMembers(mission, batch);
    if (batch.seen && !alive.length && !batch.eggs.length) return true;
    // A member died and what is left no longer answers the need: the next
    // level now, with the survivors in it, not after they have died too.
    if (batch.arrived && !batch.eggs.length && _.any(batch.ids, id => !Game.getObjectById(id as Id<Creep>)) &&
        _.sum(alive, creepDps) < needAt(mem.threat!, batch.level) * (1 - kSlack)) return true;
    if (!batch.arrived && _.any(alive, c => c.pos.roomName === mission.roomName && !c.spawning)) {
        batch.arrived = Game.time;
        batch.hits = mem.threat!.hits;
    }
    return !!batch.arrived && visible && Game.time - batch.arrived >= kStallTicks && mem.threat!.hits >= (batch.hits || 0);
}

// The largest energy capacity among the spawns the job's eggs hatch from
// (the pool JobRole.sizedSpawn takes them from): the mission's spawn room
// when it pins one, else the "remote" (guards) or "close" (wolves) pool.
function poolCapacity(mission: Mission, strat: string): number {
    const pool = spawnPool(_.values<StructureSpawn>(Game.spawns), mission.roomName,
        { spawn: mission.getRoomName("spawn") || strat });
    return _.max(pool.map(s => s.room.energyCapacityAvailable).concat(0));
}

interface Plan {
    eggs: [string, number][]
    dps: number
    // What is still short is within the slack (or nothing is).
    ok: boolean
}

// What `slots` new eggs deal against `short`: guards first (up to
// kMaxGuards) when `guards`, then wolves, each sized to what is still short
// and capped at the pool's largest level. `slack`: a remainder this small
// is left alone once `some` power (here, recruited or planned) answers.
function planEggs(short: number, slots: number, gMax: number, wMax: number, guards: boolean,
    slack: number, some: boolean): Plan {
    const plan: Plan = { eggs: [], dps: 0, ok: false };
    const more = () => short - plan.dps > (some || plan.dps > 0 ? slack : 0);
    for (let i = 0; guards && i < kMaxGuards && slots > 0 && more() && gMax >= 1; i++) {
        const lvl = Math.min(Math.ceil((short - plan.dps) / RANGED_ATTACK_POWER), gMax);
        plan.eggs.push(["guard", lvl]);
        plan.dps += lvl * RANGED_ATTACK_POWER;
        slots--;
    }
    while (slots > 0 && more() && wMax >= kMinWolf) {
        const lvl = Math.min(Math.max(kMinWolf, Math.ceil((short - plan.dps) / ATTACK_POWER)), wMax);
        plan.eggs.push(["wolf", lvl]);
        plan.dps += lvl * ATTACK_POWER;
        slots--;
    }
    plan.ok = !more();
    return plan;
}

// A batch at mem.level: see the header.
function formBatch(mission: Mission, mem: DefenseMem) {
    const need = needAt(mem.threat!, mem.level);
    const here = defenders().filter(d => d.room === mission.roomName);
    // This mission's sized guard and wolf eggs (a failed batch's that had
    // not hatched) join the new batch.
    const eggs = sizedEggs(mission);
    const have = _.sum(here, d => d.dps) + _.sum(eggs, e => e.dps);
    let short = need - have;
    const cands = short > 0 ? recruitable(mission) : [];
    const recruits: Defender[] = [];
    for (const d of cands) {
        if (short <= 0 || recruits.length >= kMaxDefenders) break;
        recruits.push(d);
        short -= d.dps;
    }
    const gMax = maxLevel(kGuardDef, poolCapacity(mission, "remote"));
    const wMax = maxLevel(kWolfDef, poolCapacity(mission, "close"));
    const slots = kMaxDefenders - recruits.length;
    // Guards first; when they leave the need short and wolves alone would
    // not, wolves only (a wolf deals three times a guard's damage a level).
    const slack = need * kSlack;
    const some = need - short > 0;
    let plan = planEggs(short, slots, gMax, wMax, true, slack, some);
    if (!plan.ok) {
        const wolves = planEggs(short, slots, gMax, wMax, false, slack, some);
        if (wolves.dps > plan.dps) plan = wolves;
    }
    if (!plan.ok) {
        outmatch(mission, mem, `need ${Math.round(need)}: ${Math.round(have)} here, ` +
            `${Math.round(need - have - short)} recruitable, ${plan.dps} from ${slots} eggs`);
        return;
    }
    const batch: BatchMem = { level: mem.level, at: Game.time, eggs: eggs.map(e => e.name), ids: here.map(d => d.id) };
    for (const d of recruits) {
        const from = Service.getType<Mission>(d.mission);
        if (!from || !from.donateCreep(d.name, mission)) continue;
        debug.log(mission.name, "recruits", d.name, "dps", d.dps, "from", d.mission);
        d.mission = mission.name;
        d.room = mission.roomName;
        batch.ids.push(d.id);
    }
    const laid = plan.eggs.map(([role, lvl]) => layDefender(mission, batch, role, lvl));
    if (batch.ids.length) batch.seen = true;
    if (_.any(here, d => d.c.pos.roomName === mission.roomName && !d.c.spawning)) {
        batch.arrived = Game.time;
        batch.hits = mem.threat!.hits;
    }
    mem.batch = batch;
    debug.log(mission.name, `defence L${mem.level} need ${Math.round(need)} have ${Math.round(have)}`,
        "against", describeThreat(mem.threat!),
        recruits.length ? `recruits ${recruits.map(r => r.name).join(",")}` : "",
        laid.length ? `eggs ${laid.join(",")}` : "");
}

// This mission's guard and wolf eggs with a size, and their damage a tick.
function sizedEggs(mission: Mission): { name: string, dps: number }[] {
    const out: { name: string, dps: number }[] = [];
    for (const name of mission.memory.eggs) {
        const size = Memory.creeps[name]?.size;
        const role = /^([a-z]+)\d+$/.exec(name)?.[1];
        if (!size) continue;
        if (role === "guard") out.push({ name, dps: size * RANGED_ATTACK_POWER });
        if (role === "wolf") out.push({ name, dps: size * ATTACK_POWER });
    }
    return out;
}

function layDefender(mission: Mission, batch: BatchMem, role: string, level: number): string {
    const egg = mission.layEgg(role);
    Memory.creeps[egg.name].size = level;
    batch.eggs.push(egg.name);
    return `${egg.name}:${level}`;
}

// Guards and wolves of other missions that may join this fight, most
// damage first: idle in their own room (in sight, no enemy creep and no
// invader core there, none armed for kClearTicks, no defence event of their
// mission's), within kRecruitRange rooms by route of this one, with the
// ticks to live for the walk and over half their hits. formBatch hands the
// ones it takes over (Mission.donateCreep); they stay with this mission.
function recruitable(mission: Mission): Defender[] {
    const now = Game.time;
    const target = mission.roomName;
    const cands = defenders().filter(d => {
        if (!_.contains(kRecruitRoles, d.role) || d.mission === mission.name || d.room === target) return false;
        // RaidPolice guards move between their own rooms; never taken.
        if (d.mission.startsWith("RaidPolice ")) return false;
        const c = d.c;
        if (c.spawning || d.dps <= 0 || c.hits <= c.hitsMax / 2) return false;
        const armedAt = Memory.rooms[d.room]?.armedAt;
        if (armedAt !== undefined && now - armedAt < kClearTicks) return false;
        const own = Game.rooms[d.room];
        if (!own || roomEnemies(own).length || own.find(FIND_HOSTILE_STRUCTURES,
            { filter: s => s.structureType === STRUCTURE_INVADER_CORE }).length) return false;
        if (Memory.missions[d.mission]?.def?.first !== undefined) return false;
        const here = c.pos.roomName;
        if (Game.map.getRoomLinearDistance(here, target) > kRecruitRange) return false;
        const dist = routes.dist(here, target);
        if (dist > kRecruitRange) return false;
        return (c.ticksToLive || 0) > kRecruitTtlBase + kRecruitTtlPerRoom * dist;
    });
    return _.sortBy(cands, d => -d.dps);
}

// Nothing more is laid until the hold; the unhatched eggs go.
function outmatch(mission: Mission, mem: DefenseMem, why: string) {
    const now = Game.time;
    mem.hold = Math.max((mem.first ?? now) + kOutmatchedHold, now + kOutmatchedMin);
    purgeSizedEggs(mission);
    delete mem.batch;
    debug.log(mission.name, "defence outmatched until", mem.hold, ":", why, "against", mem.threat ? describeThreat(mem.threat) : "?");
}

// This mission's unhatched sized guard and wolf eggs (the batch's, and a
// failed batch's that were not taken into a new one) go.
function purgeSizedEggs(mission: Mission) {
    const mmem = mission.memory;
    for (const { name } of sizedEggs(mission)) {
        if (Game.creeps[name]) continue;
        _.pull(mmem.eggs, name);
        delete Memory.creeps[name];
        unget(name);
        debug.log(mission.name, "defence egg purged", name);
    }
}

function endEvent(mission: Mission, mem: DefenseMem) {
    purgeSizedEggs(mission);
    debug.log(mission.name, "defence event over at level", mem.level);
    if (mem.hold === undefined) {
        delete mission.memory.def;
        return;
    }
    mission.memory.def = { level: 1, failed: [], hold: mem.hold };
}

// A RaidPolice took the room over (Farm.defend): an event under way ends
// here, its unhatched eggs purged. The creeps already out stay with the
// mission and keep fighting what is in its room.
export function standDown(mission: Mission) {
    const mem = mission.memory?.def;
    if (!mem) return;
    purgeSizedEggs(mission);
    delete mission.memory.def;
    debug.log(mission.name, "defence stands down: RaidPolice covers", mission.roomName);
}

// For the Farm family's status(): " def:L2 need:110 have:80 [guard0 wolf1]",
// " def:outmatched until <tick>", " def:by <leader>", or "" between events.
export function defenseStatus(mission: Mission): string {
    const mem = mission.memory?.def;
    if (!mem) return "";
    const now = Game.time;
    if (mem.hold !== undefined && now < mem.hold) return ` def:outmatched until ${mem.hold}`;
    if (mem.first === undefined || !mem.threat) return "";
    const lead = leaders.get(mission.roomName);
    if (lead && lead.name !== mission.name && lead.tick >= now - 1) return ` def:by ${lead.name}`;
    const need = Math.round(needAt(mem.threat, mem.level));
    const have = Math.round(_.sum(defenders().filter(d => d.room === mission.roomName), d => d.dps) +
        _.sum(sizedEggs(mission), e => e.dps));
    const batch = mem.batch;
    const names = batch ? [
        ...batch.ids.map(id => Game.getObjectById(id as Id<Creep>)?.name).filter(n => n),
        ...batch.eggs,
    ] : [];
    const state = mem.respond ? "" : " waiting";
    return ` def:L${mem.level} need:${need} have:${have} [${names.join(" ")}]${state}`;
}
