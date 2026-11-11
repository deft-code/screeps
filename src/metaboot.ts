import { FlagExtra, createFlagAt } from "flag";
import {
    MAXHITS, MetaStructure, MetaManager, MetaMem, PlanLevel, addMemStruct, addMemRetire, calcRole,
    getMetaManager, kAllLvls, registerMeta, roomLevel, storageOrParent,
} from "metastruct";
import { TrafficMem, kOrigin, kTrafficLevel } from "metatraffic";
import { coordsFromXY, coordsToXY, fromXY, toXY } from "Rewalker";
import { RoomIntel } from "intel";
import * as debug from "debug";

// Metas for booting a room that has no hub yet (Nov 2026, first room W5N1):
//
//   spawnsrc_<genesis>  on a source: the room's first spawn, a tower and
//                       extensions packed around a drop-mining spot, worked
//                       by a Spawnminer (job.spawnminer.ts) with no MOVE.
//   dumper_<genesis>    on the controller: the storage where energy carried
//                       in is dumped, and the upgrade spots beside it.
//   placeExtns()        extension fields (extna child flags) on the open
//                       ground nearest the spawnminer, found by fleeing from
//                       walls and plans as the 2017 planner.ts did.
//
// Flag workflow as for every meta (docs/metastruct.md): genesis flag on the
// tile the dumper's storage will take (Meta_dumper.site answers it blind),
// the three child flags, YELLOW, GREEN; then placeExtns and YELLOW, GREEN
// again. layoutBoot() makes the flags.

// Swamp tiles of the boot metas' roads are built from this level, a level
// before the plain ones (kTrafficLevel): a swamp tile costs a walker five
// times a plain one.
const kSwampLevel = 2;

// ---- Flee: the 2017 planner's way of finding open ground (planner.ts
// BasePlan.findPath). One PathFinder search in flee mode from `from`: every
// terrain wall, every exit tile and every tile in `avoid` is a goal to get
// out of range of, so the path ends on the nearest tile clear of them all.

interface FleeOpts {
    // The end tile is at least this far from `from`.
    from: number
    // ... from every terrain wall (2 = one clear tile between).
    wall: number
    // ... from every exit tile.
    exit: number
    // ... from every tile in `avoid`.
    avoidRange: number
    avoid: number[]
    // Tiles the path may not cross.
    block: number[]
    // Terrain walls further than this from `from` are left out of the
    // goals (0 = every wall in the room).
    radius: number
}

const kFleeOps = 8000;
// Mild preference for dry ground: a tie between a plain and a swamp site
// goes to the plain one.
const kFleePlain = 2;
const kFleeSwamp = 3;

export function fleePath(roomName: string, from: RoomPosition, opts: FleeOpts): PathFinderPath {
    const t = Game.map.getRoomTerrain(roomName);
    const goals: { pos: RoomPosition, range: number }[] = [{ pos: from, range: opts.from }];
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            const edge = x === 0 || y === 0 || x === 49 || y === 49;
            const wall = !!(t.get(x, y) & TERRAIN_MASK_WALL);
            if (!wall && !edge) continue;
            const far = opts.radius > 0 && Math.max(Math.abs(x - from.x), Math.abs(y - from.y)) > opts.radius;
            if (wall) {
                if (!far) goals.push({ pos: new RoomPosition(x, y, roomName), range: opts.wall });
            } else {
                goals.push({ pos: new RoomPosition(x, y, roomName), range: opts.exit });
            }
        }
    }
    for (const xy of opts.avoid) goals.push({ pos: fromXY(xy, roomName), range: opts.avoidRange });
    const cm = new PathFinder.CostMatrix();
    for (const xy of opts.block) {
        const [x, y] = coordsFromXY(xy);
        cm.set(x, y, 0xFF);
    }
    return PathFinder.search(from, goals, {
        flee: true,
        plainCost: kFleePlain,
        swampCost: kFleeSwamp,
        maxRooms: 1,
        maxOps: kFleeOps,
        roomCallback: name => name === roomName ? cm : false,
    });
}

// Every tile the room's saved metas plan a structure on (roads included
// with `roads`) or keep as a standing spot, the meta named `except` left out.
function plannedTiles(man: MetaManager, roads: boolean, except = ""): number[] {
    const out = new Set<number>();
    for (const meta of man.planned()) {
        if (meta.name === except) continue;
        _.forEach(meta.mem.points, xy => { out.add(xy); });
        _.forEach(meta.mem.structs, (lvls, stype) => {
            if (stype === STRUCTURE_RAMPART) return;
            if (stype === STRUCTURE_ROAD && !roads) return;
            _.forEach(lvls!, xys => xys!.forEach(xy => out.add(xy)));
        });
    }
    return Array.from(out);
}

// The free (not terrain wall, not on the room edge) tiles beside x,y.
function freeNeighbours(roomName: string, x: number, y: number): RoomPosition[] {
    const t = Game.map.getRoomTerrain(roomName);
    const out: RoomPosition[] = [];
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 1 || nx > 48 || ny < 1 || ny > 48) continue;
            if (t.get(nx, ny) & TERRAIN_MASK_WALL) continue;
            out.push(new RoomPosition(nx, ny, roomName));
        }
    }
    return out;
}

// ---- spawnsrc

const kSpawnsrcPriority = 103;
const kSpawnLevel: PlanLevel = 1;
const kSpawnContainerLevel: PlanLevel = 1;
// The spawnminer fills these itself, so they are the cheapest extensions of
// the room and its first.
const kSpawnExtensionLevel: PlanLevel = 2;
const kSpawnTowerLevel: PlanLevel = 3;
const kSpawnRampartLevel: PlanLevel = 4;

// A source worked by a creep that cannot move (job.spawnminer.ts). Flag on
// the source. The miner's spot is the free tile beside the source with the
// most free tiles around it (a tie goes to the cheaper walk to the storage,
// or the genesis flag standing in for it; child flag RED takes the second
// best, PURPLE the third). Around the spot:
//
//   - the access tile, the first step of the spot's path to the storage: a
//     road, kept free so haulers reach the container;
//   - the spawn (RCL1), on the tile with the most room to hatch other creeps
//     into; it hatches the miner straight onto the spot (Spawnminer names the
//     direction) and every other creep anywhere else (spawnDirections);
//   - a tower (RCL3);
//   - extensions (RCL2) on every tile left.
//
// The spot holds a container (RCL1, held back below RCL3 until the spawn
// stands, as Meta_asrc's; the miner lays the site itself) and is the point
// `spawnsrc`. targetid() = the source. Ramparts over the spawn and tower from
// RCL4. Traffic: origin -> beside the spot (the access tile), and the access
// tile -> every extension field of the room, swamp tiles a level early.
@registerMeta
export class Meta_spawnsrc extends MetaStructure {
    static plan(f: FlagExtra, man: MetaManager) {
        const storep = storageOrParent(f, man);
        if (!storep) return null;
        const roomName = man.name;
        const taken = new Set(plannedTiles(man, false, f.self));
        const open = (p: RoomPosition) => !taken.has(toXY(p));
        const cm = man.getMatrix([f.self]);

        // Candidate spots, best first.
        const cands = freeNeighbours(roomName, f.pos.x, f.pos.y).filter(open).map(pos => {
            const around = freeNeighbours(roomName, pos.x, pos.y).filter(open);
            const ret = man.path(cm, pos, [{ pos: storep, range: 1 }]);
            return { pos, around, cost: ret.incomplete ? Infinity : ret.cost, path: ret.path };
        }).filter(c => c.around.length >= 2 && c.path.length > 0);
        if (!cands.length) {
            f.log("spawnsrc: no tile beside the source with room for an access tile and a spawn");
            return null;
        }
        const sorted = _.sortBy(cands, c => -c.around.length * 100000 + Math.min(c.cost, 99999));
        let rank = 0;
        if (f.secondaryColor === COLOR_RED) rank = 1;
        if (f.secondaryColor === COLOR_PURPLE) rank = 2;
        const pick = sorted[Math.min(rank, sorted.length - 1)];
        const spot = pick.pos;

        // The access tile: the path's first step when it is one of the
        // spot's neighbours, else the neighbour nearest the storage.
        const first = pick.path[0];
        const access = _.find(pick.around, p => p.isEqualTo(first)) || _.min(pick.around, p => p.getRangeTo(storep));
        const rest = pick.around.filter(p => !p.isEqualTo(access));

        // The spawn: the tile with the most tiles to hatch onto besides the
        // spot (free, unplanned, and not one of the tiles this meta fills).
        const filled = new Set(rest.map(toXY));
        const hatch = (p: RoomPosition) => freeNeighbours(roomName, p.x, p.y)
            .filter(q => open(q) && !q.isEqualTo(spot) && !filled.has(toXY(q))).length;
        const bySpawn = _.sortBy(rest, p => -hatch(p) * 100 + p.getRangeTo(access));
        const spawn = bySpawn[0];
        if (!hatch(spawn)) {
            f.log("spawnsrc: the spawn at", spawn, "would have no tile to hatch onto");
            return null;
        }
        // The tower takes the tile worst for hatching; extensions the rest.
        const tower = bySpawn.length > 1 ? _.last(bySpawn) : null;

        const mem = MetaStructure.makeMem(f);
        mem.priority = kSpawnsrcPriority;
        mem.points[calcRole(mem.name)] = toXY(spot);
        addMemStruct(mem, STRUCTURE_CONTAINER, kSpawnContainerLevel, toXY(spot));
        addMemStruct(mem, STRUCTURE_ROAD, kAllLvls, toXY(access));
        addMemStruct(mem, STRUCTURE_SPAWN, kSpawnLevel, toXY(spawn));
        addMemStruct(mem, STRUCTURE_RAMPART, kSpawnRampartLevel, toXY(spawn));
        if (tower) {
            addMemStruct(mem, STRUCTURE_TOWER, kSpawnTowerLevel, toXY(tower));
            addMemStruct(mem, STRUCTURE_RAMPART, kSpawnRampartLevel, toXY(tower));
        }
        for (const p of bySpawn.slice(1, -1)) addMemStruct(mem, STRUCTURE_EXTENSION, kSpawnExtensionLevel, toXY(p));
        f.log("spawnsrc: spot", spot, "access", access, "spawn", spawn, "tower", tower, "extensions", Math.max(0, bySpawn.length - 2));
        return new this(mem, man);
    }

    // The container waits for the spawn below RCL3 (Meta_asrc's rule: the
    // room's first energy goes into the spawn).
    findSite(stype: BuildableStructureConstant, room: Room, max?: number): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (stype === STRUCTURE_CONTAINER && roomLevel(room) < 3 &&
            !room.findStructs(STRUCTURE_SPAWN).length) return [null, null];
        return super.findSite(stype, room, max);
    }

    // The miner's tile.
    get spot(): RoomPosition {
        return fromXY(this.myspot, this.manager.name);
    }

    get spawnPos(): RoomPosition | null {
        const xy = this.getSite(STRUCTURE_SPAWN);
        return xy === null ? null : fromXY(xy, this.manager.name);
    }

    // The spawn, once it stands and is ours.
    get spawn(): StructureSpawn | null {
        const pos = this.spawnPos;
        if (!pos || !this.room) return null;
        const s = _.find(pos.lookFor(LOOK_STRUCTURES), st => st.structureType === STRUCTURE_SPAWN) as StructureSpawn | undefined;
        return s?.my ? s : null;
    }

    // Every creep but the miner hatches off the spot: the free tiles around
    // the spawn that this meta leaves unbuilt (the access road counts).
    spawnDirections(spawn: StructureSpawn): DirectionConstant[] | undefined {
        const spot = this.myspot;
        const dirs = freeNeighbours(spawn.pos.roomName, spawn.pos.x, spawn.pos.y)
            .filter(p => toXY(p) !== spot && !_.any(this.mem.structs, (lvls, stype) =>
                stype !== STRUCTURE_ROAD && stype !== STRUCTURE_RAMPART && _.any(lvls!, xys => _.contains(xys!, toXY(p)))))
            .map(p => spawn.pos.getDirectionTo(p));
        return dirs.length ? dirs : undefined;
    }

    // The origin's road to beside the spot, and one from the access tile to
    // every extension field of the room (Meta_extna/b/c, to the edge of
    // its template as the field's own entry): the haulers that fill the
    // fields load at this meta's container, and the fields' own entries
    // only tie them to the origin, which in a boot layout is the dumper's
    // storage at the other end of the room.
    traffic(): TrafficMem[] {
        const spot = this.myspot;
        if (!spot) return [];
        const out: TrafficMem[] = [{ src: kOrigin, dest: spot, range: 1, rcl: kTrafficLevel, swamp: kSwampLevel }];
        const access = this.getSite(STRUCTURE_ROAD);
        if (access === null) return out;
        for (const meta of this.manager.metas) {
            const radius = kFieldRadius[meta.role];
            if (!radius) continue;
            out.push({ src: access, dest: meta.mem.xy, range: radius, rcl: kTrafficLevel, swamp: kSwampLevel });
        }
        return out;
    }

    targetid<S extends AnyStructure>(): Id<S> {
        const room = this.room;
        if (!room) return super.targetid<S>();
        const [x, y] = coordsFromXY(this.mem.xy);
        const src = _.first(room.lookForAt(LOOK_SOURCES, x, y));
        if (!src) return super.targetid<S>();
        return src.id as unknown as Id<S>;
    }

    spawnEnergyFirst() {
        return this.getSpawnEnergies();
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcStructHits(stype, xy, rcl) ||
            this.calcRampBldgHits([STRUCTURE_SPAWN, STRUCTURE_TOWER], xy, rcl);
    }
}

// ---- dumper

// The storage keeps this far from the controller: one tile out of upgrade
// range, so the tiles between are the upgrade spots.
const kDumperRange = 4;
// ... and this far from terrain walls: one clear tile on every side, so
// carriers reach it from anywhere and it plugs no corridor.
const kDumperWall = 2;
const kDumperExit = 5;
// Terrain walls further than this from the controller are no concern.
const kDumperRadius = 12;
const kStorageLevel: PlanLevel = 4;
// Until the storage: containers on the storage tile and the first upgrade
// spot, where carriers dump and the upgraders draw.
const kDumperContainerLevel: PlanLevel = 1;
// The spot's container is retired (left to decay) once the storage has had
// a level to get built.
const kDumperRetire = 5;
// At most this many upgrade spots.
const kMaxCtrlSpots = 4;

// The dumping ground of a room fed from outside (fedexes, a remote's
// truckers): a storage as near the controller as upgraders can share with
// it. Flag on the controller. One flee search (fleePath) from the
// controller to the nearest tile kDumperRange (4) from it with a clear tile
// between it and every terrain wall: that tile is the storage (RCL4). The
// third tile of the path, in upgrade range and (when the path is the usual
// four tiles) beside the storage, is the `ctrl` spot of the Ctrl job
// (job.ctrl.ts), which draws from the storage and upgrades without a step.
// The other tiles beside the storage within upgrade range are spots
// `ctrl2`, `ctrl3`, ... for more Ctrl creeps (MetaManager.getSpots), as
// long as creeps standing on all of them still leave a way from the
// controller to the storage (child flag RED: all of them regardless).
//
// Below RCL4 a container on the storage tile (no longer offered from RCL4;
// the upkeep destroys it for the storage site, see early()) and one on the
// `ctrl` spot (retired at RCL5) take what is carried in. The storage is the room's
// traffic origin, so every other meta's road starts here; this meta's own
// entry is the spot's.
@registerMeta
export class Meta_dumper extends MetaStructure {
    // The path the plan is cut from, or null: from the controller (the
    // room's, else intel's, else `at`) to the storage tile.
    static site(man: MetaManager, at: RoomPosition, except = ""): { ctrl: RoomPosition, path: RoomPosition[] } | null {
        const ctrl = Game.rooms[man.name]?.controller?.pos || RoomIntel.get(man.name)?.ctrlPos || at;
        const ret = fleePath(man.name, ctrl, {
            from: kDumperRange, wall: kDumperWall, exit: kDumperExit, radius: kDumperRadius,
            avoid: [], avoidRange: 0, block: plannedTiles(man, false, except),
        });
        if (ret.incomplete || ret.path.length < 3) {
            debug.log(man.name, "dumper: no site", kDumperRange, "from", ctrl, "path", ret.path.length, ret.incomplete ? "incomplete" : "");
            return null;
        }
        return { ctrl, path: ret.path };
    }

    static plan(f: FlagExtra, man: MetaManager) {
        const site = Meta_dumper.site(man, f.pos, f.self);
        if (!site) return null;
        const { ctrl, path } = site;
        const storage = _.last(path);
        const spot = path[2];
        const mem = MetaStructure.makeMem(f);
        addMemStruct(mem, STRUCTURE_STORAGE, kStorageLevel, toXY(storage));
        addMemStruct(mem, STRUCTURE_CONTAINER, kDumperContainerLevel, toXY(storage));
        addMemStruct(mem, STRUCTURE_CONTAINER, kDumperContainerLevel, toXY(spot));
        addMemRetire(mem, toXY(spot), kDumperRetire);
        mem.points["ctrl"] = toXY(spot);
        if (!spot.isNearTo(storage)) f.log("dumper: ctrl spot", spot, "is not beside the storage", storage);

        // More upgrade spots beside the storage, nearest the controller
        // first, each kept only while a walker can still get from the
        // controller's side to the storage past every spot taken.
        const extra = _.sortBy(freeNeighbours(man.name, storage.x, storage.y)
            .filter(p => p.inRangeTo(ctrl, 3) && !p.isEqualTo(spot)), p => p.getRangeTo(ctrl));
        const spots = [spot];
        const blocked = plannedTiles(man, false, f.self);
        // Child flag RED: every such tile is a spot, even when creeps on all
        // of them wall the storage off from the controller's side (a walker
        // then has to bump one aside).
        const pack = f.secondaryColor === COLOR_RED;
        for (const p of extra) {
            if (spots.length >= kMaxCtrlSpots) break;
            if (!pack && !Meta_dumper.passable(man.name, path[0], storage, [...spots, p], blocked)) continue;
            spots.push(p);
            mem.points["ctrl" + spots.length] = toXY(p);
        }
        f.log("dumper: storage", storage, "ctrl spots", spots.join(" "));
        return new this(mem, man);
    }

    // Can a creep walk from `from` to beside `to` with `spots` occupied?
    static passable(roomName: string, from: RoomPosition, to: RoomPosition, spots: RoomPosition[], blocked: number[]): boolean {
        const cm = new PathFinder.CostMatrix();
        for (const xy of blocked) {
            const [x, y] = coordsFromXY(xy);
            cm.set(x, y, 0xFF);
        }
        for (const p of spots) cm.set(p.x, p.y, 0xFF);
        if (_.any(spots, p => p.isEqualTo(from))) return true;
        const ret = PathFinder.search(from, [{ pos: to, range: 1 }], {
            maxRooms: 1, maxOps: 2000, plainCost: 1, swampCost: 1,
            roomCallback: name => name === roomName ? cm : false,
        });
        return !ret.incomplete;
    }

    // The storage tile's container belongs to the levels below the
    // storage's. MetaMem.retire is per tile and would retire the storage
    // with it, so from kStorageLevel on the container is simply no longer
    // this meta's: not offered as a site, not kept by has() or maxHits().
    // The upkeep then finds it blocking the storage site and destroys it
    // (MetaManager.makeSite); what it held stays in the ruin.
    private early(stype: BuildableStructureConstant, xy: number, rcl: number): boolean {
        return stype === STRUCTURE_CONTAINER && rcl >= Number(kStorageLevel) && xy === this.getSite(STRUCTURE_STORAGE);
    }

    findSite(stype: BuildableStructureConstant, room: Room, max: number = Number(roomLevel(room))): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (stype !== STRUCTURE_CONTAINER || max < Number(kStorageLevel)) return super.findSite(stype, room, max);
        return this.findXys(this.getSites(STRUCTURE_CONTAINER).filter(xy => !this.early(stype, xy, max)), stype, room);
    }

    has(stype: BuildableStructureConstant, maxLvl: number, xy: number): boolean {
        if (this.early(stype, xy, maxLvl)) return false;
        return super.has(stype, maxLvl, xy);
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (this.early(stype, xy, rcl)) return MAXHITS.Unknown;
        return super.maxHits(stype, xy, rcl);
    }

    // The containers are where everything carried in lands, and the room's
    // site order puts containers after every extension: ask for them as
    // soon as the room has a spawn, until the storage's level.
    urgent(room: Room): BuildableStructureConstant[] {
        if (roomLevel(room) >= kStorageLevel || !room.findStructs(STRUCTURE_SPAWN).length) return [];
        return [STRUCTURE_CONTAINER];
    }

    // Plans of the first day retired the storage tile (and so the storage).
    migrate(): boolean {
        const xy = this.getSite(STRUCTURE_STORAGE);
        if (xy === null || this.mem.retire?.[xy] === undefined) return false;
        delete this.mem.retire[xy];
        return true;
    }

    traffic(): TrafficMem[] {
        const spot = this.mem.points["ctrl"];
        if (!spot) return [];
        return [{ src: kOrigin, dest: spot, range: 1, rcl: kTrafficLevel, swamp: kSwampLevel }];
    }
}

// ---- extension fields by flee

// Half-width of each extension field template (Meta_extna/b/c, metastruct.ts).
const kFieldRadius: { [role: string]: number } = { extna: 1, extnb: 2, extnc: 3 };
const kFieldExit = 4;

// Console: place `n` extension-field child flags of `role` (extna: 3x3 with
// 5 extensions) for the genesis flag `genesis`, each on the open ground
// nearest the spawnminer's spot (the storage site, then the genesis flag,
// in a room without a spawnsrc): one flee search per field from that tile,
// clear of every terrain wall, of every tile a saved meta or the traffic
// plan claims and of the fields placed before it, as the 2017 planner's
// findExtn did. The flags are GREY children (extna1_<genesis>, ...): set
// the genesis YELLOW to plan them and GREEN to save, as for any child.
//
//   placeExtns('Calm', 6)       (console global, main.ts)
export function placeExtns(genesis: string, n = 1, role = "extna"): string {
    const flag = Game.flags[genesis] as FlagExtra | undefined;
    const radius = kFieldRadius[role];
    if (!flag) return `no flag ${genesis}`;
    if (!radius) return `no extension field role ${role}`;
    const roomName = flag.pos.roomName;
    const man = getMetaManager(roomName);
    const from = man.getSpot("spawnsrc") || man.getSite(STRUCTURE_STORAGE) || flag.pos;
    const avoid = plannedTiles(man, true);
    // Child flags of fields not planned yet count as their footprint.
    const footprint = (pos: RoomPosition, r: number) => {
        for (let dx = -r; dx <= r; dx++) {
            for (let dy = -r; dy <= r; dy++) avoid.push(coordsToXY(pos.x + dx, pos.y + dy));
        }
    };
    for (const child of _.values<FlagExtra>(Game.flags)) {
        if (child.pos.roomName !== roomName || child.parentName !== genesis) continue;
        const r = kFieldRadius[calcRole(child.self)];
        if (r && !man.getMeta(child.self)) footprint(child.pos, r);
    }
    const placed: string[] = [];
    let k = 1;
    for (let i = 0; i < n; i++) {
        const ret = fleePath(roomName, from, {
            from: radius + 2, wall: radius + 1, exit: radius + kFieldExit, radius: 0,
            avoid, avoidRange: radius + 1, block: plannedTiles(man, false),
        });
        if (ret.incomplete || !ret.path.length) {
            placed.push(`(no room for field ${i + 1}: ${ret.path.length} steps${ret.incomplete ? ", incomplete" : ""})`);
            break;
        }
        const pos = _.last(ret.path);
        while (Game.flags[flag.childName(role + k)] || man.getMeta(role + k)) k++;
        const name = flag.childName(role + k);
        const err = createFlagAt(roomName, pos.x, pos.y, name, COLOR_GREY, COLOR_GREY);
        placed.push(`${name}@${pos.x},${pos.y}${typeof err === "string" ? "" : " ERR " + err}`);
        footprint(pos, radius);
        k++;
    }
    return `${roomName} from ${from.x},${from.y}: ${placed.join(" ")}`;
}

// Console: the flags of a boot layout in `roomName`, vision or not: the
// genesis flag `genesis` on the dumper's storage tile (so the source metas
// plan toward it in the same YELLOW pass), dumper_ on the controller,
// spawnsrc_ on the source at x,y and bsrc_ on the room's other source.
// Sources and controller come from the room, else from intel.
//
//   layoutBoot('W5N1', 'Calm', 24, 39)   (console global)
export function layoutBoot(roomName: string, genesis: string, x: number, y: number): string {
    if (Game.flags[genesis]) return `flag ${genesis} exists`;
    const room = Game.rooms[roomName];
    const intel = RoomIntel.get(roomName);
    const ctrl = room?.controller?.pos || intel?.ctrlPos;
    const srcs = room ? room.find(FIND_SOURCES).map(s => s.pos) : (intel?.srcPos || []);
    if (!ctrl) return `no controller known in ${roomName}`;
    const src = _.find(srcs, p => p.x === x && p.y === y);
    if (!src) return `no source at ${x},${y}; sources: ${srcs.map(p => p.x + "," + p.y).join(" ")}`;
    const site = Meta_dumper.site(getMetaManager(roomName), ctrl);
    if (!site) return `no dumper site in ${roomName}`;
    const storage = _.last(site.path);
    const out: string[] = [];
    const make = (name: string, pos: RoomPosition, c1: ColorConstant, c2: ColorConstant) => {
        const err = createFlagAt(roomName, pos.x, pos.y, name, c1, c2);
        out.push(`${name}@${pos.x},${pos.y}${typeof err === "string" ? "" : " ERR " + err}`);
    };
    make(genesis, storage, COLOR_ORANGE, COLOR_CYAN);
    make(`dumper_${genesis}`, ctrl, COLOR_GREY, COLOR_GREY);
    make(`spawnsrc_${genesis}`, src, COLOR_GREY, COLOR_GREY);
    const other = _.find(srcs, p => !p.isEqualTo(src));
    if (other) make(`bsrc_${genesis}`, other, COLOR_GREY, COLOR_GREY);
    return out.join(" ");
}
