import { JobCreep } from "job.creep";
import { register, Task2Ret } from "mycreep";
import { CreepRepair } from "creep.repair";

declare global {
    interface CreepMemory {
        // Upkeep: upgrading until empty (set when full, cleared when empty).
        upspend?: boolean
    }
}

// The controller keeper of a claimed remote (ClaimedRemote,
// ms.claimedremote.ts): a room we own for its sources and its walls, with
// no spawn and no upgraders, whose controller would otherwise sit at RCL1
// or run its downgrade timer out. WORK, CARRY, MOVE, MOVE (250 energy) from
// the mission's spawn room when it names one, else its home room, else the
// spawns nearest the room, laid only with the whole cost on hand.
//
// In the mission room it harvests until full, then upgrades until empty,
// for its whole life: 25 ticks at a source, 50 ticks of upgrading (each
// upgrade puts 100 ticks back on the downgrade timer), so one creep takes
// RCL1 to RCL2 (200 progress) in four loads and a timer from near zero to
// its ceiling in two.
//
// With every source dry it upgrades with what it carries; with nothing
// aboard it takes from a container that holds energy, else waits by the
// source that regenerates first. Flees armed hostiles as the other
// civilians do.
@register
export class Upkeep extends JobCreep {
    static readonly body: BodyPartConstant[] = [WORK, CARRY, MOVE, MOVE];

    static readonly cost = _.sum(Upkeep.body, part => BODYPART_COST[part]);

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const pinned = this.spawnRoomSpawns(spawns);
        const spawn = pinned
            ? _.find(pinned, s => !s.spawning && s.room.energyAvailable >= Upkeep.cost) || null
            : this.readySpawn(spawns, Upkeep.cost);
        return spawn ? [spawn, Upkeep.body] : [null, []];
    }

    // Typed view of the legacy prototype mixins (flee, nom).
    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    start(): Task2Ret {
        const c = this.cc;
        if (c.idleRetreat(WORK) || c.fleeHostiles()) return "wait";
        const roomName = this.mission.roomName;
        if (this.pos.roomName !== roomName) return this.moveRoom(roomName);
        this.stepOffEdge();

        const ctrl = c.room.controller;
        if (!ctrl || !ctrl.my) {
            this.dlog("no controller of ours in", roomName);
            return "wait";
        }
        const mem = this.memory;
        if (!c.store.energy) delete mem.upspend;
        else if (!c.store.getFreeCapacity()) mem.upspend = true;
        return mem.upspend ? this.spend(ctrl) : this.fill(ctrl);
    }

    // Harvest until full. A dry room: spend what is aboard, else draw on a
    // container, else wait at the source that is back first.
    fill(ctrl: StructureController): Task2Ret {
        const c = this.c;
        const sources = c.room.find(FIND_SOURCES);
        const src = this.pos.findClosestByRange(sources.filter(s => s.energy > 0));
        if (src) {
            if (!this.pos.isNearTo(src)) return this.near(src);
            this.harvest(src);
            return "wait";
        }
        if (c.store.energy) {
            this.memory.upspend = true;
            return this.spend(ctrl);
        }
        const conts = (c.room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[]).filter(k => k.store.energy > 0);
        const cont = this.pos.findClosestByRange(conts);
        if (cont) {
            if (!this.pos.isNearTo(cont)) return this.near(cont);
            this.withdraw(cont, RESOURCE_ENERGY, Math.min(cont.store.energy, c.store.getFreeCapacity()));
            return "wait";
        }
        const next = _.min(sources, s => s.ticksToRegeneration || 0);
        if (next instanceof Source && !this.pos.isNearTo(next)) return this.near(next);
        return "wait";
    }

    // Upgrade until empty, from anywhere within range.
    spend(ctrl: StructureController): Task2Ret {
        if (!this.pos.inRangeTo(ctrl, 3)) {
            this.walkTo(ctrl.pos, 3);
            return "wait";
        }
        this.upgradeController(ctrl);
        return "wait";
    }

    // One step toward `target`; the tick ends there (a walk that arrives
    // answers the next tick, not this one).
    near(target: { pos: RoomPosition }): Task2Ret {
        this.walkTo(target.pos, 1);
        return "wait";
    }

    // Energy lying beside the creep (a drop-miner's overflow) fills it
    // sooner than its one WORK part does. Only in the mission room: on the
    // way out of home a nom takes the piles home's pile upgraders and
    // truckers' drops are for (as Trucker.after).
    after() {
        if (!this.c || this.memory.upspend) return;
        if (this.pos.roomName !== this.mission.roomName) return;
        this.cc.idleNom();
    }
}
