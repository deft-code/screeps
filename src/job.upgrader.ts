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
// An upgrader asked for by another mission (askUpgrader) lapses this long
// after the last ask.
const kAskTTL = 50;

declare global {
    interface RoomMemory {
        // A mission's standing ask for one upgrader in the room whatever its
        // storage holds (askUpgrader; Startup, Nov 2026): who, and the tick
        // it lapses.
        upgraderAsk?: { by: string, until: number }
    }
}

// Ask the room's Hub for at least one upgrader whatever the storage holds
// (Hub.nUpgraders lays max(its own count, 1) while the ask is fresh). Call
// it again within kAskTTL ticks to keep it, as labplan.ts labDemand; `on`
// false withdraws `by`'s own ask.
export function askUpgrader(roomName: string, by: string, on = true) {
    const mem = Memory.rooms[roomName];
    if (!on) {
        if (mem?.upgraderAsk?.by === by) delete mem.upgraderAsk;
        return;
    }
    const rmem = mem || (Memory.rooms[roomName] = {} as RoomMemory);
    rmem.upgraderAsk = { by, until: Game.time + kAskTTL };
}

// The mission whose ask for an upgrader in the room is in force, or null.
export function upgraderAsker(roomName: string): string | null {
    const ask = Memory.rooms[roomName]?.upgraderAsk;
    return ask && ask.until >= Game.time ? ask.by : null;
}

// Port of role.upgrader.js (2017 flag-team era, team.ts upgrader()) to the
// 2022 mission/job system. A surplus sink: burns banked storage energy into
// the controller while the room is below RCL 8.
//
// Missions call nJobs(Upgrader, Upgrader.want(room)): 0 until the storage
// holds kEnergyPer energy, then energy / kEnergyPer. The Hub lays at least
// one, storage or not, while another mission asks for it (askUpgrader:
// Startup, Nov 2026); that one draws from the containers and piles while the
// storage is low, never from spawns or extensions (taskRecharge).
//
// Spawns "local" with body 'upgrader' (spawnold.buildBody): WORK-heavy,
// sized from the room's energy. Priority -1: every other egg goes first,
// until the egg is 100 ticks old (kStarved), then priority 0.
//
// In a room whose optboost config lists `upgrader` (Startup's `boost`,
// Nov 2026) it takes the room's boost at the pad when young and the lab is
// loaded (optboost.ts optBoost); otherwise as above.
// An upgrader egg older than this stops yielding to the priority 0 eggs.
// 100 since 3 Dec 2026 (was 300): with 280k banked and the spawn 88% busy
// every upgrader egg of E6N7 waited its full 300 ticks, a fifth of a life.
const kStarved = 100;

@register
export class Upgrader extends JobRole {
    // Energy sharing (MyCreep.sharePull): pulls from a shareable neighbour
    // after a tick it worked, and shares with its neighbours in turn.
    pullsShare(): boolean { return true; }
    get shareable(): boolean { return this.canShare(); }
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
        // Last in line, but not for ever: after kStarved ticks as an egg it
        // queues with the priority 0 eggs, where the oldest goes first
        // (spawn.ts eggOrder). On a one-spawn room 88% busy with remote
        // eggs an upgrader egg waited 1,000+ ticks beside 120k banked
        // energy (E6N7, 2 Dec 2026). runSpawns sorts before it calls this,
        // so the change counts from the next tick.
        this.priority = Game.time - (this.memory.laid || Game.time) > kStarved ? 0 : -1;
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

    // Starved (priority 0) and waiting for the pool to fill: runSpawns
    // holds the room's energy back from the eggs of a lower priority, as
    // for Ctrl.spawnHold. Farmer eggs at 350 each kept E6N7's pool at
    // 1100-1150 of 1250 (2 Dec 2026). Null while it still yields.
    spawnHold(): string | null {
        if (this.priority < 0) return null;
        const room = this.mission.room;
        if (!room) return null;
        return room.energyAvailable < Math.min(room.energyCapacityAvailable, kFullEnough) ? room.name : null;
    }

    // Typed view of the legacy prototype mixins.
    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    // role.upgrader.js roleUpgrader, with taskRecharge (storage, links,
    // containers, piles) instead of taskRechargeHarvest: it never mines. The
    // job exists while the storage is full of energy, or (askUpgrader) while
    // another mission asks for one, when it lives on the containers and piles.
    start(): Task2Ret {
        const c = this.cc;
        // A room with a boost pad (optboost.ts): the optional boost while
        // young, only when the lab is ready, never a wait.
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
