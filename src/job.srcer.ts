import { JobRole } from "job.role";
import { registerAs } from "mycreep";
import { regenLevel } from "regen";

@registerAs("asrc")
@registerAs("bsrc")
class Srcer extends JobRole {
    // Energy sharing (MyCreep.sharePull): neighbours may pull from it.
    get shareable(): boolean { return this.canShare(); }
    priority = 8;
    // The body level is the PWR_REGEN_SOURCE level its source runs under
    // (regen.ts; spawnold harvesterBody: 6 WORK, 8 at level 1, 10 at level
    // 2 ...), so a regenerated source is mined out. The living srcer is
    // not replaced for it: the next one is the bigger one.
    spawn(spawns: StructureSpawn[]) {
        return this.localSpawn(spawns, {body: "srcer", lvl: this.regenLvl()});
    }

    regenLvl(): number {
        const spot = this.mission.room?.meta.getSpot(this.role);
        const src = spot ? _.first(spot.findInRange(FIND_SOURCES, 1)) : undefined;
        return src ? regenLevel(src) : 0;
    }
}