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
    // Since 1 Dec 2026 only a store counts: the srcers drop-mine from the
    // first tick and the startups, which have no tile left to mine on,
    // carry the piles.
    haulable(room: Room): boolean {
        if (room.storage) return true;
        return _.any(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[], c => c.store.energy > 0);
    }

    // A srcer per planned source meta from the first tick (1 Dec 2026; it
    // waited for 550 capacity before). E6N7's sources have three tiles
    // between them, so eight startups mined 5 energy a tick out of 20: at
    // 300 capacity a srcer is WORK WORK MOVE, 4 a tick that never leaves
    // its tile, and the startups carry what it drops. When the room can
    // build a bigger one than the one alive (5 WORK at 550), the next is
    // laid at once and the small one goes when it hatches.
    srcers(role: string, ecap: number): boolean {
        if (!this.room.meta.getMeta(role)) return false;
        if (this.nCreeps(role, 1)) return true;
        const alive = _.filter(this.roleCreeps(role), c => c.c && !c.c.spawning);
        const pending = this.hasEgg(role) || this.roleHatches(role).length > 0;
        if (alive.length > 1) {
            const small = _.min(alive, c => c.c!.getActiveBodyparts(WORK));
            debug.log(this.name, "retiring small srcer", small.c!.name);
            small.c!.suicide();
            return false;
        }
        if (alive.length !== 1 || pending) return false;
        const works = alive[0].c!.getActiveBodyparts(WORK);
        const can = Math.min(6, Math.floor((ecap - 50) / 100));
        if (works >= can || this.room.energyAvailable < ecap) return false;
        debug.log(this.name, "laying a bigger", role, works, "->", can);
        this.layEgg(role);
        return true;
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
        const haul = this.haulable(this.room);
        // No startup once a storage stands (2 Dec 2026): with the hub,
        // haulers, worker and upgraders at work, three 17-part startups
        // took a tenth of a spawn that was 80% busy, with 184k banked and
        // the upgrader and ctrlhauler eggs waiting 300-400 ticks.
        this.nCreeps('startup', this.room.storage ? 0 : Math.max(1, 6 - rcl)) ||
            this.srcers('asrc', ecap) || this.srcers('bsrc', ecap) ||
            // Four (about seven alive) until a storage stands: the walk
            // to the controller is the room's long haul.
            (haul && this.nCreeps('hauler', this.room.storage ? 2 : 4));

        // Not at RCL1 (1 Dec 2026): the spawn has 300 energy every 300
        // ticks by itself there, a worker has nothing to build and a ctrl
        // nobody to bring it energy, and their eggs, laid on the first
        // tick, stood ahead of the second startup.
        // The worker from 550 capacity (before that every egg should be a
        // startup or a srcer); the ctrl once there is a store to feed it
        // from: ctrl0 stood empty at the controller for 400 ticks.
        if (rcl >= 2) {
            ecap >= 550 && this.nJobs(Worker, 1);
            haul && this.nJobs(Ctrl, 1);
        }

        this.room.storage && this.nJobs(Hub, 1);
        this.nJobs(Upgrader, Upgrader.want(this.room));
        this.nJobs(CtrlHauler, CtrlHauler.want(this));

        super.run();
        return "critical";
    }
}
