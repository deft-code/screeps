import { Remote, kTicksPerRoom } from "ms.remote";
import { Mission, MissionMemory } from "mission";
import { dist } from "routes";
import { register, Priority } from "process";
import { Claimer } from "job.claimer";
import { Upkeep } from "job.upkeep";
import { Graffiti } from "job.graffiti";
import { PaveAll } from "ms.paveall";
import { getMetaManager } from "metastruct";
import { Meta_ctrlwall, kCtrlWallHits, kCtrlWallLevel } from "metactrlwall";
import { coordsFromXY, toXY } from "Rewalker";
import * as debug from "debug";

// The room is kept at this RCL: the first that allows constructed walls
// (CONTROLLER_STRUCTURES.constructedWall is 0 at RCL1), and an upkeep is
// laid while it is below.
const kKeepRCL = 2;
// An upkeep is laid while the controller downgrades within this many ticks.
// It was 500 until a pair of 19-CLAIM creeps of Robalian's hit W4N1's
// controller on one tick (78114006, 12 Nov 2026): 38 CLAIM parts take
// 11400 ticks off the timer, more than the 10000 an RCL2 controller holds,
// so the level is lost whatever the timer; the deficit carries into RCL1's
// 10000 (half its cap), which left 816 of the 2215 the timer stood at, and
// upgrades are refused for 1000 ticks (upgradeBlocked), so the room went
// neutral with nothing to be done. A timer of T leaves T - 2400 when the
// block lifts: 2500 to outlast one such pair, and 500 for the upkeep's
// spawning and walk.
const kDowngradeSoon = 3000;
// The controller wall's door is opened when the controller is this close to
// going neutral (RCL1 with this many ticks left).
const kDoorTicks = 10;
// Ticks between counts of the controller walls still to build or repair.
const kWallCountPace = 20;

interface ClaimedRemoteMemory extends MissionMemory {
    // A wind-down found the door's wall but could not destroy it (hostile
    // creeps in the room: destroy answers ERR_BUSY); tried again every tick
    // until the mission is gone.
    unwall?: boolean
}

// An evolution of Remote (ms.remote.ts, Nov 2026): the remote room is
// claimed instead of reserved. Everything else is Remote's: scout,
// harvester per source, truckers to the home storage, the planned
// container and roads, the suppression rules. What changes:
//
// - no reservers. While the controller is not ours and GCL has a room to
//   spare, one claimer at a time (job.claimer.ts, which also attacks a
//   foreign reservation down); with GCL full the mission reserves as a
//   Remote does until a slot opens.
// - no road leg to the controller (ctrlLeg): that is the reservers' walk.
// - an upkeep (job.upkeep.ts: WORK, CARRY, MOVE, MOVE; harvest until full,
//   upgrade until empty) is laid whenever the claimed controller is below
//   RCL2 or will downgrade within kDowngradeSoon ticks, one at a time,
//   replaced as it dies while either still holds; none while the controller
//   refuses upgrades (upgradeBlocked) for longer than the walk there takes
//   (blockedWait).
// - the room is ours, so ClaimedStrat runs it: the MetaManager's owned-room
//   upkeep places the container and road sites (and whatever else is
//   planned there: Kraken's walls, ms.kraken.ts), and Remote's rule of no
//   pavers for an owned room is lifted for this one room, which has no
//   worker of its own (walls are left to the graffiti: no paver is asked
//   for while wall sites are all there is; a PaveAll already running for
//   a road or container site stays while any site is left, PaveAll.nSites,
//   and its pavers build the wall sites too).
// - the controller is walled in (Meta_ctrlwall, metactrlwall.ts, planned
//   as ctrlwall_<room> once the remote's own metas are): a constructed wall
//   of 8000 hits on every tile beside it, so no CLAIM creep gets within
//   attackController's range; the upkeep upgrades from range 3. One
//   graffiti (job.graffiti.ts) while a wall of the ring is missing or
//   under its hits, at RCL2 with no armed hostile in the room. One wall is
//   the door (the ring tile on the walk in from the home side). It is
//   destroyed, and stays gone, when the controller is at RCL1 within
//   kDoorTicks of going neutral, and when the mission winds down or
//   evolves into anything but a ClaimedRemote of the same room: a wall in a
//   room that is no longer ours can only be dismantled, and the controller
//   has to stay within a claimer's reach.
//
// A claimed source holds 3000 like a reserved one, no invader core can
// settle in the room, and nobody can reserve it away. The price is a GCL
// slot.
//
// Schedule from the console:
//   scheduleService('ClaimedRemote W4N1 W5N1')   // args as Remote: room, home, [spawn room]
//   getService('Remote W4N1 W5N1').evolve('ClaimedRemote W4N1 W5N1')   // from a running Remote (it replans)
// windDown() removes the planned metas as Remote's does, opens the door
// and takes the wall meta away (the other walls stand), and leaves the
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
        if (ctrl.my) {
            this.keepWall(room, ctrl);
            return this.upkeep(ctrl);
        }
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

    // An upkeep laid now walks this long: kTicksPerRoom per room of route
    // distance from home. A controller blocked for longer (upgradeBlocked:
    // 1000 ticks after an attackController on it) gets none yet.
    blockedWait(): number {
        return kTicksPerRoom * dist(this.getRoomName("home")!, this.roomName);
    }

    upkeep(ctrl: StructureController) {
        if (this.room!.hostiles.length) return null;
        if (!this.needsUpkeep(ctrl)) return null;
        if ((ctrl.upgradeBlocked || 0) > this.blockedWait()) return null;
        return this.nJobs(Upkeep, 1);
    }

    get cmem(): ClaimedRemoteMemory {
        return this.memory as ClaimedRemoteMemory;
    }

    run(): Priority {
        if (this.windingDown && this.cmem.unwall) this.dropWall();
        if (!this.windingDown) this.dropCtrlLeg();
        return super.run();
    }

    // No road leg to the controller: nothing of this mission walks there
    // but a claimer, once, and the upkeep and graffiti, which stop at range
    // 3; the leg is a Remote's reservers' walk, and its swamp roads cost
    // 1500 energy a tile (W5N2 sited two, 12 Nov 2026). While GCL is full
    // and the mission reserves as a Remote, its reservers do without.
    ctrlLeg(): boolean {
        return false;
    }

    // A plan from before that rule (or from the Remote this mission evolved
    // from) still holds the leg: take its meta out of the room and out of
    // the tracked names. The room's traffic replan removes the road sites
    // on the tiles it drops; a road already built decays.
    dropCtrlLeg() {
        const tracked = this.memory.metas;
        if (!tracked) return;
        const name = `rroad_${this.roomName}_ctrl`;
        for (const roomName in tracked) {
            if (!_.contains(tracked[roomName], name)) continue;
            const man = getMetaManager(roomName);
            man.deleteMeta(name);
            man.save();
            _.pull(tracked[roomName], name);
            if (!tracked[roomName].length) delete tracked[roomName];
            debug.log(this.name, "dropped the controller leg", name, "from", roomName);
        }
    }

    get wallName(): string {
        return `ctrlwall_${this.roomName}`;
    }

    get wall(): Meta_ctrlwall | null {
        return getMetaManager(this.roomName).getMeta(this.wallName) as Meta_ctrlwall | null;
    }

    // The controller wall, every tick the room is ours and in view: plan
    // it, open its door when the controller is about to go neutral, else
    // keep a builder on it while it is incomplete.
    keepWall(room: Room, ctrl: StructureController) {
        const meta = this.planWall(room, ctrl);
        if (!meta) return;
        if (ctrl.level <= 1 && ctrl.ticksToDowngrade <= kDoorTicks) {
            this.openDoor(room, meta, `RCL${ctrl.level} goes neutral in ${ctrl.ticksToDowngrade}`);
            return;
        }
        this.staffWall(room, ctrl, meta);
    }

    // Plan the ring once the remote's own metas are planned (a harvest
    // spot beside the controller keeps its tile, Meta_ctrlwall.make).
    planWall(room: Room, ctrl: StructureController): Meta_ctrlwall | null {
        const cur = this.wall;
        if (cur && cur.mem.xy === toXY(ctrl.pos)) return cur;
        if (!this.memory.metas) return null;
        const man = getMetaManager(this.roomName);
        const plan = Meta_ctrlwall.make(man, this.wallName, ctrl.pos, this.homeExits(room));
        man.setMeta(plan.meta);
        man.save();
        const door = plan.meta.door;
        debug.log(this.name, "controller wall planned: walls", plan.meta.getSites(STRUCTURE_WALL).length, "of", plan.tiles,
            "terrain", plan.terrain, "edge", plan.edge, "kept", plan.kept, "door", door === null ? "none" : coordsFromXY(door).join(","));
        return plan.meta;
    }

    // The exit tiles a creep from home comes in by; every exit when the
    // map knows no way home.
    homeExits(room: Room): RoomPosition[] {
        const home = this.getRoomName("home");
        const dir = home ? Game.map.findExit(room.name, home) : ERR_NO_PATH;
        const exits = dir > 0 ? room.find(dir as ExitConstant) : [];
        return exits.length ? exits : room.find(FIND_EXIT);
    }

    // Make sure the door tile holds no wall (and no wall site of ours):
    // true once it does not, or once the destroy is on its way. destroy()
    // answers ERR_BUSY while a hostile creep is in the room; the caller
    // comes back the next tick.
    openDoor(room: Room, meta: Meta_ctrlwall, why: string): boolean {
        const tiles = meta.getSites(STRUCTURE_WALL);
        if (!tiles.length) return true;
        const door = meta.door ?? tiles[0];
        const [x, y] = coordsFromXY(door);
        for (const site of room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y)) {
            if (site.my && site.structureType === STRUCTURE_WALL) site.remove();
        }
        const wall = meta.standing(room).get(door);
        if (!wall) return true;
        const err = wall.destroy();
        if (err === OK) {
            debug.log(this.name, "controller wall door opened at", x, y, ":", why);
            return true;
        }
        debug.log(this.name, "controller wall door at", x, y, "NOT opened:", err, err === ERR_BUSY ? "(hostile creeps in the room)" : "", why);
        return false;
    }

    // Walls of the ring missing or under their hits, counted every
    // kWallCountPace ticks (on the heap). A tile something other than a
    // road stands on never gets its wall and is not counted.
    private wallCounted = 0;
    private wallLeftN = 0;
    wallLeft(room: Room, meta: Meta_ctrlwall): number {
        if (this.wallCounted && Game.time - this.wallCounted < kWallCountPace) return this.wallLeftN;
        const standing = meta.standing(room);
        let left = 0;
        for (const xy of meta.getSites(STRUCTURE_WALL)) {
            const wall = standing.get(xy);
            if (wall) {
                if (wall.hits < kCtrlWallHits) left++;
                continue;
            }
            const [x, y] = coordsFromXY(xy);
            const taken = _.any(room.lookForAt(LOOK_STRUCTURES, x, y),
                s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART);
            if (!taken) left++;
        }
        this.wallCounted = Game.time;
        this.wallLeftN = left;
        return left;
    }

    // One graffiti while the ring has a wall to build or repair in a room
    // that can hold walls.
    staffWall(room: Room, ctrl: StructureController, meta: Meta_ctrlwall) {
        if (ctrl.level < kCtrlWallLevel || room.hostiles.length) return null;
        if (!this.wallLeft(room, meta)) return null;
        return this.nJobs(Graffiti, 1);
    }

    // The ring goes with the mission: open the door first (a room of ours
    // in view; a room we lost has nothing of ours to destroy), then take
    // the meta and its sites away. The walls already built stay. With the
    // door's wall still standing (ERR_BUSY) the meta stays too and run()
    // tries again every tick of the wind-down.
    dropWall() {
        const mem = this.cmem;
        const meta = this.wall;
        if (!meta) {
            delete mem.unwall;
            return;
        }
        const room = this.room;
        if (room?.controller?.my && !this.openDoor(room, meta, "winding down")) {
            mem.unwall = true;
            return;
        }
        delete mem.unwall;
        if (room) {
            for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) {
                if (site.structureType === STRUCTURE_WALL && meta.hasAny(STRUCTURE_WALL, toXY(site.pos))) site.remove();
            }
        }
        const man = getMetaManager(this.roomName);
        man.deleteMeta(meta.name);
        man.save();
        debug.log(this.name, "removed meta", meta.name);
    }

    windDown() {
        this.dropWall();
        super.windDown();
    }

    // Into another ClaimedRemote of the same room the ring carries over
    // (same meta name); into anything else it is dropped like a wind-down.
    evolve(cmd: string): Mission | null {
        const [type, room] = cmd.split(" ");
        if (type !== "ClaimedRemote" || room !== this.roomName) this.dropWall();
        return super.evolve(cmd);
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

    // " wall:<standing>/<planned> door:x,y", the door "(open)" without its wall.
    wallStatus(): string {
        const meta = this.wall;
        const room = this.room;
        if (!meta || !room) return "";
        const tiles = meta.getSites(STRUCTURE_WALL);
        const standing = meta.standing(room);
        const door = meta.door;
        const at = door === null ? "none" : coordsFromXY(door).join(",") + (standing.has(door) ? "" : "(open)");
        return ` wall:${standing.size}/${tiles.length} door:${at}`;
    }

    status(): string {
        const ctrl = this.room?.controller;
        let claim = " claim:?";
        if (ctrl) {
            if (ctrl.my) {
                const blocked = ctrl.upgradeBlocked ? ` blocked:${ctrl.upgradeBlocked}` : "";
                claim = ` rcl:${ctrl.level} downgrade:${ctrl.ticksToDowngrade}${this.needsUpkeep(ctrl) ? " upkeep" : ""}${blocked}${this.wallStatus()}`;
            } else if (ctrl.owner) {
                claim = ` owner:${ctrl.owner.username}`;
            } else {
                claim = ` unclaimed gcl:${this.ownedRooms}/${Game.gcl.level}`;
            }
        }
        return super.status() + claim;
    }
}
