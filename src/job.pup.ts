import { register } from "mycreep";
import { Wolf } from "job.wolf";
import { closeSpawns } from "spawnold";

// The smallest Wolf: one ATTACK and one MOVE, 130 energy and 6 ticks to
// spawn, from the nearest spawn. Farm, Remote, Hub and Thorhub lay one
// (suppress.ts suppressPup) as the first answer when the unarmed enemy
// creeps in the room would outlast 500 ticks of the mission's fighters;
// sized wolves (Wolf's memory.size) follow while that is still so. The
// behaviour is Wolf's. Until 14 Nov 2026 the pup itself was sized.

@register
export class Pup extends Wolf {
    // As Mini: ahead of the civilian eggs, behind srcers.
    priority = 7;

    static readonly body: BodyPartConstant[] = [ATTACK, MOVE];

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const pool = closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Pup.body];
    }
}
