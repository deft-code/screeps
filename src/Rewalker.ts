import { isNpcUser } from "season12";

// A tombstone beside one of our spawns is a recycled creep, not a kill:
// spawn.recycleCreep leaves the body next to the spawn. Those must not mark
// the room as a combat zone or repel paths from the base.
function isRecycled(tomb: Tombstone): boolean {
    return tomb.pos.findInRange(FIND_MY_SPAWNS, 1).length > 0
}

let _whoami = ""
export function whoami(): string {
    if (_whoami.length === 0) {
        const owned = _.find(Game.structures, s => (s as OwnedStructure).my)! as OwnedStructure
        _whoami = owned.owner!.username
    }
    return _whoami
}

export function coordsToXY(x: number, y: number): number { return x * 100 + y }

export function coordsFromXY(xy: number): [number, number] {
    const y = xy % 100
    const x = (xy - y) / 100
    return [x, y]
}

export function toXY(r: RoomPosition): number {
    return coordsToXY(r.x, r.y)
}

export function fromXY(xy: number, name: string): RoomPosition {
    const [x, y] = coordsFromXY(xy)
    return new RoomPosition(x, y, name)
}

export function getDirectionTo(from: RoomPosition, to: RoomPosition): DirectionConstant | 0 {
    if (from.roomName === to.roomName) {
        if (from.isEqualTo(to)) return 0;
        return from.getDirectionTo(to);
    }
    const exits = Game.map.describeExits(from.roomName)
    if (!exits) return 0
    for (const dir of [TOP, RIGHT, BOTTOM, LEFT]) {
        if (exits[dir] === to.roomName) {
            return dir
        }
    }
    return 0
}

export function atExit(pos: RoomPosition): boolean {
    return pos.x <= 0 || pos.x >= 49 || pos.y <= 0 || pos.y >= 49
}

export function positionAtDirection(from: RoomPosition, dir: DirectionConstant) {
    let x = from.x
    let y = from.y
    let room = from.roomName
    switch (dir) {
        case TOP:
        case TOP_LEFT:
        case TOP_RIGHT:
            y -= 1
            break
        case BOTTOM:
        case BOTTOM_RIGHT:
        case BOTTOM_LEFT:
            y += 1
            break
    }
    switch (dir) {
        case TOP_LEFT:
        case LEFT:
        case BOTTOM_LEFT:
            x -= 1
            break
        case TOP_RIGHT:
        case RIGHT:
        case BOTTOM_RIGHT:
            x += 1
    }
    const exits = Game.map.describeExits(room)
    if (!exits) return new RoomPosition(x, y, room)

    if (x < 0) return new RoomPosition(49, y, exits[LEFT] || room)
    if (x > 49) return new RoomPosition(0, y, exits[RIGHT] || room)
    if (y < 0) return new RoomPosition(x, 49, exits[TOP] || room)
    if (y > 49) return new RoomPosition(x, 0, exits[BOTTOM] || room)
    return new RoomPosition(x, y, room)
}

export function matrixSerialize(mat: CostMatrix, max = 2500): Array<number> {
    const ret = [] as number[]
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            const w = mat.get(x, y)
            if (w === 0) continue
            ret.push(coordsToXY(x, y), w)
        }
        if (ret.length >= max) break
    }
    if (ret.length >= max) return mat.serialize()
    return ret
}

export function matrixDeserialize(data: Array<number>): CostMatrix {
    if (data.length >= 2500) return PathFinder.CostMatrix.deserialize(data)

    const mat = new PathFinder.CostMatrix()

    for (let i = 0; i < data.length - 1; i += 2) {
        const [x, y] = coordsFromXY(data[i])
        mat.set(x, y, data[i + 1])
    }
    return mat
}

// Raise the cost of every walkable tile within `range` of `pos`.
// Each tile gets `base` plus `step` for every ring it is closer to `pos`
// than the outermost ring: the outer ring costs +base, the centre costs
// +base + range * step. The defaults reproduce the historical
// `(range - d + 1) * 10` ramp.
export function matrixAvoid(mat: CostMatrix, pos: RoomPosition, range: number, base = 10, step = 10) {
    const t = Game.map.getRoomTerrain(pos.roomName);
    for (let dx = -range; dx <= range; dx++) {
        for (let dy = -range; dy <= range; dy++) {
            const [x, y] = [pos.x + dx, pos.y + dy]
            if (x < 0 || y < 0) continue
            if (x > 49 || y > 49) continue
            const tile = t.get(x, y);
            if (tile === TERRAIN_MASK_WALL) continue
            // lookFor throws without vision; a blind matrix has no ramparts.
            if (Game.rooms[pos.roomName] &&
                _.find(new RoomPosition(x, y, pos.roomName).lookFor(LOOK_STRUCTURES) as StructureRampart[],
                    s => s.structureType === STRUCTURE_RAMPART && s.my)) continue
            let w = mat.get(x, y)
            // Impassable stays impassable; the clamp below must not lower it.
            if (w === 0xff) continue
            if (w === 0) w = (tile === TERRAIN_MASK_SWAMP ? 10 : 2)
            const d = Math.max(Math.abs(dx), Math.abs(dy))
            w += base + (range - d) * step
            // 255 is impassable to PathFinder; stay walkable however penalties stack.
            mat.set(x, y, Math.min(w, 254))
        }
    }
}

// The engine's Source Keeper user (creeps/keepers/pretick.js in the engine).
export const kKeeperUser = 'Source Keeper'
// The engine's user for invader creeps, cores and strongholds.
export const kInvaderUser = 'Invader'
// applyKeepers: cost added per ring of the avoid around a known keeper tile
// (range 3: 50, 100, 150) and around a resource whose keeper is unseen
// (range 4: 40 .. 160). Stays under the 254 clamp with plain terrain.
const kSKRing = 50
// Cache key suffix of a keeper room's matrix built without its keeper layer.
const kSKlessSuffix = 'SK'
// Cache key suffix of dangerMatrix.
const kDangerSuffix = '+danger'
const kSKBlindRing = 40

// Where a keeper room's Source Keepers stand. A keeper walks once from its
// lair to a tile beside the source or mineral it guards and stays there for
// the rest of its 300-tick life, attacking within range 3 and never
// chasing; the next keeper picks the same tile. So a room's danger is four
// fixed tiles, one per resource: `memory[i]` is the packed xy of the keeper
// beside resource i, the sources and the ordinary mineral sorted by id
// (thorium is left out: it vanishes when mined out, which would shift the
// indexes), or 0 (never a real xy) until a keeper has been seen there.
// Rewalker keeps one per RoomInfo (Rewalker.skInfo returns it) and, for
// any entry still 0, asks blindSKInfo: the copy gatherIntel keeps in
// Memory.Rewalker.rooms[x].sk while the room is visible.
export class SKInfo {
    readonly memory: number[]

    constructor(xys: number[]) {
        this.memory = xys && xys.length === 4 ? xys : [0, 0, 0, 0]
    }

    // The known keeper tiles.
    get xys(): number[] {
        return this.memory.filter(xy => xy !== 0)
    }

    // No entry left to learn.
    get complete(): boolean {
        return !_.any(this.memory, xy => xy === 0)
    }

    allPos(roomName: string): RoomPosition[] {
        return this.xys.map(xy => fromXY(xy, roomName))
    }

    // Fill the unknown entries from `other`; a known one is never replaced.
    update(other: SKInfo): this {
        for (let i = 0; i < 4; i++) {
            if (this.memory[i] === 0) this.memory[i] = other.memory[i]
        }
        return this
    }

    // The guarded resources in memory order.
    static resources(room: Room): RoomObject[] {
        const res: RoomObject[] = [...room.find(FIND_SOURCES),
            ...room.find(FIND_MINERALS, { filter: m => (m.mineralType as string) !== 'T' })]
        return _.sortBy(res, r => (r as Source).id)
    }

    // A new memory array: `prev` with every 0 entry filled by the keeper
    // now standing beside that resource, if one is.
    static recalc(room: Room, prev: number[] = []): number[] {
        const mem = new SKInfo(prev).memory.slice()
        const res = SKInfo.resources(room)
        const keepers = room.find(FIND_HOSTILE_CREEPS, { filter: c => c.owner.username === kKeeperUser })
        for (let i = 0; i < Math.min(4, res.length); i++) {
            if (mem[i] !== 0) continue
            const k = _.find(keepers, k => k.pos.isNearTo(res[i].pos))
            if (k) mem[i] = toXY(k.pos)
        }
        return mem
    }
}

export function calcWeight(c: Creep | PowerCreep): [number, number] {
    if (c instanceof PowerCreep) {
        return [1, 5];
    }

    let nmoves = 0
    let weight = 0
    let carry = c.store.getUsedCapacity();
    for (let i = c.body.length - 1; i >= 0; i--) {
        const part = c.body[i]
        switch (part.type) {
            case MOVE:
                if (part.hits > 0) {
                    let fatigue = 1
                    if (part.boost) {
                        type MOVE_BOOSTS = RESOURCE_ZYNTHIUM_OXIDE | RESOURCE_ZYNTHIUM_ALKALIDE | RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE
                        fatigue *= BOOSTS[MOVE][part.boost as MOVE_BOOSTS].fatigue
                    }
                    nmoves += fatigue
                }
                break
            case CARRY:
                if (part.hits > 0 && carry > 0) {
                    weight++
                    let capacity = CARRY_CAPACITY
                    if (part.boost) {
                        type CARRY_BOOSTS = RESOURCE_KEANIUM_HYDRIDE | RESOURCE_KEANIUM_ACID | RESOURCE_CATALYZED_KEANIUM_ACID
                        capacity *= BOOSTS[CARRY][part.boost as CARRY_BOOSTS].capacity
                    }
                    carry -= capacity
                }
                break
            default:
                weight++
                break
        }
    }
    return [weight, nmoves]
}

// How freely a body moves, as the terrain it keeps full speed on: "road"
// only on roads (fewer MOVE than weight), "offroad" on plains too (a MOVE per
// weighted part), "swamp" everywhere (five times that).
export type MoveTerrain = "road" | "offroad" | "swamp"

// [plainCost, swampCost] a path search uses for each MoveTerrain.
const kTerrainCosts: { [t in MoveTerrain]: [number, number] } = {
    road: [2, 10],
    offroad: [1, 5],
    swamp: [1, 1],
}

export function moveTerrain(c: Creep | PowerCreep): MoveTerrain {
    const [weight, nmoves] = calcWeight(c)
    if (nmoves >= weight * 5) return "swamp"
    if (nmoves >= weight) return "offroad"
    return "road"
}

export function hasActivePart(c: Creep, ...partTypes: BodyPartConstant[]): boolean {
    for (let i = c.body.length - 1; i >= 0; i--) {
        if (c.body[i].hits <= 0) return false
        if (_.includes(partTypes, c.body[i].type)) return true
    }
    return false
}

export interface MemPath {
    0: number
    1: string
    2: string
}

export class Path {
    first: RoomPosition
    _steps: string

    constructor(path: RoomPosition[]) {
        if (path.length < 1) throw Error("Bad Path")
        this.first = path[0]
        let prev = this.first
        this._steps = ''
        for (let i = 1; i < path.length; i++) {
            const next = path[i]
            this._steps += getDirectionTo(prev, next)
            prev = next
        }
    }

    static deserialize(mem: MemPath): Path {
        const p = fromXY(mem[0], mem[1])
        const path = new Path([p])
        path._steps = mem[2]
        return path
    }

    serialize(): MemPath {
        return [toXY(this.first), this.first.roomName, this._steps]
    }

    get size(): number { return this._steps.length }
    get done(): boolean { return this.size <= 0 }

    get second(): RoomPosition {
        if (this._steps.length) {
            const dir = this.nthDir(0)
            return positionAtDirection(this.first, dir)
        }
        return this.first
    }

    nthDir(n: number): DirectionConstant {
        return parseInt(this._steps[n], 10) as DirectionConstant
    }

    trim(dest: RoomPosition, range: number) {
        let last = this.first
        if (last.inRangeTo(dest, range)) {
            this._steps = ""
            return last
        }
        for (let i = 0; i < this._steps.length; i++) {
            last = positionAtDirection(last, this.nthDir(i))
            if (last.inRangeTo(dest, range)) {
                // Keep the steps that reach `last`; drop everything beyond it.
                this._steps = this._steps.slice(0, i + 1)
                return last
            }
        }
        return last
    }

    step(): Path {
        const path = new Path([this.second])
        path._steps = this._steps.slice(1, this._steps.length)
        return path
    }

    *it(): IterableIterator<RoomPosition> {
        let last = this.first
        const steps = this._steps
        yield last
        for (let i = 0; i < steps.length; i++) {
            last = positionAtDirection(last, this.nthDir(i))
            yield last
        }
    }

    draw(style: PolyStyle): RoomPosition {
        return Path.draw(this.it(), style)
    }

    static draw(points: Iterable<RoomPosition>, style: PolyStyle): RoomPosition {
        let poly = []
        let vis = new RoomVisual('W0N0')
        for (const pos of points) {
            if (pos.roomName !== vis.roomName) {
                if (poly.length > 1) {
                    vis.poly(poly, style)
                }
                vis = new RoomVisual(pos.roomName)
                poly = []
            }
            poly.push(pos)
        }
        vis.poly(poly, style)
        return _.last(poly)
    }
}

export interface Goal {
    pos: RoomPosition
    range: number
}

// What Rewalker.plan* return. `path` omits the origin (PathFinder's
// convention), so its length is the number of steps. `goal` is the index of
// the goal the path ends in range of (the origin, for an empty path), or
// ERR_NO_PATH when the search was incomplete or reached no goal.
export interface PlanResult {
    path: RoomPosition[]
    goal: number
    incomplete: boolean
    cost: number
    ops: number
}

export interface PlanOpts {
    // PathFinder maxCost: give up past this path cost. Unbounded by default.
    maxCost?: number
}

// How a creep's walk is planned and followed (walkTo, planWalk). Every field
// is optional; a missing one takes its kDefaultWalkOptions value, and a null
// or absent options object is all defaults. MyBaseCreep.walkOptions() is
// where a creep says what it wants (null for most; the fighters set
// chaseRepath, mybasecreep.ts fighterWalk).
export interface WalkOptions {
    // Plan keeper rooms on their matrices without the keeper layer
    // (applyKeepers), for a creep sent at the keepers.
    ignoreSK?: boolean
    // Chase mode. While the destination is in the creep's room and within
    // kChaseRange of it, each step throws the stored path away and plans
    // afresh with this probability (0: never, so the path is trimmed and
    // extended as the target moves; 0.5: a coin toss a step). A path
    // extended toward a moving target traces where the target was; a guard
    // chasing psy372's ranger in W5N3 followed its trail instead of cutting
    // it off (7 Nov 2026).
    chaseRepath?: number
    // A walk whose start and goals all lie in one room is searched in that
    // room alone. By default any room within reach may be searched, and a
    // path to a tile a few steps away leaves through an exit and comes back
    // when the room's own tiles are dear (the danger zone round an armed
    // creep). A toxic baiting psy372's ranger in W5N3 stepped out that way,
    // took itself for out of position and walked back to the room's middle,
    // over and over (Nov 2026). Not the default: a pocket behind an exit is
    // only reached through the next room.
    stayInRoom?: boolean
    // Combat aversion (15 Nov 2026): plan around the armed hostile creeps
    // in sight (AverseSpec, applyAverse) instead of only paying a little
    // more near them. null (the default) is the walk every creep had before.
    averse?: AverseSpec | null
}

export const kDefaultWalkOptions: Readonly<Required<WalkOptions>> = Object.freeze({
    ignoreSK: false,
    chaseRepath: 0,
    stayInRoom: false,
    averse: null,
})

// `opts` filled out with the defaults; the defaults themselves for null.
export function walkOptions(opts?: WalkOptions | null): Required<WalkOptions> {
    if (!opts) return kDefaultWalkOptions
    return {
        ignoreSK: opts.ignoreSK ?? kDefaultWalkOptions.ignoreSK,
        chaseRepath: opts.chaseRepath ?? kDefaultWalkOptions.chaseRepath,
        stayInRoom: opts.stayInRoom ?? kDefaultWalkOptions.stayInRoom,
        averse: opts.averse ?? kDefaultWalkOptions.averse,
    }
}

// ---- combat aversion (WalkOptions.averse, 15 Nov 2026) ----
//
// A civilian that must work beside armed creeps (the vulture and skvulture
// looting a fight's leftovers) cannot afford the ordinary matrix's few
// points round a hostile (calcMatrix: matrixAvoid range 4/2): a pile worth
// the detour is always worth the shot. An averse walk plans on a matrix
// with a layer per threat (applyAverse):
//   avert   the ordinary walk: tiles within `block` of a threat are
//           obstacles (0xff), the ring out to `flee` costs kAverseNear more
//           and the ring out to `soft` kAverseSoft more.
//   flee    the stiff variant: the `block` rings cost kAverseStiff (plus
//           kAverseStiffStep a ring further in) instead of closing, so a
//           creep already inside one can still plan its way out. Used by
//           fleeWalk, and by any averse search that starts inside a block
//           ring (_search).
// A threat is an armed hostile creep in sight (threats()): "ranged" with a
// working RANGED_ATTACK part (Source Keepers have both, so they are
// ranged), "melee" with ATTACK only. Unarmed creeps and dismantlers are no
// threat. AverseSpec.keepers says whether Source Keepers count.
//
// The bands (kAverseRanged, kAverseMelee) also drive the creep-side helper
// (averse.ts averseStep): within `replan` the job picks its target again on
// a fresh plan, within `flee` it flees to `fleeTo`.
export interface AverseSpec {
    // Source Keepers count as (ranged) threats.
    keepers: boolean
}

// Which matrix an averse search uses (see above).
export type AverseMode = "avert" | "flee"

export interface ThreatRanges {
    // Obstacle (avert) or stiff (flee) within this range.
    block: number
    // A creep this close flees (averseStep); kAverseNear is added up to it.
    flee: number
    // A creep this close picks its target again on a fresh plan (averseStep).
    replan: number
    // The flee search's range: it ends at least this far from the threat.
    fleeTo: number
    // kAverseSoft is added up to this range.
    soft: number
}

// A ranged threat hits at 3.
export const kAverseRanged: Readonly<ThreatRanges> = Object.freeze({ block: 3, flee: 4, replan: 5, fleeTo: 6, soft: 6 })
// A melee threat hits at 1 and closes 1 a tick.
export const kAverseMelee: Readonly<ThreatRanges> = Object.freeze({ block: 1, flee: 2, replan: 3, fleeTo: 4, soft: 4 })
// Added to a tile out to `soft`: dear enough that a short detour wins.
export const kAverseSoft = 20
// Added to a tile in the flee band (past `block`, up to `flee`): a creep
// that steps there flees at once, so a path through it is worth a long way
// round. Not an obstacle: a goal may only be reachable that way.
export const kAverseNear = 60
// The flee matrix's `block` rings: kAverseStiff at the edge, kAverseStiffStep
// more per ring in. Under the 254 clamp with swamp underneath.
export const kAverseStiff = 100
export const kAverseStiffStep = 30
// averseViable checks the tiles of a goal up to this range; a wider goal
// is left to the search.
const kAverseGoalCheck = 3
// Step.walkTo checks this many tiles of a stored path against the block
// rings before following it.
const kAverseLookahead = 8

// An armed hostile creep in sight and how it hits.
export interface Threat {
    creep: Creep
    ranged: boolean
}

export function threatRanges(t: Threat): Readonly<ThreatRanges> {
    return t.ranged ? kAverseRanged : kAverseMelee
}

// What a matrix is built for: the keeper layer left out (ignoreSK), and the
// averse layer (null: none) with or without the keepers. getMatrix and the
// callbacks take a plain boolean as before (ignoreSK, no averse layer).
export interface MatSpec {
    ignoreSK: boolean
    averse: AverseMode | null
    keepers: boolean
}

function toMatSpec(spec: boolean | MatSpec | undefined): MatSpec {
    if (typeof spec === 'object') return spec
    return { ignoreSK: !!spec, averse: null, keepers: false }
}

// The per-tick cache key (Rewalker._cache) of a room's matrix: the room
// name, then one part per option that changes the matrix, each left out at
// its default:
//   <room>[SK][|avert|flee[K]][+danger]
// "SK" only for a keeper room built without its keeper layer, the averse
// part only while the room holds a threat of that spec (otherwise the walk
// shares the plain matrix), "K" when keepers count, "+danger" for
// dangerMatrix. The cache is dropped every tick, so a matrix laid round
// this tick's hostile positions is never read on another.
export function matrixKey(roomName: string, ignoreSK: boolean, averse: AverseMode | null, keepers: boolean, danger = false): string {
    let key = roomName
    if (ignoreSK) key += kSKlessSuffix
    if (averse) key += '|' + averse + (keepers ? 'K' : '')
    if (danger) key += kDangerSuffix
    return key
}

export function drawGoal(pos: RoomPosition, color: string, goal: Goal) {
    if (goal.pos.roomName === pos.roomName) {
        const vis = new RoomVisual(pos.roomName)
        vis.line(pos, goal.pos, { lineStyle: "dotted", color })
        if (goal.range > 0) {
            vis.circle(goal.pos, { radius: goal.range, lineStyle: "dotted", stroke: color, fill: "" })
        }
    }
}

export function cleanGoal(goal: Goal): Goal {
    if (goal.range <= 1 || goal.range > 24) return goal
    const left = (goal.range - goal.pos.x) - 1
    if (left > 0) {
        const pl = Math.floor(left / 2)
        const rl = left - pl
        goal.pos.x += pl
        goal.range -= rl
    }
    const right = (goal.range - (49 - goal.pos.x)) - 1
    if (right > 0) {
        const pr = Math.floor(right / 2)
        const rr = right - pr
        goal.pos.x -= pr
        goal.range -= rr
    }
    const top = (goal.range - goal.pos.y) - 1
    if (top > 0) {
        const pt = Math.floor(top / 2)
        const rt = top - pt
        goal.pos.y += pt
        goal.range -= rt
    }
    const bottom = (goal.range - (49 - goal.pos.y)) - 1
    if (bottom > 0) {
        const pb = Math.floor(bottom / 2)
        const rb = bottom - pb
        goal.pos.y -= pb
        goal.range -= rb
    }
    return goal
}

declare global {
    interface CreepMemory {
        _walk?: MemState
    }
    interface PowerCreepMemory {
        _walk?: MemState
    }
}

interface MemState {
    0: number // dest xy (the walk's destination as of the last store; Step.prev)
    1: string // dest room
    2: MemPath // path
    3?: number // incompleteness
}

export type WalkReturnCode = ScreepsReturnCode | DirectionConstant

// Is the walk stored in the creep's memory one whose path search came back
// incomplete (PathFinder gave up before reaching the goal, so the stored path
// only leads part of the way)? With `dest`, only when the stored walk is
// headed there. False when no walk is stored. Inside one room an incomplete
// search means the goal is walled in; across rooms it may only mean the
// search ran out of ops.
export function walkIncomplete(c: Creep | PowerCreep, dest?: RoomPosition): boolean {
    const walk = c.memory._walk as MemState | undefined
    if (!walk || !walk[3]) return false
    return !dest || (walk[0] === toXY(dest) && walk[1] === dest.roomName)
}

interface IsOwned {
    owner: {
        username: string
    }
}

interface CreepInfo {
    xy: number
    ticks: number
}

const ROUTE_MY_CLAIMED = 1
const ROUTE_MY_RESERVED = 2
const ROUTE_HIGHWAY = 3
const ROUTE_ALLY_RESERVED = 4
const ROUTE_NORMAL = 5
const ROUTE_ALLY_CLAIMED = 6
const ROUTE_HOSTILE_RESERVED = 7
// Over a foreign reservation: a keeper room's four keepers hit anything that
// passes within 3 of them, a reservation's harvesters hit nothing. Equal at 7
// until 7 Nov 2026, when a tie sent the W6N2 swipers through W5N4's keepers
// instead of mocnyFull's W4N3.
const ROUTE_SK = 8
// A base with towers, or a stronghold: a nine-room detour is always worth it,
// and a murdered room (+20, calcRoomCost) must stay under it: at 25, until
// 7 Nov 2026, a kill in a reserved room (7 + 20 = 27) made the next route go
// through psy372's towers in W6N3 instead, and counted as deadly itself
// (unsafeRoom).
const ROUTE_HOSTILE_CLAIMED = 50
const ROUTE_INVADER_CORE = ROUTE_HOSTILE_CLAIMED
// Every walkable tile of an unsafe room (unsafeRoom: a hostile base with
// towers, a deployed invader core) costs at least this in a tile search
// that merely passes through it (dangerMatrix), so a walk goes two rooms
// around rather than across; a walk starting or ending there uses the
// plain matrix. Until 29 Oct 2026 a walk of 4 route rooms or fewer searched
// every room at terrain cost and crows cut through a level 3 stronghold.
const kDangerTile = 25

// How long a room's cost is trusted without vision (Memory.Rewalker.rooms
// [x].cost, gatherIntel) and, on the heap, how often a visible room's cost
// is recomputed. A base or stronghold stays for ages, so kClaimedTTL is
// long and every visit refreshes it; a reservation expires with itself; a
// room where we were killed costs +20 for kMurderTTL.
const kClaimedTTL = 20000
const kMurderTTL = 2000
const kCostRecheck = 50

// Memory.Rewalker: what a blind walk needs of rooms out of sight, written
// by gatherIntel each visible tick (strat.init) and read by blindSKInfo /
// blindRoomCost. `sk` is the SKInfo memory of a keeper room (see SKInfo);
// `cost` is [route cost, expire tick] for a room whose cost differs from
// what its name suggests (guessRoomCost): a base, a stronghold, a
// reservation, a murder.
export interface RewalkerRoomMem {
    sk?: number[]
    cost?: [number, number]
}
export interface RewalkerMem {
    rooms: { [roomName: string]: RewalkerRoomMem }
}
declare global {
    interface Memory {
        Rewalker?: RewalkerMem
    }
}

export interface RoomCost {
    cost: number
    // Ticks the cost is good for without vision.
    ttl: number
    // One of ours died here recently: cost carries +20 and holds for ttl.
    murder: boolean
}

// PathFinder budget per room on the route. Measured: a plain three-room walk
// at plainCost 2 needs ~1800 ops, a room carrying a flat +3 penalty ~6700.
const kOpsPerRoom = 4000
const kMaxOps = 20000

// When a chased destination moves out of range of the path's tip, the path is
// cut back to its first tile within range + kChaseCutback of the new
// destination and extended afresh from there, so the target's zig-zags are
// re-planned rather than recorded. Increase it if chasers keep following
// loop-back trails; the trade is a longer extension search each tick.
const kChaseCutback = 2
// Chase mode (WalkOptions.chaseRepath) applies while the destination is in
// the creep's room and within this many tiles (Chebyshev) of it.
const kChaseRange = 25

// Added cost of a tile beside a stronghold's rampart while its core and a
// melee defender stand (applyRampartReach).
const kRampartReach = 150

// Ceiling for the weight a long-stationary creep of ours puts on its tile.
// Step.bump() pushes our own blockers aside, so a parked harvester should
// nudge paths around it, not wall off a corridor. 50 is 25 plain tiles.
const kMyStuckCap = 50

// getRouteDist for a room findRoute cannot reach: beyond any real route, so
// distance gates fail and restrictedRoomCallback confines the search.
const kNoRouteDist = 100

// Tiles the walks keep off while there is another way: room -> packed xy
// -> the matrix cost of the tile (calcMatrix; a tile that is closed stays
// closed, a dearer one stays dearer). For a standing pocket: a tile beside
// what many creeps want that has one way in, so a creep on it and one
// coming for it lock each other (the hub's shovel spot beside the storage
// and the terminal, Nov 2026). Filled by the room's MetaManager from its
// metas' walkAvoid() (metastruct.ts imports this module, never the other
// way round). Heap: set again after a global reset.
const walkAvoid = new Map<string, Map<number, number>>()
export function setWalkAvoid(roomName: string, tiles: Map<number, number>) {
    if (tiles.size) walkAvoid.set(roomName, tiles)
    else walkAvoid.delete(roomName)
}

let _rewalker: Rewalker | null = null
export function defaultRewalker() {
    if (!_rewalker) {
        _rewalker = new Rewalker()
    }
    return _rewalker
}

export class Rewalker {
    isAllied(owned: IsOwned): boolean {
        return owned.owner.username === SYSTEM_USERNAME
    }

    // Rewalker's memory, Memory.Rewalker by default, made on first use.
    // Override to keep it elsewhere.
    memory(): RewalkerMem {
        if (!Memory.Rewalker) Memory.Rewalker = { rooms: {} }
        return Memory.Rewalker
    }

    roomMemory(roomName: string, create: true): RewalkerRoomMem
    roomMemory(roomName: string, create?: false): RewalkerRoomMem | undefined
    roomMemory(roomName: string, create = false): RewalkerRoomMem | undefined {
        const rooms = this.memory().rooms
        if (create && !rooms[roomName]) rooms[roomName] = {}
        return rooms[roomName]
    }

    // Once a tick per visible room (strat.init): remember what a later
    // blind walk through it needs. Keeper rooms: the keeper tiles as the
    // heap knows them (skInfo recalculates from vision while any is
    // unknown), written when they change. Every room: its route cost when
    // it differs from the name's guess (a base with towers, a stronghold, a
    // foreign reservation, a recent kill of ours), with the tick it expires;
    // a room back to its guessed cost forgets the entry.
    gatherIntel(room: Room) {
        const name = room.name
        const info = this._getRoomInfo(name)!
        const mem = this.roomMemory(name, true)
        if (info.lairs) {
            const sk = info.sk.memory
            if (sk.some(xy => xy !== 0) && !_.isEqual(mem.sk, sk)) mem.sk = sk.slice()
        }
        if (info.cost === this.guessRoomCost(name)) {
            delete mem.cost
        } else if (!mem.cost || mem.cost[0] !== info.cost || mem.cost[1] !== info.expire) {
            // expire is fixed when the cost is computed (every kCostRecheck
            // ticks, or at the kill for a murder), so this writes rarely.
            mem.cost = [info.cost, info.expire]
        }
        if (mem.sk === undefined && mem.cost === undefined) delete this.memory().rooms[name]
    }

    // What is known of a keeper room's keepers without vision: the copy
    // gatherIntel kept. A room never seen yields all zeros.
    blindSKInfo(roomName: string): SKInfo {
        return new SKInfo(this.roomMemory(roomName)?.sk || [])
    }

    // The route cost of a room out of sight, from what gatherIntel kept of
    // it while it was visible, or null (nothing kept, or expired) to fall
    // back on guessRoomCost. Vision-derived costs live on the heap, so
    // without this every push would send creeps through a tower room at
    // the plain-room price until something saw it again.
    blindRoomCost(roomName: string): number | null {
        const mem = this.roomMemory(roomName)
        if (!mem || !mem.cost) return null
        if (mem.cost[1] < Game.time) {
            // The room's price just changed back to its guess, so the routes
            // found at the old price are stale, as RoomInfo.update purges
            // them for a room in sight. Until 7 Nov 2026 only sight purged:
            // a murder mark lapsing out of sight left the W6N2 swipers on
            // the detour it had caused, through psy372's towers in W6N3.
            const before = mem.cost[0]
            delete mem.cost
            const after = this.guessRoomCost(roomName)
            if (before !== after) this.purgeRoutes(roomName, before, after)
            return null
        }
        return mem.cost[0]
    }

    // The route cost table, for callers comparing _getRoomCost results.
    static readonly routeCost = {
        myClaimed: ROUTE_MY_CLAIMED, myReserved: ROUTE_MY_RESERVED, highway: ROUTE_HIGHWAY,
        allyReserved: ROUTE_ALLY_RESERVED, normal: ROUTE_NORMAL, allyClaimed: ROUTE_ALLY_CLAIMED,
        sk: ROUTE_SK, hostileReserved: ROUTE_HOSTILE_RESERVED, hostileClaimed: ROUTE_HOSTILE_CLAIMED,
        invaderCore: ROUTE_INVADER_CORE,
    }

    // The keepers of a room as Rewalker knows them: recalculated from
    // vision while any is unknown, the blind callback asked for the gaps
    // that remain. A room never seen is the callback's answer alone.
    skInfo(roomName: string): SKInfo {
        const info = this._getRoomInfo(roomName)
        if (!info) return this.blindSKInfo(roomName)
        if (!Game.rooms[roomName] && !info.sk.complete) info.sk.update(this.blindSKInfo(roomName))
        return info.sk
    }

    // The keeper layer of a keeper room's matrix: range 3 around each known
    // keeper tile, or, with vision, range 4 around a resource whose keeper
    // has not been seen yet (`resources` in SKInfo memory order). A keeper
    // does 100 a tick at range 3 (10 RANGED_ATTACK), so the outer ring
    // costs kSKRing per tile and each ring in adds another: at the default
    // 10 the ring cost 12 and a 15-tile detour lost to two tiles through it
    // (200 hits off every chaos walking W25S7 to W25S6, Sept 2026).
    //
    // applyKeepers is the whole keeper layer in one place: with vision the
    // lairs' rings too (range 3 at 50 plus 5 per ring in, and a 5 ring at
    // range 4), so a snapshot (RoomInfo.mat) carries none of it and a walk
    // with ignoreSK (getMatrix) skips all of it.
    applyKeepers(mat: CostMatrix, roomName: string, sk: SKInfo, room: Room | null = null) {
        if (room) {
            for (const lair of room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR })) {
                matrixAvoid(mat, lair.pos, 3, 50, 5)
                matrixAvoid(mat, lair.pos, 4, 0, 5)
            }
        }
        const resources = room ? SKInfo.resources(room) : []
        for (let i = 0; i < 4; i++) {
            const xy = sk.memory[i]
            if (xy !== 0) {
                matrixAvoid(mat, fromXY(xy, roomName), 3, kSKRing, kSKRing)
            } else if (resources[i]) {
                matrixAvoid(mat, resources[i].pos, 4, kSKBlindRing, kSKBlindRing)
            }
        }
    }

    // Return index of plan destination or ERR_* constant.
    // `opts` (planWalk and walkTo): how the walk is planned and followed
    // (WalkOptions); null is all defaults.
    // An averse walk (WalkOptions.averse) searches only the goals it can
    // stand at (averseViable) and answers ERR_NO_PATH when there are none;
    // the index returned is still into `goals`.
    planWalk(c: Creep | PowerCreep, goals: Goal[], opts: WalkOptions | null = null): number {
        const o = walkOptions(opts)
        const step = new Step(c, c.pos, 1, this, o)
        let index: number[] | null = null
        if (o.averse) {
            const averse = o.averse
            index = _.range(goals.length).filter(i => this.averseViable(goals[i], averse))
            if (!index.length) return ERR_NO_PATH
            goals = index.map(i => goals[i])
        }
        const clean = goals.map(cleanGoal)
        const [i, path] = step.planSteps(c.pos, clean, CREEP_LIFE_TIME)
        step.path = path
        if (i < OK) return i
        step.goal = goals[i]
        step.store()
        return index ? index[i] : i
    }

    // Walk creep to destination at range.
    // Return:
    // * Direction [1,8] of creep's move
    // * OK (0) when already in range of destination
    // * error code (,0) when move fails
    walkTo(c: Creep | PowerCreep, dest: RoomPosition, range = 1, opts: WalkOptions | null = null): WalkReturnCode {
        //console.log(Game.time, "Rewalker.walkTo", c.pos, range);
        if (c.pos.inRangeTo(dest, range)) {
            delete c.memory._walk
            return OK
        }
        if (c instanceof Creep && c.fatigue > 0) return ERR_TIRED

        const step = new Step(c, dest, range, this, walkOptions(opts))
        return step.walkTo()
    }

    // The walk stored for `c` (walkTo and planWalk keep it in memory._walk),
    // for a job that decides by what is already planned: where it is headed
    // (the destination as of the last store, whatever range it was planned
    // or is being walked at) and how many steps of the path are left. null
    // with no walk stored: none planned yet, or the last walkTo arrived.
    walkDest(c: Creep | PowerCreep): RoomPosition | null {
        const walk = c.memory._walk as MemState | undefined
        return walk ? fromXY(walk[0], walk[1]) : null
    }

    walkSteps(c: Creep | PowerCreep): number {
        const walk = c.memory._walk as MemState | undefined
        return walk ? walk[2][2].length : 0
    }

    // A walk to `dest` is stored for `c`. walkTo follows a stored walk to
    // the same destination as it is, at whatever range it is asked for: only
    // a new destination replans. So a walk planned to range 1 and then
    // walked at a wider range stops early on the very path that leads all
    // the way in (Corecleaner.approach).
    walkingTo(c: Creep | PowerCreep, dest: RoomPosition): boolean {
        const walk = c.memory._walk as MemState | undefined
        return !!walk && walk[0] === toXY(dest) && walk[1] === dest.roomName
    }

    getStuckTicks(creep: Creep | PowerCreep): number {
        const info = this._getRoomInfo(creep.pos.roomName)
        if (!info) return 0
        const cinfo = info.creeps.get(creep.id)
        if (!cinfo) return 0
        return cinfo.ticks
    }

    _matCache = {
        time: Game.time,
        matrixes: new Map<string, CostMatrix>(),
    }
    get _cache() {
        if (this._matCache.time !== Game.time) {
            this._matCache.time = Game.time
            this._matCache.matrixes = new Map()
        }
        return this._matCache.matrixes
    }

    // The room's matrix for this tick. `spec` is a MatSpec, or a boolean
    // for ignoreSK alone. With ignoreSK a keeper room's matrix is built
    // without its keeper layer (applyKeepers) and cached apart; any other
    // room answers its one ordinary matrix either way. With an averse mode
    // and threats of that spec in the room (threats), a copy of that matrix
    // gets the averse layer (applyAverse); a room without one answers the
    // plain matrix. Every variant is cached for the tick under matrixKey.
    getMatrix(roomName: string, spec: boolean | MatSpec = false): CostMatrix {
        const ms = toMatSpec(spec)
        const ignoreSK = ms.ignoreSK && this.isKeeperRoom(roomName)
        if (ms.averse) {
            const threats = this.threats(roomName, ms.keepers)
            if (threats.length) {
                const key = matrixKey(roomName, ignoreSK, ms.averse, ms.keepers)
                let mat = this._cache.get(key)
                if (!mat) {
                    mat = this.getMatrix(roomName, ignoreSK).clone()
                    this.applyAverse(mat, roomName, threats, ms.averse)
                    this._cache.set(key, mat)
                }
                return mat
            }
        }
        const cache = this._cache
        const key = matrixKey(roomName, ignoreSK, null, false)
        let mat = cache.get(key)
        if (!mat) {
            const info = this._getRoomInfo(roomName)
            if (!info) {
                // Never seen: only what intel knows of its keepers.
                const sk = this.blindSKInfo(roomName)
                if (sk.xys.length > 0 && !ignoreSK) {
                    mat = new PathFinder.CostMatrix()
                    this.applyKeepers(mat, roomName, sk)
                } else {
                    mat = RoomInfo._null
                }
            } else {
                mat = info.newMatrix(roomName, this, ignoreSK)
            }
            cache.set(key, mat)
        }
        return mat
    }

    // Whether the Rewalker takes `roomName` for a keeper room: lairs seen,
    // keepers known, or the blind intel naming keeper tiles.
    isKeeperRoom(roomName: string): boolean {
        const info = this._getRoomInfo(roomName)
        if (info && (info.lairs || info.sk.xys.length > 0)) return true
        return this.blindSKInfo(roomName).xys.length > 0
    }

    // The matrix key getMatrix(roomName, spec) uses this tick (matrixKey),
    // for the console: whether a walk shares the plain matrix or gets an
    // averse one.
    matrixKeyFor(roomName: string, spec: boolean | MatSpec = false): string {
        const ms = toMatSpec(spec)
        const ignoreSK = ms.ignoreSK && this.isKeeperRoom(roomName)
        const averse = ms.averse && this.threats(roomName, ms.keepers).length ? ms.averse : null
        return matrixKey(roomName, ignoreSK, averse, averse ? ms.keepers : false)
    }

    _threatCache = {
        time: -1,
        threats: new Map<string, Threat[]>(),
    }

    // The threats (see AverseSpec) in sight in a room this tick: armed
    // hostile creeps, Source Keepers only with `keepers`. [] without vision.
    threats(roomName: string, keepers: boolean): Threat[] {
        if (this._threatCache.time !== Game.time) {
            this._threatCache.time = Game.time
            this._threatCache.threats = new Map()
        }
        const key = keepers ? roomName + 'K' : roomName
        let ret = this._threatCache.threats.get(key)
        if (ret) return ret
        ret = []
        const room = Game.rooms[roomName]
        if (room) {
            for (const h of room.find(FIND_HOSTILE_CREEPS)) {
                if (this.isAllied(h)) continue
                if (!keepers && h.owner.username === kKeeperUser) continue
                const ranged = h.getActiveBodyparts(RANGED_ATTACK) > 0
                if (ranged || h.getActiveBodyparts(ATTACK) > 0) ret.push({ creep: h, ranged })
            }
        }
        this._threatCache.threats.set(key, ret)
        return ret
    }

    // Is `pos` within band `band` (ThreatRanges) of a threat in its room?
    inThreatBand(pos: RoomPosition, keepers: boolean, band: keyof ThreatRanges): boolean {
        return _.any(this.threats(pos.roomName, keepers), t => pos.getRangeTo(t.creep) <= threatRanges(t)[band])
    }

    // The averse layer (see AverseSpec) over `mat`: per tile the highest
    // weight any threat puts there, so overlapping rings do not stack.
    // Terrain walls and 0xff tiles stay as they are; an empty tile is
    // priced as matrixAvoid prices it (2 plain, 10 swamp) before the add.
    applyAverse(mat: CostMatrix, roomName: string, threats: Threat[], mode: AverseMode) {
        const layer = new Uint8Array(2500)
        for (const t of threats) {
            const r = threatRanges(t)
            const { x: tx, y: ty } = t.creep.pos
            for (let dx = -r.soft; dx <= r.soft; dx++) {
                const x = tx + dx
                if (x < 0 || x > 49) continue
                for (let dy = -r.soft; dy <= r.soft; dy++) {
                    const y = ty + dy
                    if (y < 0 || y > 49) continue
                    const d = Math.max(Math.abs(dx), Math.abs(dy))
                    let v: number
                    if (d <= r.block) {
                        v = mode === "avert" ? 0xff : Math.min(254, kAverseStiff + (r.block - d) * kAverseStiffStep)
                    } else if (d <= r.flee) {
                        v = kAverseNear
                    } else {
                        v = kAverseSoft
                    }
                    const i = x * 50 + y
                    if (v > layer[i]) layer[i] = v
                }
            }
        }
        const terrain = Game.map.getRoomTerrain(roomName)
        for (let i = 0; i < 2500; i++) {
            const v = layer[i]
            if (!v) continue
            const x = Math.floor(i / 50)
            const y = i % 50
            const tile = terrain.get(x, y)
            if (tile & TERRAIN_MASK_WALL) continue
            let w = mat.get(x, y)
            if (w === 0xff) continue
            if (v === 0xff) {
                mat.set(x, y, 0xff)
                continue
            }
            if (w === 0) w = (tile & TERRAIN_MASK_SWAMP ? 10 : 2)
            mat.set(x, y, Math.min(254, w + v))
        }
    }

    // Can an averse walk end at `goal` now? Only when some tile it may end
    // on (a terrain floor tile within the goal's range) lies beyond every
    // threat's flee band: the block rings are closed to the search, and a
    // creep that stands in the flee band flees at once (averseStep), so a
    // goal reachable only from there would have it come and go. A goal in
    // a room out of sight or without threats is viable; one wider than
    // kAverseGoalCheck is left to the search.
    averseViable(goal: Goal, spec: AverseSpec): boolean {
        const threats = this.threats(goal.pos.roomName, spec.keepers)
        if (!threats.length || goal.range > kAverseGoalCheck) return true
        const terrain = Game.map.getRoomTerrain(goal.pos.roomName)
        const { x: gx, y: gy } = goal.pos
        for (let x = Math.max(0, gx - goal.range); x <= Math.min(49, gx + goal.range); x++) {
            for (let y = Math.max(0, gy - goal.range); y <= Math.min(49, gy + goal.range); y++) {
                if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue
                const clear = _.all(threats, t =>
                    Math.max(Math.abs(t.creep.pos.x - x), Math.abs(t.creep.pos.y - y)) > threatRanges(t).flee)
                if (clear) return true
            }
        }
        return false
    }

    // Flee the threats in the creep's room (AverseSpec): a PathFinder flee
    // search on the stiff (flee) matrices to `fleeTo` of each threat, or
    // with `out` to one past `soft` (out of every ring, for a creep that
    // waits for a target to clear), and one step of it. In the creep's room
    // alone unless that finds no complete flight; then two rooms at most,
    // never into an unsafe one (unsafeRoom). Nothing is stored: the caller
    // drops the stored walk. A direction when it stepped, ERR_NOT_FOUND
    // with no threat in the room, ERR_NO_PATH when the search found no
    // step (cornered, or already out), else the move's error.
    fleeWalk(c: Creep | PowerCreep, spec: AverseSpec, ignoreSK = false, out = false): WalkReturnCode {
        const threats = this.threats(c.pos.roomName, spec.keepers)
        if (!threats.length) return ERR_NOT_FOUND
        const goals = threats.map(t => {
            const r = threatRanges(t)
            return { pos: t.creep.pos, range: out ? r.soft + 1 : r.fleeTo }
        })
        const [plainCost, swampCost] = kTerrainCosts[moveTerrain(c)]
        const ms: MatSpec = { ignoreSK, averse: "flee", keepers: spec.keepers }
        // The creep's own room first: a flight over the exit has the job
        // walk straight back in past the same threat. The next room only
        // when the room itself has no way out.
        const search = (maxRooms: number) => PathFinder.search(c.pos, goals, {
            flee: true,
            plainCost,
            swampCost,
            maxRooms,
            maxOps: 2000,
            roomCallback: roomName => roomName === c.pos.roomName ? this.getMatrix(roomName, ms)
                : maxRooms > 1 && !this.unsafeRoom(roomName) ? this.getMatrix(roomName, ms) : false,
        })
        let ret = search(1)
        if (!ret.path.length || ret.incomplete) {
            const wide = search(2)
            if (wide.path.length && (!wide.incomplete || !ret.path.length)) ret = wide
        }
        const next = ret.path[0]
        if (!next) return ERR_NO_PATH
        Path.draw([c.pos, ...ret.path], { stroke: 'yellow', lineStyle: 'dashed' })
        const dir = getDirectionTo(c.pos, next)
        if (!dir) return ERR_NO_PATH
        const err = c.move(dir)
        return err === OK ? dir : err
    }

    calcMatrix(room: Room, mat: CostMatrix) {
        const structs = room.find(FIND_STRUCTURES)
        // Packed xys of the ramparts we cannot walk through, and whether an
        // invader core stands (applyRampartReach).
        const shut = new Set<number>()
        let core = false
        for (const struct of structs) {
            const [x, y] = [struct.pos.x, struct.pos.y]
            switch (struct.structureType) {
                case STRUCTURE_RAMPART:
                    if (!struct.my && !struct.isPublic && !this.isAllied(struct)) {
                        mat.set(x, y, 0xff)
                        shut.add(coordsToXY(x, y))
                    }
                    break
                case STRUCTURE_ROAD:
                    if (mat.get(x, y) !== 0xff) {
                        // Don't try to walk on roads under structures.
                        mat.set(x, y, 1)
                    }
                    break;
                case STRUCTURE_CONTROLLER:
                case STRUCTURE_EXTRACTOR:
                case STRUCTURE_CONTAINER:
                    // Weight is determined by what's underneath
                    break
                case STRUCTURE_KEEPER_LAIR:
                    // The keeper layer (applyKeepers) rings it; the tile
                    // itself is a wall.
                    break
                case STRUCTURE_INVADER_CORE:
                    core = true
                    mat.set(x, y, 0xff)
                    break
                default:
                    mat.set(x, y, 0xff)
                    break
            }
        }

        for (const site of room.find(FIND_CONSTRUCTION_SITES)) {
            const [x, y] = [site.pos.x, site.pos.y]
            switch (site.structureType) {
                case STRUCTURE_RAMPART:
                case STRUCTURE_ROAD:
                case STRUCTURE_CONTAINER:
                    break
                default:
                    if (site.my || this.isAllied(site))
                        mat.set(x, y, 0xff)
                    break
            }
        }

        // The pockets the metas name (setWalkAvoid), over whatever road or
        // terrain is there.
        const avoid = walkAvoid.get(room.name)
        if (avoid) {
            for (const [xy, cost] of avoid) {
                const [x, y] = coordsFromXY(xy)
                if (mat.get(x, y) < cost) mat.set(x, y, cost)
            }
        }

        let rampartGuard = false
        for (const creep of room.find(FIND_CREEPS)) {
            const stuck = this.getStuckTicks(creep)
            // An impassable tile stays impassable: until 5 Nov 2026 a
            // defender parked on its rampart made that tile walkable for its
            // first 155 ticks there. (CostMatrix.set clamps at 255, so a
            // creep of somebody else's parked longer than that is a wall.)
            if (stuck > 3 && mat.get(creep.pos.x, creep.pos.y) !== 0xff) {
                if (creep.my) {
                    mat.set(creep.pos.x, creep.pos.y, Math.min(kMyStuckCap, 10 + stuck))
                } else {
                    mat.set(creep.pos.x, creep.pos.y, 100 + stuck)
                }
            }
            // Danger zones are for creeps that can hurt us; our own guards
            // and minis must not repel our paths (FIND_CREEPS includes them).
            // Source Keepers are covered by the room's SKInfo (applyKeepers).
            if (creep.my || this.isAllied(creep)) continue
            if (creep.owner.username === kKeeperUser) continue
            if (creep.getActiveBodyparts(RANGED_ATTACK)) {
                matrixAvoid(mat, creep.pos, 4)
            } else if (creep.getActiveBodyparts(ATTACK)) {
                matrixAvoid(mat, creep.pos, 2)
            }
            if (core && creep.owner.username === kInvaderUser && creep.getActiveBodyparts(ATTACK)
                && shut.has(toXY(creep.pos))) rampartGuard = true
        }
        // A parked power creep is charged like a parked creep (18 Nov 2026:
        // nothing was, and Furiosa stood 900 ticks behind Magellan, released
        // on the one tile out of W3N4's west pocket, replanning the same
        // walk through it).
        for (const pc of room.find(FIND_POWER_CREEPS as FindConstant) as unknown as PowerCreep[]) {
            const stuck = this.getStuckTicks(pc)
            if (stuck <= 3 || mat.get(pc.pos.x, pc.pos.y) === 0xff) continue
            mat.set(pc.pos.x, pc.pos.y, pc.my ? Math.min(kMyStuckCap, 10 + stuck) : 100 + stuck)
        }
        if (rampartGuard) this.applyRampartReach(mat, room.name, shut)

        // Use recent tombstones to identify hostile rooms and increase the travel cost accordingly.
        for (const tomb of room.find(FIND_TOMBSTONES)) {
            if (tomb.creep.owner.username === whoami() && (tomb.creep.ticksToLive || 0) > 50 &&
                !isRecycled(tomb)) {
                matrixAvoid(mat, tomb.pos, 50, 3, 0);
                // Just one avoid for the whole room is enough.
                break;
            }
        }

        return mat
    }

    // A stronghold's melee defender walks its ramparts out of harm's way
    // and hits whatever stands beside any of them: while the invader core
    // stands and one of the Invader's creeps with a working ATTACK part is
    // on a rampart, every walkable tile beside a rampart we cannot enter
    // costs kRampartReach more, so a walk passes two tiles out. The avoid
    // around the creep itself only covers where it stands now: a defender
    // crossed its bunker and hit a drill walking round the far corner,
    // which cost the drill its TOUGH parts and its life (W4N6, 5 Nov 2026).
    // Only while the core stands: without it the defenders are dead weight,
    // and a walk that ends beside a rampart (every dismantler's does) pays
    // the cost on its last tile, which sends the search over the whole room
    // first and leaves it incomplete. A player's rampart defenders are left
    // to the jobs that fight them.
    applyRampartReach(mat: CostMatrix, roomName: string, shut: Set<number>) {
        const terrain = Game.map.getRoomTerrain(roomName)
        const done = new Set<number>()
        for (const xy of shut) {
            const [rx, ry] = coordsFromXY(xy)
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    const [x, y] = [rx + dx, ry + dy]
                    if (x < 0 || y < 0 || x > 49 || y > 49) continue
                    const key = coordsToXY(x, y)
                    if (shut.has(key) || done.has(key)) continue
                    done.add(key)
                    const tile = terrain.get(x, y)
                    if (tile & TERRAIN_MASK_WALL) continue
                    let w = mat.get(x, y)
                    if (w === 0xff) continue
                    if (w === 0) w = (tile & TERRAIN_MASK_SWAMP ? 10 : 2)
                    mat.set(x, y, Math.min(254, w + kRampartReach))
                }
            }
        }
    }

    guessRoomCost(roomName: string): number {
        if (roomName.includes('0')) return ROUTE_HIGHWAY
        const parsed = /^[WE]\d?(\d)[NS]\d?(\d)$/.exec(roomName)
        if (parsed) {
            // Group 1 is the last x digit, group 2 the last y digit. (This
            // read parsed[0], the whole name, until Sept 2026, so unseen SK
            // rooms were guessed at ROUTE_NORMAL and routed through.)
            const col = parsed[1]
            const row = parsed[2]
            if (col === '5' && row === '5') return ROUTE_HIGHWAY

            if ('456'.includes(row) && '456'.includes(col)) return ROUTE_SK
        }
        return ROUTE_NORMAL
    }

    calcRoomCost(room: Room): RoomCost {
        const base = this._calcRoomCost(room)
        if (this._checkMurder(room)) {
            return { cost: base.cost + 20, ttl: kMurderTTL, murder: true }
        }
        return base
    }

    _calcRoomCost(room: Room): RoomCost {
        const rc = (cost: number, ttl = kClaimedTTL): RoomCost => ({ cost, ttl: Math.max(1, ttl), murder: false })
        // A deployed invader core (level 1 and up: a stronghold with its
        // towers and ramparts; a level 0 core in a reserved room only
        // fights back when attacked) costs as much as a hostile base, until
        // it collapses.
        const core = _.find(room.find(FIND_HOSTILE_STRUCTURES),
            s => s.structureType === STRUCTURE_INVADER_CORE && (s as StructureInvaderCore).level > 0) as StructureInvaderCore | undefined
        if (core) return rc(ROUTE_INVADER_CORE, core.effectTTL(EFFECT_COLLAPSE_TIMER) || kClaimedTTL)
        if (room.controller) {
            const ctrl = room.controller
            if (ctrl.my) return rc(ctrl.level >= 3 ? ROUTE_MY_CLAIMED : ROUTE_MY_RESERVED)
            if (ctrl.owner) {
                if (this.isAllied(ctrl as IsOwned)) return rc(ROUTE_ALLY_CLAIMED)
                // Another player's base: with towers a two-room detour is
                // always worth it; a towerless claim only costs as a
                // foreign reservation does.
                const towers = _.any(room.find(FIND_HOSTILE_STRUCTURES), s => s.structureType === STRUCTURE_TOWER)
                return rc(towers ? ROUTE_HOSTILE_CLAIMED : ROUTE_HOSTILE_RESERVED)
            }
            if (ctrl.reservation) {
                if (ctrl.reservation.username == whoami()) return rc(ROUTE_MY_RESERVED, ctrl.reservation.ticksToEnd)
                if (this.isAllied({ owner: ctrl.reservation })) return rc(ROUTE_ALLY_RESERVED, ctrl.reservation.ticksToEnd)
                return rc(ROUTE_HOSTILE_RESERVED, ctrl.reservation.ticksToEnd)
            }
            return rc(ROUTE_NORMAL)
        }
        const sk = _.any(room.find(FIND_STRUCTURES), s => s.structureType === STRUCTURE_KEEPER_LAIR)
        return rc(sk ? ROUTE_SK : ROUTE_HIGHWAY)
    }

    _checkMurder(room: Room): boolean {
        let murdered = _.find(room.find(FIND_TOMBSTONES),
            t => t.creep.my && t.creep.ticksToLive! > 100 && !isRecycled(t))
        if (!murdered) return false
        const tower = _.any(room.find(FIND_HOSTILE_STRUCTURES), s => s.structureType === STRUCTURE_TOWER)
        if (tower) return true
        // The keepers' name has a space in it: until 18 Nov 2026 this list
        // read 'SourceKeeper', so every death of ours in a keeper room (to
        // the keepers or to Invaders) marked it, and W4N4 at 28 sent the
        // W4N2 swipers round by two rooms with player guards in them.
        // Season 12's raiders are the game's creeps too (isNpcUser).
        return _.any(room.find(FIND_HOSTILE_CREEPS), c => !this.isAllied(c) &&
            !isNpcUser(c.owner.username) &&
            hasActivePart(c, ATTACK, RANGED_ATTACK))
    }

    _infos = new Map<string, RoomInfo>()
    _getRoomInfo(roomName: string): RoomInfo | null {
        let info = this._infos.get(roomName)
        const room = Game.rooms[roomName]
        if (!info) {
            if (!room) return null

            info = new RoomInfo()
            info.update(room, this)
            this._infos.set(roomName, info)
            return info
        }
        if (room) {
            info.update(room, this)
        }
        return info
    }

    getRoute(fromRoom: string, destRoom: string): Array<string> {
        if (fromRoom === destRoom) return [fromRoom]
        const [route, flip] = this._rawRoute(fromRoom, destRoom)
        // _rawRoute searches from the lower-sorting name, so a flipped route
        // lists the rooms dest-side first. Copy before reversing: the cache
        // holds that array.
        const inner = flip ? route.slice().reverse() : route
        return [fromRoom].concat(inner, [destRoom])
    }

    getRouteSet(fromRoom: string, destRoom: string): Set<string> {
        const set = new Set<string>();
        set.add(fromRoom);
        if (fromRoom === destRoom) return set;
        set.add(destRoom);
        const [route, flip] = this._rawRoute(fromRoom, destRoom);
        route.forEach(r => set.add(r));
        return set;
    }

    getRouteDist(fromRoom: string, destRoom: string): number {
        const dist = Game.map.getRoomLinearDistance(fromRoom, destRoom, false)
        if (dist === 0) return 1
        if (dist >= 23) return dist

        const [route, flip, noPath] = this._rawRoute(fromRoom, destRoom)
        if (noPath) return kNoRouteDist
        return route.length + 2
    }

    _routesUpdated = 0
    _routes = new Map<string, { when: number, route: Array<string>, noPath?: boolean, start: string, end: string }>()

    // Drop every cached route that runs through, starts or ends in
    // `roomName`: its route cost just changed (RoomInfo.update), so those
    // routes were found on a stale price. Until Oct 2026 a route stood for
    // 500 ticks whatever a room turned out to be, so a walk planned before
    // a base's towers were seen kept sending creeps through it.
    //
    // A room that got cheaper makes the other routes stale too, the ones
    // that go round it: those within reach of it are dropped as well (the
    // room no further off the route's ends, in rooms, than the route is
    // long plus kDetourSlack). Until 13 Nov 2026 they stood out their 500
    // ticks: W4N4's murder mark (28) sent the W3N4 > W5N1 walk round by
    // W2N3, a room with a 10 RANGED_ATTACK guard, and the walk stayed
    // there after W4N4 was back at 8.
    purgeRoutes(roomName: string, before: number, after: number) {
        const kDetourSlack = 2
        const near = (entry: { route: string[], start: string, end: string }) =>
            Game.map.getRoomLinearDistance(entry.start, roomName) + Game.map.getRoomLinearDistance(roomName, entry.end)
                <= entry.route.length + 1 + kDetourSlack
        let dropped = 0
        for (const [key, entry] of this._routes) {
            const through = entry.start === roomName || entry.end === roomName || _.includes(entry.route, roomName)
            if (!through && !(after < before && near(entry))) continue
            this._routes.delete(key)
            dropped++
        }
        if (dropped) console.log(`Rewalker ${roomName} route cost ${before} -> ${after}: dropped ${dropped} cached routes`)
    }
    // [inner rooms from the lower-sorting name, flipped?, unreachable?]. An
    // adjacent pair and an unreachable one both have no inner rooms; the
    // third element tells them apart.
    _rawRoute(fromRoom: string, destRoom: string): [Array<string>, boolean, boolean] {
        if (fromRoom === destRoom) return [[fromRoom], false, false]
        let start = fromRoom
        let end = destRoom
        let flip = false
        if (fromRoom > destRoom) {
            start = destRoom
            end = fromRoom
            flip = true
        }
        const key = start + end
        const entry = this._routes.get(key)
        if (!entry || (this._routesUpdated < Game.time && Game.time - entry.when > 500)) {
            this._routesUpdated = Game.time
            const ret = Game.map.findRoute(start, end, { routeCallback: this.routeCallback })
            if (ret === ERR_NO_PATH) {
                this._routes.set(key, { when: Game.time, route: [], noPath: true, start, end })
                return [[], false, true]
            }
            let route = _.map(ret, e => e.room)
            route.pop()
            const newEntry = {
                when: Game.time,
                route,
                start,
                end,
            }
            this._routes.set(key, newEntry)
            return [route, flip, false]
        }
        return [entry.route, flip, !!entry.noPath]
    }

    _getRoomCost(roomName: string): number {
        const info = this._getRoomInfo(roomName)
        if (info) return info.cost
        const blind = this.blindRoomCost(roomName)
        if (blind !== null) return blind
        return this.guessRoomCost(roomName)
    }

    get routeCallback(): (roomName: string, from: string) => number {
        return (roomName: string, from: string) => this._getRoomCost(roomName)
    }

    get roomCallback(): (roomName: string) => boolean | CostMatrix {
        return this.roomCallbackFor(false)
    }

    roomCallbackFor(spec: boolean | MatSpec): (roomName: string) => boolean | CostMatrix {
        return roomName => this.getMatrix(roomName, spec)
    }

    // Creep-free path plans through the same route and cost matrices a
    // walking creep uses, for a body that keeps full speed on roads only,
    // on plains, or everywhere. Nothing is stored and nothing moves; the
    // goals are copied before cleanGoal adjusts them.
    planRoad(from: RoomPosition, goals: Goal[], opts?: PlanOpts): PlanResult {
        return this.plan(from, goals, "road", opts)
    }

    planOffRoad(from: RoomPosition, goals: Goal[], opts?: PlanOpts): PlanResult {
        return this.plan(from, goals, "offroad", opts)
    }

    planSwamp(from: RoomPosition, goals: Goal[], opts?: PlanOpts): PlanResult {
        return this.plan(from, goals, "swamp", opts)
    }

    // The walk between two points, no creep involved: plan() with the one
    // goal. `cost` is what the walk costs on the walking matrices (a tick a
    // step for a body of that terrain class, plus whatever the matrices add
    // around keepers and the like), `path.length` its steps; `goal` is
    // ERR_NO_PATH when the search did not get there.
    planBetween(from: RoomPosition, to: RoomPosition, range = 1, terrain: MoveTerrain = "offroad", opts?: PlanOpts): PlanResult {
        return this.plan(from, [{ pos: to, range }], terrain, opts)
    }

    plan(from: RoomPosition, goals: Goal[], terrain: MoveTerrain, opts: PlanOpts = {}): PlanResult {
        const clean = goals.map(g => cleanGoal({ pos: new RoomPosition(g.pos.x, g.pos.y, g.pos.roomName), range: g.range }))
        return this._search(from, clean, terrain, opts.maxCost)
    }

    // The one PathFinder.search behind Step.planSteps and plan*: the terrain's
    // costs, an ops budget scaled by the route to goals[0] (the true
    // destination; any others lie nearer), and the route-restricted rooms.
    // `goals` must already be clean.
    // With `stayInRoom` (WalkOptions) and every goal in the start room, that
    // room is the only one searched.
    // With `averse` (WalkOptions) every room is searched on its averse
    // matrix (getMatrix's MatSpec): the avert one, or the stiff flee one
    // when `from` lies inside a block ring, where every neighbour would be
    // closed and the search could not leave the start tile.
    _search(from: RoomPosition, goals: Goal[], terrain: MoveTerrain, maxCost?: number, ignoreSK = false, stayInRoom = false,
        averse: AverseSpec | null = null): PlanResult {
        const [plainCost, swampCost] = kTerrainCosts[terrain]
        const rooms = this.getRouteDist(from.roomName, goals[0].pos.roomName)
        const maxOps = Math.min(kMaxOps, kOpsPerRoom * rooms)
        const oneRoom = stayInRoom && _.all(goals, g => g.pos.roomName === from.roomName)
        const spec: boolean | MatSpec = averse
            ? { ignoreSK, averse: this.inThreatBand(from, averse.keepers, "block") ? "flee" : "avert", keepers: averse.keepers }
            : ignoreSK
        let ret = PathFinder.search(from, goals, {
            roomCallback: oneRoom
                ? roomName => roomName === from.roomName ? this.getMatrix(roomName, spec) : false
                : this.restrictedRoomCallback(from, goals, spec),
            plainCost,
            swampCost,
            maxCost,
            maxOps,
        })
        // The route is findRoute's, by exits alone; an exit walled off from
        // inside its room (W24S7's north exit sits behind two of its own
        // extensions, Oct 2026) leaves the restricted search exhausted well
        // under its budget with nowhere to go. Search every room then (the
        // route's cost penalties, keeper rooms, are the lesser evil), except
        // the ones known to be deadly (unsafeRoomCallback): without that an
        // usurper's fallback walked straight through Kalgen's towers in
        // W18S6 (Oct 2026).
        if (ret.incomplete && rooms > 4 && ret.ops < maxOps) {
            const open = PathFinder.search(from, goals, {
                roomCallback: this.unsafeRoomCallback(spec),
                plainCost,
                swampCost,
                maxCost,
                maxOps,
            })
            console.log(`Rewalker route ${from.roomName} -> ${goals[0].pos.roomName} dead ends after ${ret.ops} ops;`,
                `unrestricted search ${open.incomplete ? 'incomplete' : 'complete'} in ${open.ops} ops, ${open.path.length} steps`)
            if (!open.incomplete || open.path.length > ret.path.length) ret = open
        }
        const final = _.last(ret.path) || from
        const i = _.findIndex(goals, g => final.inRangeTo(g.pos, g.range))
        return {
            path: ret.path,
            goal: ret.incomplete || i < 0 ? ERR_NO_PATH : i,
            incomplete: ret.incomplete,
            cost: ret.cost,
            ops: ret.ops,
        }
    }

    // A room the route costs call deadly: a hostile base with towers or a
    // deployed invader core (ROUTE_HOSTILE_CLAIMED and up), by sight, by
    // what gatherIntel kept of it (Memory.Rewalker.rooms[x].cost, so an
    // observed room counts while out of sight) or by its name.
    unsafeRoom(roomName: string): boolean {
        return this._getRoomCost(roomName) >= ROUTE_HOSTILE_CLAIMED
    }

    // Every room but the unsafe ones (unsafeRoom): the fallback of _search.
    unsafeRoomCallback(spec: boolean | MatSpec): (roomName: string) => boolean | CostMatrix {
        return roomName => this.unsafeRoom(roomName) ? false : this.getMatrix(roomName, spec)
    }

    // The matrix of an unsafe room for a walk passing through it: the
    // room's own matrix (for `spec`, averse layer included) with every tile
    // that is not a wall or an obstacle raised to kDangerTile. Cached beside
    // the one it is built from, under its key plus kDangerSuffix
    // (matrixKey).
    dangerMatrix(roomName: string, spec: boolean | MatSpec = false): CostMatrix {
        const key = this.matrixKeyFor(roomName, spec) + kDangerSuffix
        let mat = this._cache.get(key)
        if (mat) return mat
        const base = this.getMatrix(roomName, spec)
        const terrain = Game.map.getRoomTerrain(roomName)
        mat = new PathFinder.CostMatrix()
        for (let x = 0; x < 50; x++) {
            for (let y = 0; y < 50; y++) {
                const have = base.get(x, y)
                if (have === 0xff || terrain.get(x, y) === TERRAIN_MASK_WALL) {
                    mat.set(x, y, 0xff)
                } else {
                    mat.set(x, y, Math.max(have, kDangerTile))
                }
            }
        }
        this._cache.set(key, mat)
        return mat
    }

    // The matrix for `roomName` in a walk from `pos` to `goals`: the plain
    // one for the start room, a goal room or any safe room; the danger one
    // (dangerMatrix) for an unsafe room the walk would only cross.
    walkMatrix(roomName: string, pos: RoomPosition, goals: Goal[], spec: boolean | MatSpec): CostMatrix {
        if (roomName !== pos.roomName && !_.any(goals, g => g.pos.roomName === roomName) && this.unsafeRoom(roomName)) {
            return this.dangerMatrix(roomName, spec)
        }
        return this.getMatrix(roomName, spec)
    }

    restrictedRoomCallback(pos: RoomPosition, goals: Goal[], spec: boolean | MatSpec = false): (roomName: string) => boolean | CostMatrix {
        // Short distance walks don't usually exceed the 16 room limit: any
        // room may be searched, unsafe ones at danger weight (walkMatrix).
        if (this.getRouteDist(pos.roomName, goals[0].pos.roomName) <= 4) {
            return roomName => this.walkMatrix(roomName, pos, goals, spec)
        }

        const set = new Set<string>()
        for (const goal of goals) {
            if (set.has(goal.pos.roomName)) continue
            const gset = this.getRouteSet(pos.roomName, goal.pos.roomName)
            for (const roomName of gset) {
                set.add(roomName)
            }
        }
        return roomName => {
            if (!set.has(roomName)) return false
            return this.walkMatrix(roomName, pos, goals, spec)
        }
    }
}

class Step {
    prev: RoomPosition
    path: Path
    incomplete: boolean
    constructor(public readonly creep: Creep | PowerCreep,
        public dest: RoomPosition,
        public range: number,
        public readonly rewalker: Rewalker,
        // How to plan and follow (WalkOptions, filled out).
        public readonly opts: Required<WalkOptions> = kDefaultWalkOptions) {
        const mem = creep.memory._walk
        if (mem) {
            this.prev = fromXY(mem[0], mem[1])
            this.path = Path.deserialize(mem[2])
        } else {
            this.prev = creep.pos
            this.path = new Path([creep.pos])
        }
    }

    get goal(): Goal {
        return { pos: this.dest, range: this.range }
    }

    set goal(goal: Goal) {
        this.dest = goal.pos
        this.range = goal.range
    }

    store() {
        this.creep.memory._walk = [toXY(this.dest), this.dest.roomName, this.path.serialize()]
        if (this.incomplete) {
            this.creep.memory._walk[3] = 1;
        }
    }

    step(): WalkReturnCode {
        this.store()
        const stuck = this.rewalker.getStuckTicks(this.creep)
        if (stuck > 0) {
            const next = this.path.first;
            if (next.roomName === this.creep.pos.roomName) {
                this.bump(_.first(this.path.first.lookFor(LOOK_CREEPS)));
            }
        }
        //console.log("rewalker stepping", this.creep.pos, this.path.first);
        let dir = getDirectionTo(this.creep.pos, this.path.first)
        if (dir === 0) {
            dir = getDirectionTo(this.creep.pos, this.path.second);
            console.log("Found zero dir!", dir);
        }
        const err = this.creep.move(dir as DirectionConstant)
        // console.log("moved", this.creep.pos, dir, this.path.first, err);
        if (err === OK) {
            return dir
        }
        return err
    }

    bump(blocker: Creep) {
        if (!blocker) return;
        if (!blocker.my) return;
        if (blocker.fatigue > 0) return;
        const dirs = [blocker.pos.getDirectionTo(this.creep.pos)];
        const t = Game.map.getRoomTerrain(this.creep.pos.roomName);
        for (let dx = -1; dx <= 1; dx++) {
            const x = blocker.pos.x + dx;
            if (x <= 0 || x >= 49) continue;
            for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue
                const y = blocker.pos.y + dy;
                if (y === this.creep.pos.y && x === this.creep.pos.x) continue;
                if (y <= 0 || y >= 49) continue;
                if (t.get(x, y) === TERRAIN_MASK_WALL) continue;
                const p = new RoomPosition(x, y, blocker.pos.roomName);
                const d = blocker.pos.getDirectionTo(p);
                if (p.lookFor(LOOK_CREEPS).length > 0) continue;

                const sites = p.lookFor(LOOK_CONSTRUCTION_SITES);
                if (_.any(sites, s => s.my && _.contains(OBSTACLE_OBJECT_TYPES, s.structureType))) continue;

                const structs = p.lookFor(LOOK_STRUCTURES);
                if (_.any(structs, s =>
                    (s.structureType === STRUCTURE_RAMPART && !(<StructureRampart>s).my) ||
                    _.contains(OBSTACLE_OBJECT_TYPES, s.structureType))) continue;

                dirs.push(d);
            }
        }
        const dir = _.sample(dirs);
        blocker.move(dir);
    }

    inDanger(pos: RoomPosition): number {
        const room = Game.rooms[pos.roomName]
        if (!room) return 0
        for (const h of room.find(FIND_HOSTILE_CREEPS)) {
            if (this.rewalker.isAllied(h)) continue
            const range = pos.getRangeTo(h)
            if (h.getActiveBodyparts(ATTACK) > 0 && range <= 2) return 3 - range
            if (h.getActiveBodyparts(RANGED_ATTACK) > 0 && range <= 4) return 5 - range
        }
        return 0
    }

    needJuke(): boolean {
        if (atExit(this.creep.pos) || atExit(this.path.first)) return false
        const nextDanger = this.inDanger(this.path.first)
        if (!nextDanger) return false
        return nextDanger >= this.inDanger(this.creep.pos)
    }

    waryStep(): WalkReturnCode {
        if (this.needJuke()) {
            return this.rewalkTo()
        }
        return this.step()
    }

    // Chase mode (WalkOptions.chaseRepath): a fresh plan this step, by the
    // coin toss, while the destination is in the creep's room and within
    // kChaseRange. The stored path is a trail of where a moving target was.
    chasing(): boolean {
        const p = this.opts.chaseRepath
        if (!(p > 0)) return false
        const pos = this.creep.pos
        if (this.dest.roomName !== pos.roomName || pos.getRangeTo(this.dest) > kChaseRange) return false
        return Math.random() < p
    }

    // An averse walk (WalkOptions.averse) whose path ahead crosses a block
    // ring of this tick's threats: the stored path was planned before they
    // stood there.
    averseBlocked(averse: AverseSpec): boolean {
        let n = 0
        for (const p of this.path.it()) {
            if (++n > kAverseLookahead) break
            if (p.isEqualTo(this.creep.pos)) continue
            if (this.rewalker.inThreatBand(p, averse.keepers, "block")) return true
        }
        return false
    }

    walkTo(): WalkReturnCode {
        //console.log(Game.time, "start walkTo", this.creep.pos, this.path.first, this.path.second);
        const averse = this.opts.averse
        if (averse) {
            // A destination no averse walk can end at is not walked to:
            // the caller hears ERR_NO_PATH and picks again or waits.
            if (!this.rewalker.averseViable(this.goal, averse)) return ERR_NO_PATH
            if (this.averseBlocked(averse)) return this.replan(cleanGoal(this.goal))
        }
        if (this.chasing()) {
            return this.replan(cleanGoal(this.goal))
        }
        // Target has moved or there is a new target
        if (!this.dest.isEqualTo(this.prev)) {
            //console.log('new walk', this.dest, this.prev, JSON.stringify(this.creep.memory._walk))
            const goal = cleanGoal(this.goal)
            // New destintation is too far to rewalk
            if (this.dest.getRangeTo(this.prev) > 3 || this.path.size < 3) {
                return this.replan(goal)
            }

            // Remove excess path if the target moved closer.
            const trimmedTip = this.path.trim(this.dest, this.range)

            // Add more to path if needed
            if (trimmedTip.inRangeTo(this.dest, this.range)) {
                this.path.draw({ lineStyle: "dashed", stroke: 'orange' })
                drawGoal(trimmedTip, 'orange', goal)
            } else {
                // Extend the path to catch up to the moving target.

                // Truncate the path a bit to avoid recording zig-zags from the target in the path.
                const truncatedTip = this.path.trim(this.dest, this.range + kChaseCutback)

                // If the truncated path is too small replan the whole thing.
                if (this.path.size < 3) {
                    return this.replan(goal)
                }

                // We're keeping the truncated path, draw it now.
                this.path.draw({ lineStyle: "dashed", stroke: 'orange' })

                const [err, ext] = this.planSteps(truncatedTip, [goal], CREEP_LIFE_TIME);
                // PathFinder omits the origin, so ext.first is the tile after the
                // tip: splice in the connecting step or the extension lands one
                // tile off. An empty result falls back to creep.pos; skip that.
                if (ext.first.isNearTo(truncatedTip) && !ext.first.isEqualTo(truncatedTip)) {
                    this.path._steps += getDirectionTo(truncatedTip, ext.first) + ext._steps
                }
            }
            // Fallthrough to allow other move conditions to check position
        }

        // console.log(Game.time, "move again", this.creep.pos, this.path.first, this.path.second);
        // Either moved successfully or got bumped closer
        if (this.creep.pos.isEqualTo(this.path.first) || this.creep.pos.isNearTo(this.path.second)) {
            //console.log("STEP THE PATH", JSON.stringify(this.path), JSON.stringify(this.creep.memory._walk))
            if (this.path.done) {
                // console.log("path is empty", JSON.stringify(this.path), JSON.stringify(this.creep.memory._walk))
                // path ran out build a new one.
                return this.replan(cleanGoal(this.goal))
            }
            this.path = this.path.step()
            if (!this.path.done && this.creep.pos.isNearTo(this.path.second)) {
                // console.log("DOUBLE TIME");
                this.path = this.path.step()
            }
            return this.waryStep()
        }

        // Bumped further away
        if (!this.creep.pos.isNearTo(this.path.first)) {
            return this.rewalkTo()
        }

        // Stuck
        const stuck = this.rewalker.getStuckTicks(this.creep)
        if (stuck > 3 || (stuck > 2 && Math.random() > 0.5)) {
            return this.rewalkTo()
        }

        // Retry movement to see if the obstruction has moved.
        return this.waryStep()
    }

    rewalkTo(): WalkReturnCode {
        const goals = [cleanGoal(this.goal)];
        (() => {
            const it = this.path.it()
            let next: RoomPosition | null = null
            for (const loop of [2, 1, 2, 3, 5, 8, 13, 21]) {
                for (let i = 0; i < loop; i++) {
                    do {
                        const ret = it.next()
                        if (ret.done) return
                        next = ret.value
                    } while (atExit(next!))
                }
                // Next can't be null because we would have returned earlier
                // The goal doesn't need to be clean since range 0 goals are uncleanable
                // This is why exit goals were skipped above.
                goals.push({ pos: next!, range: 0 })
            }
        })()

        const [i, repath] = this.planSteps(this.creep.pos, goals, CREEP_LIFE_TIME);
        // If i is 0 then repath went all the way to the destination
        // If there was an error only use the repath
        if (i > 0) {
            // Shorten the original path up to the end of repath
            while (!this.path.done && !this.path.first.isEqualTo(goals[i].pos)) {
                this.path = this.path.step()
            }
            if (!this.path.done) {
                const final = this.path.draw({ lineStyle: "dashed", stroke: "orange" })
                drawGoal(final, "orange", this.goal)
                repath._steps += this.path._steps
            }
        }
        if (i < 0) {
            console.log("failed repath!", i, this.creep, "to", this.dest);
        }
        this.path = repath
        return this.step()
    }

    // Throw the cached path away and plan afresh from the creep to `goal`,
    // then take the first step. An incomplete plan still returns its (halved)
    // path; walk it. Only an incomplete plan with no steps at all fails.
    replan(goal: Goal): WalkReturnCode {
        const [err, path] = this.planSteps(this.creep.pos, [goal], CREEP_LIFE_TIME)
        if (err < OK && path.done) return err as ScreepsReturnCode
        this.path = path
        return this.step()
    }

    // Search from `pos` to `goals` and return [goal index or ERR_NO_PATH,
    // path]. `maxCost` bounds the search: callers pass CREEP_LIFE_TIME, a
    // whole life, never the creep's remaining ticks. With the remaining
    // ticks as the bound a creep short on life got its search aborted on
    // the first node, a one-tile stub that Path treats as finished, and it
    // stood still until it died (a full trucker in W28S4, Sept 2026).
    // Whether the creep can arrive in time is the job's call, not the
    // walk's.
    planSteps(pos: RoomPosition, goals: Array<Goal>, maxCost: number): [number, Path] {
        const ret = this.rewalker._search(pos, goals, moveTerrain(this.creep), maxCost, this.opts.ignoreSK, this.opts.stayInRoom,
            this.opts.averse)
        this.incomplete = ret.incomplete

        // A walk that starts and ends in one room should stay in it. Leaving
        // means something made the room's own tiles pricier than a detour.
        if (pos.roomName === goals[0].pos.roomName) {
            const foreign = _.uniq(ret.path.filter(p => p.roomName !== pos.roomName).map(p => p.roomName))
            if (foreign.length) {
                console.log(`Rewalker intra-room walk leaves ${pos.roomName}: ${this.creep.name} ${pos} -> ${goals[0].pos}`,
                    `via ${foreign.join(',')} cost ${ret.cost} steps ${ret.path.length} ops ${ret.ops}`)
            }
        }

        if (ret.incomplete && ret.path.length > 1) {
            // Walk the first half only, so the path runs out early and the
            // replan from there has a shorter, hopefully complete, search.
            const keep = Math.ceil(ret.path.length / 2)
            console.log(`Rewalker incomplete path ${this.creep.name} ${pos} -> ${goals[0].pos}`,
                `ops ${ret.ops} walking ${keep}/${ret.path.length} steps`)
            ret.path.length = keep
        }

        const color = ret.incomplete ? 'red' : 'cornflowerblue'
        if (ret.path.length < 1) {
            for (let i = 0; i < goals.length; i++) {
                if (this.creep.pos.inRangeTo(goals[i].pos, goals[i].range)) {
                    drawGoal(this.creep.pos, color, goals[i])
                    return [i, new Path([this.creep.pos])]
                }
            }
            return [0, new Path([this.creep.pos])]
        }
        Path.draw(ret.path, { stroke: color, lineStyle: 'dashed' })
        const path = new Path(ret.path)
        if (ret.incomplete) {
            return [ERR_NO_PATH, path];
        }

        // A complete path always ends in range of a goal; 0 is only a guard.
        const closest = Math.max(0, ret.goal)
        drawGoal(_.last(ret.path), color, goals[closest])
        return [closest, path]
    }
}

class RoomInfo {
    time = 0
    creeps = new Map<string, CreepInfo>()
    cost = 0
    // The tick the cost stops being trusted without vision (gatherIntel
    // stores it), set when the cost is computed.
    expire = 0
    // Recompute the cost at this tick.
    until = 0
    needMat = false
    mat: number[] = []
    // The keepers of a keeper room (SKInfo); all zeros elsewhere.
    sk = new SKInfo([])
    // Whether the room has keeper lairs; null until first seen.
    lairs: boolean | null = null

    update(room: Room, rewalker: Rewalker) {
        if (this.time === Game.time) return

        this.time = Game.time

        if (this.until <= Game.time) {
            // What the routes were priced with so far: this cost, or, for
            // a room seen for the first time (expire still 0; it is not in
            // _infos yet, so _getRoomCost would recurse into a fresh
            // RoomInfo for ever), the blind or guessed one.
            const before = this.expire
                ? this.cost
                : rewalker.blindRoomCost(room.name) ?? rewalker.guessRoomCost(room.name)
            const rc = rewalker.calcRoomCost(room)
            if (rc.cost !== before) rewalker.purgeRoutes(room.name, before, rc.cost)
            this.cost = rc.cost
            this.expire = Game.time + rc.ttl
            // A murder holds its +20 for the whole ttl; anything else is
            // looked at again soon (until Sept 2026 `until` held a duration,
            // so this ran every tick and the hold never held).
            this.until = rc.murder ? this.expire : Game.time + kCostRecheck
        }
        this.skUpdate(room, rewalker)

        const last = this.creeps
        this.creeps = new Map()
        for (const pc of room.find(FIND_POWER_CREEPS as FindConstant) as unknown as PowerCreep[]) {
            let cinfo = last.get(pc.id)
            const xy = toXY(pc.pos)
            if (cinfo) {
                if (xy === cinfo.xy) {
                    cinfo.ticks++
                } else {
                    cinfo.xy = xy
                    cinfo.ticks = 0
                }
            } else {
                cinfo = {
                    xy,
                    ticks: 0
                }
            }
            this.creeps.set(pc.id, cinfo)
        }
        for (const creep of room.find(FIND_CREEPS)) {
            let cinfo = last.get(creep.id)
            const xy = toXY(creep.pos)
            if (cinfo) {
                if (xy === cinfo.xy) {
                    if (creep.fatigue <= 0) cinfo.ticks++
                } else {
                    cinfo.xy = xy
                    cinfo.ticks = 0
                }
            } else {
                cinfo = {
                    xy,
                    ticks: 0
                }
            }
            this.creeps.set(creep.id, cinfo)
        }

        if (this.needMat) {
            this.needMat = false
            const mat = this.newMatrix(room.name, rewalker)
            rewalker._cache.set(matrixKey(room.name, false, null, false), mat)
        }
    }

    // With vision: learn the keepers still unknown, from the room first and
    // the blind callback for whatever is not standing there this tick.
    // Nothing to do once every entry is known, or outside keeper rooms.
    skUpdate(room: Room, rewalker: Rewalker) {
        if (this.lairs === null) {
            this.lairs = _.any(room.find(FIND_STRUCTURES), s => s.structureType === STRUCTURE_KEEPER_LAIR)
        }
        if (!this.lairs || this.sk.complete) return
        this.sk = new SKInfo(SKInfo.recalc(room, this.sk.memory))
        if (!this.sk.complete) this.sk.update(rewalker.blindSKInfo(room.name))
    }

    static _hotMat: CostMatrix | null = null
    static _null = new PathFinder.CostMatrix()
    newMatrix(roomName: string, rewalker: Rewalker, ignoreSK = false): CostMatrix {
        const room = Game.rooms[roomName]

        if (!room) {
            // Blind: the last snapshot (kept without its keeper layer) plus
            // the keepers known then, the blind callback asked for the rest.
            this.needMat = true
            if (!this.sk.complete) this.sk.update(rewalker.blindSKInfo(roomName))
            let mat = this.mat.length > 0 ? matrixDeserialize(this.mat) : null
            if (this.sk.xys.length > 0 && !ignoreSK) {
                if (!mat) mat = new PathFinder.CostMatrix()
                rewalker.applyKeepers(mat, roomName, this.sk)
            }
            return mat || RoomInfo._null
        }
        this.needMat = false

        let mat = RoomInfo._hotMat
        RoomInfo._hotMat = null
        if (!mat) mat = new PathFinder.CostMatrix

        rewalker.calcMatrix(room, mat)
        if (room.controller) {
            const ctrl = room.controller
            if (ctrl.my && ctrl.level > 2) return mat
            const res = ctrl.reservation
            if (res && res.username === whoami() && res.ticksToEnd > 500) return mat
        }
        // The snapshot goes without the keeper layer so the blind branch
        // can lay it again from a fuller SKInfo without stacking it.
        this.mat = matrixSerialize(mat)
        if (this.mat.length === 0) {
            RoomInfo._hotMat = mat
            return RoomInfo._null
        }
        // this.sk is current: update() ran skUpdate this tick.
        if (this.lairs && !ignoreSK) rewalker.applyKeepers(mat, roomName, this.sk, room)
        return mat
    }
}

