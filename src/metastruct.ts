import { FlagExtra } from "flag";
import { merge } from "lib";
import { coordsToXY, coordsFromXY, toXY, fromXY, Goal, setWalkAvoid } from "Rewalker";
import { canRun } from "shed";
import { isSType, isOwnedStruct } from "guards";
import { Mode } from "struct.link";
import { max } from "lodash";
import * as debug from "debug";
import { RoomIntel } from "intel";
import {
    TrafficMem, TrafficResult, kPathRoad, kPathPlain, kPathSwamp, kPlannedRoad, kTrafficLevel, kTrafficBucket,
    kTrafficHeadroom, kOrigin, kNoRoad, trafficMatrix, planTraffic, validTraffic, describeTraffic, hashString,
} from "metatraffic";

declare global {
    interface Flag {
        runMeta(): void
    }
    interface Room {
        meta: MetaManager
    }
    interface FlagMemory {
        newer?: any
    }
    interface RoomMemory {
        // The ctrl link before the source links (ctrlLinkFirst; the console's
        // ctrlLinkFirst(room) sets it). Unset: the stock link levels.
        ctrlLinkFirst?: boolean
    }
}

export function calcRole(name: string): string {
    return _.words(name)[0].toLowerCase();
}

// A point of the base a meta wants on the road network (traffic nodes,
// Nov 2026). A root is somewhere traffic starts and ends: a storage, a
// terminal, a source's container. A leaf is somewhere traffic only goes to:
// an extension field. The manager plans a road between every two roots and
// from every root to every leaf (MetaManager.nodeTraffic), so a leaf is
// tied to each part of the base that feeds it, not only to the storage.
// `range` is how near a road must come when the node is the far end; as
// the near end the road starts on the tile itself. Levels default to
// kTrafficLevel, swamp to rcl; an entry between two nodes takes the lower
// of each.
export interface TrafficNode {
    xy: number
    range: number
    rcl?: number
    swamp?: number
}

// What the walks pay to enter a tile a meta names in walkAvoid() (Rewalker
// costs: road 1, plain 2, swamp 10): a dozen tiles of detour before a walk
// takes it.
export const kPocketCost = 25;

// Ticks between passes that destroy structures on retired tiles.
const kRetirePace = 10;
// Structures that decay when nobody repairs them; retire() leaves them to it.
const kDecays: StructureConstant[] = [STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART];

// Shards where no factory is built (the hub meta still reserves the tile).
// Until Dec 2026 that was the seasonal shard: factory products are only good
// for selling and the seasons had no market. Season 12 scores by commodities
// sold to NPC traders, so the list is empty.
const kNoFactoryShards: string[] = [];
function factoryDisabled(): boolean {
    return _.contains(kNoFactoryShards, Game.shard.name);
}

// Name of MetaManager's traffic plan (memory.traffic), and the role of the
// genesis child flag that keeps it drawn.
const kTrafficName = "traffic";
// Bump to replan every room's traffic after the planner changes.
const kTrafficVersion = 3;
// Ticks a room waits after a traffic plan that ran out of CPU.
const kTrafficRetry = 50;
// Structures planTraffic rings with roads.
const kRingTypes: BuildableStructureConstant[] = [STRUCTURE_STORAGE, STRUCTURE_TERMINAL, STRUCTURE_SPAWN];
// Roles of the metas whose anchor is a source of the room (the flag stands on
// it): what a Harvester may claim and what sourceTiles() reads.
export const kSourceRoles = ["asrc", "bsrc", "spawnsrc"];
// Game.time of the last traffic plan in any room: one room plans per tick.
let trafficTick = -1;
// Rooms whose metas stopped declaring traffic in a save(), and when. Their
// plans are dropped from the next tick on unless traffic came back: Startup
// and Remote replace their road metas by removing and re-saving them within
// one tick, and the plan (its sites, and the tiles a replan prefers) should
// survive that. In memory only: the constructor's save() queues a room again
// after a global reset.
const trafficDrops = new Map<string, number>();

function flushTrafficDrops() {
    for (const [name, at] of trafficDrops) {
        if (at >= Game.time) continue;
        trafficDrops.delete(name);
        const man = managers.get(name);
        if (man && man.traffic && !man.declaresTraffic()) man.dropTraffic();
    }
}

// One MetaManager per room for the life of the global, whether or not the
// room is visible. Missions plan metas into rooms they cannot see, and two
// managers for one room would overwrite each other's lists on save().
const managers = new Map<string, MetaManager>();
export function getMetaManager(roomName: string): MetaManager {
    let man = managers.get(roomName);
    if (!man) {
        man = new MetaManager(roomName);
        managers.set(roomName, man);
    }
    return man;
}

// Cheap test for the strat layer: does this room have metas in memory?
// Reads raw Memory so it never allocates a manager or a memory stub.
export function hasMetas(roomName: string): boolean {
    const mem = Memory.rooms[roomName]?.meta;
    return !!(mem && mem.metas.length);
}

class RoomMetaExtra extends Room {
    get meta(): MetaManager {
        return getMetaManager(this.name);
    }
}
merge(Room, RoomMetaExtra);

export enum MAXHITS {
    Unknown = 0,
    Skip = 1,
    Full = 2,
    Low = 3,
    Mid = 4,
    Scale = 1000,
}

const FullHits = {
    [STRUCTURE_CONTAINER]: CONTAINER_HITS,
    [STRUCTURE_EXTENSION]: EXTENSION_HITS,
    [STRUCTURE_EXTRACTOR]: EXTRACTOR_HITS,
    [STRUCTURE_FACTORY]: FACTORY_HITS,
    [STRUCTURE_LINK]: LINK_HITS,
    [STRUCTURE_NUKER]: NUKER_HITS,
    [STRUCTURE_OBSERVER]: OBSERVER_HITS,
    [STRUCTURE_POWER_SPAWN]: POWER_SPAWN_HITS,
    [STRUCTURE_RAMPART]: RAMPART_HITS,
    [STRUCTURE_ROAD]: ROAD_HITS,
    [STRUCTURE_SPAWN]: SPAWN_HITS,
    [STRUCTURE_STORAGE]: STORAGE_HITS,
    [STRUCTURE_TERMINAL]: TERMINAL_HITS,
    [STRUCTURE_TOWER]: TOWER_HITS,
    [STRUCTURE_WALL]: WALL_HITS,
    [STRUCTURE_LAB]: LAB_HITS,
}

function calcFullHits(stype: BuildableStructureConstant): number {
    return FullHits[stype] || 1000;
}

// A road's full hits depend on its terrain: ROAD_HITS on plain, 5x on
// swamp, 150x through a wall (CONSTRUCTION_COST_ROAD_*_RATIO). The flat
// ROAD_HITS of FullHits read every swamp road as over its ceiling at 5000
// of 25000, so none was ever repaired (W24S7, Oct 2026).
function roadFullHits(roomName: string, xy: number): number {
    const t = Game.map.getRoomTerrain(roomName).get(Math.floor(xy / 100), xy % 100);
    if (t === TERRAIN_MASK_SWAMP) return ROAD_HITS * CONSTRUCTION_COST_ROAD_SWAMP_RATIO;
    if (t === TERRAIN_MASK_WALL) return ROAD_HITS * CONSTRUCTION_COST_ROAD_WALL_RATIO;
    return ROAD_HITS;
}

// The repair ceiling a MAXHITS value stands for; a road's Full depends on
// the terrain under it (roadFullHits), hence the room and tile.
function translateMaxHits(stype: BuildableStructureConstant, hits: MAXHITS, roomName: string, xy: number): number {
    switch (hits) {
        case MAXHITS.Unknown:
        case MAXHITS.Skip:
            return 0;
        case MAXHITS.Full:
            return stype === STRUCTURE_ROAD ? roadFullHits(roomName, xy) : calcFullHits(stype);
        case MAXHITS.Low:
            return 100;
        case MAXHITS.Mid:
            return MAXHITS.Scale;
    }
    return hits*MAXHITS.Scale;
}


class MetaPlan extends FlagExtra {
    runMeta() {
        if (!this.parentName) {
            if (!this.dupe()) return;
        }

        switch (this.role) {
            case 'genesis': return runGenesis(this);
        }

        // const room = this.room!;

        // let meta = room.meta.getMeta(this.self);
        // if (!meta) {
        //     meta = planMeta(this);
        // } else if (!meta.check(this)) {
        //     this.log("meta check failed");
        //     meta = planMeta(this);
        // }
        // if (!meta) return;
        // room.meta.setMeta(meta);
        // //meta.draw(room.visual);
    }
}
merge(Flag, MetaPlan)


// The flee placements a genesis pass runs (metaboot.ts, which imports this
// module and so hands them in at load, as Rewalker's setWalkAvoid is fed):
// `white` moves a WHITE child flag and gives it back its colour, `bestExtn`
// makes the child flag of the best next extension field and says what it
// did. Neither saves or deletes a meta.
export interface GenesisPlacers {
    white(child: FlagExtra, genesis: FlagExtra, man: MetaManager): void
    bestExtn(genesis: string, n?: number): string
}
let placers: GenesisPlacers | null = null;
export function setGenesisPlacers(p: GenesisPlacers) {
    placers = p;
}

// Grey, create child flags
// White, remove child flags
// Brown, delete brown metas
// Yellow, acquire all child flags
// Green, save all changed metas to room manager
// Blue, force replanning for all metas (and the traffic).
// Purple, make the child flag of the best next extension field (extna, extnb
// or extnc; metaboot.ts placeBestExtn), then idle.
//
// A child flag coloured WHITE is placed by flee from the genesis flag
// (metaboot.ts placeWhite) on any pass that walks the children (every
// colour but GREY, WHITE and PURPLE: CYAN walks them every tick anyway),
// and gets its colour back; a class with resume() (Meta_bubble: WHITE is its
// planning state) is left to it.
// Traffic is not a child: the manager replans it after any saved change
// (MetaManager.updateTraffic). Every pass draws the plan with the metas,
// as long as the genesis flag has at least one child flag.
//
// Vision is not needed: the planners work from terrain, the flags and the
// saved metas (Meta_ctrl reads the controller from intel), child flags are
// made with createFlagAt, and RoomVisual draws in any room. Only the roads
// wait: updateTraffic runs from the strats' upkeep, which needs the room.
export function runGenesis(f: FlagExtra) {
    //man.save();
    const newer = f.memory.newer = f.memory.newer || {};
    const roomName = f.pos.roomName;
    const man = getMetaManager(roomName);
    const visual = new RoomVisual(roomName);
    man.memory.name = f.name;
    man.checkTrafficOrigin();
    if (f.secondaryColor === COLOR_PURPLE) {
        f.log("best extension field:", placers ? placers.bestExtn(f.name) : "no placer loaded (metaboot.ts)");
        f.setColor(f.color, COLOR_CYAN);
        return;
    }
    if (f.secondaryColor === COLOR_GREY) {
        let created = false;
        for (const meta of man.metas) {
            const child = f.getChild(meta.name);
            if (child) continue;
            f.makeChild(meta.name, meta.pos, meta.mem.color);
            created = true;
        }
        if (!created) {
            f.setColor(f.color, COLOR_CYAN);
        }
        return;
    }
    let changed = false;
    let children = 0;
    for (const child of _.values<FlagExtra>(Game.flags)) {
        if (child.pos.roomName !== roomName || child.parentName !== f.name) continue;
        children++;
        if (f.secondaryColor === COLOR_WHITE) {
            child.remove();
            changed = true;
            continue;
        }
        const klass = metaClass(child.self);
        // WHITE child: placed by flee and recoloured, nothing planned or
        // saved this pass (the move shows next tick). Not for a class that
        // plans over several ticks: WHITE is its own state there. Nor for a
        // flag that matches its saved meta: the mission metas (rsrc, rroad,
        // kraken, ctrlwall) save COLOR_WHITE as their own colour, and a GREY
        // pass makes their child flags WHITE.
        if (child.secondaryColor === COLOR_WHITE && !klass?.resume && !man.getMeta(child.self)?.check(child)) {
            if (placers) placers.white(child, f, man);
            else child.log("WHITE: no placer loaded (metaboot.ts)");
            continue;
        }
        let nextm = null as MetaStructure | null;
        // A class that plans over several ticks runs its slice every pass
        // and saves the result itself (MetaCtor.resume), so the lookup
        // below sees a plan that finished this tick.
        klass?.resume?.(child, man);
        const meta = man.getMeta(child.self);
        f.log("actual child", child, meta);
        if (!meta) {
            if (f.secondaryColor === COLOR_BROWN && child.secondaryColor === COLOR_BROWN) {
                child.remove()
                changed = true;
                visual.line(f.pos, child.pos, { color: "brown" });
                continue;
            }
            const mem = newer[child.self];
            f.log(child, "mem:", JSON.stringify(mem));
            if (!mem) {
                if (f.secondaryColor === COLOR_YELLOW) {
                    nextm = planMeta(child);
                    f.log("Planned child", child, nextm);
                }
            }
        } else {
            if (f.secondaryColor === COLOR_BROWN && child.secondaryColor === COLOR_BROWN) {
                man.deleteMeta(meta.name);
                visual.line(f.pos, child.pos, { color: "red" });
                changed = true;
                continue;
            }
            if (f.secondaryColor !== COLOR_BLUE && meta.check(child)) {
                delete f.memory.newer[meta.name];
            } else {
                if (!newer[meta.name]) {
                    child.log("first plan");
                    nextm = planMeta(child);
                }
            }
        }
        child.log("Does nextm exist yet", nextm);
        if (!nextm) {
            const mem = newer[child.self];
            if (mem) {
                nextm = newMeta(mem, man);
                if (!nextm?.check(child)) {
                    nextm = planMeta(child);
                }
            }
        }
        if (nextm) {
            newer[child.self] = nextm.mem;
            nextm.draw(visual);
            // Save children
            if (f.secondaryColor === COLOR_GREEN) {
                visual.line(f.pos, child.pos, { color: "yellow" });
                man.setMeta(nextm);
                changed = true;
            } else {
                visual.line(f.pos, nextm.pos, { color: "cornflowerblue" });
            }
        } else if(meta) {
            meta.draw(visual);
        }
    }
    if (f.secondaryColor === COLOR_BLUE) man.forceTraffic();
    // Roads only alongside the metas they serve: a genesis flag with no
    // children (a bare marker, or one whose children were removed) draws none.
    if (children) man.drawTraffic(visual);
    if (changed && _.contains([COLOR_GREEN, COLOR_BROWN], f.secondaryColor)) man.save();
    if (!changed && f.secondaryColor !== COLOR_CYAN) f.setColor(f.color, COLOR_CYAN);
}

export type PlanLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
// Optional level: offered at every RCL, but only by makeSite's second pass,
// after every required tile the room can build (levels 0..RCL) is placed.
export const kAllLvls = 9;
export type legend = {
    [tile: string]: [PlanLevel, BuildableStructureConstant]
}

export function rotate(x: number, y: number, color: ColorConstant): [number, number] {
    switch (color) {
        case COLOR_RED: return [-x, y];
        case COLOR_ORANGE: return [x, -y];
        case COLOR_BLUE: return [-y, x];
        case COLOR_YELLOW: return [y, -x];
        case COLOR_PURPLE: return [-y, -x];
    }
    return [x, y]
}

export function makeTemplate(mem: MetaMem, l: legend, points: string[], tmpl: string) {
    const [x, y] = coordsFromXY(mem.xy);
    const rows = _(tmpl.split('\n'))
        .map(s => s.trim())
        .filter(s => s.length > 1)
        .value();
    const wy = rows.length;
    const wx = _.first(rows).length;
    const oy = Math.floor(wy / 2);
    const ox = Math.floor(wx / 2);
    for (let iy = 0; iy < wy; iy++) {
        const row = rows[iy];
        for (let ix = 0; ix < row.length; ix++) {
            const tile = row[ix];
            if (tile === '.') continue;
            const [tx, ty] = rotate(ix - ox, iy - oy, mem.color);
            // Off the room: nothing to plan (and coordsToXY would pack it
            // into another tile's xy).
            if (x + tx < 0 || x + tx > 49 || y + ty < 0 || y + ty > 49) continue;
            const xy = coordsToXY(x + tx, y + ty);

            const i = parseInt(tile, 10);
            if (points[i]) {
                mem.points[points[i]] = xy;
                continue;
            }

            if (!l[tile]) {
                console.log(`BAD TEMPLATE ${tile}@${ix},${iy}`);
                continue;
            }

            const [lvl, stype] = l[tile];
            addMemStruct(mem, stype, lvl, xy);
        }
    }
}

// Retire whatever this meta plans at `xy` once the room reaches `rcl`.
export function addMemRetire(mem: MetaMem, xy: number, rcl: number) {
    if (!mem.retire) mem.retire = {};
    mem.retire[xy] = rcl;
}

export function addMemStruct(mem: MetaMem, stype: BuildableStructureConstant, lvl: PlanLevel, xy: number) {
    if (!mem.structs[stype]) {
        mem.structs[stype] = { [lvl]: [xy] };
    } else if (!mem.structs[stype]![lvl]) {
        mem.structs[stype]![lvl] = [xy];
    } else {
        mem.structs[stype]![lvl]!.push(xy);
    }
}

function addMemSpotRampart(mem: MetaMem, name: string, lvl: PlanLevel) {
    const xy = mem.points[name]
    if (xy) {
        addMemStruct(mem, STRUCTURE_RAMPART, lvl, xy);
    }
}

function addMemRamparts(mem: MetaMem, stype: BuildableStructureConstant) {
    _.forEach(mem.structs[stype]!,
        (xys, lvl) => _.forEach(xys!,
            xy => addMemStruct(mem, STRUCTURE_RAMPART, Math.max(3,+lvl!) as PlanLevel, xy)));
}

export function cleanMem(mem: MetaMem) {
    _.forEach(mem.structs, lvls => _.forEach(lvls!, (xys, lvl) => lvls![lvl as PlanLevel] = _.uniq(xys!)));
}

interface ManagerMem {
    metas: MetaMem[]
    // The roads MetaManager planned for every meta's traffic(); not a meta.
    traffic?: TrafficPlanMem
    // The room's name for itself: the genesis flag's name, stamped by
    // runGenesis. New spawns are named after it (MetaManager.spawnNames).
    name?: string
    // Unowned room: plan level up to which ActiveStrat places the planned
    // road sites and keeps the built roads repaired (maxHits), instead of
    // roomLevel's 0. Startup sets it (kTrafficLevel) while GCL is full and
    // the room is free, so the genesis roads go in ahead of the claim.
    prebuild?: number
    keep?: number[]
    drop?: number[]
    roadkeep?: number[]
    roaddrop?: number[]
    [STRUCTURE_RAMPART]?: Record<number, MAXHITS>
    [STRUCTURE_WALL]?: Record<number, MAXHITS>
}

declare global {
    interface RoomMemory {
        meta?: ManagerMem
    }
}

export interface MetaMem {
    name: string
    color: ColorConstant
    priority?: number
    xy: number
    points: MetaPoints
    structs: MetaStructs
    onramps?: number[]
    // Tile -> RCL from which the structure planned there is retired: no longer
    // built, repaired or drawn, and destroyed by MetaManager.retire().
    retire?: MetaRetire
    // Traffic entries stored at plan time, for metas that cannot derive them
    // (the mission-planned Meta_rroad); see MetaStructure.traffic().
    traffic?: TrafficMem[]
    // The source tile of a source meta whose anchor is not the source
    // (Meta_spawnsrc: its flag stands on the spawn).
    src?: number
    // Meta_ctrlwall (metactrlwall.ts): the wall tile opened to let a creep
    // reach the controller.
    door?: number
}

// MetaManager's traffic plan, Memory.rooms[x].meta.traffic: a MetaMem named
// "traffic" holding only roads, by level. xy is the traffic origin it was
// planned from (0 without one).
interface TrafficPlanMem extends MetaMem {
    // Hash of the inputs (MetaManager.trafficSig); "" (a forced replan)
    // matches nothing, so the next upkeep pass replans.
    sig: string
    // Game.time of the plan.
    at?: number
    // Entries whose search reached no goal (describeTraffic).
    fail?: string[]
    // Each level's tiles are ordered by range to the nearest source
    // (MetaManager.sortTraffic). Plans from before Oct 2026 are sorted once
    // when the manager loads.
    sorted?: boolean
}
type MetaRetire = {
    [xy: number]: number
}
type MetaPoints = {
    [name: string]: number
}
type MetaLevel = {
    [lvl in PlanLevel]?: number[]
}
type MetaStructs = {
    [struct in BuildableStructureConstant]?: MetaLevel
}

type blocker = Structure | ConstructionSite | null;

// requestSite: ticks between requests served in one room, the most sites of
// ours the room may hold for one to be served, and the structure types a
// request may place, in the upkeep's order. Ramparts and walls are left to
// the upkeep: a rampart built on request and not kept up is gone in a day.
const kRequestPace = 10;
const kRequestSites = 6;
const kRequestTypes: BuildableStructureConstant[] = [
    STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_STORAGE, STRUCTURE_TERMINAL,
    STRUCTURE_LINK, STRUCTURE_CONTAINER, STRUCTURE_EXTRACTOR, STRUCTURE_LAB, STRUCTURE_ROAD,
];
// MetaManager.run places a meta's urgent sites while the room has at most
// this many sites.
const kUrgentSites = 4;
// Ticks between "meta clash" log lines (MetaManager.protectedBlocker).
const kClashPace = 100;

function metaOrder(l: MetaStructure, r: MetaStructure) {
    if (r.priority === l.priority) {
        if (l.name < r.name) {
            return -1;
        }
        if (r.name < l.name) {
            return 1;
        }
        return 0;
    }
    return r.priority - l.priority;
}

export class MetaManager {
    metas: MetaStructure[]
    // The roads planned for every meta's traffic() (memory.traffic); not one
    // of the metas. Null until a meta declares traffic.
    traffic: TrafficPlan | null = null
    // The metas may have changed since the traffic was last checked against
    // them (updateTraffic compares signatures). In memory only: a global
    // reset checks every room once.
    trafficDirty = true
    // The plan no longer matches the metas and awaits a replan: its roads are
    // not placed meanwhile (a deleted leg's tiles, a moved field's).
    trafficStale = false
    // No traffic plan before this tick (a plan ran out of CPU).
    trafficRetry = 0
    trafficDrawn = -1
    // Origin at the last checkTrafficOrigin; undefined until the first check.
    lastOrigin: number | null | undefined = undefined
    birth = 0
    begin = 0
    wallHits = 20;
    constructor(readonly name: string) {
        const metaMem = this.memory;
        if (metaMem.traffic) this.traffic = new TrafficPlan(metaMem.traffic, this);
        this.metas = _.compact(_.map(metaMem.metas, mem => newMeta(mem, this))) as MetaStructure[];
        this.metas.sort(metaOrder);
        for (const meta of this.metas) {
            if (meta.migrate()) Game.rooms[name]?.log(meta.name, "meta memory migrated");
        }
        // One-time fix for plans saved before the sort existed.
        if (metaMem.traffic && !metaMem.traffic.sorted && this.sortTraffic(metaMem.traffic)) {
            Game.rooms[name]?.log("traffic plan sorted by source range");
        }
        this.save();
        this.birth = Game.time
        this.begin = 10 + _.random(50);
    }

    get room(): Room | null {
        return Game.rooms[this.name];
    }

    get memory(): ManagerMem {
        let roomMem = Memory.rooms[this.name];
        if (!roomMem) {
            roomMem = Memory.rooms[this.name] = { links: {} } as RoomMemory;
        }
        let metaMem = roomMem.meta;
        if (!metaMem) {
            return roomMem.meta = {
                metas: [],
            };
        }
        return metaMem;
    }

    // Any save may have moved the traffic: the next upkeep pass checks. A room
    // whose metas no longer declare any traffic drops its roads on the next
    // tick, vision or not (flushTrafficDrops), unless traffic is back by then.
    save() {
        this.clearHitsCache();
        this.memory.metas = _.map(this.metas, meta => meta.mem);
        this.trafficDirty = true;
        if (this.traffic && !this.declaresTraffic()) trafficDrops.set(this.name, Game.time);
    }

    clearHitsCache() {
        const metaMem = this.memory;
        delete metaMem.drop;
        delete metaMem.keep;
        delete metaMem.roaddrop;
        delete metaMem.roadkeep;
        delete metaMem[STRUCTURE_RAMPART];
        delete metaMem[STRUCTURE_WALL];
    }

    // Destroy one structure standing on a retired tile (MetaMem.retire), then
    // drop the maxHits cache so the retired tile stops reading as repairable.
    retire(room: Room): boolean {
        for (const meta of this.metas) {
            if (meta.retire(room)) {
                this.clearHitsCache();
                return true;
            }
        }
        return false;
    }

    run() {
        const room = Game.rooms[this.name];
        if (!room) return;

        if (Game.time < this.birth + this.begin) {
            Game.rooms[this.name].dlog("Anti-thrashing");
            //return 
        }

        if (this.updateTraffic()) return;
        if (Game.time % kRetirePace === 0 && this.retire(room)) return;

        const nsites = room.find(FIND_MY_CONSTRUCTION_SITES).length
        // What a meta cannot wait for (MetaStructure.urgent: the dumper's
        // containers, which the room's order leaves behind every extension)
        // goes ahead of that order and past the site gate, up to
        // kUrgentSites sites.
        if (nsites <= kUrgentSites) {
            const urgent = _.uniq(_.flatten(this.metas.map(m => m.urgent(room))));
            for (const stype of urgent) {
                if (this.makeSite(stype)) return;
            }
        }
        if (nsites > 2) {
            Game.rooms[this.name]?.dlog("Full on sites", nsites);
            return;
        }

        const towers = room.findStructs(STRUCTURE_TOWER);
        if (towers.length < 1) {
            if (this.makeSite(STRUCTURE_TOWER)) return;
        }
        const spawns = room.findStructs(STRUCTURE_SPAWN);
        if (spawns.length < 1) {
            if (this.makeSite(STRUCTURE_SPAWN)) return;
        }
        if (room.energyCapacityAvailable < 600) {
            if (this.makeSite(STRUCTURE_EXTENSION)) return;
        }
        return this.makeSite(STRUCTURE_TERMINAL) ||
            this.makeSite(STRUCTURE_TOWER) ||
            this.makeSite(STRUCTURE_SPAWN) ||
            this.makeSite(STRUCTURE_EXTENSION) ||
            this.makeSite(STRUCTURE_STORAGE) ||
            this.makeSite(STRUCTURE_WALL) ||
            this.clearCtrlLink(room) ||
            this.makeSite(STRUCTURE_LINK) ||
            this.makeSite(STRUCTURE_CONTAINER) ||
            this.makeSite(STRUCTURE_EXTRACTOR) ||
            this.makeSite(STRUCTURE_LAB) ||
            this.makeSite(STRUCTURE_OBSERVER) ||
            this.makeSite(STRUCTURE_NUKER) ||
            this.makeSite(STRUCTURE_POWER_SPAWN) ||
            (!factoryDisabled() && this.makeSite(STRUCTURE_FACTORY)) ||
            this.makeSite(STRUCTURE_RAMPART) ||
            (!this.trafficStale && this.makeSite(STRUCTURE_ROAD)) ||
            false
            ;
    }

    // Upkeep for rooms we do not own (ActiveStrat): only the structures that
    // need no RCL there. Same two-site gate as run().
    runUnowned(): boolean {
        const room = this.room;
        if (!room) return false;
        if (this.updateTraffic()) return true;
        if (room.find(FIND_MY_CONSTRUCTION_SITES).length > 2) return false;
        return this.makeSite(STRUCTURE_CONTAINER) || (!this.trafficStale && this.makeSite(STRUCTURE_ROAD, this.unownedLevel));
    }

    // The plan level an unowned room builds and repairs roads up to
    // (memory.prebuild, else 0).
    get unownedLevel(): number {
        return this.memory.prebuild || 0;
    }

    // Set (or with null clear) memory.prebuild. The maxHits caches are
    // flushed when it changes, since they encode the old level.
    setPrebuild(level: number | null) {
        const cur = this.memory.prebuild;
        if ((level ?? undefined) === cur) return;
        if (level === null) delete this.memory.prebuild;
        else this.memory.prebuild = level;
        this.clearHitsCache();
        Game.rooms[this.name]?.log("prebuild level", cur, "->", level);
    }

    getMeta(name: string): MetaStructure | null {
        return _.find(this.metas, meta => meta.name === name) || null;
    }

    deleteMeta(name: string) {
        _.remove(this.metas, m => m.name === name);
        this.trafficDirty = true;
    }

    setMeta(meta: MetaStructure) {
        _.remove(this.metas, m => m.name === meta.name);
        const dropped = meta.pruneTerrain();
        if (dropped.length) console.log(`${this.name} ${meta.name}: on terrain wall, not planned: ${dropped.join(" ")}`);
        this.warnClashes(meta);
        this.trafficDirty = true;
        this.metas.push(meta);
        this.metas.sort(metaOrder);
    }

    // Names of the planned metas (the traffic plan included) that claim the
    // tile (MetaStructure.claims), `except` left out.
    claimants(xy: number, except?: string): string[] {
        return this.planned().filter(m => m.name !== except && m.claims(xy)).map(m => m.name);
    }

    // Log every tile where `meta` plans a structure that another planned meta
    // plans a different one on (ramparts and road-with-container excepted),
    // so a genesis YELLOW shows the clash before GREEN commits it. Two plans
    // on one tile otherwise fight over the site every tick (makeSite now
    // refuses that, protectedBlocker) or build the wrong thing.
    warnClashes(meta: MetaStructure) {
        const others = this.planned().filter(m => m.name !== meta.name);
        _.forEach(meta.mem.structs, (lvls, stype) => {
            if (stype === STRUCTURE_RAMPART) return;
            for (const xy of _.flatten(_.values(lvls!)) as number[]) {
                for (const other of others) {
                    _.forEach(other.mem.structs, (olvls, ostype) => {
                        if (ostype === STRUCTURE_RAMPART || ostype === stype) return;
                        if (canShare(stype as StructureConstant, ostype as StructureConstant)) return;
                        if (!_.any(olvls!, xys => _.contains(xys!, xy))) return;
                        const [x, y] = coordsFromXY(xy);
                        debug.warn(this.name, "meta clash:", meta.name, stype, "and", other.name, ostype, "both planned at", `${x},${y}`);
                    });
                }
            }
        });
    }

    getSpot(name: string): RoomPosition | null {
        for (const meta of this.metas) {
            const xy = meta.getSpot(name);
            if (!xy) continue;
            return fromXY(xy, this.name);
        }
        return null;
    }

    // Every standing spot named `prefix` or `prefix` + digits ("ctrl",
    // "ctrl2", "ctrl3": Meta_dumper's upgrade spots), in name order, so the
    // bare name comes first.
    getSpots(prefix: string): RoomPosition[] {
        const found: [string, number][] = [];
        const re = new RegExp("^" + prefix + "[0-9]*$");
        for (const meta of this.metas) {
            _.forEach(meta.mem.points, (xy, name) => {
                if (re.test(name!)) found.push([name!, xy]);
            });
        }
        return _.sortBy(found, f => f[0]).map(f => fromXY(f[1], this.name));
    }

    // The directions `spawn` may hatch a creep in, when the meta that plans
    // the spawn has a say (Meta_spawnsrc keeps its miner's tile free);
    // undefined = any. The SpawnDaemon passes it for every egg that names
    // no directions of its own.
    spawnDirections(spawn: StructureSpawn): DirectionConstant[] | undefined {
        const xy = toXY(spawn.pos);
        for (const meta of this.metas) {
            if (!meta.hasAny(STRUCTURE_SPAWN, xy)) continue;
            return meta.spawnDirections(spawn);
        }
        return undefined;
    }

    getSite(stype: BuildableStructureConstant): RoomPosition | null {
        for (const meta of this.metas) {
            const xy = meta.getSite(stype);
            if (xy === null) continue;
            return fromXY(xy, this.name);
        }
        return null;
    }

    getSites(stype: BuildableStructureConstant): RoomPosition[] {
        let sites = [];
        for (const meta of this.metas) {
            const ps = meta.getSites(stype).map(xy => fromXY(xy, this.name));
            sites.push(...ps);
        }
        return sites;
    }

    // The metas and the traffic plan, in metaOrder (the plan sorts at
    // priority 0 under its name): what upkeep, purge, maxHits and getMatrix walk.
    planned(): MetaStructure[] {
        if (!this.traffic) return this.metas;
        return this.metas.concat(this.traffic).sort(metaOrder);
    }

    // Planned structures and standing spots block, planned roads are cheap;
    // the traffic plan's roads count unless "traffic" is excluded.
    getMatrix(exclude: string[] = []) {
        const cm = new PathFinder.CostMatrix();
        for (const meta of this.planned()) {
            if (_.contains(exclude, meta.name)) continue;
            meta.fillMatrix(cm);
        }
        return cm;
    }

    path(cm: CostMatrix, from: RoomPosition, goals: Goal[]) {
        return PathFinder.search(from, goals,
            {
                roomCallback: roomName => {
                    if (roomName !== this.name) return false;
                    return cm;
                },
                plainCost: kPathPlain,
                swampCost: kPathSwamp,
                heuristicWeight: kPathRoad,
            });
    }

    // ---- Traffic: the roads connecting what the metas declare (traffic()),
    // planned for all of them together so they coalesce (metatraffic.ts).

    // Where the base metas' roads start: the planned storage, else the genesis
    // flag standing in for it (storageOrParent, resolved at traffic time).
    trafficOrigin(): number | null {
        const store = this.getSite(STRUCTURE_STORAGE);
        if (store) return toXY(store);
        const flag = this.memory.name ? Game.flags[this.memory.name] : undefined;
        return flag && flag.pos.roomName === this.name ? toXY(flag.pos) : null;
    }

    // Does any meta declare traffic, whether or not its src resolves?
    declaresTraffic(): boolean {
        return _.any(this.metas, m => m.traffic().length > 0 || m.trafficRoots().length > 0);
    }

    // Every traffic entry the metas declare, metas in order, with a kOrigin
    // src resolved to trafficOrigin(); entries from a missing origin are left
    // out.
    getTraffic(): TrafficMem[] {
        const origin = this.trafficOrigin();
        // The roads between the nodes first: they are the trunks the
        // entries below coalesce onto.
        const out: TrafficMem[] = this.nodeTraffic(origin);
        for (const meta of this.metas) {
            for (const decl of meta.traffic()) {
                if (decl && decl.src === kOrigin && origin === null) continue;
                const e = decl && decl.src === kOrigin ? { ...decl, src: origin! } : decl;
                if (validTraffic(e)) out.push(e);
                else Game.rooms[this.name]?.log(meta.name, "bad traffic entry", JSON.stringify(decl));
            }
        }
        return out;
    }

    // The entries the metas' traffic nodes stand for: a road between every
    // two roots (each pair once) and from every root to every leaf. Roots
    // in meta order, except that the root on the traffic origin (the
    // storage) goes first, so the trunks radiate from it as the origin
    // entries always did; where no meta declares a root there, the origin
    // itself (the genesis flag standing in for the storage) is one, with a
    // road to beside it.
    nodeTraffic(origin: number | null): TrafficMem[] {
        let roots: TrafficNode[] = _.flatten(this.metas.map(m => m.trafficRoots()));
        const leaves: TrafficNode[] = _.flatten(this.metas.map(m => m.trafficLeaves()));
        if (!roots.length) return [];
        if (origin !== null) {
            const at = roots.filter(r => r.xy === origin);
            roots = at.length ? [...at, ...roots.filter(r => r.xy !== origin)] : [{ xy: origin, range: 1 }, ...roots];
        }
        const rcl = (n: TrafficNode) => n.rcl ?? kTrafficLevel;
        const swamp = (n: TrafficNode) => n.swamp ?? rcl(n);
        const link = (a: TrafficNode, b: TrafficNode): TrafficMem => ({
            src: a.xy, dest: b.xy, range: b.range,
            rcl: Math.min(rcl(a), rcl(b)), swamp: Math.min(swamp(a), swamp(b)),
        });
        const out: TrafficMem[] = [];
        for (let i = 0; i < roots.length; i++) {
            for (let j = i + 1; j < roots.length; j++) {
                if (roots[i].xy !== roots[j].xy) out.push(link(roots[i], roots[j]));
            }
        }
        for (const root of roots) {
            for (const leaf of leaves) out.push(link(root, leaf));
        }
        return out;
    }

    // Everything a plan is made from: the entries (their ends resolved) and
    // every meta's structures and spots, which the paths route around. Any
    // change to a meta changes it.
    trafficSig(entries: TrafficMem[]): string {
        const metas = this.metas.map(m => [m.name, m.priority, m.mem.xy, m.mem.color, m.mem.structs, m.mem.points]);
        // The origin is an input of its own: the matrix keeps roads off its
        // tile even when no entry starts there.
        return hashString(JSON.stringify([kTrafficVersion, this.trafficOrigin(), entries, metas]));
    }

    // Replan the traffic once the metas changed (trafficSig no longer matches
    // the plan's; a forced plan's is ""). Needs vision and
    // bucket. Paced unless `now` (console): one room per tick, not in the
    // manager's first ticks (begin), not within kTrafficRetry ticks of a plan
    // that ran out of CPU. True when it planned this tick, so the caller
    // leaves site placement for the next. Also drops the plans of rooms left
    // without traffic (flushTrafficDrops), since every owned room calls this
    // every tick.
    // With `fresh` (console, implies now) the search ignores the plan being
    // replaced: what the metas' other roads and the weights alone would lay.
    // The sites the new plan drops are still removed against the old plan.
    updateTraffic(now = false, fresh = false): boolean {
        flushTrafficDrops();
        // The metas changed (or the global is new): the walks' pockets too.
        if (this.trafficDirty) this.syncWalkAvoid();
        const room = this.room;
        if (!room) return false;
        // A dirty room is hashed once, ahead of the pacing and bucket gates,
        // so a plan the metas have moved past is known stale (and its roads
        // are not placed, see run()) even while the replan itself must wait.
        if (this.trafficDirty) {
            this.trafficDirty = false;
            this.trafficStale = this.traffic?.mem.sig !== this.trafficSig(this.getTraffic());
        }
        if (!now && !this.trafficStale) return false;
        if (Game.cpu.bucket < kTrafficBucket + kTrafficHeadroom) return false;
        if (!now && (Game.time < this.birth + this.begin || Game.time < this.trafficRetry || trafficTick === Game.time)) return false;
        const entries = this.getTraffic();
        const sig = this.trafficSig(entries);
        if (!entries.length) {
            this.dropTraffic();
            this.trafficStale = false;
            return false;
        }
        trafficTick = Game.time;
        const start = Game.cpu.getUsed();
        const previous = this.traffic ? this.traffic.getSites(STRUCTURE_ROAD) : [];
        const cm = trafficMatrix(this.name, this.getMatrix([kTrafficName]), fresh ? [] : previous);
        // With no storage planned the genesis flag stands where it will go:
        // keep roads off that tile as the storage will.
        const origin = this.trafficOrigin();
        if (origin !== null && !this.getSite(STRUCTURE_STORAGE)) {
            const [ox, oy] = coordsFromXY(origin);
            cm.set(ox, oy, 0xFF);
        }
        const result = planTraffic(this.name, cm, this.ringTiles(), entries, !room.controller?.my);
        if (!result) {
            this.trafficRetry = Game.time + kTrafficRetry;
            room.log("traffic plan ran out of CPU; next try at", this.trafficRetry);
            return true;
        }
        const removed = this.commitTraffic(result, sig, previous);
        this.trafficStale = false;
        room.log("traffic planned:", entries.length, "entries,", result.roads.size, "roads,",
            removed, "dropped sites removed,", result.fail.length, "failed,",
            (Game.cpu.getUsed() - start).toFixed(1), "cpu");
        for (const e of result.fail) room.log("traffic entry reached no goal", describeTraffic(e));
        return true;
    }

    // Hand the Rewalker the tiles the metas want walks kept off (walkAvoid).
    syncWalkAvoid() {
        const tiles = new Map<number, number>();
        for (const meta of this.metas) {
            for (const xy of meta.walkAvoid()) tiles.set(xy, kPocketCost);
        }
        setWalkAvoid(this.name, tiles);
    }

    // Console: replan now (bucket and vision permitting), whatever the signature.
    replanTraffic(): boolean {
        return this.updateTraffic(true);
    }

    // Console: replan now with the old plan ignored, so its roads no longer
    // pull the new one onto themselves.
    replanTrafficFresh(): boolean {
        return this.updateTraffic(true, true);
    }

    // Replan on the next upkeep pass whatever the signature (BLUE): the plan's
    // signature is cleared in memory, so a global reset does not lose it.
    // Memory is re-parsed every tick, so the plan's runtime mem (what
    // updateTraffic compares) and the live Memory object are both written.
    forceTraffic() {
        if (this.traffic) this.traffic.mem.sig = "";
        const live = this.memory.traffic;
        if (live) live.sig = "";
        this.trafficDirty = true;
    }

    // The genesis flag stands in for the storage until one is planned; a
    // moved flag moves the roads without any meta being saved. Compared with
    // the origin last seen (not the plan's, which stays put while the
    // signature judges the move unchanged), so each move dirties once.
    checkTrafficOrigin() {
        const origin = this.trafficOrigin();
        if (origin === this.lastOrigin) return;
        this.lastOrigin = origin;
        this.trafficDirty = true;
    }

    // Planned storage, terminal and spawns: planTraffic rings each with roads.
    ringTiles(): number[] {
        const out: number[] = [];
        for (const stype of kRingTypes) {
            for (const p of this.getSites(stype)) out.push(toXY(p));
        }
        return out;
    }

    // The room's source tiles: the asrc/bsrc metas' tiles (known without
    // vision), else the sources in view.
    sourceTiles(): number[] {
        const metas = this.metas.filter(m => _.contains(kSourceRoles, m.role)).map(m => m.mem.src ?? m.mem.xy);
        if (metas.length) return metas;
        return (Game.rooms[this.name]?.find(FIND_SOURCES) || []).map(s => toXY(s.pos));
    }

    // Order each level's road tiles by range to the nearest source, nearest
    // first (stable: ties keep the planner's order), so makeSite, which takes
    // a level's first free tile, lays the roads around the sources before
    // the rest. False, and the plan untouched, when the room has no known
    // source. Sets mem.sorted.
    sortTraffic(mem: TrafficPlanMem): boolean {
        const srcs = this.sourceTiles().map(coordsFromXY);
        if (!srcs.length) return false;
        const roads = mem.structs[STRUCTURE_ROAD];
        if (roads) {
            const range = (xy: number) => {
                const [x, y] = coordsFromXY(xy);
                return _.min(srcs.map(([sx, sy]) => Math.max(Math.abs(sx - x), Math.abs(sy - y))));
            };
            for (const lvl of _.keys(roads)) {
                roads[lvl as PlanLevel] = _.sortBy(roads[lvl as PlanLevel]!, range);
            }
        }
        mem.sorted = true;
        return true;
    }

    // Store a new plan and remove our road sites on the tiles it dropped.
    // Dropped built roads are left to decay (maxHits no longer keeps them).
    // Returns the number of sites removed.
    commitTraffic(result: TrafficResult, sig: string, previous: number[]): number {
        const mem = newTrafficMem(this.trafficOrigin() || 0);
        mem.sig = sig;
        mem.at = Game.time;
        for (const [xy, lvl] of result.roads) addMemStruct(mem, STRUCTURE_ROAD, lvl as PlanLevel, xy);
        this.sortTraffic(mem);
        if (result.fail.length) mem.fail = result.fail.map(describeTraffic);
        this.memory.traffic = mem;
        this.traffic = new TrafficPlan(mem, this);
        this.clearHitsCache();
        return this.removeRoadSites(previous.filter(xy => !result.roads.has(xy)));
    }

    // No traffic left: forget the plan and remove its sites; its built roads
    // decay.
    dropTraffic() {
        const plan = this.traffic;
        if (!plan) return;
        const removed = this.removeRoadSites(plan.getSites(STRUCTURE_ROAD));
        delete this.memory.traffic;
        this.traffic = null;
        this.clearHitsCache();
        debug.log(this.name, "traffic plan dropped: no traffic entries left;", removed, "road sites removed");
    }

    // Remove our road sites on `xys`, except where a meta still plans a road.
    // Walks Game.constructionSites, which holds our sites in rooms we cannot
    // see too, and remove() needs no vision.
    removeRoadSites(xys: number[]): number {
        const drop = new Set(xys.filter(xy => !_.any(this.metas, m => m.hasAny(STRUCTURE_ROAD, xy))));
        if (!drop.size) return 0;
        let n = 0;
        for (const id in Game.constructionSites) {
            const site = Game.constructionSites[id];
            if (site.structureType !== STRUCTURE_ROAD || site.pos.roomName !== this.name) continue;
            if (drop.has(toXY(site.pos)) && site.remove() === OK) n++;
        }
        return n;
    }

    // Draw the plan's roads not built yet, at most once a tick however many
    // callers (genesis flag, missions) ask.
    drawTraffic(v?: RoomVisual) {
        if (!this.traffic || this.trafficDrawn === Game.time) return;
        this.trafficDrawn = Game.time;
        this.traffic.draw(v || new RoomVisual(this.name));
    }

    // Console: one line on the plan.
    trafficStatus(): string {
        const entries = this.getTraffic();
        const mem = this.memory.traffic;
        if (!mem) return `${this.name} traffic: no plan, ${entries.length} entries`;
        const roads: MetaLevel = mem.structs[STRUCTURE_ROAD] || {};
        const lvls = _.map(roads, (xys: number[], lvl: string) => `${lvl}:${xys.length}`).join(" ");
        const stale = mem.sig !== this.trafficSig(entries) ? " STALE" : "";
        const at = mem.at === undefined ? "never" : `${Game.time - mem.at} ticks ago`;
        const fail = mem.fail ? ` fail: ${mem.fail.join(" ")}` : "";
        return `${this.name} traffic: ${entries.length} entries, roads by level ${lvls || "none"}, planned ${at}${stale}${fail}`;
    }

    // The names offered to a new spawn, from the room's meta name (the
    // genesis flag's name): "Noon", "Nooner", "Noonest". Empty before a
    // genesis pass has stamped the name.
    spawnNames(): string[] {
        const base = this.memory.name;
        if (!base) return [];
        return [base, base + "er", base + "est"];
    }

    // createConstructionSite that names a spawn after the room when it can.
    // Each name in spawnNames() is tried in turn (a name already used by a
    // spawn or spawn site anywhere is ERR_INVALID_ARGS); with all of them
    // taken the game picks its own name.
    createSite(pos: RoomPosition, stype: BuildableStructureConstant): ScreepsReturnCode {
        if (stype === STRUCTURE_SPAWN) {
            for (const name of this.spawnNames()) {
                if (Game.spawns[name]) continue;
                const ret = pos.createConstructionSite(stype, name);
                if (ret !== ERR_INVALID_ARGS) return ret;
            }
        }
        return pos.createConstructionSite(stype);
    }

    // A creep with WORK and nothing to do asks for something to build:
    // place a site for the first planned, unbuilt structure within `range`
    // of `pos` that the room may build now (idleSite, below: a miner on a
    // full container). It goes past the upkeep's order and its two-site
    // gate, which exist to keep the room's few builders on one thing at a
    // time; a miner that cannot leave its tile is not one of them. One
    // request a room per kRequestPace ticks, none with kRequestSites sites
    // already standing. Levels as the upkeep's: up to the room's level and
    // the optional ones in a room of ours; in a room nobody owns containers
    // at level 0 and roads up to the prebuild level. Never ramparts or
    // walls, and nothing is purged or destroyed to make room. True when a
    // site was placed.
    nextRequest = 0;
    requestSite(pos: RoomPosition, range = 3): boolean {
        const room = this.room;
        if (!room || pos.roomName !== this.name || Game.time < this.nextRequest) return false;
        this.nextRequest = Game.time + kRequestPace;
        const ctrl = room.controller;
        const owned = !!ctrl?.my;
        if (!owned && ctrl?.owner) return false;
        if (room.find(FIND_MY_CONSTRUCTION_SITES).length >= kRequestSites) return false;
        const rcl = Number(roomLevel(room));
        for (const stype of kRequestTypes) {
            if (!owned && stype !== STRUCTURE_ROAD && stype !== STRUCTURE_CONTAINER) continue;
            if (stype === STRUCTURE_ROAD && this.trafficStale) continue;
            if (this.hostileHold(room, stype)) continue;
            const maxLvl = owned ? rcl : (stype === STRUCTURE_ROAD ? this.unownedLevel : 0);
            const xys: number[] = [];
            for (const meta of this.planned()) {
                _.forEach(meta.mem.structs[stype]!, (tiles, lvlKey) => {
                    const lvl = Number(lvlKey);
                    if (lvl === kAllLvls ? !owned : lvl > maxLvl) return;
                    for (const xy of tiles!) {
                        if (meta.isRetired(xy, rcl)) continue;
                        // A meta's own say on what it still plans (Meta_dumper
                        // drops its first container at the storage's level).
                        if (owned && !meta.has(stype, rcl, xy)) continue;
                        if (fromXY(xy, this.name).inRangeTo(pos, range)) xys.push(xy);
                    }
                });
            }
            for (const xy of _.sortBy(_.uniq(xys), t => fromXY(t, this.name).getRangeTo(pos))) {
                const [free] = checkSitePos(fromXY(xy, this.name), stype);
                if (!free) continue;
                const ret = this.createSite(free, stype);
                if (ret === OK) {
                    room.log("site on request:", stype, "at", free.x, free.y, "for an idle creep at", pos.x, pos.y);
                    return true;
                }
                // Over the room's allowance for this type: try the next one.
                if (ret === ERR_RCL_NOT_ENOUGH || ret === ERR_FULL) break;
            }
        }
        return false;
    }

    // While armed hostiles (not Source Keepers, which never leave) are in the
    // room only defences get sites: a site elsewhere would be trampled or
    // draw builders into the fight. Roads wait for any enemy creep, armed or
    // not: an unarmed scout wandering over a road site removes it too.
    hostileHold(room: Room, stype: BuildableStructureConstant): boolean {
        if (stype === STRUCTURE_RAMPART || stype === STRUCTURE_TOWER) return false;
        const threats = stype === STRUCTURE_ROAD ? room.enemies : room.hostiles;
        return _.any(threats, h => !h.keeper);
    }

    // A site for `stype` from the first planned meta that has a free tile
    // for it at a level up to `maxLvl` (the room's level by default), else
    // an optional (kAllLvls) one. True when a site was created.
    makeSite(stype: BuildableStructureConstant, maxLvl: number = Number(roomLevel(Game.rooms[this.name]))): boolean {
        const room = Game.rooms[this.name];
        if (!room) return false;
        if (this.hostileHold(room, stype)) return false;
        const planned = this.planned();
        let blocker: blocker = null;
        let blocked: MetaStructure | null = null;
        for (const meta of planned) {
            const [free, newblocker] = meta.findSite(stype, room, maxLvl);
            if (free) {
                const ret = this.createSite(free, stype);
                if (ret === OK) return true;
                // Never purge in a room we do not own: the RCL error there
                // means the room is someone else's, not that we are over a limit.
                if (ret === ERR_RCL_NOT_ENOUGH) return roomLevel(room) ? this.purgeOptional(stype) : false;
                room.errlog(ret, "Failed  to create site", stype, free.xy, "blocker", newblocker);
            }
            if (!blocker && newblocker) {
                if (this.protectedBlocker(newblocker, meta, stype)) continue;
                room.log(`found blocker of ${stype} in ${meta.name} at ${newblocker}`);
                blocker = newblocker;
                blocked = meta;
            }
        }

        if (blocker) {
            room.log("SITE BLOCKED!", stype, blocker, "for", blocked?.name);
            return this.removeDestroy(blocker);
        }

        blocker = null;
        for (const meta of planned) {
            const [free, newblocker] = meta.findOptional(stype, room);
            if (free) {
                const ret = this.createSite(free, stype);
                if (ret === OK) return true;
                if (ret === ERR_RCL_NOT_ENOUGH) return roomLevel(room) ? this.purge(stype) : false;
                room.errlog(ret, "Failed to create site", stype);
            }
            if (!blocker && newblocker) {
                if (this.protectedBlocker(newblocker, meta, stype)) continue;
                blocker = newblocker;
            }
        }
        if (blocker) {
            room.log("OPTIONAL SITE BLOCKED", stype, blocker);
            return this.removeDestroy(blocker);
        }

        return false;
    }

    // A blocker another planned meta put on the tile on purpose: a site or
    // structure of a type that meta plans there at this RCL. Removing it
    // would only have the two plans take turns on the tile, a site made and
    // removed every other tick (Rote's hub road under the ctrl link, Oct
    // 2026). The plan that sorts first (metaOrder) keeps the tile; when that
    // is the other meta, the blocker stays, `wanting`'s structure goes
    // unbuilt, and the clash is logged every kClashPace ticks. When
    // `wanting` sorts first the blocker is removed as before.
    protectedBlocker(blocker: Structure | ConstructionSite, wanting: MetaStructure, wanted: BuildableStructureConstant): boolean {
        const room = Game.rooms[this.name];
        if (!room) return false;
        const stype = blocker.structureType as BuildableStructureConstant;
        const xy = toXY(blocker.pos);
        const rcl = Number(roomLevel(room));
        const owner = _.find(this.planned(), m => m !== wanting && m.has(stype, rcl, xy));
        if (!owner || metaOrder(owner, wanting) > 0) return false;
        if (Game.time % kClashPace === 0) {
            room.log(`meta clash at ${blocker.pos.x},${blocker.pos.y}: ${wanting.name} wants ${wanted}, ${owner.name} keeps its ${stype}`);
        }
        return true;
    }

    purgeOptional(stype: BuildableStructureConstant): boolean {
        if (this.purge(stype)) {
            return true;
        }
        const room = Game.rooms[this.name];
        room.log("purging optional", stype);
        const metas = this.metas.slice().reverse();
        for (const meta of metas) {
            const lvls = meta.mem.structs[stype];
            if (!lvls) continue;
            const xys = lvls[kAllLvls];
            if (!xys) continue;
            for (const xy of xys) {
                const [x, y] = coordsFromXY(xy);
                const found = room.lookForAt(LOOK_STRUCTURES, x, y);
                for (const struct of found) {
                    if (struct.structureType === stype) {
                        return this.removeDestroy(struct);
                    }
                }
            }
        }
        return false;
    }

    purge(stype: BuildableStructureConstant): boolean {
        const room = Game.rooms[this.name];
        const rcl = room.controller && room.controller.level || 0;
        room.log("purging", stype);
        const structs = room.findStructs(stype);
        const planned = this.planned();
        for (const struct of structs) {
            const m = _.find(planned, m => m.has(stype, rcl, struct.pos.xy));
            if (!m) {
                return this.removeDestroy(struct);
            }
        }
        return false;
    }

    // ctrlLinkFirst (Dec 2026): a source meta's link that stands although
    // its plan moved past the room's RCL, while the ctrl link is planned at
    // this RCL, is neither built nor sited, and the room is at its link
    // cap. Left to makeSite, the ctrl link's refused site would have purge()
    // destroy whichever link no meta plans at this RCL; this names the one
    // link the switch means to give up, and nothing without the switch.
    // `on` stands in for the switch (the console helper's dry run).
    ctrlLinkVictim(room: Room, on = ctrlLinkFirstOn(this.name)): StructureLink | null {
        if (!on) return null;
        const rcl = Number(roomLevel(room));
        const lvls = linkLevels(this.name, on);
        if (Number(lvls.ctrl) > rcl) return null;
        const ctrlXY = this.getMeta("ctrl")?.getSite(STRUCTURE_LINK);
        if (ctrlXY === null || ctrlXY === undefined) return null;
        const links = room.findStructs(STRUCTURE_LINK) as StructureLink[];
        if (_.any(links, l => l.pos.xy === ctrlXY)) return null;
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_LINK });
        if (_.any(sites, s => s.pos.xy === ctrlXY)) return null;
        if (links.length + sites.length < (CONTROLLER_STRUCTURES[STRUCTURE_LINK][rcl] || 0)) return null;
        // bsrc's link is planned later than asrc's, so it goes first.
        for (const role of ["bsrc", "asrc"]) {
            const meta = this.getMeta(role);
            if (!meta || Number(role === "bsrc" ? lvls.bsrc : lvls.asrc) <= rcl) continue;
            const link = _.find(links, l => meta.hasAny(STRUCTURE_LINK, l.pos.xy));
            if (link) return link;
        }
        return null;
    }

    // Destroy ctrlLinkVictim's link, so the ctrl link's site fits next tick.
    clearCtrlLink(room: Room): boolean {
        if (!ctrlLinkFirstOn(this.name) || this.hostileHold(room, STRUCTURE_LINK)) return false;
        const victim = this.ctrlLinkVictim(room);
        if (!victim) return false;
        room.log("ctrlLinkFirst: destroying the source link at", victim.pos.x, victim.pos.y, "to make room for the ctrl link");
        return this.removeDestroy(victim);
    }

    removeDestroy(s: Structure | ConstructionSite) {
        s.room?.visual.line(25, 25, s.pos.x, s.pos.y, { color: "red" });
        if (s instanceof ConstructionSite) {
            const err = s.remove();
            s.room?.errlog(err as ScreepsReturnCode, "failed to remove site:", s);
            return err === OK;
        }

        const special = [
            STRUCTURE_STORAGE,
            STRUCTURE_TERMINAL,
            STRUCTURE_FACTORY,
        ];

        if (_.contains(special, s.structureType)) {
            const ctors = s.room.find(FIND_MY_CONSTRUCTION_SITES);
            for (const ctor of ctors) {
                if (_.contains(special, ctor.structureType)) {

                    s.room.visual.line(s.pos.x, s.pos.y, ctor.pos.x, ctor.pos.y, { color: "yellow" });
                    s.room.log(`Protected purge of ${s} by ${ctor}`);
                    return false;
                }
            }
        }
        // Never the room's last spawn: a plan whose spawn tile is not the
        // tile the first spawn was placed on (a hub flag put anywhere but
        // one step from it) would otherwise purge the one spawn at RCL1 to
        // make room for its own site, and nothing could rebuild it.
        if (s.structureType === STRUCTURE_SPAWN && (s as StructureSpawn).my && s.room.find(FIND_MY_SPAWNS).length <= 1) {
            if (Game.time % 100 === 0) s.room.log(`not destroying the room's only spawn ${s} for a planned site; move the plan onto it (layoutHome) or adopt it with an etc meta`);
            return false;
        }
        // One extension at a time (1 Dec 2026): none is destroyed while an
        // extension site of ours stands, so a moved field costs the room 50
        // capacity at once. run() is called every tick and its site gate
        // lets three sites stand, so a purge (the RCL's count is full) took
        // three extensions in six ticks; a planned road under an old
        // extension took another.
        if (s.structureType === STRUCTURE_EXTENSION &&
            _.any(s.room.find(FIND_MY_CONSTRUCTION_SITES), c => c.structureType === STRUCTURE_EXTENSION)) {
            return false;
        }
        // destroy() needs our room or our structure: in a room we do not
        // own, a leftover road, container or foreign building stays.
        if (!s.room.controller?.my && !(isOwnedStruct(s) && s.my)) {
            s.room.log("cannot destroy blocker in a room we do not own:", s);
            return false;
        }
        const err = s.destroy();
        s.room?.errlog(err, "failed to destory site:", s);
        return err === OK;
    }

    spawnEnergy(): SpawnEnergy[] {
        const room = Game.rooms[this.name];
        if (!room) return [];

        // Shuffle hi priority extns to balance energy drain among peers.
        const seFirst = [];
        let priority = Infinity;
        let toShuffle = [];
        for (const meta of this.metas) {
            if (meta.priority !== priority) {
                seFirst.push(..._.shuffle(toShuffle));
                priority = meta.priority;
                toShuffle = [];
            }
            toShuffle.push(...meta.spawnEnergyFirst());
        }
        seFirst.push(..._.shuffle(toShuffle));

        const seLast = [];
        for (const meta of this.metas) {
            seLast.push(...meta.spawnEnergyLast());
        }

        const rest = [];// as SpawnEnergy[];
        for (const se of room.findStructs(STRUCTURE_SPAWN, STRUCTURE_EXTENSION) as SpawnEnergy[]) {
            if (_.any(seFirst, first => se.id === first.id)) continue;
            if (_.any(seLast, last => se.id === last.id)) continue;
            rest.push(se);
        }
        const store = room.storage || room.terminal;
        if (store) {
            rest.sort((l, r) => l.pos.getRangeTo(store) - r.pos.getRangeTo(store));
        }

        const seFullFirst = _.remove(seFirst, se => !se.store.getFreeCapacity(RESOURCE_ENERGY));

        return seFullFirst.concat(seFirst).concat(rest).concat(seLast);
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): number {
        let mh = this.cachedMaxHits(stype, xy);
        if (mh === MAXHITS.Unknown) {
            mh = this.maxHitsInner(stype, xy, rcl);
            this.addMaxHits(stype, xy, mh);
        }
        return translateMaxHits(stype, mh, this.name, xy);
    }

    cachedMaxHits(stype: BuildableStructureConstant, xy: number): MAXHITS {
        if (stype === STRUCTURE_ROAD) {
            if (_.contains(this.memory.roadkeep!, xy)) return MAXHITS.Full;
            if (_.contains(this.memory.roaddrop!, xy)) return MAXHITS.Skip;
            return MAXHITS.Unknown;
        }
        if (stype === STRUCTURE_WALL || stype === STRUCTURE_RAMPART) {
            const cache = this.memory[stype];
            if (cache) {
                return cache[xy] || MAXHITS.Unknown
            }
            return MAXHITS.Unknown
        }
        if (_.contains(this.memory.keep!, xy)) return MAXHITS.Full;
        if (_.contains(this.memory.drop!, xy)) return MAXHITS.Skip;
        return MAXHITS.Unknown;
    }

    addMaxHits(stype: BuildableStructureConstant, xy: number, hits: MAXHITS) {
        if (stype === STRUCTURE_ROAD) {
            if (hits === MAXHITS.Skip || hits === MAXHITS.Unknown) {
                if (!this.memory.roaddrop) {
                    this.memory.roaddrop = [xy];
                } else {
                    this.memory.roaddrop.push(xy);
                }
            } else {
                if (!this.memory.roadkeep) {
                    this.memory.roadkeep = [xy];
                } else {
                    this.memory.roadkeep.push(xy);
                }
            }
            return;
        }

        if (stype === STRUCTURE_WALL || stype === STRUCTURE_RAMPART) {
            let cache = this.memory[stype];
            if (!cache) {
                cache = this.memory[stype] = Object.create(null);
            }
            cache![xy] = hits || MAXHITS.Skip;
            return;
        }

        if (hits === MAXHITS.Skip || hits === MAXHITS.Unknown) {
            if (!this.memory.drop) {
                this.memory.drop = [xy];
            } else {
                this.memory.drop.push(xy);
            }
        } else {
            if (!this.memory.keep) {
                this.memory.keep = [xy];
            } else {
                this.memory.keep.push(xy);
            }
        }
    }

    maxHitsInner(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        for (const meta of this.planned()) {
            const mh = meta.maxHits(stype, xy, rcl);
            if (mh > MAXHITS.Unknown) return mh;
        }
        return MAXHITS.Unknown;
    }

    getLinkMode(xy: number): Mode {
        for (const meta of this.metas) {
            const mode = meta.getLinkMode(xy);
            if (mode !== Mode.pause) {
                this.room?.log(meta.name, "setting mode", xy, mode);
                return mode;
            }
        }
        return Mode.pause;
    }
}

// For a miner that works one tile (the srcers, role.src.ts; Harvester;
// Spawnminer): call when it has nothing left to do. If it stands on a
// container that is completely full, so mining on only spills, and none of
// our sites is within `range` to spend the energy on, ask the room's
// manager for one (MetaManager.requestSite). True when a site was placed;
// the creep's own idle build finds it next tick.
export function idleSite(creep: Creep, range = 3): boolean {
    const cont = _.find(creep.pos.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer | undefined;
    if (!cont || cont.store.getFreeCapacity() > 0) return false;
    if (!creep.getActiveBodyparts(WORK)) return false;
    if (creep.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, range).length) return false;
    return creep.room.meta.requestSite(creep.pos, range);
}

export function roomLevel(room: Room): PlanLevel {
    if (!room.controller) return 0;
    if (!room.controller.my) return 0;
    return room.controller.level as PlanLevel;
}

export class MetaStructure {
    // How much room a flee placement of this meta's child flag keeps
    // (metaboot.ts: a WHITE child flag, placeExtns, placeBoost,
    // placeBestExtn): the template's half-width, its anchor (the flag) in
    // the middle, so any rotation fits inside the square of this radius.
    // Undefined on classes whose flag goes where a game object is (sources,
    // controller, mineral) or that have no fixed footprint: a WHITE child
    // of those is left where it stands.
    static placeRadius?: number;
    // Clear tiles a placement keeps between the template and terrain walls
    // (0 when unset: the template may touch them).
    static placeWall?: number;
    // Opt-in: this meta's roads may lie on terrain walls (tunnels).
    // pruneTerrain() drops them otherwise. No class sets it yet.
    static wallRoads = false;

    pos: RoomPosition
    constructor(public mem: MetaMem, readonly manager: MetaManager) {
        const [x, y] = coordsFromXY(mem.xy);
        this.pos = new RoomPosition(x, y, manager.name);
    }

    static makeMem(f: Flag): MetaMem {
        return {
            name: f.self,
            xy: toXY(f.pos),
            color: f.secondaryColor,
            structs: {},
            points: {},
        };
    }

    check(f: Flag): boolean {
        const xy = toXY(f.pos);
        return f.self === this.mem.name && this.mem.xy === xy && f.secondaryColor === this.mem.color;
    }

    get priority(): number {
        return this.mem.priority || 0;
    }

    get name(): string {
        return this.mem.name;
    }

    get role(): string {
        return calcRole(this.name);
    }

    get room(): Room | null {
        return Game.rooms[this.manager.name] || null;
    }

    targetid<S extends AnyStructure>(): Id<S> {
        return "" as Id<S>;
    }

    getSpot(name: string): number {
        const xy = this.mem.points[name];
        if (!xy) return 0;
        return xy;
    }

    get myspot(): number {
        return this.getSpot(calcRole(this.name));
    }

    set myspot(xy: number) {
        this.mem.points[calcRole(this.name)] = xy;
    }

    // The roads this meta wants: pairs of tiles in its room (TrafficMem) that
    // the manager connects, planning every meta's together so they coalesce.
    // By default the entries stored at plan time (mission metas); base metas
    // build theirs from mem, starting at kOrigin, so a moved storage moves them.
    traffic(): TrafficMem[] {
        return this.mem.traffic || [];
    }

    // This meta's traffic nodes (TrafficNode): the roots, and the leaves.
    // None by default; a meta with neither may still declare entries of
    // its own through traffic().
    trafficRoots(): TrafficNode[] {
        return [];
    }

    trafficLeaves(): TrafficNode[] {
        return [];
    }

    // Tiles (xy) the creeps' walks keep off while there is another way
    // (kPocketCost in the Rewalker's matrix, MetaManager.syncWalkAvoid): a
    // pocket whose one way in jams. None by default. The traffic planner
    // already keeps its roads off every standing spot (fillMatrix, 0xFE).
    walkAvoid(): number[] {
        return [];
    }

    // A road from the room's traffic origin (kOrigin: the storage, else the
    // genesis flag, resolved when the traffic is planned) to within `range`
    // of `dest`; none without a dest.
    originTraffic(dest: number | null, range: number, rcl = kTrafficLevel): TrafficMem[] {
        if (!dest) return [];
        return [{ src: kOrigin, dest, range, rcl, swamp: rcl }];
    }

    // Drop from the plan what the room makes impossible: every structure and
    // standing spot on a terrain wall or on the room's edge (x or y 0 or 49,
    // where the game allows no structure). A template laid against a wall
    // keeps the tiles that fit and loses the rest. Kept on a wall: an
    // extractor (a mineral's tile is wall) and, for a class with wallRoads,
    // roads.
    // Run on every plan (planMeta) and on every meta the manager takes
    // (MetaManager.setMeta); returns what was dropped, for the log.
    pruneTerrain(): string[] {
        const t = Game.map.getRoomTerrain(this.manager.name);
        const wallRoads = (this.constructor as typeof MetaStructure).wallRoads;
        const onEdge = (xy: number) => {
            const [x, y] = coordsFromXY(xy);
            return x <= 0 || x >= 49 || y <= 0 || y >= 49;
        };
        const onWall = (xy: number) => {
            const [x, y] = coordsFromXY(xy);
            return (t.get(x, y) & TERRAIN_MASK_WALL) !== 0;
        };
        const dropped: string[] = [];
        const structs = this.mem.structs;
        for (const stype of Object.keys(structs) as BuildableStructureConstant[]) {
            const keepWall = stype === STRUCTURE_EXTRACTOR || (stype === STRUCTURE_ROAD && wallRoads);
            const lvls = structs[stype]!;
            for (const lvl of Object.keys(lvls) as unknown as PlanLevel[]) {
                const [bad, good] = _.partition(lvls[lvl]!, xy => onEdge(xy) || (!keepWall && onWall(xy)));
                if (!bad.length) continue;
                for (const xy of bad) dropped.push(`${stype}@${coordsFromXY(xy)}`);
                if (good.length) lvls[lvl] = good;
                else delete lvls[lvl];
            }
            if (_.isEmpty(lvls)) delete structs[stype];
        }
        for (const name of Object.keys(this.mem.points)) {
            const xy = this.mem.points[name];
            if (!onEdge(xy) && !onWall(xy)) continue;
            dropped.push(`spot ${name}@${coordsFromXY(xy)}`);
            delete this.mem.points[name];
        }
        if (this.mem.retire) {
            for (const key of Object.keys(this.mem.retire)) {
                const xy = parseInt(key, 10);
                if (!this.claims(xy)) delete this.mem.retire[xy];
            }
        }
        return dropped;
    }

    // Does the plan hold any structure at all (after pruneTerrain it may not).
    hasStructs(): boolean {
        return !_.isEmpty(this.mem.structs);
    }

    // Is the tile's planned structure retired at this RCL?
    isRetired(xy: number, rcl: number): boolean {
        const at = this.mem.retire?.[xy];
        return at !== undefined && rcl >= at;
    }

    // One-shot memory upgrade when the manager loads; return true if mem changed.
    migrate(): boolean {
        return false;
    }

    // Put this meta's links (and what retires with them) at the levels of
    // the room's ctrlLinkFirst switch, `on` standing in for it when given.
    // What moved, as text; with `dry` nothing is changed. Only the metas
    // with links (asrc, bsrc, ctrl) say anything.
    relevelLinks(dry: boolean, on?: boolean): string[] {
        return [];
    }

    // Clear one retired tile: remove a planned site, or destroy a planned
    // structure that would not decay on its own. Roads, containers and
    // ramparts are left to decay once nothing repairs them (calcStructHits
    // answers Unknown for a retired tile); ramparts are also planned over
    // other structures. purge() keeps its own, older rules.
    retire(room: Room): boolean {
        const rcl = Number(roomLevel(room));
        for (const key in this.mem.retire) {
            const xy = parseInt(key, 10);
            if (!this.isRetired(xy, rcl)) continue;
            const [x, y] = coordsFromXY(xy);
            const found: (Structure | ConstructionSite)[] = [
                ...room.lookForAt(LOOK_STRUCTURES, x, y),
                ...room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y),
            ];
            for (const st of found) {
                if (!this.hasAny(st.structureType as BuildableStructureConstant, xy)) continue;
                if (!(st instanceof ConstructionSite) && _.contains(kDecays, st.structureType)) continue;
                room.log(this.name, "retiring", st.structureType, "at", x, y);
                return this.manager.removeDestroy(st);
            }
        }
        return false;
    }

    // Does this meta manage a an stype at up to maxLvl
    has(stype: BuildableStructureConstant, maxLvl: number, xy: number): boolean {
        if (this.isRetired(xy, maxLvl)) return false;
        const lvls = this.mem.structs[stype];
        if (!lvls) return false;
        const optxys = lvls[kAllLvls];
        if (optxys && _.any(optxys, optxy => optxy === xy)) return true;
        for (let lvl = 1; lvl <= maxLvl; lvl++) {
            if (_.any(lvls[lvl as 1]!, lxy => lxy === xy)) return true;
        }
        return false;
    }

    // Does this meta managea an stype at one level
    hasAt(stype: BuildableStructureConstant, lvl: number, xy: number): boolean {
        const lvls = this.mem.structs[stype];
        if (!lvls) return false;
        return _.contains(lvls[lvl as 1]!, xy);
    }

    // Does this meta manage an stype at any level
    hasAny(stype: BuildableStructureConstant, xy: number): boolean {
        //console.log(this.name, "has any checking", stype, xy);
        return _.any(this.mem.structs[stype]!, xys => _.contains(xys!, xy));
    }

    // Does this meta plan anything at all on the tile: a structure of any
    // type at any level (roads included), or a standing spot.
    claims(xy: number): boolean {
        if (_.any(this.mem.points, p => p === xy)) return true;
        return _.any(this.mem.structs, lvls => _.any(lvls!, xys => _.contains(xys!, xy)));
    }

    getSite(stype: BuildableStructureConstant): number | null {
        const lvls = this.mem.structs[stype];
        if (!lvls) return null;
        return _.first(_.find(lvls!, () => true)!);
    }

    getSites(stype: BuildableStructureConstant): number[] {
        const lvls = this.mem.structs[stype];
        if (!lvls) return [];
        return _.flatten(_.values(lvls));
    }

    fillMatrix(cm: CostMatrix) {
        _.forEach(this.mem.points, xy => {
            const [x, y] = coordsFromXY(xy);
            cm.set(x, y, 0xFE);
        });
        _.forEach(this.mem.structs, (lvls, stype) =>
            _.forEach(lvls!, xys =>
                _.forEach(xys!, xy => {
                    const [x, y] = coordsFromXY(xy);
                    if (stype === STRUCTURE_ROAD) {
                        // Never cheapen a tile another meta (filled earlier)
                        // blocks: a road planned over its extension is that
                        // plan's error, not a way through.
                        if (cm.get(x, y) < 0xFE) cm.set(x, y, kPlannedRoad);
                        return;
                    }

                    if (stype !== STRUCTURE_RAMPART) {
                        cm.set(x, y, 0xFF);
                    }
                })
            )
        );
    }

    findSite(stype: BuildableStructureConstant, room: Room, max: number = Number(roomLevel(room))): [RoomPosition | null, Structure | ConstructionSite | null] {
        const lvls = this.mem.structs[stype];
        if (!lvls) return [null, null];

        for (let lvl = 0; lvl <= max; lvl++) {
            const [free, blocker] = this.findXys(lvls[lvl as PlanLevel], stype, room);
            if (free || blocker) {
                return [free, blocker];
            }
        }
        return [null, null];
    }

    findOptional(stype: BuildableStructureConstant, room: Room): [RoomPosition | null, Structure | ConstructionSite | null] {
        const lvls = this.mem.structs[stype];
        if (!lvls) return [null, null];
        return this.findXys(lvls[kAllLvls], stype, room);
    }

    findXys(xys: undefined | number[], stype: BuildableStructureConstant, room: Room): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (!xys) return [null, null];
        let blocker: Structure | ConstructionSite | null = null;
        const rcl = Number(roomLevel(room));
        for (const xy of xys!) {
            if (this.isRetired(xy, rcl)) continue;
            const p = fromXY(xy, room.name);
            const [free, newblocker] = checkSitePos(p, stype);
            if (free) {
                return [free, blocker];
            }
            if (!blocker || Math.random() > 0.5) {
                blocker = newblocker;
            }
        }
        return [null, blocker];
    }

    draw(v: RoomVisual) {
        // Without vision lookFor throws; draw every planned structure instead.
        const room = Game.rooms[v.roomName];
        _.forEach(this.mem.structs, (lvls, stype) =>
            _.forEach(lvls!, xys =>
                xys!.forEach(xy => {
                    if (room && this.isRetired(xy, Number(roomLevel(room)))) return
                    const [x, y] = coordsFromXY(xy);
                    if (room && _.any(room.lookForAt(LOOK_STRUCTURES, x, y), s => s.structureType === stype)) return
                    v.structure(x, y, stype as StructureConstant, { opacity: 0.5 });
                })
            )
        );
        _.forEach(this.mem.points, xy => {
            const [x, y] = coordsFromXY(xy);
            v.animatedPosition(x, y);
        });
    }

    spawnEnergyFirst(): SpawnEnergy[] {
        return []
    }

    spawnEnergyLast(): SpawnEnergy[] {
        return []
    }


    // getStructs(stype: STRUCTURE_EXTENSION): StructureExtension[];
    // getStructs(stype: STRUCTURE_SPAWN): StructureSpawn[];
    // getStructs(stype: BuildableStructureConstant): AnyStructure[] {
    getStructs<STYPE extends BuildableStructureConstant>(stype: STYPE): AllStructureTypes[STYPE][];
    getStructs(stype: BuildableStructureConstant): AnyStructure[] {
        const room = this.room;
        if (!room) return [];
        const lvls = this.mem.structs[stype];
        if (!lvls) return [];
        const ret = [] as AnyStructure[];
        _.forEach(lvls, xys => {
            for (const xy of xys!) {
                const [x, y] = coordsFromXY(xy);
                const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
                for (const struct of structs) {
                    if (isSType(struct, stype)) {
                        ret.push(struct)
                    }
                }
            }
        });
        return ret;
    }

    getSpawnEnergies(): SpawnEnergy[] {
        const extns = this.getStructs(STRUCTURE_EXTENSION) as SpawnEnergy[];
        return extns.concat(this.getStructs(STRUCTURE_SPAWN));
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcStructHits(stype, xy, rcl);
    }

    calcRclHits(rcl:number): MAXHITS {
        switch(rcl) {
            case 1: return MAXHITS.Skip;
            case 2: return MAXHITS.Low;
            case 3: return MAXHITS.Mid;
            case 4: return 5;
            case 5: return 1000;
            case 6: return 5000;
            case 7: return 10000;
            case 8: return 20000;
        }
        return MAXHITS.Skip;
    }

    calcRampWallHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (stype === STRUCTURE_RAMPART && this.hasAny(STRUCTURE_RAMPART, xy)) return this.calcRclHits(rcl);
        if (stype === STRUCTURE_WALL && this.hasAny(STRUCTURE_WALL, xy)) return this.calcRclHits(rcl);
        return MAXHITS.Unknown;
    }

    calcRampBldgHits(stypes: BuildableStructureConstant[], xy: number, rcl: number): MAXHITS {
        for (const stype of stypes) {
            if (this.hasAny(stype, xy)) return this.calcRclHits(rcl);
        }
        return MAXHITS.Unknown;
    }

    calcStructHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (stype === STRUCTURE_RAMPART || stype === STRUCTURE_WALL) return MAXHITS.Unknown;
        if (this.isRetired(xy, rcl)) return MAXHITS.Unknown;
        if (this.hasAny(stype, xy)) return MAXHITS.Full;
        return MAXHITS.Unknown;
    }

    calcRampSpotHits(xy: number, rcl: number): MAXHITS {
        if (_.any(this.mem.points, pxy => pxy === xy)) return this.calcRclHits(rcl);
        return MAXHITS.Unknown;
    }

    getLinkMode(xy: number) {
        return Mode.pause;
    }

    // Structure types this meta wants sited now, ahead of the room's order
    // (MetaManager.run); none by default.
    urgent(room: Room): BuildableStructureConstant[] {
        return [];
    }

    // The directions a spawn this meta plans may hatch in; undefined = any
    // (MetaManager.spawnDirections).
    spawnDirections(spawn: StructureSpawn): DirectionConstant[] | undefined {
        return undefined;
    }
}

// Structure types the game lets stand on one tile, ramparts aside.
function canShare(a: StructureConstant, b: StructureConstant): boolean {
    return (a === STRUCTURE_ROAD && b === STRUCTURE_CONTAINER) ||
        (a === STRUCTURE_CONTAINER && b === STRUCTURE_ROAD);
}

// Whether `stype` can get a site on `pos`: [pos, null] when it can, [null,
// blocker] when something there must go first (makeSite removes it), [null,
// null] when there is nothing to do but wait. A tile holds one site at a
// time. A site of another type is a blocker and is purged, with two
// exceptions that wait for it to be built instead: a rampart site (and a
// rampart waits for any site of ours), since a rampart goes over anything,
// and a road or container site when the other of the two is wanted, since
// they share a tile once built. Before 13 Nov 2026 the second was a
// blocker: a meta planning both on one tile had the road pass remove the
// container site every tick it was placed.
function checkSitePos(pos: RoomPosition, stype: BuildableStructureConstant): [RoomPosition | null, Structure | ConstructionSite | null] {
    const sites = pos.lookFor(LOOK_CONSTRUCTION_SITES);
    for (const site of sites) {
        if (!site.my) {
            return [null, site];
        }
        if (site.structureType === stype || site.structureType === STRUCTURE_RAMPART || stype === STRUCTURE_RAMPART) {
            return [null, null];
        }
        if (canShare(site.structureType, stype)) return [null, null];
        return [null, site];
    }

    const structs = pos.lookFor(LOOK_STRUCTURES) as Structure[];
    for (const struct of structs) {
        if (isOwnedStruct(struct) && !struct.my) {
            return [null, struct];
        }
        // it's mine and the correct type
        if (struct.structureType === stype) return [null, null];

        if (stype === STRUCTURE_RAMPART) continue;

        if (struct.structureType === STRUCTURE_RAMPART) continue;

        // A road and a container share a tile (a remote's container often
        // lands on a leftover road, which no one can destroy there).
        if (canShare(struct.structureType, stype)) continue;

        // Wrong structure and not a rampart
        return [null, struct];
    }
    return [pos, null];
}

// A meta class: plan() answers a genesis pass (YELLOW, or BLUE and a failed
// check) with the planned meta, or null. A class whose plan takes more than
// one tick (Meta_bubble, metabubble.ts) also has resume(): runGenesis calls
// it for the class's child flags on every pass, and it runs a slice of the
// plan and saves the result itself when done.
export type MetaCtor = typeof MetaStructure & {
    plan(f: Flag, man: MetaManager): MetaStructure | null
    resume?(f: FlagExtra, man: MetaManager): void
};
const allMetas = new Map<string, MetaCtor>();

export function registerMeta(klass: MetaCtor) {
    allMetas.set(klass.name, klass);
}

// The class for a meta or child flag name ("extna1_genesis" -> Meta_extna).
export function metaClass(name: string): MetaCtor | undefined {
    return allMetas.get('Meta_' + calcRole(name));
}

function planMeta(f: Flag) {
    const klass = metaClass(f.name);
    f.log("Planning Meta", calcRole(f.name), klass?.name);
    if (!klass) return null;
    const man = getMetaManager(f.pos.roomName);
    const meta = klass.plan(f, man);
    const dropped = meta?.pruneTerrain();
    if (dropped?.length) f.log("on terrain wall, not planned:", dropped.join(" "));
    return meta;
}

// Console: replan the saved metas of `room` whose name starts with `prefix`
// ("extn": every extension field) from their child flags and save them, as a
// genesis YELLOW then GREEN would for a moved flag. Metas with no child flag
// or no flag-driven plan (the mission metas) are left as they are.
//   replanMetas('W5N1', 'extn')
export function replanMetas(room: string, prefix: string): string {
    const man = getMetaManager(room);
    const genesis = man.memory.name ? Game.flags[man.memory.name] as FlagExtra | undefined : undefined;
    if (!genesis) return `${room}: no genesis flag`;
    const out: string[] = [];
    let saved = false;
    for (const old of man.metas.filter(m => m.name.startsWith(prefix))) {
        const child = genesis.getChild(old.name);
        const next = child && child.pos.roomName === room ? planMeta(child) : null;
        if (!next) {
            out.push(`${old.name}: kept`);
            continue;
        }
        man.setMeta(next);
        saved = true;
        delete genesis.memory.newer?.[old.name];
        out.push(`${old.name}: replanned`);
    }
    if (saved) man.save();
    return out.join(", ") || `${room}: no meta named ${prefix}*`;
}

// Console: the ctrlLinkFirst experiment for a room (Memory.rooms[x].
// ctrlLinkFirst): with it the RCL5 links are the hub's and the ctrl
// meta's, asrc's waits for RCL6 and bsrc's for RCL7 (linkLevels). Sets or
// clears the switch and moves the saved metas' link levels (and the ctrl
// container's retirement) to match, no replanning by flags; says what
// moved and which standing link goes. `dry` only says it.
//   ctrlLinkFirst('E6N7'); ctrlLinkFirst('E6N7', false); ctrlLinkFirst('E6N7', true, true)
export function ctrlLinkFirst(roomName: string, on = true, dry = false): string {
    const man = getMetaManager(roomName);
    if (!dry) {
        const mem = Memory.rooms[roomName] || (Memory.rooms[roomName] = {} as RoomMemory);
        if (on) mem.ctrlLinkFirst = true;
        else delete mem.ctrlLinkFirst;
    }
    const out: string[] = [];
    for (const meta of man.metas) out.push(...meta.relevelLinks(dry, on));
    if (!dry && out.length) man.save();
    const room = Game.rooms[roomName];
    if (room) {
        const rcl = Number(roomLevel(room));
        const victim = man.ctrlLinkVictim(room, on);
        if (victim) {
            out.push(`${dry ? "would destroy" : "destroys"} the link at ${victim.pos.x},${victim.pos.y} so the ctrl link fits`);
        } else if (!on) {
            // Off again: a link planned past the RCL now is removed by
            // purge() once another link's site is refused at the cap.
            const lvls = linkLevels(roomName, false);
            for (const role of ["asrc", "bsrc", "ctrl"] as (keyof LinkLevels)[]) {
                const xy = man.getMeta(role)?.getSite(STRUCTURE_LINK);
                if (xy === null || xy === undefined || Number(lvls[role]) <= rcl) continue;
                const stands = _.any(room.findStructs(STRUCTURE_LINK), l => l.pos.xy === xy);
                if (stands) out.push(`${role}'s link at ${fromXY(xy, roomName)} is planned at RCL${lvls[role]}: purged when a link site meets the cap`);
            }
        }
    } else {
        out.push("no vision: nothing checked against the standing links");
    }
    return `${roomName} ctrlLinkFirst ${on ? "on" : "off"}${dry ? " (dry)" : ""}: ${out.join("; ") || "nothing to change"}`;
}

// Where asrc/bsrc and ctrl path to: the saved storage site, else the child's
// parent (genesis) flag, so a fresh room plans in one YELLOW pass with the
// genesis flag standing in for the storage. MetaManager.trafficOrigin is the
// same rule for the traffic.
export function storageOrParent(f: FlagExtra, man: MetaManager): RoomPosition | null {
    const storep = man.getSite(STRUCTURE_STORAGE);
    if (storep) return storep;
    const parent = f.parent;
    if (!parent || parent.pos.roomName !== man.name) return null;
    f.log("no storage meta, planning toward", parent);
    return parent.pos;
}

function newMeta(mem: MetaMem, man: MetaManager) {
    const klass = metaClass(mem.name);
    if (!klass) return null;
    return new klass(mem, man);
}

@registerMeta
class Meta_hub extends MetaStructure {
    // 4x4, anchor one off the middle; a clear ring for the roads around the
    // storage, terminal and spawn.
    static placeRadius = 2;
    static placeWall = 1;
    static plan(f: Flag, man: MetaManager) {
        const legend: legend = {
            s: [1, STRUCTURE_SPAWN],
            a: [3, STRUCTURE_TOWER],
            r: [3, STRUCTURE_ROAD],
            S: [4, STRUCTURE_STORAGE],
            b: [5, STRUCTURE_TOWER],
            l: [5, STRUCTURE_LINK],
            T: [6, STRUCTURE_TERMINAL],
            c: [7, STRUCTURE_TOWER],
            f: [7, STRUCTURE_FACTORY],
            p: [8, STRUCTURE_POWER_SPAWN],
        }
        const layout = `
            albr
            S0sr
            r1Tr
            fcp.`;
        // const layout = `
        //     rSsd.
        //     a0l1d
        //     bcTdp`;
        const points = ['hub', 'shovel'];
        const mem = MetaStructure.makeMem(f);
        // after asrc before cap
        mem.priority = 102;
        makeTemplate(mem, legend, points, layout);
        addMemRamparts(mem, STRUCTURE_FACTORY);
        addMemRamparts(mem, STRUCTURE_POWER_SPAWN);
        addMemRamparts(mem, STRUCTURE_SPAWN);
        addMemRamparts(mem, STRUCTURE_STORAGE);
        addMemRamparts(mem, STRUCTURE_TERMINAL);
        addMemRamparts(mem, STRUCTURE_TOWER);
        addMemSpotRampart(mem, 'hub', 3);
        addMemSpotRampart(mem, 'shovel', 6);
        return new this(mem, man);
    }

    // The shovel spot lies between the storage, the terminal and the hub
    // spot with one way in, the road west of it: a creep on it and one
    // coming for the terminal lock each other there (the chemists from the
    // labs, W3N4, Nov 2026). Walks reach the terminal by its open side.
    walkAvoid(): number[] {
        const xy = this.getSpot('shovel');
        return xy ? [xy] : [];
    }

    // Two roots: the storage (the traffic origin) and the terminal. The
    // rings (planTraffic) wrap both.
    trafficRoots(): TrafficNode[] {
        const out: TrafficNode[] = [];
        for (const stype of [STRUCTURE_STORAGE, STRUCTURE_TERMINAL] as BuildableStructureConstant[]) {
            const xy = this.getSite(stype);
            if (xy !== null) out.push({ xy, range: 1 });
        }
        return out;
    }

    spawnEnergyFirst() {
        return this.getSpawnEnergies();
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl:number): MAXHITS {
        const ramped = [
            STRUCTURE_FACTORY,
            STRUCTURE_POWER_SPAWN,
            STRUCTURE_SPAWN,
            STRUCTURE_STORAGE,
            STRUCTURE_TERMINAL,
            STRUCTURE_TOWER,
        ];
        return this.calcStructHits(stype, xy, rcl) ||
            this.calcRampBldgHits(ramped, xy, rcl) ||
            this.calcRampSpotHits(xy, rcl);
    }

    getLinkMode(xy: number) {
        if (this.hasAny(STRUCTURE_LINK, xy)) return Mode.hub;
        return Mode.pause;
    }
}

@registerMeta
class Meta_cap extends MetaStructure {
    static placeRadius = 2;
    static plan(f: Flag, man: MetaManager) {
        const legend: legend = {
            a: [2, STRUCTURE_EXTENSION],
            b: [3, STRUCTURE_EXTENSION],
            c: [4, STRUCTURE_EXTENSION],
            C: [3, STRUCTURE_CONTAINER],
            r: [3, STRUCTURE_ROAD],
        }
        const layout = `
            .bba.
            bbrar
            brCra
            ccraa
            .ccc.`;
        const mem = MetaStructure.makeMem(f);
        // after asrc and hub, before extns
        mem.priority = 101;
        makeTemplate(mem, legend, [], layout);
        return new this(mem, man);
    }
    traffic(): TrafficMem[] {
        return this.originTraffic(this.mem.xy, 2);
    }
    spawnEnergyFirst() {
        // TODO custom ordering to maximize path.
        // Default ordering is correct in chunks of 5
        return this.getSpawnEnergies();
    }
    getLinkMode(xy: number) {
        if (this.hasAny(STRUCTURE_LINK, xy)) return Mode.sink;
        return Mode.pause;
    }
}


@registerMeta
class Meta_lab extends MetaStructure {
    static placeRadius = 2;
    static plan(f: Flag, man: MetaManager) {
        const legend: legend = {
            a: [6, STRUCTURE_LAB],
            b: [7, STRUCTURE_LAB],
            c: [8, STRUCTURE_LAB],
            r: [6, STRUCTURE_ROAD],
            S: [7, STRUCTURE_SPAWN],
            s: [8, STRUCTURE_SPAWN],
            o: [8, STRUCTURE_OBSERVER],
            n: [8, STRUCTURE_NUKER],
        }
        const layout = `
            bcrbr
            crarS
            rarcr
            brcan
            rsro.`;
        const mem = MetaStructure.makeMem(f);
        makeTemplate(mem, legend, [], layout);
        addMemRamparts(mem, STRUCTURE_SPAWN);
        return new this(mem, man);
    }
    // To the storage, and to the terminal the chemists carry between (from
    // the labs' and the terminal's level on): a road of its own to the
    // terminal's open side, which the planner finds by itself, the shovel
    // spot being a standing spot (0xFE) it does not cross.
    traffic(): TrafficMem[] {
        const out = this.originTraffic(this.mem.xy, 1);
        const term = this.manager.getSite(STRUCTURE_TERMINAL);
        if (term) out.push({ src: toXY(term), dest: this.mem.xy, range: 1, rcl: 6, swamp: 6 });
        return out;
    }
    spawnEnergyLast() {
        return this.getSpawnEnergies();
    }
    maxHits(stype: BuildableStructureConstant, xy: number, rcl:number): number {
        return this.calcStructHits(stype, xy, rcl) ||
            this.calcRampBldgHits([STRUCTURE_SPAWN], xy, rcl);
    }
}

class Meta_extn extends MetaStructure {
    static layout: string;
    static plan(f: Flag, man: MetaManager) {
        const legend: legend = {
            e: [kAllLvls, STRUCTURE_EXTENSION],
            r: [5, STRUCTURE_ROAD],
        };
        const mem = MetaStructure.makeMem(f);
        makeTemplate(mem, legend, [], this.layout);
        Meta_extn.orderByHub(mem, man);
        return new this(mem, man);
    }

    // findXys takes the first free tile, so the extension list's order is the
    // build order. Sort it by range to the hub spot (storage site, then the
    // meta's own anchor, when the room has no hub) so the field fills from
    // the hub outward and haulers walk less.
    static orderByHub(mem: MetaMem, man: MetaManager) {
        const hub = man.getSpot('hub') || man.getSite(STRUCTURE_STORAGE) || fromXY(mem.xy, man.name);
        const xys = mem.structs[STRUCTURE_EXTENSION]?.[kAllLvls];
        if (!xys) return;
        mem.structs[STRUCTURE_EXTENSION]![kAllLvls] = _.sortBy(xys, xy => hub.getRangeTo(fromXY(xy, man.name)));
    }

    // Fields planned before Sept 2026 were in template scan order.
    migrate(): boolean {
        const before = this.mem.structs[STRUCTURE_EXTENSION]?.[kAllLvls];
        if (!before) return false;
        Meta_extn.orderByHub(this.mem, this.manager);
        return !_.isEqual(before, this.mem.structs[STRUCTURE_EXTENSION]![kAllLvls]);
    }
}

@registerMeta
class Meta_extna extends Meta_extn {
    static placeRadius = 1;
    static layout = `
        ere
        rer
        ere`;
    trafficLeaves(): TrafficNode[] {
        return this.hasStructs() ? [{ xy: this.mem.xy, range: 1 }] : [];
    }
}

@registerMeta
class Meta_extnb extends Meta_extn {
    static placeRadius = 2;
    static layout = `
        reree
        erere
        reeer
        erere
        eerer`;
    trafficLeaves(): TrafficNode[] {
        return this.hasStructs() ? [{ xy: this.mem.xy, range: 2 }] : [];
    }
}

@registerMeta
class Meta_extnc extends Meta_extn {
    static placeRadius = 3;
    static layout = `
        eeree..
        ereree.
        reeeree
        ererere
        eereeer
        .eerere
        ..eeree`;
    trafficLeaves(): TrafficNode[] {
        return this.hasStructs() ? [{ xy: this.mem.xy, range: 3 }] : [];
    }
}

// Prefers tiles with open neighbors
// Returns weights of 10-20 so prefer scaled by number of open neighbors.
export function calcWeight(x: number, y: number, t: RoomTerrain): number {
    // TODO add weight to avoid paths near Exits but allow edges to be still safe.
    let count = 0;
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (t.get(x + dx, y + dy) & TERRAIN_MASK_WALL) continue;
            count += 1;
        }
    }
    return 20 - count;
}

// Source extensions are filled by the srcer standing next to them, so they
// are the cheapest extensions to run once the srcer is big enough. RCL3:
// an RCL2 srcer is too small to keep its neighbours filled, so Meta_cap's
// RCL2 field (haulers fill it) comes first and these follow at RCL3
// (they were RCL2 from 13 to 26 Sept 2026; migrate() lifts saved entries).
const kSrcExtensionLevel: PlanLevel = 3;
// The source container is offered from RCL2, but findSite holds it back
// below RCL3 until a spawn stands in the room: in a room being booted the
// spawn is what the first energy must go into, not a container.
const kSrcContainerLevel: PlanLevel = 2;
const kSrcContainerFreeLevel = 3;
// Links unlock at RCL5 with two allowed (CONTROLLER_STRUCTURES.link), three
// at RCL6. The RCL5 pair goes to asrc and the hub; bsrc's link waits for
// RCL6, where it outranks the ctrl link by meta priority (103 over 0), so a
// room without a bsrc gives ctrl the third link instead. Before Oct 2026
// asrc and bsrc both took the RCL5 pair and the hub waited.
//
// A room with Memory.rooms[x].ctrlLinkFirst (the console's ctrlLinkFirst,
// Dec 2026, an experiment) gives the RCL5 pair to the hub and the ctrl
// meta instead, so the upgraders draw beside the controller from RCL5 on;
// asrc's link waits for RCL6 and bsrc's for RCL7. The sources mine into
// their containers meanwhile, as below RCL5.
interface LinkLevels {
    asrc: PlanLevel
    bsrc: PlanLevel
    ctrl: PlanLevel
}
const kLinkLevels: LinkLevels = { asrc: 5, bsrc: 6, ctrl: 6 };
const kCtrlFirstLevels: LinkLevels = { asrc: 6, bsrc: 7, ctrl: 5 };
// Every level a link of these metas was ever planned at (migrations).
const kAnyLinkLevels: PlanLevel[] = [5, 6, 7];

export function ctrlLinkFirstOn(roomName: string): boolean {
    return !!Memory.rooms[roomName]?.ctrlLinkFirst;
}

export function linkLevels(roomName: string, on = ctrlLinkFirstOn(roomName)): LinkLevels {
    return on ? kCtrlFirstLevels : kLinkLevels;
}

// Move every link this meta plans to `to`, whatever level it was saved
// at. The changes as text, for the log; none when it already matches.
function relevelStructs(meta: MetaStructure, stype: BuildableStructureConstant, to: PlanLevel, dry: boolean): string[] {
    const lvls = meta.mem.structs[stype];
    if (!lvls) return [];
    const out: string[] = [];
    for (const from of kAnyLinkLevels) {
        if (Number(from) === Number(to) || !lvls[from]) continue;
        out.push(`${meta.name} ${stype} RCL${from}->RCL${to}`);
        if (dry) continue;
        lvls[to] = [...(lvls[to] || []), ...lvls[from]!];
        delete lvls[from];
    }
    return out;
}

@registerMeta
class Meta_asrc extends MetaStructure {
    // The level the link is planned at in this room (bsrc's is later).
    static linkLevel(roomName: string, role: string, on?: boolean): PlanLevel {
        const lvls = linkLevels(roomName, on);
        return role === "bsrc" ? lvls.bsrc : lvls.asrc;
    }

    relevelLinks(dry: boolean, on?: boolean): string[] {
        return relevelStructs(this, STRUCTURE_LINK, Meta_asrc.linkLevel(this.manager.name, this.role, on), dry);
    }

    static plan(f: FlagExtra, man: MetaManager) {
        const storep = storageOrParent(f, man);
        if (!storep) return null;
        const t = Game.map.getRoomTerrain(f.pos.roomName);
        //const cm = man.getMatrix([f.self]);
        const cm = new PathFinder.CostMatrix();
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const x = f.pos.x + dx;
                const y = f.pos.y + dy;
                if (t.get(x, y) & TERRAIN_MASK_WALL) continue;
                cm.set(x, y, cm.get(x, y) + calcWeight(x, y, t));
            }
        }

        let ret = man.path(cm, f.pos, [{ pos: storep, range: 1 }]);
        // A source beside the storage tile has no step toward it, and the
        // spot below is that step: no plan (it threw on path[0] until
        // Nov 2026, every tick the genesis flag stayed YELLOW).
        if (!ret.path.length) {
            debug.log(f, "source is beside the storage tile", storep, "; no", f.self, "planned. Move the storage (the genesis flag) further off");
            return null;
        }
        const mem = MetaStructure.makeMem(f);
        // Before extensions
        mem.priority = 103;

        // Best spot is the first step toward storage. RED picks the second
        // best, PURPLE the third, ranked by the same weighted path cost.
        const self = Meta_asrc.pickSpot(f, man, cm, t, ret.path[0], storep);
        addMemStruct(mem, STRUCTURE_CONTAINER, kSrcContainerLevel, self.xy);

        // easy travel near source, but hard were extns will be.
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const x = self.x + dx;
                const y = self.y + dy;
                if (f.pos.getRangeTo(x, y) <= 1) continue;
                if (t.get(x, y) & TERRAIN_MASK_WALL) continue;
                cm.set(x, y, cm.get(x, y) + 50);
            }
        }

        ret = man.path(cm, self, [{ pos: storep, range: 1 }]);
        const v = new RoomVisual(man.name);
        for (const pos of ret.path) {
            v.circle(pos.x, pos.y);
        }

        const roadp = ret.path[0];
        addMemStruct(mem, STRUCTURE_ROAD, kAllLvls, roadp.xy);

        let linkp = roadp; // this will change if there are at least 2 nearby spots (very likely).
        let linkDist = 100;

        let adj = [] as RoomPosition[];
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const ep = new RoomPosition(self.x + dx, self.y + dy, self.roomName);
                if (t.get(ep.x, ep.y) & TERRAIN_MASK_WALL) continue;
                if (ep.isEqualTo(roadp)) continue;
                adj.push(ep);
                const dist = ep.getRangeTo(storep);
                f.log("possible link", ep.xy, "at", dist);
                if (dist < linkDist) {
                    linkDist = dist;
                    linkp = ep;
                }
            }
        }
        f.log("link", linkp);
        addMemStruct(mem, STRUCTURE_LINK, Meta_asrc.linkLevel(man.name, calcRole(mem.name)), linkp.xy);
        for (const ep of adj) {
            if (ep.isEqualTo(linkp)) continue;
            addMemStruct(mem, STRUCTURE_EXTENSION, kSrcExtensionLevel, ep.xy);
        }

        const meta = new this(mem, man);
        meta.myspot = self.xy;

        return meta;
    }

    // Saved metas follow the current levels: extensions planned at RCL2
    // (13-26 Sept 2026) lift to kSrcExtensionLevel, a container planned at
    // RCL3 (before Sept 2026) drops to kSrcContainerLevel.
    migrate(): boolean {
        let changed = false;
        const move = (stype: BuildableStructureConstant, from: PlanLevel, to: PlanLevel) => {
            const lvls = this.mem.structs[stype];
            if (!lvls || !lvls[from] || from === to) return;
            lvls[to] = [...(lvls[to] || []), ...lvls[from]!];
            delete lvls[from];
            changed = true;
        };
        move(STRUCTURE_EXTENSION, 2, kSrcExtensionLevel);
        move(STRUCTURE_CONTAINER, 3, kSrcContainerLevel);
        // The link follows the room's level (bsrc's moved to RCL6, Oct
        // 2026; ctrlLinkFirst rooms, Dec 2026).
        if (this.relevelLinks(false).length) changed = true;
        return changed;
    }

    // The container waits for a spawn below kSrcContainerFreeLevel.
    findSite(stype: BuildableStructureConstant, room: Room): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (stype === STRUCTURE_CONTAINER && roomLevel(room) < kSrcContainerFreeLevel &&
            !room.findStructs(STRUCTURE_SPAWN).length) return [null, null];
        return super.findSite(stype, room);
    }
    static pickSpot(f: FlagExtra, man: MetaManager, cm: CostMatrix, t: RoomTerrain, best: RoomPosition, storep: RoomPosition): RoomPosition {
        let rank = 0;
        if (f.secondaryColor === COLOR_RED) rank = 1;
        if (f.secondaryColor === COLOR_PURPLE) rank = 2;
        if (rank === 0) return best;

        const others = [] as { pos: RoomPosition, cost: number }[];
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const x = f.pos.x + dx;
                const y = f.pos.y + dy;
                if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                const terrain = t.get(x, y);
                if (terrain & TERRAIN_MASK_WALL) continue;
                const pos = new RoomPosition(x, y, f.pos.roomName);
                if (pos.isEqualTo(best)) continue;
                const ret = man.path(cm, pos, [{ pos: storep, range: 1 }]);
                if (ret.incomplete) continue;
                // Entering this tile costs its weight plus terrain, like the first step did.
                const enter = cm.get(x, y) + ((terrain & TERRAIN_MASK_SWAMP) ? kPathSwamp : kPathPlain);
                others.push({ pos, cost: ret.cost + enter });
            }
        }
        if (!others.length) return best;
        const sorted = _.sortBy(others, o => o.cost);
        const pick = sorted[Math.min(rank - 1, sorted.length - 1)].pos;
        f.log("spot rank", rank + 1, "of", sorted.length + 1, pick);
        return pick;
    }
    // A root at the container (the srcer's spot): roads come to beside it.
    trafficRoots(): TrafficNode[] {
        const spot = this.myspot;
        return spot ? [{ xy: spot, range: 1 }] : [];
    }
    targetid<S extends AnyStructure>(): Id<S> {
        const room = Game.rooms[this.manager.name];
        if (!room) return super.targetid<S>();

        const [x, y] = coordsFromXY(this.mem.xy);
        const src = _.first(room.lookForAt(LOOK_SOURCES, x, y));

        if (!src) return super.targetid<S>();
        return src.id as unknown as Id<S>;
    }
    spawnEnergyFirst() {
        return this.getSpawnEnergies();
    }
    getLinkMode(xy: number) {
        if (this.hasAny(STRUCTURE_LINK, xy)) return Mode.src;
        return Mode.pause;
    }
}

@registerMeta
class Meta_bsrc extends Meta_asrc {
}

// Minerals need an extractor on the mineral tile (RCL6) and something to
// carry the yield. The single per-room extractor allowance is spent by
// makeSite in meta priority order, so Meta_reactor (thorium) outranks this.
const kMineralLevel: PlanLevel = 6;
const kReactorPriority = 10;

// The mineral within `range` of the flag matching `pick`, else null.
function flagMineral(f: FlagExtra, range: number, pick: (m: Mineral) => boolean): Mineral | null {
    if (!f.room) {
        f.log("needs vision to find its mineral");
        return null;
    }
    return f.pos.findInRange(FIND_MINERALS, range, { filter: pick })[0] || null;
}

// A lone container on the flag tile (a drop point, a parking spot for
// energy). Priority well below every other container holder so it is the
// last one makeSite spends CONTROLLER_STRUCTURES on and the one purge()
// tears down when a higher meta's container is short. Asks for a road from
// the traffic origin (the storage, else the genesis flag) to the tile.
const kContPriority = -10;
const kContLevel: PlanLevel = 1;
@registerMeta
class Meta_cont extends MetaStructure {
    static plan(f: FlagExtra, man: MetaManager) {
        const mem = MetaStructure.makeMem(f);
        mem.priority = kContPriority;
        addMemStruct(mem, STRUCTURE_CONTAINER, kContLevel, f.pos.xy);
        mem.points['cont'] = f.pos.xy;
        return new this(mem, man);
    }
    traffic(): TrafficMem[] {
        return this.originTraffic(this.mem.xy, 1);
    }
}

@registerMeta
class Meta_min extends MetaStructure {
    // Flag beside an ordinary mineral: container (the standing spot) on the
    // flag tile, extractor on the mineral. A flag on the mineral is moved to
    // the spot the planner picks. Thorium belongs to Meta_reactor.
    static plan(f: FlagExtra, man: MetaManager) {
        const min = flagMineral(f, 1, m => m.mineralType !== RESOURCE_THORIUM);
        if (!min) {
            f.log("no mineral on or beside the flag");
            return null;
        }
        let spot = f.pos;
        if (min.pos.isEqualTo(f.pos)) {
            const pick = Meta_min.spot(f, man, min.pos);
            if (!pick) return null;
            spot = pick;
            // It is there next tick, and check() then matches mem.xy.
            f.log("min: moving the flag from the mineral to the spot", spot, f.setPosition(spot));
        }
        const mem = MetaStructure.makeMem(f);
        mem.xy = spot.xy;
        addMemStruct(mem, STRUCTURE_EXTRACTOR, kMineralLevel, min.pos.xy);
        addMemStruct(mem, STRUCTURE_CONTAINER, kMineralLevel, spot.xy);
        mem.points['mineral'] = spot.xy;
        return new this(mem, man);
    }

    // The standing spot beside the mineral: the last step of the walk from
    // the storage (else the parent flag) to it, else the free neighbour
    // nearest that origin. Free = not wall, not on the edge, and no other
    // saved or unsaved plan puts a standing spot or a structure there (roads
    // and ramparts can share the container's tile).
    static spot(f: FlagExtra, man: MetaManager, mineral: RoomPosition): RoomPosition | null {
        const origin = storageOrParent(f, man);
        if (!origin) {
            f.log("min: no storage meta or parent flag to plan the spot toward");
            return null;
        }
        const mems: MetaMem[] = man.metas.filter(m => m.name !== f.self).map(m => m.mem);
        _.forEach(f.parent?.memory.newer || {}, (mem: MetaMem, name) => {
            if (name !== f.self && mem) mems.push(mem);
        });
        const taken = (xy: number) => _.any(mems, mem =>
            _.any(mem.points, p => p === xy) ||
            _.any(mem.structs, (lvls, stype) => stype !== STRUCTURE_ROAD && stype !== STRUCTURE_RAMPART &&
                _.any(lvls!, xys => _.contains(xys!, xy))));
        const terrain = Game.map.getRoomTerrain(man.name);
        const free = (p: RoomPosition) => p.x >= 1 && p.x <= 48 && p.y >= 1 && p.y <= 48 &&
            !(terrain.get(p.x, p.y) & TERRAIN_MASK_WALL) && p.isNearTo(mineral) &&
            !p.isEqualTo(mineral) && !taken(p.xy);

        const ret = man.path(man.getMatrix([f.self]), origin, [{ pos: mineral, range: 1 }]);
        const last = ret.incomplete ? undefined : _.last(ret.path);
        if (last && free(last)) return last;

        let best: RoomPosition | null = null;
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const p = new RoomPosition(Math.max(0, Math.min(49, mineral.x + dx)),
                    Math.max(0, Math.min(49, mineral.y + dy)), man.name);
                if (!free(p)) continue;
                if (!best || origin.getRangeTo(p) < origin.getRangeTo(best)) best = p;
            }
        }
        if (!best) f.log("min: no free tile beside the mineral", mineral, "walk from", origin,
            ret.path.length, "steps", ret.incomplete ? "incomplete" : "");
        return best;
    }
    traffic(): TrafficMem[] {
        return this.originTraffic(this.mem.xy, 1);
    }
}

@registerMeta
class Meta_reactor extends MetaStructure {
    // Season 11: an extractor over the thorium mineral, nothing else. Warboys
    // (job.warboy) carry the thorium straight to the sector core, so there is
    // no container. Flag on or beside the thorium. Asks for a road from the
    // traffic origin to a tile beside the thorium (where the thoreaters
    // stand), laid on swamp tiles only: the walk is short and the swamps are
    // what slows a loaded thoreater, so plain tiles stay bare.
    static plan(f: FlagExtra, man: MetaManager) {
        const min = flagMineral(f, 1, m => m.mineralType === RESOURCE_THORIUM);
        if (!min) {
            f.log("no thorium mineral on or beside the flag");
            return null;
        }
        const mem = MetaStructure.makeMem(f);
        mem.priority = kReactorPriority;
        addMemStruct(mem, STRUCTURE_EXTRACTOR, kMineralLevel, min.pos.xy);
        return new this(mem, man);
    }
    traffic(): TrafficMem[] {
        const dest = this.getSite(STRUCTURE_EXTRACTOR);
        if (!dest) return [];
        return [{ src: kOrigin, dest, range: 1, rcl: kNoRoad, swamp: kTrafficLevel }];
    }
}

const kCtrlContainerLevel: PlanLevel = 2;
// Links unlock at RCL5 (CONTROLLER_STRUCTURES.link) but the two RCL5 links go
// to the asrc and hub metas; the ctrl link is planned at RCL6 like bsrc's and
// loses to it by priority, so it is built at RCL6 only in a room without a
// bsrc, else at RCL7 (four links). The container is retired at this level,
// then decays unrepaired. A ctrlLinkFirst room plans it at RCL5 instead
// (linkLevels), ahead of the source links.

@registerMeta
class Meta_ctrl extends MetaStructure {
    // Link and container retirement levels in this room.
    relevelLinks(dry: boolean, on?: boolean): string[] {
        const to = linkLevels(this.manager.name, on).ctrl;
        const out = relevelStructs(this, STRUCTURE_LINK, to, dry);
        const spot = this.myspot;
        const at = spot ? this.mem.retire?.[spot] : undefined;
        if (at !== undefined && at !== Number(to)) {
            out.push(`${this.name} container retired at RCL${at}->RCL${to}`);
            if (!dry) addMemRetire(this.mem, spot, Number(to));
        }
        return out;
    }

    // The tile of the planned link, or null (the RED plan has none).
    linkXY(): number | null {
        return this.getSite(STRUCTURE_LINK);
    }

    static plan(f: FlagExtra, man: MetaManager) {
        const p = storageOrParent(f, man);
        if (!p) return null;
        const cm = man.getMatrix([f.role]);
        const ret = man.path(cm, f.pos, [{ pos: p, range: 1 }]);
        const v = new RoomVisual(man.name);
        for (const pos of ret.path) {
            v.circle(pos.x, pos.y);
        }
        const mem = MetaStructure.makeMem(f);
        // The controller, from the room or (blind) from intel.
        const ctrlPos = f.room?.controller?.pos || RoomIntel.get(man.name)?.ctrlPos || null;
        let spot: number;
        let prefer: number;
        if (ctrlPos && !ctrlPos.isEqualTo(f.pos)) {
            // Flag placed off the controller: stand on the flag, link on the next step to storage.
            if (ret.path.length < 1) return null;
            if (!ctrlPos.inRangeTo(f.pos, 3)) f.log("ctrl spot out of upgrade range", f.pos);
            spot = toXY(f.pos);
            prefer = ret.path[0].xy;
        } else {
            if (ret.path.length < 4) return null;
            spot = ret.path[2].xy;
            prefer = ret.path[3].xy;
        }
        mem.points[calcRole(mem.name)] = spot;
        // Child flag RED: no link, the container stays for good (a room that
        // keeps its links for the sources and the hub, or never reaches the
        // ctrl link's level).
        if (f.secondaryColor === COLOR_RED) {
            Meta_ctrl.addContainer(mem, false);
            return new this(mem, man);
        }
        const link = Meta_ctrl.linkTile(man, mem.name, spot, prefer);
        if (link === null) {
            f.log("no free tile beside the ctrl spot for its link", fromXY(spot, man.name));
            return null;
        }
        const level = linkLevels(man.name).ctrl;
        addMemStruct(mem, STRUCTURE_LINK, level, link);
        Meta_ctrl.addContainer(mem, true, level);
        return new this(mem, man);
    }

    // The link's tile beside `spot`: `prefer` (the path step toward the
    // storage) when no other meta claims it, else the free neighbour of the
    // spot nearest the storage site (the room centre without one); null when
    // every neighbour is wall or claimed. Other metas' planned roads count as
    // claims: the path walks them cheaply, and a link planned on the hub's
    // road tile had the two metas making and removing a site there every
    // other tick (Rote, Oct 2026). `name` is this meta's own name, whose
    // claims (an earlier plan being replaced) are ignored.
    static linkTile(man: MetaManager, name: string, spot: number, prefer: number | null): number | null {
        const free = (xy: number) => xy !== spot && !man.claimants(xy, name).length;
        if (prefer !== null && free(prefer)) return prefer;
        const [sx, sy] = coordsFromXY(spot);
        const terrain = Game.map.getRoomTerrain(man.name);
        const toward = man.getSite(STRUCTURE_STORAGE) || new RoomPosition(25, 25, man.name);
        let best: number | null = null;
        let bestRange = Infinity;
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (!dx && !dy) continue;
                const x = sx + dx;
                const y = sy + dy;
                if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
                const xy = coordsToXY(x, y);
                if (!free(xy)) continue;
                const range = toward.getRangeTo(x, y);
                if (range < bestRange) {
                    best = xy;
                    bestRange = range;
                }
            }
        }
        return best;
    }

    // Upgrader buffer under the ctrl creep (container mode 'sink': haulers fill
    // it). Built from RCL kCtrlContainerLevel, retired once the link can be
    // built (not when `retire` is false: the RED no-link plan keeps it);
    // being a container it then decays rather than being destroyed.
    // Replaces role.ctrl.js structAtSpot.
    static addContainer(mem: MetaMem, retire = true, level: PlanLevel = kLinkLevels.ctrl) {
        const xy = mem.points[calcRole(mem.name)];
        addMemStruct(mem, STRUCTURE_CONTAINER, kCtrlContainerLevel, xy);
        if (retire) addMemRetire(mem, xy, Number(level));
    }

    // The link follows the room's level (moved from RCL5 to RCL6 in Sept
    // 2026; ctrlLinkFirst rooms, Dec 2026); metas planned before Sept 2026
    // get the retiring container.
    migrate(): boolean {
        let changed = false;
        const level = linkLevels(this.manager.name).ctrl;
        if (!this.mem.structs[STRUCTURE_CONTAINER] && this.mem.points[calcRole(this.name)] !== undefined) {
            Meta_ctrl.addContainer(this.mem, true, level);
            changed = true;
        }
        if (this.relevelLinks(false).length) changed = true;
        // A link on a tile another meta plans (Rote's on the hub's road,
        // Wind's on its factory, Oct 2026): move it to a free tile beside
        // the spot (linkTile), as plan() would place it now.
        const xys = this.mem.structs[STRUCTURE_LINK]?.[level];
        const spot = this.myspot;
        if (xys?.length && spot && this.manager.claimants(xys[0], this.name).length) {
            const moved = Meta_ctrl.linkTile(this.manager, this.name, spot, null);
            const room = Game.rooms[this.manager.name];
            if (moved !== null) {
                room?.log(this.name, "link moved off", fromXY(xys[0], this.manager.name), "(claimed by",
                    this.manager.claimants(xys[0], this.name).join(","), ") to", fromXY(moved, this.manager.name));
                xys[0] = moved;
                changed = true;
            } else {
                room?.log(this.name, "link at", fromXY(xys[0], this.manager.name), "clashes with",
                    this.manager.claimants(xys[0], this.name).join(","), "and no tile beside the spot is free");
            }
        }
        return changed;
    }
    // To beside the ctrl spot.
    traffic(): TrafficMem[] {
        return this.originTraffic(this.myspot, 1);
    }
    getLinkMode(xy: number) {
        if (this.hasAny(STRUCTURE_LINK, xy)) return Mode.sink;
        return Mode.pause;
    }
}

@registerMeta
class Meta_tripod extends MetaStructure {
    static placeRadius = 1;
    static plan(f: Flag, man: MetaManager) {
        const legend: legend = {
            l: [8, STRUCTURE_LINK],
            r: [8, STRUCTURE_ROAD],
            t: [8, STRUCTURE_TOWER],
        };
        const parkedLayout = `
            ..t
            .0.
            t.t`;
        const deployedLayout = `
            lrt
            r0r
            trt`;
        const mem = MetaStructure.makeMem(f);
        makeTemplate(mem, legend, ['tripod'], parkedLayout);
        addMemSpotRampart(mem, 'tripod', 8);
        addMemRamparts(mem, STRUCTURE_TOWER);
        return new this(mem, man);
    }
    // A road to the tripod spot itself (the flag tile, under its rampart).
    traffic(): TrafficMem[] {
        return this.originTraffic(this.getSpot('tripod'), 0);
    }
    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcStructHits(stype, xy, rcl) ||
            this.calcRampBldgHits([STRUCTURE_TOWER], xy, rcl) ||
            this.calcRampSpotHits(xy, rcl);
    }
    getLinkMode(xy: number) {
        if (this.hasAny(STRUCTURE_LINK, xy)) return Mode.sink;
        return Mode.pause;
    }
}

// MetaManager's traffic plan (memory.traffic) as a MetaStructure, so upkeep,
// maxHits, fillMatrix and draw treat its roads like any meta's. Not a meta:
// never in man.metas, never saved among them, planned by the manager
// (updateTraffic) from what the metas declare, not by a flag.
class TrafficPlan extends MetaStructure {
    mem: TrafficPlanMem;
    // It is what the declarations became; it declares nothing itself.
    traffic(): TrafficMem[] {
        return [];
    }
}

function newTrafficMem(xy: number): TrafficPlanMem {
    return { name: kTrafficName, xy, color: COLOR_WHITE, points: {}, structs: {}, sig: "" };
}

function nearWall(t: RoomTerrain, x: number, y: number): boolean {
    if (t.get(x + 1, y) & TERRAIN_MASK_WALL) return true;
    if (t.get(x - 1, y) & TERRAIN_MASK_WALL) return true;
    if (t.get(x, y + 1) & TERRAIN_MASK_WALL) return true;
    if (t.get(x, y - 1) & TERRAIN_MASK_WALL) return true;
    return false;
}


// A barrier line through the flag: east and west of it along its row, or,
// with the flag coloured RED, north and south along its column. Each way it
// runs until terrain wall or the room edge. The flag tile, every tile beside
// terrain wall and every other tile in between are ramparts; the rest are
// constructed walls. A road parallel to the line (both ways, from the first
// step of the flag's path to the storage that is more than 2 tiles out) and
// an on-ramp (road + rampart) from every rampart to it let our creeps cross.
// Needs the saved storage site. With the storage right beside the flag
// there is no room for the road, so only the line is planned.
@registerMeta
class Meta_wall extends MetaStructure {
    static plan(f: Flag, man: MetaManager) {
        const spos = man.getSite(STRUCTURE_STORAGE);
        if (!spos) return null;

        const mem = MetaStructure.makeMem(f);

        const t = new Room.Terrain(f.pos.roomName);

        const cm = man.getMatrix([f.self]);

        const vertical = f.color === COLOR_RED;
        // The tile `d` steps along the line from `from`.
        const along = (from: { x: number, y: number }, d: number): [number, number] =>
            vertical ? [from.x, from.y + d] : [from.x + d, from.y];
        const inRoom = (x: number, y: number) => x >= 1 && x <= 48 && y >= 1 && y <= 48;

        addMemStruct(mem, STRUCTURE_RAMPART, 3, f.pos.xy);
        cm.set(f.pos.x, f.pos.y, 100);
        const ramps = [f.pos];

        for (const dir of [1, -1]) {
            for (let d = 1; d < 50; d++) {
                const [x, y] = along(f.pos, dir * d);
                if (!inRoom(x, y)) break;
                if (t.get(x, y) & TERRAIN_MASK_WALL) break;
                cm.set(x, y, 100);
                if (nearWall(t, x, y) || d % 2 === 0) {
                    addMemStruct(mem, STRUCTURE_RAMPART, 3, coordsToXY(x, y));
                    ramps.push(new RoomPosition(x, y, f.pos.roomName));
                } else {
                    addMemStruct(mem, STRUCTURE_WALL, 3, coordsToXY(x, y));
                }
            }
        }

        const roadWeight = Math.floor(kPathRoad / 2);

        // The road runs parallel to the line, through the first step toward
        // the storage that clears the line by more than 2 tiles. With the
        // storage that close there is no room for one: plan the line alone.
        const roads: RoomPosition[] = [];
        const ret = man.path(cm, f.pos, [{ pos: spos, range: 1 }]);
        const dpos = _.find(ret.path, p => p.getRangeTo(f) > 2);
        if (!dpos) {
            f.log("wall: storage too close for a parallel road, line only");
            cleanMem(mem);
            return new this(mem, man);
        }
        for (const dir of [1, -1]) {
            for (let d = dir > 0 ? 0 : 1; d < 50; d++) {
                const [x, y] = along(dpos, dir * d);
                if (!inRoom(x, y)) break;
                if (t.get(x, y) & TERRAIN_MASK_WALL) break;
                addMemStruct(mem, STRUCTURE_ROAD, 3, coordsToXY(x, y));
                roads.push(new RoomPosition(x, y, f.pos.roomName));
                cm.set(x, y, roadWeight);
            }
        }
        mem.onramps = [];
        for (const rpos of ramps) {
            const ret = man.path(cm, rpos, roads.map(p => { return { pos: p, range: 1 }; }));
            for (const p of ret.path) {
                mem.onramps.push(p.xy);
                cm.set(p.x, p.y, roadWeight);
                addMemStruct(mem, STRUCTURE_ROAD, 3, p.xy);
                addMemStruct(mem, STRUCTURE_RAMPART, 3, p.xy);
            }
        }

        cleanMem(mem);

        return new this(mem, man);
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (stype === STRUCTURE_RAMPART && _.contains(this.mem.onramps!, xy)) {
            return this.calcRampWallHits(stype, xy, rcl-3);
        }

        return this.calcRampWallHits(stype, xy, rcl) || this.calcStructHits(stype, xy, rcl);
    }

    // To the flag's rampart.
    traffic(): TrafficMem[] {
        return this.originTraffic(this.mem.xy, 0);
    }
}

// Ramparts sealing a gap off from the base. The gap is the flag's row from
// terrain wall to terrain wall through the flag (the tiles under it, left
// and right). Every gap tile is a range-2 goal in one PathFinder search from
// the parent (genesis) flag, one room only, on a terrain-only matrix. A path
// ends the moment it enters that range-2 band, so it never crosses the gap;
// the tile it reaches gets a rampart and is made impassable, and the search
// repeats until no path is left. The ramparts end up as a shell at range 2
// on the base's side of the gap that our creeps can cross and nothing else
// can. Bounded by kShieldMaxRamparts and the CPU gate (shed.canRun); an
// incomplete search counts as no path, so it never places a rampart short
// of the gap.
const kShieldMaxRamparts = 80;
const kShieldOps = 4000;

@registerMeta
class Meta_shield extends MetaStructure {
    static plan(f: FlagExtra, man: MetaManager) {
        const parent = f.parent;
        if (!parent || parent.pos.roomName !== f.pos.roomName) {
            f.log("shield: needs its parent flag in the room");
            return null;
        }
        const roomName = f.pos.roomName;
        const t = Game.map.getRoomTerrain(roomName);

        // We don't care about anything other than terrain
        const cm = new PathFinder.CostMatrix();

        // The gap: the flag's row out to terrain wall each way, flag included.
        // The range 2 addition prevents any path from getting within 2 of any part of the gap.
        // This prevent cutting across the exit tiles.
        const gap: Goal[] = [{ pos: f.pos, range: 2 }];
        for (const dir of [1, -1]) {
            for (let d = 1; d < 50; d++) {
                const x = f.pos.x + dir * d;
                if (x < 0 || x > 49) break;
                if (t.get(x, f.pos.y) & TERRAIN_MASK_WALL) break;
                gap.push({pos: new RoomPosition(x, f.pos.y, roomName), range: 2});
            }
        }

        const mem = MetaStructure.makeMem(f);
        let n = 0;
        while (n < kShieldMaxRamparts && canRun(Game.cpu.getUsed(), 9000)) {
            const ret = PathFinder.search(parent.pos, gap, {
                plainCost: 1,
                swampCost: 1,
                maxRooms: 1,
                maxOps: kShieldOps,
                roomCallback: name => name === roomName ? cm : false,
            });
            if (ret.incomplete || !ret.path.length) break;
            const end = _.last(ret.path);
            cm.set(end.x, end.y, 0xFF);
            addMemStruct(mem, STRUCTURE_RAMPART, 3, end.xy);
            n++;
        }
        f.log("shield:", n, "ramparts across a gap of", gap.length, "tiles");
        if (!n) return null;

        cleanMem(mem);
        return new this(mem, man);
    }

    // A road from the base to the flag tile in the gap, so traffic bound
    // for the exit beyond the shield crosses it on a road.
    traffic(): TrafficMem[] {
        return this.originTraffic(this.mem.xy, 0);
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcRampWallHits(stype, xy, rcl);
    }
}

export function checkNukes(room: Room) {
    const nukes = room.find(FIND_NUKES);
    if (!nukes.length) return;

    const antinuke = 'nuke_' + room.name;
    const f = Game.flags[antinuke];
    if (!f) {
        const x = 20 + _.random(0, 10);
        const y = 20 + _.random(0, 10);
        room.createFlag(x, y, antinuke, COLOR_CYAN, COLOR_CYAN);
        return;
    }
}

function antinuke(f: Flag) {
    const room = f.room;
    if (!room) return;
    const nukes = room.find(FIND_NUKES);
    const meta = room.meta.getMeta('nuke') as Meta_nuke;
    if (!meta) {
        if (nukes.length === 0) {
            f.remove();
            return;
        }
        const newmeta = Meta_nuke.plan(f, room.meta);
        if (newmeta) room.meta.setMeta(newmeta);
        return;
    }
    if (nukes.length === 0) {
        f.room?.meta.deleteMeta(meta.name);
        return;
    }
}


interface NukeMem extends MetaMem {
    blast: Record<number, number>
}


@registerMeta
class Meta_nuke extends MetaStructure {
    mem: NukeMem;
    skip: boolean;
    static plan(f: Flag, man: MetaManager) {
        const room = f.room;
        if (!room) return null;
        const mem = this.makeMem(f) as NukeMem;
        // Higher than all others.
        mem.priority = 200;
        mem.blast = {};

        const nukes = room.find(FIND_NUKES);
        //const nukes = [{ pos: f.pos }];

        for (const nuke of nukes) {
            for (let dx = -2; dx <= 2; dx++) {
                const x = nuke.pos.x + dx;
                for (let dy = -2; dy <= 2; dy++) {
                    const y = nuke.pos.y + dy;
                    const xy = coordsToXY(x, y);
                    let base = mem.blast[xy] || 0;
                    if (dx === 0 && dy === 0) {
                        mem.blast[xy] = base + (NUKE_DAMAGE[0] / 1000000);
                    } else {
                        mem.blast[xy] = base + (NUKE_DAMAGE[2] / 1000000);
                    }
                }
            }
        }

        for (const meta of man.metas) {
            for (const stypekey in meta.mem.structs) {
                const stype = stypekey as BuildableStructureConstant;
                if (stype === STRUCTURE_ROAD) continue;
                if (stype === STRUCTURE_EXTRACTOR) continue;
                if (stype === STRUCTURE_OBSERVER) continue;
                if (stype === STRUCTURE_CONTAINER) continue;
                const lvls = meta.mem.structs[stype]!;
                for (const lvlkey in lvls) {
                    const lvl = lvlkey as PlanLevel;
                    for (const xy of lvls[lvl]!) {
                        if (stype === STRUCTURE_WALL) {
                            addMemStruct(mem, STRUCTURE_WALL, 6, xy);
                        } else if (stype === STRUCTURE_RAMPART) {
                            addMemStruct(mem, STRUCTURE_RAMPART, 6, xy);
                        } else if (mem.blast[xy]) {
                            addMemStruct(mem, STRUCTURE_RAMPART, 6, xy);
                        }
                    }
                }
            }
        }
        cleanMem(mem);
        return new this(mem, man);
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl:number): MAXHITS {
        if (this.skip) return MAXHITS.Unknown;
        if (this.calcRampWallHits(stype, xy, rcl)) {
            const blast = this.mem.blast[xy] || 0;
            if (blast) {
                return (blast + 1) * MAXHITS.Scale;
            }
            this.skip = true;
            const baseHits = this.manager.maxHitsInner(stype, xy, rcl);
            this.skip = false;

            return Math.max(Math.floor(baseHits/2), MAXHITS.Low);
        }
        return this.calcStructHits(stype, xy, rcl);
    }

    draw(v: RoomVisual) {
        for (let xy in this.mem.blast) {
            const [x, y] = coordsFromXY(parseInt(xy));
            //v.circle(x, y, {fill: 'red'});
            v.text("" + (this.mem.blast[xy] / 1000000), x, y);
        }
    }
}