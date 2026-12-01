import { FlagExtra, createFlagAt } from "flag";
import {
    MAXHITS, MetaStructure, MetaManager, MetaMem, PlanLevel, addMemStruct, addMemRetire, calcRole,
    getMetaManager, kAllLvls, legend, makeTemplate, metaClass, registerMeta, roomLevel, rotate, setGenesisPlacers,
    storageOrParent, TrafficNode,
} from "metastruct";
import { TrafficMem, kOrigin, kTrafficLevel } from "metatraffic";
import { coordsFromXY, coordsToXY, fromXY, toXY } from "Rewalker";
import { RoomIntel } from "intel";
import * as debug from "debug";

// Metas for booting a room that has no hub yet (Nov 2026, first room W5N1):
//
//   spawnsrc_<genesis>  on the spawn (put it on a source and the planner
//                       moves it): the room's first spawn, a tower and
//                       extensions packed around a drop-mining spot, worked
//                       by a Spawnminer (job.spawnminer.ts) with no MOVE.
//   dumper_<genesis>    on the storage (put it on the controller and the
//                       planner moves it): the storage where energy carried
//                       in is dumped, and the upgrade spots beside it.
//   placeExtns()        extension fields (extna child flags) on the open
//                       ground nearest the spawnminer, found by fleeing from
//                       walls and plans as the 2017 planner.ts did.
//   boost_<genesis>     the boost pad (Nov 2026): a lab, the terminal, the
//                       second tower and roads, placed by flee
//                       from the storage with placeBoost() (optboost.ts
//                       runs it).
//   placeWhite()        any child flag coloured WHITE (Nov 2026): moved by
//                       flee from the genesis flag, its room taken from its
//                       class (MetaStructure.placeRadius), and recoloured.
//   placeBestExtn()     the child flag of the extension field (extna, extnb
//                       or extnc) whose flee from the genesis flag is
//                       shortest less its radius; genesis PURPLE runs it.
//
// Flag workflow as for every meta (docs/metastruct.md): genesis flag on the
// tile the dumper's storage will take (Meta_dumper.site answers it blind),
// the three child flags, YELLOW, GREEN; then placeExtns and YELLOW, GREEN
// again. layoutBoot() makes the flags.

// Swamp tiles of the boot metas' roads are built from this level, a level
// before the plain ones (kTrafficLevel): a swamp tile costs a walker five
// times a plain one.
const kSwampLevel = 2;

// What the boot metas' ramparts (over the spawn, the towers, the pad's lab
// and terminal) are repaired to, in MAXHITS units of 1000 hits: 100k. The
// stock ladder (MetaStructure.calcRclHits) asks for 1M at RCL5 and 5M at
// RCL6, and W5N1's pioneers spent their time and the room's energy on five
// ramparts at 2.8M (14 Nov 2026) while the room was still being built. A
// room that outgrows its boot layout gets its walls from the metas planned
// then; ramparts already over the cap are left to decay to it.
const kBootRampHits = 100;

function capBootRamp(mh: MAXHITS): MAXHITS {
    return mh > kBootRampHits ? kBootRampHits : mh;
}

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

// The room's source tiles: from the room, else (blind) from intel.
function sourcePositions(roomName: string): RoomPosition[] {
    const room = Game.rooms[roomName];
    if (room) return room.find(FIND_SOURCES).map(s => s.pos);
    return RoomIntel.get(roomName)?.srcPos || [];
}

// Move a saved meta's child flag (<meta>_<genesis>) to `pos`, when both
// exist; for migrate(), which re-anchors metas saved before their flag
// stood where it does now.
function moveMetaFlag(meta: MetaStructure, pos: RoomPosition) {
    const genesis = meta.manager.memory.name;
    const flag = genesis ? Game.flags[`${meta.name}_${genesis}`] : undefined;
    if (flag && !flag.pos.isEqualTo(pos)) flag.setPosition(pos);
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

// One way to lay a spawnsrc out around a source.
interface SpawnsrcLayout {
    source: RoomPosition
    spot: RoomPosition
    access: RoomPosition
    spawn: RoomPosition
    tower: RoomPosition | null
    extensions: RoomPosition[]
    // Lower is better: more free tiles around the spot, then a cheaper walk
    // to the storage.
    score: number
}

// A source worked by a creep that cannot move (job.spawnminer.ts). The flag
// stands on the SPAWN (the meta's anchor); the source is kept in mem.src.
//
// Placing it: put the child flag on a source. The planner then lays the
// meta out by itself and moves the flag onto the spawn tile it chose: the
// miner's spot is the free tile beside the source with the most free tiles
// around it (a tie goes to the cheaper walk to the storage, or the genesis
// flag standing in for it; child flag RED takes the second best layout,
// PURPLE the third), and the spawn takes the tile beside the spot with the
// most room to hatch other creeps into. Moving the flag afterwards replans
// with the flag's tile as the spawn: it must have a tile beside it that
// also touches a source (the spot), else the plan fails and says so.
//
// Around the spot:
//   - the access tile, the first step of the spot's path to the storage: a
//     road, kept free so haulers reach the container;
//   - the spawn (RCL1); it hatches the miner straight onto the spot
//     (Spawnminer names the direction) and every other creep anywhere else
//     (spawnDirections);
//   - a tower (RCL3);
//   - extensions (RCL2) on every tile left.
//
// The spot holds a container (RCL1, held back below RCL3 until the spawn
// stands, as Meta_asrc's; the miner lays the site itself) and is the point
// `spawnsrc`. targetid() = the source. Ramparts over the spawn and tower from
// RCL4. Traffic: a root at the spot (roads come to beside it: the access
// tile), swamp tiles a level early.
@registerMeta
export class Meta_spawnsrc extends MetaStructure {
    // Every layout around `source`, with the spawn on `fixed` when given.
    static layouts(man: MetaManager, self: string, source: RoomPosition, storep: RoomPosition, fixed: RoomPosition | null): SpawnsrcLayout[] {
        const roomName = man.name;
        const taken = new Set(plannedTiles(man, false, self));
        const open = (p: RoomPosition) => !taken.has(toXY(p));
        const cm = man.getMatrix([self]);
        const out: SpawnsrcLayout[] = [];
        for (const spot of freeNeighbours(roomName, source.x, source.y).filter(open)) {
            if (fixed && (!spot.isNearTo(fixed) || spot.isEqualTo(fixed))) continue;
            const around = freeNeighbours(roomName, spot.x, spot.y).filter(open);
            const ret = man.path(cm, spot, [{ pos: storep, range: 1 }]);
            if (ret.incomplete || !ret.path.length) continue;
            // The access tile: the path's first step when it is a free
            // neighbour of the spot (and not the fixed spawn), else the
            // neighbour nearest the storage.
            const first = ret.path[0];
            const candidates = around.filter(p => !fixed || !p.isEqualTo(fixed));
            if (!candidates.length) continue;
            const access = _.find(candidates, p => p.isEqualTo(first)) || _.min(candidates, p => p.getRangeTo(storep));
            const rest = around.filter(p => !p.isEqualTo(access));
            if (!rest.length) continue;
            // The spawn: the tile with the most tiles to hatch onto besides
            // the spot (free, unplanned, and not one this meta fills).
            const filled = new Set(rest.map(toXY));
            const hatch = (p: RoomPosition) => freeNeighbours(roomName, p.x, p.y)
                .filter(q => open(q) && !q.isEqualTo(spot) && !filled.has(toXY(q))).length;
            const byHatch = _.sortBy(rest, p => -hatch(p) * 100 + p.getRangeTo(access));
            const spawn = fixed ? _.find(rest, p => p.isEqualTo(fixed)) : byHatch[0];
            if (!spawn || !hatch(spawn)) continue;
            // The tower takes the tile worst for hatching; extensions the rest.
            const others = byHatch.filter(p => !p.isEqualTo(spawn));
            const tower = others.length ? _.last(others) : null;
            out.push({
                source, spot, access, spawn, tower,
                extensions: others.slice(0, -1),
                score: -around.length * 100000 + Math.min(ret.cost, 99999),
            });
        }
        return out;
    }

    static plan(f: FlagExtra, man: MetaManager) {
        const storep = storageOrParent(f, man);
        if (!storep) return null;
        const sources = sourcePositions(man.name);
        const under = _.find(sources, p => p.isEqualTo(f.pos));
        // On a source: every layout around it. Anywhere else the flag is
        // the spawn: the layouts that put the spawn there, around whichever
        // source is near enough.
        const layouts = under
            ? Meta_spawnsrc.layouts(man, f.self, under, storep, null)
            : _.flatten(sources.filter(p => p.inRangeTo(f.pos, 2))
                .map(src => Meta_spawnsrc.layouts(man, f.self, src, storep, f.pos)));
        if (!layouts.length) {
            f.log(under ? "spawnsrc: no tile beside the source with room for an access tile and a spawn"
                : "spawnsrc: the flag is not on a source, and no free tile beside it touches one (the miner's spot)");
            return null;
        }
        const sorted = _.sortBy(layouts, l => l.score);
        let rank = 0;
        if (f.secondaryColor === COLOR_RED) rank = 1;
        if (f.secondaryColor === COLOR_PURPLE) rank = 2;
        const pick = sorted[Math.min(rank, sorted.length - 1)];

        const mem = MetaStructure.makeMem(f);
        mem.priority = kSpawnsrcPriority;
        mem.xy = toXY(pick.spawn);
        mem.src = toXY(pick.source);
        mem.points[calcRole(mem.name)] = toXY(pick.spot);
        addMemStruct(mem, STRUCTURE_CONTAINER, kSpawnContainerLevel, toXY(pick.spot));
        addMemStruct(mem, STRUCTURE_ROAD, kAllLvls, toXY(pick.access));
        addMemStruct(mem, STRUCTURE_SPAWN, kSpawnLevel, toXY(pick.spawn));
        addMemStruct(mem, STRUCTURE_RAMPART, kSpawnRampartLevel, toXY(pick.spawn));
        if (pick.tower) {
            addMemStruct(mem, STRUCTURE_TOWER, kSpawnTowerLevel, toXY(pick.tower));
            addMemStruct(mem, STRUCTURE_RAMPART, kSpawnRampartLevel, toXY(pick.tower));
        }
        for (const p of pick.extensions) addMemStruct(mem, STRUCTURE_EXTENSION, kSpawnExtensionLevel, toXY(p));
        f.log("spawnsrc: source", pick.source, "spot", pick.spot, "access", pick.access, "spawn", pick.spawn,
            "tower", pick.tower, "extensions", pick.extensions.length);
        // The flag belongs on the spawn: from a source it moves there (it
        // is there next tick, and check() then matches mem.xy).
        if (!f.pos.isEqualTo(pick.spawn)) {
            f.log("spawnsrc: moving the flag from the source to the spawn tile", pick.spawn, f.setPosition(pick.spawn));
        }
        return new this(mem, man);
    }

    // Metas saved while the flag stood on the source (their first days):
    // the anchor becomes the spawn tile, the source goes to mem.src and the
    // flag follows.
    migrate(): boolean {
        if (this.mem.src !== undefined) return false;
        const spawn = this.getSite(STRUCTURE_SPAWN);
        if (spawn === null) return false;
        this.mem.src = this.mem.xy;
        this.mem.xy = spawn;
        this.pos = fromXY(spawn, this.manager.name);
        moveMetaFlag(this, this.pos);
        return true;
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

    // A root at the miner's spot: roads come to beside it, which is the
    // access tile, everything else around it being built on.
    trafficRoots(): TrafficNode[] {
        const spot = this.myspot;
        return spot ? [{ xy: spot, range: 1, swamp: kSwampLevel }] : [];
    }

    targetid<S extends AnyStructure>(): Id<S> {
        const room = this.room;
        if (!room) return super.targetid<S>();
        const [x, y] = coordsFromXY(this.mem.src ?? this.mem.xy);
        const src = _.first(room.lookForAt(LOOK_SOURCES, x, y));
        if (!src) return super.targetid<S>();
        return src.id as unknown as Id<S>;
    }

    spawnEnergyFirst() {
        return this.getSpawnEnergies();
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcStructHits(stype, xy, rcl) ||
            capBootRamp(this.calcRampBldgHits([STRUCTURE_SPAWN, STRUCTURE_TOWER], xy, rcl));
    }
}

// ---- dumper

// With its flag on the controller the storage is put this far from it: one
// tile out of upgrade range, so the tiles between are the upgrade spots.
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
// it. The flag stands on the STORAGE (the meta's anchor, RCL4).
//
// Placing it: put the child flag on the controller. The planner then picks
// the storage tile by itself and moves the flag there: one flee search
// (fleePath) from the controller to the nearest tile kDumperRange (4) from
// it with a clear tile between it and every terrain wall. Moving the flag
// afterwards replans around the flag's tile, wherever it is.
//
// From the storage a path is walked to the controller. Its first tile
// within upgrade range (3) is the `ctrl` spot of the Ctrl job (job.ctrl.ts)
// and holds the second container; with the storage 4 from the controller
// that is the tile beside the storage, and the creep draws from the storage
// and upgrades without a step. The other tiles beside the storage within
// upgrade range are spots `ctrl2`, `ctrl3`, ... for more Ctrl creeps
// (MetaManager.getSpots), as long as creeps standing on all of them still
// leave a way from the controller to the storage (child flag RED: all of
// them regardless).
//
// Below RCL4 a container on the storage tile (no longer offered from RCL4;
// the upkeep destroys it for the storage site, see early()) and the one on
// the `ctrl` spot (retired at RCL5 when it is beside the storage; kept for
// good when the flag was put further out) take what is carried in. Traffic:
// a root at the storage, which is also the room's traffic origin, and an
// entry to beside the spot.
@registerMeta
export class Meta_dumper extends MetaStructure {
    // The controller's tile: the room's, else (blind) intel's.
    static ctrlPos(man: MetaManager): RoomPosition | null {
        return Game.rooms[man.name]?.controller?.pos || RoomIntel.get(man.name)?.ctrlPos || null;
    }

    // The storage tile the planner picks by itself: the end of a flee path
    // from the controller. Null when none is found.
    static site(man: MetaManager, except = ""): RoomPosition | null {
        const ctrl = Meta_dumper.ctrlPos(man);
        if (!ctrl) return null;
        const ret = fleePath(man.name, ctrl, {
            from: kDumperRange, wall: kDumperWall, exit: kDumperExit, radius: kDumperRadius,
            avoid: [], avoidRange: 0, block: plannedTiles(man, false, except),
        });
        if (ret.incomplete || !ret.path.length) {
            debug.log(man.name, "dumper: no site", kDumperRange, "from", ctrl, "path", ret.path.length, ret.incomplete ? "incomplete" : "");
            return null;
        }
        return _.last(ret.path);
    }

    static plan(f: FlagExtra, man: MetaManager) {
        const ctrl = Meta_dumper.ctrlPos(man);
        if (!ctrl) {
            f.log("dumper: no controller known in", man.name);
            return null;
        }
        // On the controller: pick the storage tile and move the flag to it
        // (it is there next tick, and check() then matches mem.xy).
        let storage: RoomPosition = f.pos;
        if (f.pos.isEqualTo(ctrl)) {
            const site = Meta_dumper.site(man, f.self);
            if (!site) return null;
            storage = site;
            f.log("dumper: moving the flag from the controller to the storage tile", storage, f.setPosition(storage));
        }
        if (Game.map.getRoomTerrain(man.name).get(storage.x, storage.y) & TERRAIN_MASK_WALL) {
            f.log("dumper: the flag is on a wall");
            return null;
        }

        // The walk from the storage to the controller: its first tile in
        // upgrade range is the spot.
        const ret = man.path(man.getMatrix([f.self]), storage, [{ pos: ctrl, range: 1 }]);
        const spot = ret.incomplete ? undefined : _.find(ret.path, p => p.inRangeTo(ctrl, 3));
        if (!spot) {
            f.log("dumper: no walk from the storage", storage, "into upgrade range of", ctrl, "steps", ret.path.length, ret.incomplete ? "incomplete" : "");
            return null;
        }
        const beside = spot.isNearTo(storage);
        const mem = MetaStructure.makeMem(f);
        mem.xy = toXY(storage);
        addMemStruct(mem, STRUCTURE_STORAGE, kStorageLevel, toXY(storage));
        addMemStruct(mem, STRUCTURE_CONTAINER, kDumperContainerLevel, toXY(storage));
        addMemStruct(mem, STRUCTURE_CONTAINER, kDumperContainerLevel, toXY(spot));
        if (beside) addMemRetire(mem, toXY(spot), kDumperRetire);
        else f.log("dumper: the ctrl spot", spot, "is not beside the storage", storage, "- its container stays");
        mem.points["ctrl"] = toXY(spot);

        // More upgrade spots beside the storage, nearest the controller
        // first, each kept only while a walker can still get from the
        // controller's side to the storage past every spot taken. Child
        // flag RED: every such tile is a spot, even when creeps on all of
        // them wall the storage off (a walker then has to bump one aside).
        const pack = f.secondaryColor === COLOR_RED;
        const extra = _.sortBy(freeNeighbours(man.name, storage.x, storage.y)
            .filter(p => p.inRangeTo(ctrl, 3) && !p.isEqualTo(spot)), p => p.getRangeTo(ctrl));
        const spots = [spot];
        const blocked = plannedTiles(man, false, f.self);
        const far = _.last(ret.path);
        for (const p of extra) {
            if (spots.length >= kMaxCtrlSpots) break;
            if (!pack && !Meta_dumper.passable(man.name, far, storage, [...spots, p], blocked)) continue;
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

    // Plans of the first days: the storage tile was retired (and so the
    // storage), and the anchor and flag stood on the controller.
    migrate(): boolean {
        const xy = this.getSite(STRUCTURE_STORAGE);
        if (xy === null) return false;
        let changed = false;
        if (this.mem.retire?.[xy] !== undefined) {
            delete this.mem.retire[xy];
            changed = true;
        }
        if (this.mem.xy !== xy) {
            this.mem.xy = xy;
            this.pos = fromXY(xy, this.manager.name);
            moveMetaFlag(this, this.pos);
            changed = true;
        }
        return changed;
    }

    // A root at the storage (also the room's traffic origin).
    trafficRoots(): TrafficNode[] {
        const xy = this.getSite(STRUCTURE_STORAGE);
        return xy === null ? [] : [{ xy, range: 1, swamp: kSwampLevel }];
    }

    // To beside the first ctrl spot.
    traffic(): TrafficMem[] {
        const spot = this.mem.points["ctrl"];
        if (!spot) return [];
        return [{ src: kOrigin, dest: spot, range: 1, rcl: kTrafficLevel, swamp: kSwampLevel }];
    }
}

// ---- placing child flags by flee

// Exits are kept this many tiles beyond a placed template.
const kFieldExit = 4;
// The extension field roles, smallest first.
const kExtnRoles = ["extna", "extnb", "extnc"];

// What a placement of a `role` child flag keeps clear, from its class
// (MetaStructure.placeRadius, placeWall); null for a class without a radius.
interface PlaceSpec {
    radius: number
    wall: number
}

function placeSpec(role: string): PlaceSpec | null {
    const klass = metaClass(role);
    if (!klass || klass.placeRadius === undefined) return null;
    return { radius: klass.placeRadius, wall: klass.placeWall || 0 };
}

// The flee search of a placement from `from`: the template (the square of
// spec.radius around the path's end) off `from`'s tile, off terrain walls
// (spec.wall clear tiles between), kFieldExit tiles from the exits and
// overlapping no tile of `avoid`; the path crosses no tile of `block`.
function fleePlace(roomName: string, from: RoomPosition, spec: PlaceSpec, avoid: number[], block: number[]): PathFinderPath {
    return fleePath(roomName, from, {
        from: spec.radius + 2, wall: spec.radius + 1 + spec.wall, exit: spec.radius + kFieldExit, radius: 0,
        avoid, avoidRange: spec.radius + 1, block,
    });
}

function found(ret: PathFinderPath): boolean {
    return !ret.incomplete && ret.path.length > 0;
}

function addFootprint(out: number[], pos: RoomPosition, r: number) {
    for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) out.push(coordsToXY(pos.x + dx, pos.y + dy));
    }
}

// Every planned tile, roads included, plus the footprint (the square of its
// class's placeRadius) of each child flag of `genesis` whose meta is not
// saved yet: what a flee placement keeps clear of. The meta and child flag
// named `except` (the one being placed) are left out.
function avoidTiles(man: MetaManager, genesis: string, except = ""): number[] {
    const avoid = plannedTiles(man, true, except);
    for (const child of _.values<FlagExtra>(Game.flags)) {
        if (child.pos.roomName !== man.name || child.parentName !== genesis) continue;
        if (child.self === except || man.getMeta(child.self)) continue;
        const spec = placeSpec(child.self);
        if (spec) addFootprint(avoid, child.pos, spec.radius);
    }
    return avoid;
}

// The first `<role><k>_<genesis>` (k from 1) that no flag, saved meta or
// unsaved plan of the genesis flag uses, nor a name in `taken`: a flag
// created this tick is not in Game.flags until the next, and a second
// createFlag of its name fails ERR_NAME_EXISTS. The name is added to `taken`.
function nextChildName(flag: FlagExtra, man: MetaManager, role: string, taken: Set<string>): string {
    const newer = flag.memory.newer || {};
    let k = 1;
    const used = (name: string) => !!Game.flags[name] || taken.has(name);
    while (used(flag.childName(role + k)) || man.getMeta(role + k) || newer[role + k]) k++;
    const name = flag.childName(role + k);
    taken.add(name);
    return name;
}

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
    const spec = _.contains(kExtnRoles, role) ? placeSpec(role) : null;
    if (!flag) return `no flag ${genesis}`;
    if (!spec) return `no extension field role ${role}`;
    const roomName = flag.pos.roomName;
    const man = getMetaManager(roomName);
    const from = man.getSpot("spawnsrc") || man.getSite(STRUCTURE_STORAGE) || flag.pos;
    // Child flags of metas not planned yet count as their footprint.
    const avoid = avoidTiles(man, genesis);
    const block = plannedTiles(man, false);
    const placed: string[] = [];
    const taken = new Set<string>();
    for (let i = 0; i < n; i++) {
        const ret = fleePlace(roomName, from, spec, avoid, block);
        if (!found(ret)) {
            placed.push(`(no room for field ${i + 1}: ${ret.path.length} steps${ret.incomplete ? ", incomplete" : ""})`);
            break;
        }
        const pos = _.last(ret.path);
        const name = nextChildName(flag, man, role, taken);
        const err = createFlagAt(roomName, pos.x, pos.y, name, COLOR_GREY, COLOR_GREY);
        placed.push(`${name}@${pos.x},${pos.y}${typeof err === "string" ? "" : " ERR " + err}`);
        addFootprint(avoid, pos, spec.radius);
    }
    return `${roomName} from ${from.x},${from.y}: ${placed.join(" ")}`;
}

// Heap: child flag name -> the tick placeWhite last placed it. Its colour
// comes back the next tick; this keeps a flag whose recolour failed from
// a flee search every tick.
const whitePlaced = new Map<string, number>();
const kWhitePace = 10;

// The colour a WHITE child flag goes back to: its saved meta's (the
// template rotation), else its unsaved plan's in the genesis flag's
// memory.newer, GREY when that is missing or WHITE.
function whiteColor(child: FlagExtra, genesis: FlagExtra, man: MetaManager): ColorConstant {
    const c = man.getMeta(child.self)?.mem.color ?? genesis.memory.newer?.[child.self]?.color;
    return c === undefined || c === COLOR_WHITE ? COLOR_GREY : c;
}

// A child flag coloured WHITE (runGenesis, any pass that walks the
// children): one flee search (fleePlace) from the genesis flag with the
// room its class declares (placeRadius, placeWall), clear of terrain walls,
// the exits, every tile a saved meta or the traffic plan claims and the
// footprints of the other unsaved child flags. The flag's own saved meta
// and footprint do not count against it; the traffic plan's roads to it
// do. The flag moves to the path's end and its colour goes back
// (whiteColor), next tick. A class without a radius, or no site found:
// the flag stays where it is, recoloured all the same, and the log says
// why. Nothing is planned or saved here. What follows is runGenesis's
// rule for any moved flag: one with a saved meta or a plan in
// memory.newer fails check() and is replanned into memory.newer on the
// next pass whatever the genesis colour; one with neither waits for
// YELLOW; only GREEN saves. If the server applies the move after the
// recolour and the flag comes back WHITE, the next try (kWhitePace ticks
// on) finds it on its tile already and only recolours it.
export function placeWhite(child: FlagExtra, genesis: FlagExtra, man: MetaManager) {
    const last = whitePlaced.get(child.name);
    if (last !== undefined && last + kWhitePace > Game.time) return;
    // Entries past their pace hold nothing back: drop them.
    whitePlaced.forEach((t, name) => { if (t + kWhitePace <= Game.time) whitePlaced.delete(name); });
    whitePlaced.set(child.name, Game.time);
    const back = whiteColor(child, genesis, man);
    const spec = placeSpec(child.self);
    let what: string;
    let moved = false;
    if (!spec) {
        what = `no placeRadius on Meta_${calcRole(child.self)}: left at ${child.pos.x},${child.pos.y}`;
    } else {
        const ret = fleePlace(man.name, genesis.pos, spec, avoidTiles(man, genesis.name, child.self), plannedTiles(man, false, child.self));
        if (!found(ret)) {
            what = `no site (radius ${spec.radius}, wall ${spec.wall}): ${ret.path.length} steps${ret.incomplete ? ", incomplete" : ""}; left at ${child.pos.x},${child.pos.y}`;
        } else {
            const pos = _.last(ret.path);
            const err = pos.isEqualTo(child.pos) ? OK : child.setPosition(pos);
            moved = err === OK && !pos.isEqualTo(child.pos);
            what = `from ${genesis.name} ${genesis.pos.x},${genesis.pos.y} to ${pos.x},${pos.y} (radius ${spec.radius}, wall ${spec.wall}, ${ret.path.length} steps)${err === OK ? "" : " setPosition ERR " + err}`;
        }
    }
    // A flag moved this tick keeps its colour: the server applies one flag
    // intent a tick and the move won (W6N1, 14 Nov 2026: moved, still
    // WHITE). The next pass finds it on its tile and only recolours it.
    if (moved) {
        whitePlaced.set(child.name, Game.time - kWhitePace + 1);
        child.log("WHITE placement:", what, "; colour next tick");
        return;
    }
    const err = child.setColor(child.color, back);
    child.log("WHITE placement:", what, "; colour back to", back, err === OK ? "" : "ERR " + err);
}

// Is an extnc planned for the genesis flag: a saved meta, an unsaved plan
// in memory.newer or a child flag standing?
function extncPlanned(flag: FlagExtra, man: MetaManager): boolean {
    const isC = (name: string) => calcRole(name) === "extnc";
    return _.any(man.metas, m => isC(m.name)) ||
        _.any(_.keys(flag.memory.newer || {}), isC) ||
        _.any(_.values<FlagExtra>(Game.flags), f => f.pos.roomName === man.name && f.parentName === flag.name && isC(f.self));
}

// Console (and a PURPLE genesis pass, one field): the child flag of the
// best next extension field for the genesis flag `genesis`, `n` times. Each
// round runs the flee placement from the genesis flag (fleePlace, as a
// WHITE child) for extnc, extnb and extna (extnc left out while one is
// planned: extncPlanned) and scores each site found as the path's length
// in tiles (ret.path.length, not its weighted cost) less the field's
// radius: a field one ring wider may stand one tile further out and still
// win, so the extensions gather in the larger fields. Lowest score wins,
// a tie goes to the larger field. A GREY `<role><k>_<genesis>` child flag
// goes there (next free k); later rounds keep clear of it and look at the
// extnc rule again. YELLOW plans the flags, GREEN saves them. Returns every
// candidate (site, length, radius, score) and the winner, round by round.
//
//   placeBestExtn('Dawn', 2)     (console global, main.ts)
export function placeBestExtn(genesis: string, n = 1): string {
    const flag = Game.flags[genesis] as FlagExtra | undefined;
    if (!flag) return `no flag ${genesis}`;
    const roomName = flag.pos.roomName;
    const man = getMetaManager(roomName);
    const avoid = avoidTiles(man, genesis);
    const block = plannedTiles(man, false);
    let haveC = extncPlanned(flag, man);
    const rounds: string[] = [];
    const taken = new Set<string>();
    for (let i = 0; i < n; i++) {
        const cands: string[] = [];
        let best: { role: string, pos: RoomPosition, score: number, radius: number } | null = null;
        // Largest first: on a tie the first stays best.
        for (const role of kExtnRoles.slice().reverse()) {
            if (role === "extnc" && haveC) {
                cands.push("extnc: one planned");
                continue;
            }
            const spec = placeSpec(role);
            if (!spec) continue;
            const ret = fleePlace(roomName, flag.pos, spec, avoid, block);
            if (!found(ret)) {
                cands.push(`${role}: no site (${ret.path.length} steps${ret.incomplete ? ", incomplete" : ""})`);
                continue;
            }
            const pos = _.last(ret.path);
            const score = ret.path.length - spec.radius;
            cands.push(`${role}@${pos.x},${pos.y} len:${ret.path.length} r:${spec.radius} score:${score}`);
            if (!best || score < best.score) best = { role, pos, score, radius: spec.radius };
        }
        if (!best) {
            rounds.push(`[${cands.join("; ")}] -> nothing placed`);
            break;
        }
        const name = nextChildName(flag, man, best.role, taken);
        const err = createFlagAt(roomName, best.pos.x, best.pos.y, name, COLOR_GREY, COLOR_GREY);
        rounds.push(`[${cands.join("; ")}] -> ${name}@${best.pos.x},${best.pos.y}${typeof err === "string" ? "" : " ERR " + err}`);
        addFootprint(avoid, best.pos, best.radius);
        if (best.role === "extnc") haveC = true;
    }
    return `${roomName} from ${genesis} ${flag.pos.x},${flag.pos.y}: ${rounds.join(" ")}`;
}

setGenesisPlacers({ white: placeWhite, bestExtn: placeBestExtn });

// ---- boost pad

// The pad's levels: its tower is the room's second (RCL5 allows two, the
// spawnsrc holds the first); the lab and the terminal come with RCL6. The
// roads go in with the tower.
const kPadTowerLevel: PlanLevel = 5;
const kPadLabLevel: PlanLevel = 6;
const kPadTerminalLevel: PlanLevel = 6;
const kPadRoadLevel: PlanLevel = 5;

// A boost pad for a room booted without a hub (Nov 2026, W5N1;
// optboost.ts and the Startup mission's `boost` switch run it). The flag
// stands on the middle of a 3x3 template:
//
//   . a r      a  the pad's one lab (RCL6), held for the room's boost (a
//   r r T         lab on cooldown still boosts); creeps are boosted from
//   . t r         any tile beside it. Nothing unboosts
//                 (docs/boost-mechanics.md)
//              .  unplanned
//              T  the terminal (RCL6), t the room's second tower (RCL5)
//              r  roads (RCL5), the middle one joining the other three, so
//                 the pad is one road through; the corner road beside both
//                 the lab and the terminal is where the Chemist reaches
//                 both without a step
//
// The child flag's secondary colour rotates it as any template. Ramparts
// over the lab, terminal and tower from their levels. Traffic: a road from
// the origin (the storage) to beside the middle; the planner rings the
// terminal by itself (kRingTypes). placeBoost() finds the flag's tile by
// flee from the storage.
@registerMeta
export class Meta_boost extends MetaStructure {
    // 3x3 (placeBoost and a WHITE child flag).
    static placeRadius = 1;
    static plan(f: FlagExtra, man: MetaManager) {
        const l: legend = {
            a: [kPadLabLevel, STRUCTURE_LAB],
            T: [kPadTerminalLevel, STRUCTURE_TERMINAL],
            t: [kPadTowerLevel, STRUCTURE_TOWER],
            r: [kPadRoadLevel, STRUCTURE_ROAD],
        };
        const layout = `
            .ar
            rrT
            .tr`;
        const mem = MetaStructure.makeMem(f);
        makeTemplate(mem, l, [], layout);
        const t = Game.map.getRoomTerrain(man.name);
        const tiles: number[] = [];
        _.forEach(mem.structs, lvls => _.forEach(lvls!, xys => { tiles.push(...xys!); }));
        const walled = tiles.filter(xy => {
            const [x, y] = coordsFromXY(xy);
            return x < 1 || x > 48 || y < 1 || y > 48 || !!(t.get(x, y) & TERRAIN_MASK_WALL);
        });
        if (walled.length) {
            f.log("boost: template tiles on terrain wall or the edge:", walled.map(xy => coordsFromXY(xy).join(",")).join(" "));
            return null;
        }
        for (const [stype, lvl] of [[STRUCTURE_LAB, kPadLabLevel], [STRUCTURE_TERMINAL, kPadTerminalLevel], [STRUCTURE_TOWER, kPadTowerLevel]] as [BuildableStructureConstant, PlanLevel][]) {
            for (const xy of mem.structs[stype]?.[lvl] || []) addMemStruct(mem, STRUCTURE_RAMPART, lvl, xy);
        }
        f.log("boost: middle", fromXY(mem.xy, man.name), "lab", mem.structs[STRUCTURE_LAB]?.[kPadLabLevel]?.map(xy => coordsFromXY(xy).join(",")).join(" "));
        return new this(mem, man);
    }

    // Pads saved before 14 Nov 2026 planned an unboost container (and its
    // standing spot, which the traffic planner treats as blocked) on the
    // middle tile; the road under it stays. The built container is left to
    // decay.
    migrate(): boolean {
        if (this.mem.points.unboost === undefined && !this.mem.structs[STRUCTURE_CONTAINER]) return false;
        delete this.mem.points.unboost;
        delete this.mem.structs[STRUCTURE_CONTAINER];
        return true;
    }

    // The lab's tile.
    get labTile(): number | null {
        return this.mem.structs[STRUCTURE_LAB]?.[kPadLabLevel]?.[0] ?? null;
    }

    traffic() {
        return this.originTraffic(this.mem.xy, 1, Number(kPadRoadLevel));
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcStructHits(stype, xy, rcl) ||
            capBootRamp(this.calcRampBldgHits([STRUCTURE_LAB, STRUCTURE_TERMINAL, STRUCTURE_TOWER], xy, rcl));
    }
}

// Console: the boost pad's child flag (boost_<genesis>) for the genesis flag
// `genesis`, on the open ground nearest the dumper's storage (the genesis
// flag in a room without one): one flee search as placeExtns makes for a
// 3x3 field, with one clear tile between the template and terrain walls
// (else touching them, when no site has that room), every tile a saved
// meta or the traffic plan claims and unplanned child flags' footprints,
// and 4 tiles from the exits. The flag is GREY: set the genesis YELLOW to plan it, check
// the log and the drawing, then GREEN; recolour the child (RED, ORANGE,
// BLUE, YELLOW, PURPLE) and YELLOW again for another rotation. The flag
// may be moved by hand before GREEN.
//
//   placeBoost('Dawn')       (console global, main.ts)
export function placeBoost(genesis: string): string {
    const flag = Game.flags[genesis] as FlagExtra | undefined;
    if (!flag) return `no flag ${genesis}`;
    const name = flag.childName("boost");
    const roomName = flag.pos.roomName;
    const man = getMetaManager(roomName);
    const have = Game.flags[name];
    if (have) return `${name} already stands at ${have.pos.x},${have.pos.y}${man.getMeta("boost") ? " (saved)" : ""}; remove it to place it again`;
    const from = man.getSite(STRUCTURE_STORAGE) || flag.pos;
    const avoid = avoidTiles(man, genesis);
    const block = plannedTiles(man, false);
    const r = Meta_boost.placeRadius;
    // One clear tile between the template and every terrain wall and plan,
    // so a walk goes all round it; with no such site, terrain walls may
    // touch it (the roads inside still reach the lab and terminal).
    const search = (wall: number) => fleePath(roomName, from, {
        from: r + 2, wall, exit: r + kFieldExit, radius: 0,
        avoid, avoidRange: r + 2, block,
    });
    const roomy = search(r + 2);
    const tight = search(r + 1);
    // The roomy site, unless a tight one is under half as far: W5N1's
    // roomy site was 15 tiles of swamp from the storage (28,18) with open
    // ground touching a wall 5 tiles from it (13 Nov 2026). The terminal
    // and the lab want to be near the storage and the controller.
    const ret = found(tight) && (!found(roomy) || tight.cost * 2 < roomy.cost) ? tight : roomy;
    if (ret.incomplete || !ret.path.length) return `${roomName}: no room for the pad (${ret.path.length} steps${ret.incomplete ? ", incomplete" : ""})`;
    const pos = _.last(ret.path);
    const err = createFlagAt(roomName, pos.x, pos.y, name, COLOR_GREY, COLOR_GREY);
    return `${roomName} from ${from.x},${from.y}: ${name}@${pos.x},${pos.y}${typeof err === "string" ? "" : " ERR " + err}`;
}

// Console: the flags of a boot layout in `roomName`, vision or not: the
// genesis flag `genesis` on the dumper's storage tile (so the source metas
// plan toward it in the same YELLOW pass), dumper_ on the controller and
// spawnsrc_ on the source at x,y (the YELLOW pass moves those two onto the
// storage and spawn tiles it picks), and bsrc_ on the room's other source.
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
    const storage = Meta_dumper.site(getMetaManager(roomName));
    if (!storage) return `no dumper site in ${roomName}`;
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

// The hub template's tiles relative to its flag, as drawn (Meta_hub.plan in
// metastruct.ts: four columns by four rows with the flag on the terminal,
// so columns and rows -2..1): the spawn is the tile above the flag, the
// storage two to the left of the spawn.
const kHubSpawn: [number, number] = [0, -1];
const kHubStorage: [number, number] = [-2, -1];
// The template's one empty tile ("fcp."): terrain there is no obstacle.
const kHubEmpty: [number, number] = [1, 1];
const kHubRotations: ColorConstant[] = [COLOR_GREY, COLOR_RED, COLOR_ORANGE, COLOR_BLUE, COLOR_YELLOW, COLOR_PURPLE];

// Console: the flags of a hub layout around a spawn that already stands
// (the first spawn of a respawn is placed by hand, before any plan). The
// hub is turned so that its spawn tile is that spawn (a hub planned with
// its spawn anywhere else wants a second spawn the room cannot have) and
// its 4x4 and the ring around it miss the terrain walls; of the turns that
// fit, the one whose storage is nearest the sources and the controller.
// Makes the genesis flag on the hub's storage tile, hub_ (its secondary
// colour the turn), asrc_ on the source nearer the storage, bsrc_ on the
// other and ctrl_ on the controller. Then YELLOW, look, GREEN as usual.
// The cap (the RCL2-4 extensions) comes after that GREEN, as a WHITE child
// the next pass places by flee around what is then saved (the command is in
// the result): made in the same pass it was placed blind, knowing only the
// hub's footprint, and a YELLOW sent before its move left it out of the
// plan without a word.
// A turn that puts the storage within 2 of a source or 5 of the controller
// is passed over while another fits (the source and ctrl metas path to the
// storage and have no plan that close).
//
//   layoutHome('Port')                  the spawn named Home, else the first spawn
//   layoutHome('Port', 'Spawn1')        (console global)
//   layoutHome('Port', 'Spawn1', true)  dry: say what it would make, make nothing
export function layoutHome(genesis: string, spawnName?: string, dry = false): string {
    if (!genesis) return "usage: layoutHome('<genesis flag name>'[, '<spawn name>'])";
    if (Game.flags[genesis]) return `flag ${genesis} exists`;
    const spawn = (spawnName ? Game.spawns[spawnName] : Game.spawns.Home) || _.first(_.values(Game.spawns) as StructureSpawn[]);
    if (!spawn) return "no spawn";
    const room = spawn.room;
    const ctrl = room.controller;
    if (!ctrl) return `no controller in ${room.name}`;
    const terrain = room.getTerrain();
    const srcs = room.find(FIND_SOURCES);
    type Fit = { color: ColorConstant, anchor: RoomPosition, storage: RoomPosition, walls: number, ring: number, cost: number, close: boolean };
    const fits: Fit[] = [];
    for (const color of kHubRotations) {
        const [sx, sy] = rotate(kHubSpawn[0], kHubSpawn[1], color);
        const ax = spawn.pos.x - sx;
        const ay = spawn.pos.y - sy;
        let walls = 0;
        let ring = 0;
        let off = false;
        for (let ix = -3; ix <= 2 && !off; ix++) {
            for (let iy = -3; iy <= 2; iy++) {
                const [tx, ty] = rotate(ix, iy, color);
                const x = ax + tx;
                const y = ay + ty;
                if (x < 2 || x > 47 || y < 2 || y > 47) { off = true; break; }
                if (terrain.get(x, y) !== TERRAIN_MASK_WALL) continue;
                if (ix === kHubEmpty[0] && iy === kHubEmpty[1]) continue;
                if (ix >= -2 && ix <= 1 && iy >= -2 && iy <= 1) walls++; else ring++;
            }
        }
        if (off) continue;
        const [qx, qy] = rotate(kHubStorage[0], kHubStorage[1], color);
        const storage = new RoomPosition(ax + qx, ay + qy, room.name);
        const cost = _.sum(srcs, s => storage.getRangeTo(s)) + storage.getRangeTo(ctrl);
        const close = _.any(srcs, s => storage.getRangeTo(s) <= 2) || storage.getRangeTo(ctrl) <= 5;
        fits.push({ color, anchor: new RoomPosition(ax, ay, room.name), storage, walls, ring, cost, close });
    }
    const best = _.min(fits, f => f.walls * 100000 + (f.close ? 10000 : 0) + f.ring * 100 + f.cost) as Fit;
    if (!fits.length || best.walls) {
        return `${room.name}: no turn of the hub fits around ${spawn.name}@${spawn.pos.x},${spawn.pos.y} ` +
            `(${fits.map(f => `${f.color}:${f.walls} walls`).join(" ") || "all off the room"}); plan it by hand, the hub's spawn tile on the spawn`;
    }
    const out: string[] = [];
    const make = (name: string, pos: RoomPosition, c1: ColorConstant, c2: ColorConstant) => {
        const err = dry ? name : createFlagAt(room.name, pos.x, pos.y, name, c1, c2);
        out.push(`${name}@${pos.x},${pos.y}${typeof err === "string" ? "" : " ERR " + err}`);
    };
    make(genesis, best.storage, COLOR_ORANGE, COLOR_CYAN);
    make(`hub_${genesis}`, best.anchor, COLOR_GREY, best.color);
    const near = _.sortBy(srcs, s => best.storage.getRangeTo(s));
    if (near[0]) make(`asrc_${genesis}`, near[0].pos, COLOR_GREY, COLOR_GREY);
    if (near[1]) make(`bsrc_${genesis}`, near[1].pos, COLOR_GREY, COLOR_GREY);
    make(`ctrl_${genesis}`, ctrl.pos, COLOR_GREY, COLOR_GREY);
    const warn = best.close ? " WARNING: the storage is within 2 of a source or 5 of the controller on every turn that fits; asrc/bsrc/ctrl may not plan, place the spawn further off or plan those by hand." : "";
    return `${dry ? "DRY " : ""}${room.name} around ${spawn.name}@${spawn.pos.x},${spawn.pos.y} hub turn ${best.color} (ring walls ${best.ring}; turns that fit: ${fits.filter(f => !f.walls).map(f => f.color).join(",")}): ${out.join(" ")}.${warn}` +
        ` Next: Game.flags.${genesis}.setColor(COLOR_ORANGE, COLOR_YELLOW), look, then COLOR_GREEN. After that GREEN, the cap: ` +
        `createFlagAt('${room.name}', ${best.storage.x}, ${best.storage.y}, 'cap_${genesis}', COLOR_GREY, COLOR_WHITE), wait until the flag has moved and turned GREY (a few ticks), then YELLOW and GREEN again.`;
}
