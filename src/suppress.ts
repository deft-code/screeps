import type { Mission } from "mission";
import { Micro } from "job.micro";
import { kCoyoteMaxSize, kCoyotePairCost } from "job.coyote";
// Registers the pup role (laid by name below).
import "job.pup";
import * as debug from "debug";

// Answers to unarmed enemy creeps in a mission's room, shared by Farm and
// Remote (ms.farm.ts) and by Hub and Thorhub (ms.hub.ts). Both need vision
// of the room and lay nothing while an armed hostile is in it: those are
// for the guards, wolves and towers.

// Enemy creeps must have been seen in the room for this many ticks
// (strat.ts ratchet, memory.tenemies) before a micro is sent.
const kMicroEnemyTicks = 50;

// Enemy creeps in the mission room, Source Keepers excluded; [] without vision.
export function roomEnemies(mission: Mission): Creep[] {
    return (mission.room?.enemies || []).filter(e => !e.keeper);
}

// Enemy creeps seen for kMicroEnemyTicks and none of them armed: one micro
// (RANGED_ATTACK, MOVE; job.micro.ts) per lifetime. suppressPup adds a pup
// and coyotes when that is not enough damage.
export function suppressMicro(mission: Mission) {
    const room = mission.room;
    if (!room || room.hostiles.length || !roomEnemies(mission).length) return null;
    const t = room.memory.tenemies || 0;
    if (t < kMicroEnemyTicks) return null;
    // The guards of a defence batch finish what is left of it: a lone
    // healer with three guards on it got a micro, a pup and a coyote egg
    // 20 ticks before it died (E5N7, tick 81111, 3 Dec 2026).
    if (suppressPower(mission) >= suppressNeed(mission)) return null;
    return mission.paceNJobs(Micro, 1);
}

// The time the room's fighters get to wear every unarmed enemy down to 0.
const kKillTicks = 500;
// Ticks between pup and coyote eggs while the room is still short (mission.ts clamps a
// pace to 100 anyway).
const kPupPace = 100;

// What an enemy heals a tick at range 1: its active HEAL parts, boosts counted.
function healPower(e: Creep): number {
    return _.sum(e.body, p => {
        if (p.type !== HEAL || !p.hits) return 0;
        const b = p.boost && (BOOSTS[HEAL] as any)[p.boost];
        return HEAL_POWER * (b?.heal || 1);
    });
}

// Damage a tick needed to bring every enemy in the room to 0 hits within
// kKillTicks: their hits over kKillTicks, plus all their healing (each tick
// of it is that many more hits to remove).
export function suppressNeed(mission: Mission): number {
    const enemies = roomEnemies(mission);
    return _.sum(enemies, e => e.hits) / kKillTicks + _.sum(enemies, healPower);
}

// Damage a tick of the mission's micros, guards, pups, coyotes and wolves, eggs and
// hatches included (a coyote egg at the size it was laid with, a wolf egg at 0).
export function suppressPower(mission: Mission): number {
    const all = (role: string) => [...mission.roleCreeps(role), ...mission.roleHatches(role), ...mission.roleEggs(role)];
    const melee = _.sum([...all("pup"), ...all("coyote"), ...all("wolf")], p => {
        const c = p.c;
        if (c && !c.spawning) return c.getActiveBodyparts(ATTACK);
        return p.role === "pup" ? 1 : p.role === "coyote" ? p.memory.size || 1 : 0;
    });
    // Guards too (a sized egg at its level, defense.ts).
    const ranged = _.sum(all("guard"), p => {
        const c = p.c;
        if (c && !c.spawning) return c.getActiveBodyparts(RANGED_ATTACK);
        return p.memory.size || 1;
    });
    return (all("micro").length + ranged) * RANGED_ATTACK_POWER + melee * ATTACK_POWER;
}

// Non-hostile harassment (dismantlers, declaimers, healers; 14 Nov 2026:
// Robalian's 25-WORK demolisher and two 19-CLAIM declaimers in W4N1, 12,600
// hits against one micro's 10 a tick). Once the micro is due and the
// mission's fighters deal less than suppressNeed, three steps, one egg per
// kPupPace ticks, the shortfall measured afresh at each:
//   1. a pup (job.pup.ts: ATTACK, MOVE, quick to spawn);
//   2. a coyote (job.coyote.ts: a wolf of memory.size ATTACK + MOVE pairs)
//      with a third of the shortfall;
//   3. a second coyote with all of what is still short (the other two thirds).
// Three at most; one that dies is laid again. None with an armed hostile in
// the room: that is the guard and wolf ramp. Until that date: three pups
// per lifetime, each half the enemies' heal power, and none against enemies
// without HEAL.
export function suppressPup(mission: Mission) {
    const room = mission.room;
    if (!room || room.hostiles.length) return null;
    if ((room.memory.tenemies || 0) < kMicroEnemyTicks) return null;
    const need = suppressNeed(mission);
    const short = need - suppressPower(mission);
    if (short <= 0) return null;
    const have = (role: string) => [...mission.roleCreeps(role), ...mission.roleHatches(role), ...mission.roleEggs(role)];
    if (!have("pup").length) return mission.paceCreeps("pup", kPupPace);

    const sized = have("coyote").length;
    if (sized >= 2) return null;
    const cap = _.max(_.map(Game.spawns, s => s.room.energyCapacityAvailable)) || 0;
    const want = Math.ceil((sized ? short : short / 3) / ATTACK_POWER);
    const size = Math.min(want, Math.floor(cap / kCoyotePairCost), kCoyoteMaxSize);
    if (size < 1) return null;
    const egg = mission.paceCreeps("coyote", kPupPace);
    if (!egg) return null;
    Memory.creeps[egg.name].size = size;
    debug.log(mission.name, "coyote", egg.name, "size", size, "short", Math.round(short), "of", Math.round(need), "a tick in", room.name);
    return egg;
}
