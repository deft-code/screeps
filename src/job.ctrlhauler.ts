import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { CreepCarry } from "creep.carry";
import type { Mission } from "mission";
import { roomLevel } from "metastruct";
import { toXY } from "Rewalker";

// Storage energy the room must bank before a ctrlhauler is laid.
export const kStorageEnergy = 100000;
// Energy spent on the body: 2 CARRY per MOVE (spawnold 'hauler'), 1500 = 20 CARRY.
const kBodyEnergy = 1500;

// Storage -> ctrl container shuttle. The Meta_ctrl container under the ctrl
// creep is otherwise filled by whatever hauler passes; this job tops it up
// from storage while the room is rich.
//
// Missions call nJobs(CtrlHauler, CtrlHauler.want(mission)): 1 only while the
// storage holds kStorageEnergy energy and is not adjacent to the ctrl
// container, the container exists, is not retired and holds no energy, and
// the mission's ctrl creep has none either; 0 otherwise. A living
// ctrlhauler keeps shuttling until it dies, or recycles once the container
// is gone or retired (the ctrl link feeds the spot then).
@register
export class CtrlHauler extends JobRole {
    // A surplus job like Upgrader: every other egg spawns first.
    priority = -1;

    // The container on the ctrl spot, or null. A container its meta retired
    // (Meta_ctrl, at the ctrl link's level) counts as none once the ctrl
    // link stands: it decays unrepaired and the link feeds the spot, so
    // nothing is hauled to it. Until the link is built (a site, or a
    // ctrlLinkFirst room still waiting for the source link to go) it is
    // hauled to as before.
    static container(room: Room | null | undefined): StructureContainer | null {
        const spot = room?.meta.getSpot("ctrl");
        if (!spot || !room) return null;
        const xy = toXY(spot);
        const rcl = Number(roomLevel(room));
        if (_.any(room.meta.metas, m => m.isRetired(xy, rcl)) && CtrlHauler.ctrlLink(room)) return null;
        return _.find(spot.lookFor(LOOK_STRUCTURES),
            s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer || null;
    }

    // The ctrl meta's link, built, or null.
    static ctrlLink(room: Room): StructureLink | null {
        const xy = room.meta.getMeta("ctrl")?.getSite(STRUCTURE_LINK);
        if (xy === null || xy === undefined) return null;
        return _.find(room.findStructs(STRUCTURE_LINK) as StructureLink[], l => l.pos.xy === xy) || null;
    }

    static want(mission: Mission): number {
        const room = mission.room;
        if (!room?.controller?.my) return 0;
        // The mission's own bank (Hub's `reserve = n`) in place of a mature
        // room's kStorageEnergy: E8N8 at RCL4 held 45k under a 10k reserve
        // with a 10-WORK ctrl standing empty at a controller 20 tiles from
        // the storage, six upgraders walking each load there, and the
        // storage rising 20 a tick (tick 123726, 5 Dec 2026).
        const bank = (mission.memory as { reserve?: number }).reserve ?? kStorageEnergy;
        if ((room.storage?.store.energy || 0) < bank) return 0;
        const cont = CtrlHauler.container(room);
        if (!cont || cont.store.energy > 0) return 0;
        // The ctrl creep withdraws from an adjacent storage itself (job.ctrl.ts).
        if (room.storage?.pos.isNearTo(cont)) return 0;
        const ctrls = mission.roleCreeps("ctrl").filter(c => c.c);
        if (!ctrls.length || _.any(ctrls, c => c.c.store.energy > 0)) return 0;
        // A second one while a banked room holds three times its bank and
        // the container still stands empty: hauling to the controller is
        // cheaper spawn time than more upgraders walking each load. E8N8's
        // eight 16-part upgraders and three remotes held its one spawn at
        // 83-88% and a remote trucker egg waited 407 ticks (tick 127950,
        // 5 Dec 2026).
        const banked = (mission.memory as { reserve?: number }).reserve !== undefined;
        return banked && (room.storage?.store.energy || 0) >= 3 * bank ? 2 : 1;
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        // Last in line, but not for ever, as the Upgrader: an egg over 300
        // ticks old queues with the priority 0 eggs. Four upgraders, by
        // then at priority 0, and the remotes' eggs kept one waiting 418
        // ticks with no ctrlhauler alive (E6N7, tick 52007, 2 Dec 2026).
        // With the mission's own bank (`reserve`) it queues at priority 1
        // from the start: it is what feeds the room's biggest upgrader, and
        // at -1 it stood behind an upgrader egg waiting for a full pool
        // while E8N8's 10-WORK ctrl was empty for 330 ticks (tick 125406,
        // 5 Dec 2026).
        const banked = (this.mission.memory as { reserve?: number }).reserve !== undefined;
        // 1, not 0: an older upgrader egg at 0 sorts first and holds the
        // pool for its full-size body.
        this.priority = banked ? 1 : Game.time - (this.memory.laid || Game.time) > 300 ? 0 : -1;
        const room = this.mission.room;
        if (!room?.storage) return [null, []];
        return this.localSpawn(spawns, {
            body: "hauler",
            energy: Math.min(kBodyEnergy, room.energyCapacityAvailable / 2),
        });
    }

    get cc(): CreepCarry {
        return this.c as CreepCarry;
    }

    start(): Task2Ret {
        const c = this.cc;
        const room = this.mission.room;
        const storage = room?.storage;
        if (!storage) return "wait";

        const cont = CtrlHauler.container(room);
        if (!cont) {
            // Container gone or retired for the link: give the energy back,
            // then hand the body back (it used to fetch and return the same
            // load until it died).
            if (c.store.energy) c.goTransfer(storage, RESOURCE_ENERGY);
            else return this.recycleAt(this.originSpawn());
            return "wait";
        }
        if (!c.store.energy) {
            if (storage.store.energy) c.goWithdraw(storage, RESOURCE_ENERGY);
            return "wait";
        }
        if (cont.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
            c.goTransfer(cont, RESOURCE_ENERGY);
        } else if (!c.pos.isNearTo(cont)) {
            this.moveTarget(cont, 1);
        }
        return "wait";
    }

    after() {
        if (!this.c) return;
        this.cc.idleNom();
    }
}
