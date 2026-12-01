
import { JobRole } from "job.role";
import { register } from "mycreep";

@register
class Hauler extends JobRole {
    priority = 9;
    spawn(spawns: StructureSpawn[]): [StructureSpawn|null, BodyPartConstant[]] {
        const room = this.mission.room;
        if (!room) return [null, []];
        // GlobalRespawn's haulers at the room's whole capacity while that is
        // small (1 Dec 2026): half of 550 is 150 carried, and the startups
        // there refill a pool the haulers emptied.
        const ecap = room.energyCapacityAvailable;
        const energy = this.mission.name === 'GlobalRespawn' && ecap < 800 ? ecap : Math.min(2500, ecap / 2);
        return this.localSpawn(spawns, { energy });
    }
}