import { Pioneer } from "job.pioneer";
import { register } from "mycreep";

// The wall painter of the Kraken mission (ms.kraken.ts): a pioneer
// (job.pioneer.ts, role.bootstrap.ts roleBootstrap through
// roleGraffiti/afterGraffiti) with a fixed small body, WORK, CARRY, MOVE,
// MOVE (250 energy). Homed on the mission room like a pioneer, it harvests
// there, builds the wall sites the room's upkeep places for Meta_kraken
// (a wall site costs 1 energy), then repairs the walls to the meta's 1000
// hits (10 energy each), and upgrades the controller with nothing else to
// do. A wall is cheap and the room it stands in has no spawn worth a big
// body's walk, hence the size.
//
// Spawned in the mission's home room when it names one, else from the
// spawns nearest the mission room, only with the whole cost on hand.
@register
export class Graffiti extends Pioneer {
    static readonly parts: BodyPartConstant[] = [WORK, CARRY, MOVE, MOVE];

    static readonly cost = _.sum(Graffiti.parts, part => BODYPART_COST[part]);

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const spawn = this.readySpawn(spawns, Graffiti.cost);
        return spawn ? [spawn, Graffiti.parts] : [null, []];
    }
}
