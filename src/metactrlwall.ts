import { MetaStructure, MetaManager, MetaMem, MAXHITS, addMemStruct, registerMeta, roomLevel } from "metastruct";
import { coordsToXY, coordsFromXY, fromXY, toXY } from "Rewalker";

// The controller wall of a claimed remote (ClaimedRemote,
// ms.claimedremote.ts): a constructed wall on every tile beside the
// controller, so no creep can get next to it. attackController needs range
// 1, and a pair of 19-CLAIM creeps took W4N1's controller from RCL2 to
// RCL1 on one tick and from there to neutral, with nothing in the room to
// stop them (12 Nov 2026). Our own upkeep upgrades from range 3 and needs
// no tile beside it.
//
// A walled controller is closed to us as well, and a wall in a room that
// is no longer ours cannot be destroyed, only dismantled. So one tile of
// the ring is the door (mem.door): the wall the mission destroys before
// the controller goes neutral or the mission winds down
// (ClaimedRemote.openDoor), and the tile a claimer walks onto afterwards.
// The walls are kept low (kCtrlWallHits) for the same reason: whatever
// goes wrong, a creep with one WORK part is through in three minutes.
//
// Planned by the mission, not by a genesis flag; planMeta() gets null.
function noPlan() { return null; }

// Walls need RCL2 (CONTROLLER_STRUCTURES.constructedWall is 0 at RCL1).
export const kCtrlWallLevel = 2;
// What a controller wall is repaired to, in hits (Meta_ctrlwall.maxHits
// answers this many MAXHITS.Scale).
const kCtrlWallScale = 8;
export const kCtrlWallHits = kCtrlWallScale * MAXHITS.Scale;
// A complete ring is looked over again this often (findSite).
const kDonePace = 20;

// A plan and why tiles beside the controller got no wall.
export interface CtrlWallPlan {
    meta: Meta_ctrlwall
    // Tiles beside the controller, those that are terrain wall, those one
    // step from the room's edge (the game allows a wall there only with
    // terrain wall on the edge beside it), and those another meta keeps (a
    // standing spot or a structure other than a road: a harvester's
    // container next to the controller).
    tiles: number
    terrain: number
    edge: number
    kept: number
}

@registerMeta
export class Meta_ctrlwall extends MetaStructure {
    static plan = noPlan;

    // A wall on every tile beside `ctrl` that is not terrain wall and that
    // no other planned meta keeps for a standing spot or a structure other
    // than a road (a planned road under a wall is that leg's last tile and
    // costs nothing; a gap for it would be the way in). `exits`: where a
    // creep of ours comes into the room from; the door is the ring tile a
    // walk from the controller to the nearest of them starts on.
    static make(man: MetaManager, name: string, ctrl: RoomPosition, exits: RoomPosition[]): CtrlWallPlan {
        const mem: MetaMem = {
            name,
            xy: toXY(ctrl),
            color: COLOR_WHITE,
            priority: 0,
            structs: {},
            points: {},
        };
        const terrain = Game.map.getRoomTerrain(man.name);
        const plan: CtrlWallPlan = { meta: null as unknown as Meta_ctrlwall, tiles: 0, terrain: 0, edge: 0, kept: 0 };
        const others = man.planned().filter(m => m.name !== name);
        const kept: number[] = [];
        const walls: number[] = [];
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (!dx && !dy) continue;
                const x = ctrl.x + dx;
                const y = ctrl.y + dy;
                if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                plan.tiles++;
                if (terrain.get(x, y) & TERRAIN_MASK_WALL) { plan.terrain++; continue; }
                if (x < 2 || x > 47 || y < 2 || y > 47) { plan.edge++; continue; }
                const xy = coordsToXY(x, y);
                if (_.any(others, m => keeps(m, xy))) { plan.kept++; kept.push(xy); continue; }
                addMemStruct(mem, STRUCTURE_WALL, kCtrlWallLevel, xy);
                walls.push(xy);
            }
        }
        const door = pickDoor(ctrl, exits, walls, kept);
        if (door !== null) mem.door = door;
        plan.meta = new this(mem, man);
        return plan;
    }

    get door(): number | null {
        return this.mem.door ?? null;
    }

    // The ring is this meta's at every room level. Planned at RCL2, the
    // base answer disowns it at RCL1 (a controller knocked down a level,
    // the walls still standing), and the upkeep would then destroy a wall
    // standing where another plan wants a road (makeSite: only a blocker
    // some meta has at this level is protected, protectedBlocker).
    has(stype: BuildableStructureConstant, maxLvl: number, xy: number): boolean {
        return stype === STRUCTURE_WALL && this.hasAny(STRUCTURE_WALL, xy);
    }

    // Every wall of the ring is kept at kCtrlWallHits, whatever the room's
    // level.
    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (stype !== STRUCTURE_WALL || !this.hasAny(STRUCTURE_WALL, xy)) return MAXHITS.Unknown;
        return kCtrlWallScale as MAXHITS;
    }

    // The ring blocks nothing for a planner: a road leg to the controller
    // (Remote's ctrl leg ends at range 1) is planned as if it were not
    // there.
    fillMatrix(cm: CostMatrix) {
    }

    // A wall site on the first ring tile without a wall or a site. A road
    // or a rampart on the tile is no obstacle to a wall; anything else
    // there keeps its tile and is never answered as a blocker (makeSite
    // destroys what it is given). A pass that finds nothing to place is
    // remembered for kDonePace ticks, on the heap.
    private doneUntil = 0;
    findSite(stype: BuildableStructureConstant, room: Room, max: number = Number(roomLevel(room))): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (stype !== STRUCTURE_WALL || max < kCtrlWallLevel) return [null, null];
        if (Game.time < this.doneUntil) return [null, null];
        for (const xy of this.getSites(STRUCTURE_WALL)) {
            const pos = fromXY(xy, room.name);
            if (pos.lookFor(LOOK_CONSTRUCTION_SITES).length) continue;
            if (_.any(pos.lookFor(LOOK_STRUCTURES), s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)) continue;
            return [pos, null];
        }
        this.doneUntil = Game.time + kDonePace;
        return [null, null];
    }

    // The ring's walls standing in `room`, by tile.
    standing(room: Room): Map<number, StructureWall> {
        const found = new Map<number, StructureWall>();
        for (const xy of this.getSites(STRUCTURE_WALL)) {
            const wall = _.find(fromXY(xy, room.name).lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_WALL);
            if (wall) found.set(xy, wall as StructureWall);
        }
        return found;
    }
}

// Does the meta keep the tile for something a wall would be in the way of:
// a standing spot, or a planned structure other than a road or a rampart.
function keeps(meta: MetaStructure, xy: number): boolean {
    if (_.any(meta.mem.points, p => p === xy)) return true;
    return _.any(meta.mem.structs, (lvls, stype) =>
        stype !== STRUCTURE_ROAD && stype !== STRUCTURE_RAMPART && _.any(lvls!, xys => _.contains(xys!, xy)));
}

// The door: the last ring tile of a walk from the controller to the nearest
// of `exits` (where it leaves the ring: a first tile in a pocket behind
// another ring tile would open nothing), over terrain alone (the structures
// in the way are the ring itself and roads), the tiles other metas keep
// left out so the door is one of the walls. With no such walk (no exits given, or the
// controller sits in a pocket the kept tiles close), the first wall with
// open ground beside it that is not itself beside the controller; else the
// first wall; null without walls.
function pickDoor(ctrl: RoomPosition, exits: RoomPosition[], walls: number[], kept: number[]): number | null {
    if (!walls.length) return null;
    if (exits.length) {
        const cm = new PathFinder.CostMatrix();
        for (const xy of kept) {
            const [x, y] = coordsFromXY(xy);
            cm.set(x, y, 0xFF);
        }
        const found = PathFinder.search(ctrl, exits.map(pos => ({ pos, range: 0 })), {
            maxRooms: 1,
            maxOps: 4000,
            roomCallback: name => name === ctrl.roomName ? cm : false,
        });
        const last = _.findLast(found.path, pos => pos.inRangeTo(ctrl, 1));
        if (last && !found.incomplete && _.contains(walls, toXY(last))) return toXY(last);
    }
    const terrain = Game.map.getRoomTerrain(ctrl.roomName);
    const open = _.find(walls, xy => {
        const [x, y] = coordsFromXY(xy);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 1 || nx > 48 || ny < 1 || ny > 48) continue;
                if (ctrl.inRangeTo(nx, ny, 1)) continue;
                if (!(terrain.get(nx, ny) & TERRAIN_MASK_WALL)) return true;
            }
        }
        return false;
    });
    return open ?? walls[0];
}
