import { EnergyReserve, RCL2Energy } from "constants";
import { JobCreep } from "job.creep";
import { register, Task2Ret } from "mycreep";
import { Mission } from "mission";
import { buildBody, findSpawns } from "spawnold";
import { isStoreStruct } from "guards";
import { optBoost } from "optboost";

declare global {
    interface CreepMemory {
        // Ctrl: index of the ctrl spot it holds (Ctrl.spot).
        ctrlspot?: number
    }
}

// Room energy at which a ctrl may spawn even if the room holds more.
const kFullEnough = 5000;

// The controller upgrader of GlobalRespawn/Hub: stands on the room's `ctrl`
// spot (Meta_ctrl, beside the controller link and container) and upgrades
// every tick. Pure job (Nov 2026; before, role.ctrl.js through the JobRole
// bridge): each tick, in this order,
//
//   1. walk to the ctrl spot (within 3 of the controller when the room has
//      none);
//   2. fill: when the creep holds less energy than one full-power upgrade
//      uses (WORK parts, 15 at RCL8), withdraw from an adjacent store, the
//      storage first, else the store it drew from last (kept on the heap,
//      never in memory), else the fullest adjacent one, else an energy
//      pile within reach. The engine
//      processes a withdraw before an upgrade, so the energy counts this
//      tick, but the API refuses an upgrade while the creep's `carry` view
//      shows none: an empty creep that withdrew nudges `carry.energy` so
//      its upgrade goes out too (measured 4 Nov 2026: a tick started empty
//      scored the full 4 GCL instead of 0);
//   3. upgrade.
//
// No boosts, except at a boost pad (optboost.ts; Nov 2026): in a room
// whose optboost config lists `ctrl` (Startup's `boostRoles`, the default)
// AND while the creep's own mission asks for it (`ctrlBoost(room)`:
// Hub answers RCL7 and under, a mission without the method never), ahead
// of step 1, the pad's optional boost while young. No lab of a pad room is
// drawn from (the lab's energy is the boost's). Spawns only with the room
// full (energyAvailable at least min(capacity, kFullEnough)), sized by
// Hub.ctrlCap or the RCL/storage rules in spawn().
@register
export class Ctrl extends JobCreep {
    // Energy sharing (MyCreep.sharePull): pulls from a shareable neighbour
    // after a tick it upgraded.
    pullsShare(): boolean { return true; }
    // The store drawn from last; re-picked when gone, empty or not adjacent.
    private sourceId?: Id<AnyStoreStructure>;

    // The room whose pool this egg waits to see full, or null. runSpawns
    // holds that room's energy back from the eggs of a lower priority
    // meanwhile (spawn.ts), or cheap eggs laid one after another keep the
    // pool from ever filling.
    spawnHold(): string | null {
        const room = this.mission.room;
        if (!room) return null;
        return room.energyAvailable < Math.min(room.energyCapacityAvailable, kFullEnough) ? room.name : null;
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const room = this.mission.room;
        if (!room) return [null, []];

        // Wait for a full room, so a room still refilling never gets a
        // smaller ctrl than it could have had. No ctrl body costs more than
        // kFullEnough, so a bigger room need not fill past that.
        // Not for a size the mission pins under what the pool holds now:
        // a full room adds nothing to that body. E6N7's coast-sized ctrl
        // (550) held for a full 2,300 pool that every remote egg emptied
        // first, and stood in the queue 500 ticks with no ctrl alive (tick
        // 126529, 5 Dec 2026).
        const pinned = (this.mission as Mission & { ctrlCap?(room: Room): number | null }).ctrlCap?.(room);
        const ready = pinned != null && room.energyAvailable >= pinned;
        if (!ready && this.spawnHold()) return [null, []];

        // A mission may pin the size (Hub.ctrlCap; Thorhub keeps it small).
        // Otherwise full size while the room has no storage (all energy is
        // for the controller anyway); small at RCL8 or while the storage is
        // below the reserve.
        let cap = room.energyCapacityAvailable;
        if (pinned != null) {
            cap = pinned;
        } else if (room.controller!.level > 7) {
            cap = RCL2Energy;
        } else if (room.storage && room.storage.store.energy < EnergyReserve) {
            cap = RCL2Energy;
        }

        // The 'ctrl' body of spawnold's table from a local spawn (or the
        // mission's pinned spawn room), sized to cap.
        const eggMem: any = { spawn: this.mission.getRoomName("spawn") || "local", body: this.role, ecap: cap };
        const possible = findSpawns(spawns, this.mission.roomName, eggMem) as StructureSpawn[];
        const maxRCL = Math.max(...possible.map(s => s.room.controller!.level));
        return buildBody(possible, eggMem, { maxRCL }) as [StructureSpawn | null, BodyPartConstant[]];
    }

    // Energy one full-power upgrade uses this tick.
    get power(): number {
        const c = this.c;
        const work = c.getActiveBodyparts(WORK) * UPGRADE_CONTROLLER_POWER;
        const ctrl = c.room.controller;
        return ctrl && ctrl.level >= 8 ? Math.min(work, CONTROLLER_MAX_UPGRADE_PER_TICK) : work;
    }

    start(): Task2Ret {
        const c = this.c;
        const ctrl = c.room.controller;
        if (!ctrl || !ctrl.my) {
            this.dlog("no controller of ours in", c.room.name);
            return "wait";
        }
        // The pad's optional boost where `ctrl` is configured, while the
        // mission asks for it too (Hub.ctrlBoost).
        const take = !!(this.mission as Mission & { ctrlBoost?(room: Room): boolean }).ctrlBoost?.(c.room);
        if (optBoost(this, this.role, take)) return "wait";
        const spot = this.spot();
        if (spot) {
            if (!this.pos.isEqualTo(spot)) {
                this.walkTo(spot, 0);
                return "wait";
            }
        } else if (!this.pos.inRangeTo(ctrl, 3)) {
            this.walkTo(ctrl.pos, 3);
            return "wait";
        }
        this.fill();
        if (c.carry.energy) this.upgradeController(ctrl);
        return "wait";
    }

    // The spot this creep stands on: the room's `ctrl` spot, or, where the
    // metas give several (Meta_dumper: ctrl, ctrl2, ...), the first that no
    // other ctrl creep of the mission holds; kept in memory.ctrlspot (its
    // index) while it exists. null in a room without one.
    spot(): RoomPosition | null {
        const c = this.c;
        const spots = c.room.meta.getSpots(this.role);
        // One spot or none: the room's own lookup (Room.getSpot), which a
        // legacy spot in room memory still overrides.
        if (spots.length <= 1) return c.room.getSpot(this.role);
        const mem = this.memory;
        const held = new Set<number>();
        for (const other of this.mission.roleCreeps(this.role)) {
            if (other.name === this.name || !other.c) continue;
            const i = Memory.creeps[other.name]?.ctrlspot;
            if (i !== undefined) held.add(i);
        }
        if (mem.ctrlspot === undefined || mem.ctrlspot >= spots.length || held.has(mem.ctrlspot)) {
            const free = _.find(_.range(spots.length), i => !held.has(i));
            if (free === undefined) return null;
            mem.ctrlspot = free;
        }
        return spots[mem.ctrlspot];
    }

    // Top up for a full-power upgrade (see the header).
    fill(): void {
        const c = this.c;
        if (c.store.energy >= this.power) return;
        const src = this.pickSource();
        if (!src) {
            // No store beside the spot holds energy: take from a pile within
            // reach (a room booted around a dumper gets loads dropped at the
            // spot before its containers stand).
            const pile = c.pos.findInRange(FIND_DROPPED_RESOURCES, 1, { filter: r => r.resourceType === RESOURCE_ENERGY })[0];
            if (pile && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0) this.pickup(pile);
            return;
        }
        const amount = Math.min(c.store.getFreeCapacity(RESOURCE_ENERGY), src.store.energy);
        if (amount <= 0) return;
        if (this.withdraw(src, RESOURCE_ENERGY, amount) !== OK) {
            this.sourceId = undefined;
            return;
        }
        if (!c.store.energy) c.carry.energy = 1;
    }

    // An adjacent store with energy: the storage, else the one used last,
    // else the fullest. Towers, extensions and spawns are never drawn from.
    pickSource(): AnyStoreStructure | null {
        const c = this.c;
        const near = c.room.lookForAtRange(LOOK_STRUCTURES, c.pos, 1, true)
            .map(spot => spot[LOOK_STRUCTURES])
            .filter(s => s.structureType !== STRUCTURE_TOWER && s.structureType !== STRUCTURE_EXTENSION
                && s.structureType !== STRUCTURE_SPAWN && !(s.structureType === STRUCTURE_LAB && Memory.rooms[c.room.name]?.optboost))
            .filter(s => isStoreStruct(s) && s.store.energy > 0) as AnyStoreStructure[];
        const pick = near.find(s => s.structureType === STRUCTURE_STORAGE)
            || near.find(s => s.id === this.sourceId)
            || _.max(near, s => s.store.energy);
        if (!pick || (pick as unknown) === -Infinity) {
            this.sourceId = undefined;
            return null;
        }
        this.sourceId = pick.id;
        return pick;
    }
}
