import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { CreepRepair } from "creep.repair";
import { optBoost } from "optboost";

// Storage energy needed before the first upgrader; the count then scales
// linearly, one per kEnergyPer (150k = 1.5, 200k = 2; nCreeps takes fractions). want() is 0 at RCL 8 or without storage; Hub adds one
// upgrader on its own while a big energy pile lies in the room (ms.hub.ts
// pileUpgraders), which taskRecharge picks up from.
export const kEnergyPer = 100000;
// A room with this much energy in its pool is full enough to lay an
// upgrader (50 parts of the body cost under it).
const kFullEnough = 4000;

// Port of role.upgrader.js (2017 flag-team era, team.ts upgrader()) to the
// 2022 mission/job system. A surplus sink: burns banked storage energy into
// the controller while the room is below RCL 8.
//
// Missions call nJobs(Upgrader, Upgrader.want(room)): 0 until the storage
// holds kEnergyPer energy, then energy / kEnergyPer.
//
// Spawns "local" with body 'upgrader' (spawnold.buildBody): WORK-heavy,
// sized from the room's energy. Priority -1: every other egg goes first.
//
// In a room whose optboost config lists `upgrader` (Startup's `boost`,
// Nov 2026) it takes the room's boost at the pad when young and the lab is
// loaded, and is unboosted there near its end when the pad's lab is off
// cooldown in time (optboost.ts optBoost); otherwise as above.
@register
export class Upgrader extends JobRole {
    priority = -1;

    // `per`: storage energy per upgrader, kEnergyPer unless the mission
    // banks less (Hub.reserve).
    static want(room: Room | undefined | null, per = kEnergyPer): number {
        if (!room?.controller?.my) return 0;
        if (room.controller.level >= 8) return 0;
        const e = room.storage?.store.energy || 0;
        if (per <= 0 || e < per) return 0;
        return e / per;
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const room = this.mission.room;
        if (!room) return [null, []];
        // The body is sized from the energy in the pool at that moment
        // (spawnold 'upgrader'), so wait for a full room, as Ctrl does: a
        // one-spawn room whose pool was half empty laid a 2-WORK upgrader
        // that then held its place for 1500 ticks (W5N1, Nov 2026). No
        // upgrader body costs more than kFullEnough.
        if (room.energyAvailable < Math.min(room.energyCapacityAvailable, kFullEnough)) return [null, []];
        return this.localSpawn(spawns, {});
    }

    // Typed view of the legacy prototype mixins.
    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    // role.upgrader.js roleUpgrader, with taskRecharge (storage, links,
    // containers) instead of taskRechargeHarvest: the job only exists while
    // the storage is full of energy, so it never needs to mine.
    start(): Task2Ret {
        const c = this.cc;
        // A room with a boost pad (optboost.ts): the optional boost while
        // young, the unboost near the end; both only when ready, never a wait.
        if (optBoost(this, this.role)) return "wait";
        const what = c.taskTask();
        if (what) return "wait";

        if (c.store.energy) {
            const ctrl = c.room.controller!;
            // Upgrade from wherever we stand (range 3), but keep closing
            // to range 2 so the range-3 ring stays free for through
            // traffic and the hauler; moving and upgrading share a tick.
            // Since Nov 2026 it walks on to a parking tile off the roads
            // and the ctrl spots instead (Creep.upgradePark): range 2 in
            // W5N1 was the road into the controller's pocket.
            c.goUpgradeController(ctrl, true);
            return "wait";
        }
        c.taskRecharge();
        return "wait";
    }

    // role.upgrader.js afterUpgrader
    after() {
        if (!this.c) return;
        const c = this.cc;
        c.idleNom();
        c.idleRecharge();
    }
}
