import { register } from "mycreep";
import { Wolf } from "job.wolf";
import { closeSpawns } from "spawnold";

// A Wolf sized to the enemy it is sent after: memory.size ATTACK parts and as
// many MOVE. Farm, Remote, Hub and Thorhub lay up to two (suppress.ts
// suppressPup) after the pup, while the unarmed enemy creeps in the room
// would outlast 500 ticks of the mission's fighters: the first with a third
// of the damage that is short, the second with the rest. The behaviour is
// Wolf's. (Until 14 Nov 2026 the pup was the sized one.)

declare global {
    interface CreepMemory {
        // Coyote: ATTACK parts asked for, set on the egg by suppressPup (suppress.ts).
        size?: number
    }
}

// ATTACK + MOVE pairs in a 50 part body.
export const kCoyoteMaxSize = 25;
export const kCoyotePairCost = BODYPART_COST[ATTACK] + BODYPART_COST[MOVE];

@register
export class Coyote extends Wolf {
    // As Pup and Mini: ahead of the civilian eggs, behind srcers.
    priority = 7;

    // size ATTACK then size MOVE, so it keeps walking while it loses teeth.
    static body(size: number): BodyPartConstant[] {
        const n = Math.max(1, Math.min(kCoyoteMaxSize, Math.floor(size)));
        return [..._.times(n, () => ATTACK), ..._.times(n, () => MOVE)] as BodyPartConstant[];
    }

    // The nearest spawns whose room can afford the whole body; when none
    // can, the largest room builds as much of it as its capacity allows.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const size = this.memory.size || 1;
        const near = closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const able = near.filter(s => s.room.energyCapacityAvailable >= size * kCoyotePairCost);
        if (able.length) return [_.find(able, s => !s.spawning) || able[0], Coyote.body(size)];
        const best = _.max(spawns, s => s.room.energyCapacityAvailable);
        if (!(best instanceof StructureSpawn)) return [null, []];
        return [best, Coyote.body(Math.floor(best.room.energyCapacityAvailable / kCoyotePairCost))];
    }
}
