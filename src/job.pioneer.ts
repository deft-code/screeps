import { Startup } from "job.startup";
import { register, Task2Ret } from "mycreep";
import { findSpawns } from "spawnold";

// A startup creep for a room other than the one that spawns it. Laid by the
// Startup mission (ms.startup.ts); behaviour is role.bootstrap.js via
// rolePioneer/afterPioneer, exactly like `startup`, but:
// - spawned in the mission's home room when it names one, else with the
//   "remote" strategy (spawnold remoteSpawns: the nearest spawns *outside*
//   the mission room), so the assisted room's spawn is left for its own
//   creeps; the body is the largest that room's capacity builds (16 WORK,
//   17 CARRY, 17 MOVE at 3300 energy; until Nov 2026 it was capped at six
//   WORK/CARRY pairs, 1300 energy: fed by fedexes the room has more energy
//   than a small pioneer can spend);
// - hops swamp tiles (MyCreep.idleSwampHop) ahead of the role's after(),
//   which noms;
// - homed on the mission room every tick, since the SpawnDaemon sets
//   memory.home to the spawning room and roleBootstrap works in `home`.
@register
export class Pioneer extends Startup {
    // Takes hand-outs only in the room it was sent to build.
    donatable(): number {
        if (this.pos.roomName !== this.mission.roomName) return 0;
        return super.donatable();
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const home = this.mission.getRoomName("home");
        const named = home ? spawns.filter(s => s.room.name === home) : [];
        const pool = named.length ? named : findSpawns(spawns, this.mission.roomName, { spawn: "remote" }) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Startup.body(spawn.room.energyCapacityAvailable)];
    }

    // As MyCreep.start (the role's run and after), with the swamp hop
    // between them: a tick that drops the load to hop skips the after(),
    // whose idleNom would pick something up into the hop.
    start(): Task2Ret {
        this.c.run();
        if (!this.idleSwampHop()) this.c.after();
        return "wait";
    }

    init(): boolean {
        this.memory.home = this.mission.roomName;
        return true;
    }
}
