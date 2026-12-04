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
        // A mission may pin the room it comes from (Once/Always args[4]):
        // a young room's own spawn is nearest and has no energy to spare
        // (E8N8, Dec 2026).
        const pin = this.mission.getRoomName("spawn");
        const from = pin ? spawns.filter(s => s.room.name === pin) : spawns;
        const pool = closeSpawns(from, this.mission.roomName) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Pup.body];
    }
}
