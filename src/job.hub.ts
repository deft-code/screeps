import { JobRole } from "job.role";
import { register } from "mycreep";

@register
export class Hub extends JobRole {
    // With the srcers, behind the hauler: the hub feeds the link that feeds
    // the ctrl link, and a room on a ctrl link has no ctrlhauler to cover
    // for it. At the default 0 its egg waited behind a starved upgrader
    // egg with the hub spot empty (Cave, t137519, 5 Dec 2026).
    priority = 8;
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        if (!this.mission.room?.storage ||
            !this.mission.room?.meta.getSpot('hub')) {
            return [null, []];
        }
        return this.localSpawn(spawns, {});
    }
}