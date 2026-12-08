import { register, taskbroken, Task2Ret } from "mycreep";
import { Guard, kRetreatHurts } from "job.guard";
import { spawnPool } from "spawnold";

// A guard with no HEAL part: the backup RaidPolice lays when its first
// guard does not answer the need (Dec 2026). Without the 300 energy of a
// HEAL and its MOVE every 200 buys 10 damage a tick, so a room of 800
// capacity, whose guard is level 1 (10 a tick; level 2 costs 820), builds
// a raven of 40. It fights by the guard's logic (hunt, duel, kite, gather)
// and leaves the healing to the guard it came to help: that one heals it
// when they stand side by side in the fight and walks over to it after
// (Guard.healCreep).
//
// Body of level n: n RANGED_ATTACK and n MOVE (200 a level), then TOUGH
// with a MOVE each (60) from what the spawn room's capacity has left, one
// a level at most; TOUGH first, then every MOVE, then the weapons, as the
// guard's.
//   800:  level 4,  4M 4RA              (800)
//   1300: level 6,  T 7M 6RA            (1260)
//   2300: level 11, T 12M 11RA          (2260)
//   level 25 is the part cap (25M 25RA, 5000)
// memory.size is the level the mission asks; without one, the largest the
// room builds.

// retreat(): a melee enemy this near is fled, to this range (Guard.kite's).
const kKiteReach = 3;
const kKiteRange = 5;

const kLevelCost = BODYPART_COST[RANGED_ATTACK] + BODYPART_COST[MOVE];
const kToughCost = BODYPART_COST[TOUGH] + BODYPART_COST[MOVE];

// The largest raven level `energy` pays for (0 when none).
export function ravenMax(energy: number): number {
    return Math.min(Math.floor(energy / kLevelCost), Math.floor(MAX_CREEP_SIZE / 2));
}

// The body of a raven of `level` from a room of `energy` capacity.
export function ravenBody(level: number, energy: number): BodyPartConstant[] {
    const spare = Math.floor((energy - level * kLevelCost) / kToughCost);
    const tough = Math.max(0, Math.min(level, spare, Math.floor(MAX_CREEP_SIZE / 2) - level));
    return [
        ..._.times(tough, () => TOUGH),
        ..._.times(level + tough, () => MOVE),
        ..._.times(level, () => RANGED_ATTACK),
    ] as BodyPartConstant[];
}

@register
export class Raven extends Guard {
    // As JobRole.sizedSpawn: an idle spawn of the pool whose room holds the
    // level, waiting while those are busy; with no room able, the largest
    // idle one at the level it builds.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const spawnRoom = this.mission.getRoomName("spawn");
        const pool = spawnPool(spawns, this.mission.roomName, { spawn: spawnRoom || "remote", body: this.role });
        const cap = (s: StructureSpawn) => s.room.energyCapacityAvailable;
        const size = this.memory.size;
        const able = size ? pool.filter(s => ravenMax(cap(s)) >= size) : [];
        if (size && able.length) {
            const idle = _.find(able, s => !s.spawning);
            return idle ? [idle, ravenBody(size, cap(idle))] : [null, []];
        }
        const idle = pool.filter(s => !s.spawning);
        if (!idle.length) return [null, []];
        const best = _.max(idle, cap);
        const fit = ravenMax(cap(best));
        return fit >= 1 ? [best, ravenBody(fit, cap(best))] : [null, []];
    }

    // It has nothing to heal with: a hurt friendly is the guard's work.
    pickHurt(): Creep | null {
        return null;
    }

    // The mission's nearest creep with a working HEAL part, in this room.
    healer(): Creep | null {
        const healers: Creep[] = [];
        for (const job of this.mission.creeps) {
            const c = job.c;
            if (!c || c.spawning || c.id === this.c.id || c.pos.roomName !== this.pos.roomName) continue;
            if (c.getActiveBodyparts(HEAL)) healers.push(c);
        }
        return this.pos.findClosestByRange(healers);
    }

    // Hurt past the guard's threshold: to the side of the mission's healer
    // when one is in the room (it goes on shooting from there, after()),
    // else home as a guard does, where the towers heal it. A melee enemy
    // within kKiteReach comes first: away from it, as a kiting guard.
    @taskbroken
    retreat(): Task2Ret {
        if (this.cc.hurts < kRetreatHurts) return "start";
        const healer = this.healer();
        if (!healer) return super.retreat();
        const melees = (this.c.room.melees || []).filter(m => !m.keeper);
        if (_.any(melees, m => this.pos.inRangeTo(m, kKiteReach))) {
            this.cc.idleFlee(melees, kKiteRange);
            return "wait";
        }
        if (!this.pos.isNearTo(healer)) this.moveTarget(healer, 1);
        return "wait";
    }
}
