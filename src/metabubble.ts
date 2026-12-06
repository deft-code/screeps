import { FlagExtra } from "flag";
import {
    MAXHITS, MetaStructure, MetaManager, MetaMem, PlanLevel, addMemStruct, cleanMem, registerMeta,
} from "metastruct";
import { kOrigin } from "metatraffic";
import { describeEntrance, entranceMiddle, entranceTiles, roomEntrances, roomExitTiles } from "entrances";
import { fromXY } from "Rewalker";

// The bubble: a rampart shell around the whole base, planned from a
// `bubble_<genesis>` child flag (anywhere in the room; its tile means
// nothing). It covers every structure the room's other metas plan, roads
// and ramparts aside:
//
//  Every structure has a reach, how far out its shell stands: kReach (3),
//  and kSpawnReach (5) for a spawn (since 18 Nov 2026).
//
//  Constructed walls another meta plans are part of the defence, not
//  something to defend (since 18 Nov 2026): no shell is drawn round them,
//  and every search takes their tiles as impassable, so a shell ends
//  against a planned wall line as it does against terrain. Only planned
//  walls count (the upkeep keeps those standing; a wall built by hand
//  counts once an etc meta adopts it).
//
//  A rampart another meta plans on a tile where nothing else is planned
//  (a shield's line, another meta's gate) is a barrier the same way (Dec
//  2026): the searches take it as impassable, so an entrance a shield
//  seals gets no shell, nor does what lies behind it (E6N7's controller
//  corner, reached from outside only through the south exit the shield
//  closes). A rampart over a planned structure is not a barrier; the
//  structure is shielded as before.
//
//  1. A structure within its reach of an exit tile, or of an inner tile (a
//     walkable tile one step in from an exit, where the engine builds
//     nothing but roads and containers), has no room for a shell in front
//     of it: it gets a rampart of its own (kRampartLevel) and leaves the
//     list. (A spawn that close at reach 5 is tried at kReach first, and
//     keeps that reach when it fits.)
//  2. Its distance from the edge does not matter. The test used to ask for
//     edge bands as well and missed a structure near the edge but diagonal
//     to the exits: E8N8's lab spawn at 25,4 (4 from the edge, 5 from the
//     inner tile 30,1, 6 from the exit 31,0) kept reach 5, and the shell
//     ended on 30,1, a rampart that can never be built (Dec 2026). With this
//     test a shell tile, at its reach from a structure left, is never an
//     inner tile; every rampart is checked against buildable() all the same.
//  3. The shell: from the middle exit tile of each entrance (entrances.ts),
//     one PathFinder search to within its reach of any structure left, every
//     structure and exit tile impassable, the earlier shell tiles too. The
//     tile the path ends on gets a rampart (kRampartLevel) with a road under
//     it (kRoadLevel) and becomes impassable; repeated until no complete
//     path remains, then the next entrance.
//  4. The gates: a path from the traffic origin (the storage, else the
//     genesis flag) to each entrance; where it first crosses phase 3's ring
//     (never an earlier gate), the kGateDepth path tiles before the crossing
//     get shell ramparts (road under), and the last of them a traffic entry
//     from the origin (rcl kRoadLevel), so the base's road to that exit runs
//     through the gate. Entrances the ring already seals share its gates.
//
// Planning takes many searches, so it is a generator (planner) that yields
// after each one; resume() drives it kPlanCpu CPU a tick from every
// runGenesis pass, over as many ticks as it takes. The child flag's secondary
// colour is the state: a plan starts only from GREY (plan(), on a YELLOW or
// BLUE genesis pass), turns the flag WHITE while it runs, and runs only while
// WHITE (any other colour drops it); done, the flag goes back to GREY and the
// finished meta saves itself (setMeta + save), since GREEN cannot be timed to
// the tick it finishes. The generator lives on the heap: a push while WHITE
// starts the plan over. check() ignores the flag's tile and colour, so only
// BLUE replans a saved bubble. Nothing marks the shell "complete" beyond
// that: the ramparts are built from kRampartLevel, the roads from kRoadLevel,
// through the ordinary upkeep.
const kRampartLevel: PlanLevel = 5;
const kRoadLevel: PlanLevel = 7;
// How far from a structure a shell tile stands, and how close to an exit a
// structure must be to get its own rampart instead; a spawn's shell stands
// further out.
const kReach = 3;
const kSpawnReach = 5;
function reachOf(stype: string): number {
    return stype === STRUCTURE_SPAWN ? kSpawnReach : kReach;
}
// Shell tiles added behind a crossing, the last with the traffic entry.
const kGateDepth = 2;
// CPU a tick the planner may spend, and a search's op budget.
const kPlanCpu = 1;
const kMaxOps = 4000;
// Shell tiles at most; a plan that hits it is logged and kept.
const kMaxShell = 400;

type Planner = Generator<string, MetaMem | null, void>;

interface Planning {
    gen: Planner
    mem: MetaMem
    since: number
    // The generator's last status, for the log.
    status: string
}

const planners = new Map<string, Planning>();

function within(pos: RoomPosition, tiles: RoomPosition[], range: number): boolean {
    return _.any(tiles, t => t.getRangeTo(pos) <= range);
}

function inRoom(x: number, y: number): boolean {
    return x >= 1 && x <= 48 && y >= 1 && y <= 48;
}

// The walkable tiles one step inside the room from the exit tiles.
function innerTiles(exits: RoomPosition[], roomName: string): RoomPosition[] {
    const t = Game.map.getRoomTerrain(roomName);
    const seen = new Set<number>();
    const out: RoomPosition[] = [];
    for (const e of exits) {
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const x = e.x + dx;
                const y = e.y + dy;
                if (!inRoom(x, y) || t.get(x, y) & TERRAIN_MASK_WALL) continue;
                const xy = x * 100 + y;
                if (seen.has(xy)) continue;
                seen.add(xy);
                out.push(new RoomPosition(x, y, roomName));
            }
        }
    }
    return out;
}

function search(from: RoomPosition, goals: { pos: RoomPosition, range: number }[], cm: CostMatrix, roomName: string): PathFinderPath {
    return PathFinder.search(from, goals, {
        plainCost: 1,
        swampCost: 1,
        maxRooms: 1,
        maxOps: kMaxOps,
        roomCallback: name => name === roomName ? cm : false,
    });
}

function* planner(f: FlagExtra, man: MetaManager, mem: MetaMem): Planner {
    const roomName = f.pos.roomName;
    const entrances = roomEntrances(roomName);
    const exits = roomExitTiles(roomName);

    // Every structure another meta plans, at any level, roads and ramparts aside.
    // reach: each tile's reach, the largest of the structures planned on it.
    // walls: the planned constructed walls, impassable and not shielded.
    // lone: the ramparts planned with nothing else on their tile, impassable
    // to the shell searches (not to the gates' roads: we walk through them).
    const all = new Map<number, RoomPosition>();
    const reach = new Map<number, number>();
    const walls = new Map<number, RoomPosition>();
    const ramparts = new Map<number, RoomPosition>();
    for (const meta of man.metas) {
        if (meta.name === mem.name) continue;
        _.forEach(meta.mem.structs, (lvls, stype) => {
            if (stype === STRUCTURE_ROAD) return;
            if (stype === STRUCTURE_RAMPART) {
                _.forEach(lvls!, xys => _.forEach(xys!, xy => ramparts.set(xy, fromXY(xy, roomName))));
                return;
            }
            if (stype === STRUCTURE_WALL) {
                _.forEach(lvls!, xys => _.forEach(xys!, xy => walls.set(xy, fromXY(xy, roomName))));
                return;
            }
            _.forEach(lvls!, xys => _.forEach(xys!, xy => {
                all.set(xy, fromXY(xy, roomName));
                reach.set(xy, Math.max(reach.get(xy) || 0, reachOf(stype!)));
            }));
        });
    }
    if (!all.size) {
        f.log("bubble: no planned structures to shield");
        return null;
    }
    // A tile planned as a wall by one meta and as something else by another
    // is shielded as the something else.
    for (const xy of all.keys()) walls.delete(xy);
    // A rampart over a planned structure guards that structure; one alone on
    // its tile is a line, a wall to anyone not ours.
    const lone = new Map<number, RoomPosition>();
    for (const [xy, pos] of ramparts) {
        if (!all.has(xy) && !walls.has(xy)) lone.set(xy, pos);
    }
    const left = new Map(all);
    const shell = new Set<number>();
    const terrain = Game.map.getRoomTerrain(roomName);
    const inner = innerTiles(exits, roomName);
    const innerXy = new Set(inner.map(p => p.xy));
    // A rampart can be built here: the engine refuses one on an edge tile,
    // a terrain wall, or an inner tile.
    const buildable = (pos: RoomPosition) =>
        inRoom(pos.x, pos.y) && !(terrain.get(pos.x, pos.y) & TERRAIN_MASK_WALL) && !innerXy.has(pos.xy);
    const addShell = (pos: RoomPosition) => {
        shell.add(pos.xy);
        addMemStruct(mem, STRUCTURE_RAMPART, kRampartLevel, pos.xy);
        addMemStruct(mem, STRUCTURE_ROAD, kRoadLevel, pos.xy);
    };
    // A structure's own rampart, off the shell list. Its tile is planned for
    // a structure, so only another meta's bad plan makes it unbuildable.
    let own = 0;
    const ownRampart = (xy: number, pos: RoomPosition) => {
        left.delete(xy);
        if (!buildable(pos)) {
            f.log(`bubble: no rampart can stand on ${pos.x},${pos.y}, left bare`);
            return;
        }
        addMemStruct(mem, STRUCTURE_RAMPART, kRampartLevel, xy);
        own++;
    };

    // 1 and 2: structures too close to an exit for a shell get their own rampart.
    // No room for a shell `r` out from `pos`: a shell tile there could be an
    // exit or inner tile, whatever pos's distance from the edge.
    const close = (pos: RoomPosition, r: number) => within(pos, exits, r) || within(pos, inner, r);
    for (const [xy, pos] of [...left]) {
        if (!close(pos, reach.get(xy)!)) continue;
        if (reach.get(xy)! > kReach && !close(pos, kReach)) {
            reach.set(xy, kReach);
            continue;
        }
        ownRampart(xy, pos);
    }
    yield `edge: ${own} structures ramparted, ${left.size} to shield, ${walls.size} planned walls, ${lone.size} lone ramparts`;

    // 3: the shell, entrance by entrance.
    const cm = new PathFinder.CostMatrix();
    for (const pos of all.values()) cm.set(pos.x, pos.y, 0xFF);
    for (const pos of walls.values()) cm.set(pos.x, pos.y, 0xFF);
    for (const pos of lone.values()) cm.set(pos.x, pos.y, 0xFF);
    for (const e of exits) cm.set(e.x, e.y, 0xFF);
    const makeGoals = () => [...left].map(([xy, pos]) => ({ xy, pos, range: reach.get(xy)! }));
    let goals = makeGoals();
    if (goals.length) {
        for (const e of entrances) {
            const origin = entranceMiddle(e, roomName);
            cm.set(origin.x, origin.y, 1);
            let n = 0;
            // Each pass adds a shell tile or drops a goal, so this ends.
            while (shell.size < kMaxShell && goals.length) {
                const ret = search(origin, goals, cm, roomName);
                if (ret.incomplete) {
                    // Out of ops is not "sealed": say so, since the loop
                    // ends the same way either way.
                    if (ret.ops >= kMaxOps) f.log(`bubble: ${describeEntrance(e)} search out of ops after ${n} ramparts`);
                    break;
                }
                if (!ret.path.length) break;
                const end = _.last(ret.path);
                if (!buildable(end)) {
                    // close() should have kept this from happening. Blocking
                    // the tile could seal the only way in, so the structures
                    // the shell would stand there for get their own ramparts.
                    const near = _.filter(goals, g => g.pos.getRangeTo(end) <= g.range);
                    if (!near.length) {
                        f.log(`bubble: ${describeEntrance(e)} search ended on ${end.x},${end.y} near no goal`);
                        break;
                    }
                    for (const g of near) ownRampart(g.xy, g.pos);
                    goals = makeGoals();
                    f.log(`bubble: ${describeEntrance(e)} shell tile ${end.x},${end.y} cannot be built,`,
                        `${near.length} structures ramparted instead`);
                    yield `shell ${describeEntrance(e)}: dropped ${near.length} at ${end.x},${end.y}`;
                    continue;
                }
                cm.set(end.x, end.y, 0xFF);
                addShell(end);
                n++;
                yield `shell ${describeEntrance(e)}: ${n} (${shell.size} in all)`;
            }
            cm.set(origin.x, origin.y, 0xFF);
            f.log(`bubble: ${describeEntrance(e)} sealed with ${n} ramparts`);
        }
        if (shell.size >= kMaxShell) f.log("bubble: shell capped at", kMaxShell, "tiles");
    }

    // 4: the gates, where the road from the origin to each entrance crosses the shell.
    const originXy = man.trafficOrigin();
    if (originXy === null) {
        f.log("bubble: no storage or genesis flag in the room, no gates");
    } else if (shell.size) {
        const from = fromXY(originXy, roomName);
        const gm = new PathFinder.CostMatrix();
        for (const pos of all.values()) gm.set(pos.x, pos.y, 0xFF);
        for (const pos of walls.values()) gm.set(pos.x, pos.y, 0xFF);
        // The crossing is where a path meets phase 3's ring, never a gate
        // tile laid for an earlier entrance: the first plan of W3N4 chained
        // the gates of three entrances inward behind one another (7 Nov 2026).
        const ring = new Set(shell);
        mem.traffic = [];
        for (const e of entrances) {
            const ret = search(from, entranceTiles(e, roomName).map(pos => ({ pos, range: 0 })), gm, roomName);
            const path = [from, ...ret.path];
            const cross = _.findIndex(path, p => ring.has(p.xy));
            if (ret.incomplete || cross < 0) {
                f.log(`bubble: no road to ${describeEntrance(e)} crosses the shell`);
                yield `gate ${describeEntrance(e)}: none`;
                continue;
            }
            let gate: RoomPosition | null = null;
            for (let k = 1; k <= kGateDepth; k++) {
                const g = path[cross - k];
                if (!g || g.isEqualTo(from) || all.has(g.xy)) break;
                if (!buildable(g)) {
                    f.log(`bubble: gate tile ${g.x},${g.y} for ${describeEntrance(e)} cannot be built`);
                    break;
                }
                if (!shell.has(g.xy)) addShell(g);
                gate = g;
            }
            // Entrances whose paths cross the ring at one place share a gate.
            if (gate && !_.any(mem.traffic, t => t.dest === gate!.xy)) {
                mem.traffic.push({ src: kOrigin, dest: gate.xy, range: 0, rcl: +kRoadLevel, swamp: +kRoadLevel });
            }
            yield `gate ${describeEntrance(e)}: ${gate ? gate.x + "," + gate.y : "none"}`;
        }
    }

    cleanMem(mem);
    return mem;
}

@registerMeta
export class Meta_bubble extends MetaStructure {
    // A YELLOW or BLUE genesis pass: start planning, from GREY only (see the
    // header). Nothing is returned now; resume() delivers the plan.
    static plan(f: FlagExtra, man: MetaManager): MetaStructure | null {
        if (f.secondaryColor !== COLOR_GREY) {
            f.log("bubble: plans only from a GREY flag, not", f.secondaryColor);
            return null;
        }
        Meta_bubble.start(f, man);
        return null;
    }

    static start(f: FlagExtra, man: MetaManager) {
        const mem = MetaStructure.makeMem(f);
        mem.color = COLOR_GREY;
        planners.set(f.name, { gen: planner(f, man, mem), mem, since: Game.time, status: "" });
        f.setColor(f.color, COLOR_WHITE);
        f.log("bubble: planning");
    }

    // Every runGenesis pass: a kPlanCpu slice of the plan while the flag is
    // WHITE; done, the meta is saved and the flag goes GREY.
    static resume(f: FlagExtra, man: MetaManager) {
        let p = planners.get(f.name);
        if (f.secondaryColor !== COLOR_WHITE) {
            if (p) {
                planners.delete(f.name);
                f.log("bubble: planning dropped, the flag is no longer WHITE");
            }
            return;
        }
        if (!p) {
            f.log("bubble: planning over after a reset");
            Meta_bubble.start(f, man);
            p = planners.get(f.name)!;
        }
        const t0 = Game.cpu.getUsed();
        let r = p.gen.next();
        while (!r.done && Game.cpu.getUsed() - t0 < kPlanCpu) {
            p.status = r.value;
            r = p.gen.next();
        }
        if (!r.done) {
            p.status = r.value;
            new Meta_bubble(p.mem, man).draw(new RoomVisual(f.pos.roomName));
            return;
        }
        planners.delete(f.name);
        f.setColor(f.color, COLOR_GREY);
        const mem = r.value;
        if (!mem) return;
        const meta = new Meta_bubble(mem, man);
        f.log(`bubble: planned in ${Game.time - p.since} ticks: ${meta.getSites(STRUCTURE_RAMPART).length} ramparts,`,
            `${meta.getSites(STRUCTURE_ROAD).length} roads, ${mem.traffic?.length || 0} gates; saving`);
        man.setMeta(meta);
        man.save();
    }

    // What a planning flag is doing, for the console.
    static status(flagName: string): string {
        const p = planners.get(flagName);
        return p ? `planning since ${p.since}: ${p.status}` : "idle";
    }

    // The flag's tile and colour mean nothing to the plan (the colour is the
    // planning state), so only BLUE replans.
    check(f: Flag): boolean {
        return f.self === this.mem.name;
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcRampWallHits(stype, xy, rcl) || this.calcStructHits(stype, xy, rcl);
    }
}
