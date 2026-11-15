import type { Mission } from "mission";
import { Micro } from "job.micro";
import { kMaxSize as kPupMaxSize } from "job.pup";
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
// (RANGED_ATTACK, MOVE; job.micro.ts) per lifetime. suppressPup adds pups
// when that is not enough damage.
export function suppressMicro(mission: Mission) {
    const room = mission.room;
    if (!room || room.hostiles.length || !roomEnemies(mission).length) return null;
    const t = room.memory.tenemies || 0;
    if (t < kMicroEnemyTicks) return null;
    return mission.paceNJobs(Micro, 1);
}

// The time the room's fighters get to wear every unarmed enemy down to 0.
const kKillTicks = 500;
// Ticks between pup eggs while the room is still short (mission.ts clamps a
// pace to 100 anyway).
const kPupPace = 100;
const kPupPairCost = BODYPART_COST[ATTACK] + BODYPART_COST[MOVE];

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

// Damage a tick of the mission's micros and pups, eggs and hatches included
// (a pup egg at the size it was laid with).
export function suppressPower(mission: Mission): number {
    const all = (role: string) => [...mission.roleCreeps(role), ...mission.roleHatches(role), ...mission.roleEggs(role)];
    const micro = all("micro").length * RANGED_ATTACK_POWER;
    const pup = _.sum(all("pup"), p => {
        const c = p.c;
        const parts = c && !c.spawning ? c.getActiveBodyparts(ATTACK) : p.memory.size || 1;
        return parts * ATTACK_POWER;
    });
    return micro + pup;
}

// Non-hostile harassment (dismantlers, declaimers, healers; 14 Nov 2026:
// Robalian's 25-WORK demolisher and two 19-CLAIM declaimers in W4N1, 12,600
// hits against one micro's 10 a tick): once the micro is out (or on its
// way) and the micros and pups together deal less than suppressNeed, one
// pup (job.pup.ts) per kPupPace ticks, sized to the whole shortfall or as
// much of it as the largest spawn room affords, until they deal enough.
// None with an armed hostile in the room: that is the guard and wolf ramp.
// Until that date: three pups per lifetime, each half the enemies' heal
// power, and none against enemies without HEAL.
export function suppressPup(mission: Mission) {
    const room = mission.room;
    if (!room || room.hostiles.length) return null;
    if ((room.memory.tenemies || 0) < kMicroEnemyTicks) return null;
    const need = suppressNeed(mission);
    const short = need - suppressPower(mission);
    if (short <= 0) return null;
    const cap = _.max(_.map(Game.spawns, s => s.room.energyCapacityAvailable)) || 0;
    const size = Math.min(Math.ceil(short / ATTACK_POWER), Math.floor(cap / kPupPairCost), kPupMaxSize);
    if (size < 1) return null;
    const egg = mission.paceCreeps("pup", kPupPace);
    if (egg) {
        Memory.creeps[egg.name].size = size;
        debug.log(mission.name, "pup", egg.name, "size", size, "short", Math.round(short), "of", Math.round(need), "a tick in", room.name);
    }
    return egg;
}
