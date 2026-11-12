import { Remote } from "ms.remote";
import { register } from "process";
import { Claimer } from "job.claimer";
import { Upkeep } from "job.upkeep";
import { PaveAll } from "ms.paveall";

// The room is kept at this RCL: the first that allows constructed walls
// (CONTROLLER_STRUCTURES.constructedWall is 0 at RCL1), and an upkeep is
// laid while it is below.
const kKeepRCL = 2;
// An upkeep is laid while the controller downgrades within this many ticks
// (the walk from the spawn room and a first load take a hundred or two).
const kDowngradeSoon = 500;
// No upkeep is laid while the controller refuses upgrades for longer than
// this (upgradeBlocked: 1000 ticks after an attackController on it); the
// walk there takes about that long.
const kBlockedWait = 150;

// An evolution of Remote (ms.remote.ts, Nov 2026): the remote room is
// claimed instead of reserved. Everything else is Remote's: scout,
// harvester per source, truckers to the home storage, the planned
// container and roads, the suppression rules. What changes:
//
// - no reservers. While the controller is not ours and GCL has a room to
//   spare, one claimer at a time (job.claimer.ts, which also attacks a
//   foreign reservation down); with GCL full the mission reserves as a
//   Remote does until a slot opens.
// - an upkeep (job.upkeep.ts: WORK, CARRY, MOVE, MOVE; harvest until full,
//   upgrade until empty) is laid whenever the claimed controller is below
//   RCL2 or will downgrade within kDowngradeSoon ticks, one at a time,
//   replaced as it dies while either still holds.
// - the room is ours, so ClaimedStrat runs it: the MetaManager's owned-room
//   upkeep places the container and road sites (and whatever else is
//   planned there: Kraken's walls, ms.kraken.ts), and Remote's rule of no
//   pavers for an owned room is lifted for this one room, which has no
//   worker of its own (walls are left to the graffiti: no paver is asked
//   for while wall sites are all there is; a PaveAll already running for
//   a road or container site stays while any site is left, PaveAll.nSites,
//   and its pavers build the wall sites too).
//
// A claimed source holds 3000 like a reserved one, no invader core can
// settle in the room, and nobody can reserve it away. The price is a GCL
// slot.
//
// Schedule from the console:
//   scheduleService('ClaimedRemote W4N1 W5N1')   // args as Remote: room, home, [spawn room]
//   getService('Remote W4N1 W5N1').evolve('ClaimedRemote W4N1 W5N1')   // from a running Remote (it replans)
// windDown() removes the planned metas as Remote's does and leaves the
// controller claimed: Game.rooms.W4N1.controller.unclaim() by hand.
@register
export class ClaimedRemote extends Remote {
    get ownedRooms(): number {
        return _.filter(Game.rooms, r => r.controller?.my).length;
    }

    // No GCL left for another controller.
    get gclFull(): boolean {
        return this.ownedRooms >= Game.gcl.level;
    }

    // Remote.run() calls this where it keeps the reservation: claim, then
    // keep the claim up.
    reserve() {
        const room = this.room!;
        const ctrl = room.controller;
        if (!ctrl) return null;
        if (ctrl.my) return this.upkeep(ctrl);
        if (room.hostiles.length) return null;
        // Someone else's room is not ours to take with one claimer.
        if (ctrl.owner) return null;
        if (this.gclFull) return super.reserve();
        return this.nJobs(Claimer, 1, CREEP_CLAIM_LIFE_TIME);
    }

    // Does the claimed controller need an upkeep now?
    needsUpkeep(ctrl: StructureController): boolean {
        return ctrl.level < kKeepRCL || ctrl.ticksToDowngrade < kDowngradeSoon;
    }

    upkeep(ctrl: StructureController) {
        if (this.room!.hostiles.length) return null;
        if (!this.needsUpkeep(ctrl)) return null;
        if ((ctrl.upgradeBlocked || 0) > kBlockedWait) return null;
        return this.nJobs(Upkeep, 1);
    }

    // As Remote, plus the claimed room itself while it has sites of ours
    // other than walls.
    schedulePavers() {
        super.schedulePavers();
        const room = this.room;
        if (!room?.controller?.my) return;
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
        if (!_.any(sites, s => s.structureType !== STRUCTURE_WALL)) return;
        PaveAll.request(this.roomName, this.name);
    }

    status(): string {
        const ctrl = this.room?.controller;
        let claim = " claim:?";
        if (ctrl) {
            if (ctrl.my) {
                const blocked = ctrl.upgradeBlocked ? ` blocked:${ctrl.upgradeBlocked}` : "";
                claim = ` rcl:${ctrl.level} downgrade:${ctrl.ticksToDowngrade}${this.needsUpkeep(ctrl) ? " upkeep" : ""}${blocked}`;
            } else if (ctrl.owner) {
                claim = ` owner:${ctrl.owner.username}`;
            } else {
                claim = ` unclaimed gcl:${this.ownedRooms}/${Game.gcl.level}`;
            }
        }
        return super.status() + claim;
    }
}
