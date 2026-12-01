import { Mission } from "mission";
import { register, Priority } from "process";
import * as debug from "debug";
import { Worker } from "job.worker";
import { Ctrl } from "job.ctrl";
import { Hub } from "job.hub";
import { Reboot } from "job.reboot";
import { Upgrader } from "job.upgrader";
import { CtrlHauler } from "job.ctrlhauler";

// Room of the spawn named Home, or of any spawn when none carries that name
// (shard2's spawns are Spawn1-3, and the mission threw every tick there,
// leaving its creeps unrun and unreplaced).
function homeSpawn(): StructureSpawn | undefined {
    return Game.spawns.Home || _.first(_.values(Game.spawns) as StructureSpawn[]);
}

@register
export class GlobalRespawn extends Mission {
    // The spawn's room; with the spawn gone (destroyed, not yet rebuilt)
    // the first room of ours, so the creeps that could build its site are
    // still run. Throws only with neither.
    get roomName(): string {
        const spawn = homeSpawn();
        if (spawn) return spawn.room.name;
        const owned = _.find(_.values(Game.rooms) as Room[], r => r.controller?.my);
        if (!owned) throw new Error("GlobalRespawn: no spawns and no room of ours");
        return owned.name;
    }

    // Something for a hauler to carry: a srcer drop-mining, a container
    // with energy in it, or a pile on the ground. Without one (the first
    // ticks of a room: the startups harvest and carry for themselves) a
    // hauler egg only takes the spawn from a startup: two three-part
    // haulers hatched ahead of any startup until Nov 2026.
    haulable(room: Room): boolean {
        if (_.any(this.memory.creeps, name => /^(asrc|bsrc|spawnminer)\d+$/.test(name))) return true;
        if (_.any(room.find(FIND_DROPPED_RESOURCES), r => r.resourceType === RESOURCE_ENERGY && r.amount >= 100)) return true;
        return _.any(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[], c => c.store.energy > 0);
    }

    get room() {
        return Game.rooms[this.roomName];
    }

    run(): Priority {
        if (this.windingDown) return super.run();
        const rcl = this.room.controller?.level || 0;
        const ecap = this.room.energyCapacityAvailable;

        if (!this.creeps.length) {
            this.nJobs(Reboot, 1);
        }

        // A srcer only where its meta is planned (as Hub does): a bsrc egg
        // in a room with no bsrc meta had nowhere to go and held 550 of the
        // spawn's energy back from everything behind it.
        const bsrc = !!this.room.meta.getMeta('bsrc');
        const asrc = !!this.room.meta.getMeta('asrc');
        this.nCreeps('startup', Math.max(1, 6 - rcl)) ||
            ecap >= 550 && ((bsrc && this.nCreeps('bsrc', 1)) || (asrc && this.nCreeps('asrc', 1))) ||
            (this.haulable(this.room) && this.nCreeps('hauler', 2));

        this.nJobs(Worker, 1);
        this.nJobs(Ctrl, 1);

        this.room.storage && this.nJobs(Hub, 1);
        this.nJobs(Upgrader, Upgrader.want(this.room));
        this.nJobs(CtrlHauler, CtrlHauler.want(this));

        super.run();
        return "critical";
    }
}
