import * as lib from 'lib';
import * as k from 'constants';
import { extender } from 'roomobj';
import { noteLab, noteMade, labStock, LabWhy } from 'labload';

// Lab bookkeeping of the 2017 base: a lab's plan (what it should hold) and
// boost claim live in the room's `labs` memory by lab id; orderedLabs sorts
// the room's labs by centrality so the two most central are the inputs;
// autoReactAll picks the room's reaction from mineralPlan (a room a LabPlan
// service manages is skipped); runLabs runs the reactions and draws the
// labels.
//
// Reverse reactions (9 Dec 2026): with `labs.reverse` set (setLabs(res,
// true), LabPlan's split) the plan layout is the same, the two central labs
// planned for res's two reagents and the rest for res, but the flow runs
// the other way: the outer labs hold the compound and each
// `reverseReaction(lab1, lab2)` takes 5 of it out (one cooldown of
// REACTION_TIME[res] on the outer lab, none on the two) and puts 5 of each
// reagent into the central labs. `isOutput` says which labs collect: the
// product labs going forward, the reagent labs in reverse; mineralFill and
// mineralDrain and the Chemist read it, so the Chemist fills the outer labs
// with the compound and drains the central ones.

// What the room keeps for one lab (Memory.rooms[x].labs[id]).
interface LabMem {
  note?: string
  boost?: ResourceConstant
  boostTime?: number
  planType?: ResourceConstant
}

declare global {
  interface StructureLab {
    // planType, boost, mineralFill and mineralDrain: types.d.ts
    mineralFree: number
    memory: LabMem
    // The lab collects what the room's reaction makes (file header).
    readonly isOutput: boolean
  }
  interface StructureTerminal {
    setLabs(resource: ResourceConstant, reverse?: boolean): void
    autoReact(mineral: ResourceConstant): ResourceConstant
    autoReactAll(override?: boolean): void
  }
  interface Room {
    // requestBoost(s): types.d.ts
    orderedLabs(): StructureLab[]
    runLabs(): void
    findBoostLab(boost: ResourceConstant, nearSpawn?: boolean): StructureLab | null
  }
}

@extender
class LabExtra extends StructureLab {
  mineralFill() {
    if (!this.planType) return false
    if (this.mineralType && this.planType !== this.mineralType) return false
    if (this.boost) {
      return this.mineralAmount < 1800
    }
    if (this.isOutput) {
      return false
    }
    return this.mineralAmount < 400
  }

  mineralDrain() {
    if (this.mineralAmount && this.planType !== this.mineralType) return true
    if (this.boost) {
      return this.mineralAmount > 2400
    }
    if (this.isOutput) {
      return this.mineralAmount >= 500
    }
    return this.mineralAmount >= 900
  }

  // Forward, the labs planned for the room's product; in reverse
  // (labs.reverse), the labs planned for anything else, the reagents. A
  // boost claim is neither.
  get isOutput(): boolean {
    const labmem = this.room.memory.labs
    const plan = this.planType
    if (!labmem || !plan || this.boost) return false
    return labmem.reverse ? plan !== labmem.current : plan === labmem.current
  }

  get boost(): ResourceConstant | null {
    if (!this.memory.boost) return null
    if (Game.time > this.memory.boostTime!) {
      delete this.memory.boost
      return null
    }
    return this.memory.boost
  }

  set boost(mineral: ResourceConstant | null) {
    if (!_.contains(RESOURCES_ALL, mineral as ResourceConstant)) {
      delete this.memory.boost
      return
    }
    this.memory.boost = mineral!
    this.memory.boostTime = Game.time + 15
  }

  get planType(): ResourceConstant | null {
    return this.boost || this.memory.planType || null
  }

  set planType(mineral: ResourceConstant | null) {
    if (!_.contains(RESOURCES_ALL, mineral as ResourceConstant)) {
      delete this.memory.planType
      return
    }
    this.memory.planType = mineral!
  }

  get mineralFree() {
    return this.mineralCapacity - this.mineralAmount
  }

  get memory(): LabMem {
    if (!this.my) return {}
    const labmem = this.room.memory.labs!
    let mem: LabMem = labmem[this.id]
    if (!mem) {
      mem = labmem[this.id] = {
        note: this.note
      }
      console.log('Creating lab memory for:', this.note)
    }
    return mem
  }
}

@extender
class LabTerminalExtra extends StructureTerminal {
  // Plan the labs for `resource`: the two central labs for its inputs, the
  // rest for it. `reverse` runs it the other way (file header): the same
  // plan, the outer labs split it into the central ones.
  setLabs(resource: ResourceConstant, reverse = false) {
    const labmem = this.room.memory.labs!
    if (labmem.current === resource && !!labmem.reverse === reverse) {
      this.room.log('skip set', resource)
      return
    }

    labmem.current = resource
    if (reverse) labmem.reverse = true
    else delete labmem.reverse

    const labs = this.room.orderedLabs()

    if (labs.length < 3) return

    labs[0].planType = k.Reactions[resource][0]
    labs[1].planType = k.Reactions[resource][1]

    for (let i = 2; i < labs.length; i++) {
      labs[i].planType = resource
    }
  }

  // The deepest input of `mineral`'s reaction chain the terminal is short of.
  autoReact(mineral: ResourceConstant): ResourceConstant {
    this.room.dlog('Mineral:', mineral)
    for (const part of k.Reactions[mineral]) {
      if (_.contains(k.CoreMinerals, part)) continue
      if (this.store[part] >= 2000) continue
      return this.autoReact(part)
    }
    return mineral
  }

  autoReactAll(override = false) {
    if (!override && (Game.time + this.pos.xy) % 500 !== 0) return;
    if (this.room.findStructs(STRUCTURE_LAB).length < 3) return;

    const plans = mineralPlan();

    for (const [boost, n] of plans) {
      this.room.dlog(boost, n);
      if (this.store[boost] > n) continue;
      this.setLabs(this.autoReact(boost));
      return;
    }
    this.setLabs(this.autoReact(RESOURCE_CATALYZED_GHODIUM_ACID));
  }
}

export function mineralPlan(): [ResourceConstant, number][] {
  if (Game.shard.name === 'swc') {
    return [
      [RESOURCE_CATALYZED_GHODIUM_ALKALIDE, 20 * 30],
      [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE, 20 * 30],
      [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, 25 * 30],
      [RESOURCE_CATALYZED_KEANIUM_ALKALIDE, 25 * 30],
      [RESOURCE_CATALYZED_UTRIUM_ACID, 500],
      [RESOURCE_CATALYZED_GHODIUM_ALKALIDE, 5000],
      [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, 5000],
      [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE, 5000]
    ]
  }

  return [
    // First make boosts for Mason. Turtle is still best defense.
    [RESOURCE_CATALYZED_LEMERGIUM_ACID, 1200],
    [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE, 150],
    [RESOURCE_CATALYZED_KEANIUM_ACID, 150],

    [RESOURCE_CATALYZED_UTRIUM_ACID, 5000],
    [RESOURCE_CATALYZED_LEMERGIUM_ACID, 5000],
    // Autoreact fall back to this once all other boosts are at quota.
    //[RESOURCE_CATALYZED_GHODIUM_ACID, 5000],
    [RESOURCE_CATALYZED_GHODIUM_ALKALIDE, 5000],
    [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, 5000],
    [RESOURCE_CATALYZED_ZYNTHIUM_ACID, 5000],
    [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE, 5000],
    [RESOURCE_CATALYZED_KEANIUM_ALKALIDE, 5000],
    [RESOURCE_CATALYZED_KEANIUM_ACID, 5000],
    //[RESOURCE_GHODIUM, 5000],
    [RESOURCE_CATALYZED_LEMERGIUM_ACID, 5000]
  ]
}

@extender
class LabRoomExtra extends Room {
  // The room's labs sorted by the sum of their ranges to every other lab
  // (most central first), memoised in labs.order until the lab count changes.
  orderedLabs(): StructureLab[] {
    const labmem = this.memory.labs!
    const labIds = labmem.order || []
    const labs = this.findStructs(STRUCTURE_LAB)
    if (labIds.length !== labs.length) {
      const v = new Map<Id<StructureLab>, number>()
      for (const l1 of labs) {
        let sum = 0
        for (const l2 of labs) {
          sum += l1.pos.getRangeTo(l2)
        }
        v.set(l1.id, sum)
        this.visual.text(String(sum), l1.pos)
      }
      labs.sort((a, b) => v.get(a.id)! - v.get(b.id)!)
      delete labmem.current
      delete labmem.reverse
      labmem.order = labs.map(l => l.id)
    }
    return _.map(labmem.order!, id => Game.structures[id] as StructureLab)
  }

  runLabs() {
    console.log("Don't runLabs this way anymore", this.name);
    return runLabs(this);
  }

  requestBoosts(boosts: ResourceConstant[] | undefined) {
    for (const boost of boosts || []) {
      this.requestBoost(boost)
    }
  }

  // Claim a lab for `boost` for 15 ticks (findBoostLab; the Chemist fills
  // it). `nearSpawn` asks for a free lab beside a spawn (a MOVE boost: the
  // hatchling crawls until it is on; Wickthree, 1 Nov 2026).
  requestBoost(boost: ResourceConstant | null | undefined, nearSpawn = false): StructureLab | null {
    // No boost (a lab without a plan, creep.role.ts taskBoost): nothing to
    // claim. The JS handed back a free lab with its claim cleared instead.
    if (!boost) return null
    const lab = this.findBoostLab(boost, nearSpawn)
    if (!lab) {
      this.log('Failed to boost:', boost)
      return null
    }
    lab.boost = boost
    return lab
  }

  // The lab for `boost`: one already claimed for it, else one whose plan
  // makes it, else a free one (no claim): the outermost by orderedLabs, or
  // with `nearSpawn` the one nearest any spawn of the room.
  findBoostLab(boost: ResourceConstant, nearSpawn = false): StructureLab | null {
    const labs = this.orderedLabs().slice().reverse()
    const have = _.find(labs, l => l.boost === boost) || _.find(labs, l => l.planType === boost)
    if (have) return have
    const free = labs.filter(l => !l.boost)
    if (!free.length) return null
    if (nearSpawn) {
      const spawns = this.find(FIND_MY_SPAWNS)
      if (spawns.length) return _.min(free, l => _.min(spawns.map(s => l.pos.getRangeTo(s))))
    }
    return free[0]
  }
}

function shortMineral(mineral: ResourceConstant): string {
  switch (mineral) {
    case RESOURCE_CATALYZED_GHODIUM_ACID:
    case RESOURCE_CATALYZED_KEANIUM_ACID:
    case RESOURCE_CATALYZED_LEMERGIUM_ACID:
    case RESOURCE_CATALYZED_UTRIUM_ACID:
    case RESOURCE_CATALYZED_ZYNTHIUM_ACID:
    case RESOURCE_GHODIUM_ACID:
    case RESOURCE_KEANIUM_ACID:
    case RESOURCE_LEMERGIUM_ACID:
    case RESOURCE_UTRIUM_ACID:
    case RESOURCE_ZYNTHIUM_ACID:
      return mineral.substr(0, 3)
    case RESOURCE_GHODIUM_ALKALIDE:
    case RESOURCE_KEANIUM_ALKALIDE:
    case RESOURCE_LEMERGIUM_ALKALIDE:
    case RESOURCE_UTRIUM_ALKALIDE:
    case RESOURCE_ZYNTHIUM_ALKALIDE:
      return mineral[0] + 'O2'
    case RESOURCE_CATALYZED_GHODIUM_ALKALIDE:
    case RESOURCE_CATALYZED_KEANIUM_ALKALIDE:
    case RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE:
    case RESOURCE_CATALYZED_UTRIUM_ALKALIDE:
    case RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE:
      return mineral.substr(0, 2) + 'O'
  }
  return mineral
}

export function runLabs(room: Room) {
  if (!room.controller || !room.controller.my) return
  if (!room.memory.labs) {
    room.memory.labs = {}
    room.log('Creating memory for labs')
  }
  const labmem = room.memory.labs
  // A LabPlan service (labplan.ts) chooses for a room it manages.
  if (room.terminal && room.terminal.my && !labmem.managed) {
    room.terminal.autoReactAll()
  }
  const labs = room.orderedLabs()
  for (let lab of labs) {
    if (lab.mineralType) {
      room.visual.text(shortMineral(lab.mineralType),
        lab.pos.x + 0.05, lab.pos.y + 0.1,
        { color: 'black', font: 0.4 })
    }
    if (lab.planType) {
      let color = 'cornflowerblue'
      if (lab.boost) color = 'yellow'
      room.visual.text(shortMineral(lab.planType),
        lab.pos.x, lab.pos.y + 0.1,
        { color, font: 0.4 })
    }
  }

  if (labmem.reverse) {
    reverseLabs(room, labs)
    return
  }

  // What the two input labs make as they stand. An output lab reacts only
  // when that is its plan (14 Nov 2026): after a switch the input labs hold
  // the last reaction's minerals until the Chemist has been round, and an
  // emptied output lab made 5 of the old product from them, which the
  // Chemist drained as wrong contents, and so on, one lab and 5 units a
  // trip, until an input lab ran dry (W3N4 took 1300 ticks to start on GH
  // with G and O in the input labs).
  const ina = labs[0]?.mineralType, inb = labs[1]?.mineralType
  const made = ina && inb ? (REACTIONS as { [a: string]: { [b: string]: string } })[ina]?.[inb] : undefined

  let reactions = 0
  let stop = false
  for (let i = 2; i < labs.length; i++) {
    const lab = labs[i]
    if (lab.boost) { noteLab(room, 'boost'); continue }
    if (lab.cooldown) { noteLab(room, 'busy'); continue }
    const plan = lab.planType
    const why = forwardIdle(room, labs, lab, made)
    if (why) { noteLab(room, why); continue }
    // One or two reactions a tick (below): the rest could, and wait.
    if (stop) { noteLab(room, 'stagger'); continue }
    const err = lab.runReaction(labs[0], labs[1])
    if (err !== OK) {
      room.dlog(lib.errStr(err), 'lab', i, labs[0].mineralType, '+', labs[1].mineralType, '=', lab.mineralType)
      noteLab(room, 'err')
    } else {
      noteLab(room, 'busy')
      noteMade(room, plan!, LAB_REACTION_AMOUNT)
      reactions++
      if (reactions > 1) stop = true
      if ((REACTION_TIME as { [res: string]: number })[plan!] >= 10) stop = true
    }
  }
}

// Why a central lab cannot feed a reaction (labload.ts's reasons), or null.
function inputIdle(room: Room, labs: StructureLab[]): LabWhy | null {
  for (const l of [labs[0], labs[1]]) {
    if (!l || !l.planType) return 'noplan'
    if (l.mineralType && l.mineralType !== l.planType) return 'inwrong'
    if ((l.mineralAmount || 0) < LAB_REACTION_AMOUNT) {
      return labStock(room, l.planType) >= LAB_REACTION_AMOUNT ? 'haul' : 'nostock'
    }
  }
  return null
}

// Why the outer lab `lab`, off cooldown, does not react this tick
// (labload.ts's reasons), or null when it can. `made` is what the two
// central labs make as they stand.
function forwardIdle(room: Room, labs: StructureLab[], lab: StructureLab, made: string | undefined): LabWhy | null {
  const labmem = room.memory.labs!
  const plan = lab.planType
  if (!labmem.current || !plan) return 'noplan'
  if (lab.mineralType && plan !== lab.mineralType) return 'drain'
  // An output lab reacts only when what the central labs make is its plan
  // (runLabs).
  if (plan !== made) return inputIdle(room, labs) || 'noplan'
  // A managed room's LabPlan idles the labs itself once a product is at
  // quota; the 10k ceiling is for autoReactAll rooms (27 Oct 2026: the
  // cap held W25S7's outputs idle at 10300 XLHO2 under a 20k quota).
  if (!labmem.managed && (room.terminal?.store[plan] || 0) > 10000) return 'cap'
  if (!lab.mineralType && plan !== labmem.current) return 'noplan'
  if (lab.mineralFree < LAB_REACTION_AMOUNT) return 'full'
  return null
}

// The [a, b] pairs REACTIONS turns into `compound`, in the order the
// engine's utils.getReactionVariants lists them (the same walk of the same
// table: both orders of each pair, REACTIONS' key order).
const variantMemo = new Map<string, [string, string][]>()
function reactionVariants(compound: string): [string, string][] {
  let out = variantMemo.get(compound)
  if (out) return out
  out = []
  const table = REACTIONS as unknown as { [a: string]: { [b: string]: string } }
  for (const a in table) {
    for (const b in table[a]) {
      if (table[a][b] === compound) out.push([a, b])
    }
  }
  variantMemo.set(compound, out)
  return out
}

// The two reagent labs in the argument order of reverseReaction that puts
// each lab's planned reagent into it. The engine gives lab1 the first
// variant's v[0] that what the two labs hold allows (an empty lab allows
// anything), so with both labs empty the order decides where each reagent
// lands. Null when no order does it (a lab holds something else, or is
// not planned for a reagent).
export function reverseOrder(a: StructureLab, b: StructureLab, compound: string): [StructureLab, StructureLab] | null {
  const vs = reactionVariants(compound)
  for (const [l1, l2] of [[a, b], [b, a]]) {
    const v = _.find(vs, v => (!l1.mineralType || l1.mineralType === v[0]) && (!l2.mineralType || l2.mineralType === v[1]))
    if (v && v[0] === l1.planType && v[1] === l2.planType) return [l1, l2]
  }
  return null
}

// runLabs in reverse (file header): every outer lab holding the compound,
// off cooldown, splits 5 into the two central labs while both have room;
// two a tick at most, one for a compound of 10+ ticks, as forward.
function reverseLabs(room: Room, labs: StructureLab[]) {
  const cur = room.memory.labs!.current as ResourceConstant | undefined
  if (!cur || labs.length < 3) return
  // A central lab still holding the last reaction's mineral (no pair): the
  // Chemist drains it (mineralDrain) before anything is split.
  const pair = reverseOrder(labs[0], labs[1], cur)
  let splits = 0
  let stop = false
  for (let i = 2; i < labs.length; i++) {
    const lab = labs[i]
    if (lab.boost) { noteLab(room, 'boost'); continue }
    if (lab.cooldown) { noteLab(room, 'busy'); continue }
    if (lab.planType !== cur) { noteLab(room, 'noplan'); continue }
    if (lab.mineralType && lab.mineralType !== cur) { noteLab(room, 'drain'); continue }
    if ((lab.mineralAmount || 0) < LAB_REACTION_AMOUNT) {
      noteLab(room, labStock(room, cur) >= LAB_REACTION_AMOUNT ? 'haul' : 'nostock')
      continue
    }
    if (!pair) { noteLab(room, 'inwrong'); continue }
    const add = LAB_REACTION_AMOUNT * (splits + 1)
    if (_.any(pair, l => (l.mineralAmount || 0) + add > l.mineralCapacity)) { noteLab(room, 'full'); continue }
    if (stop) { noteLab(room, 'stagger'); continue }
    const err = lab.reverseReaction(pair[0], pair[1])
    if (err !== OK) {
      room.dlog(lib.errStr(err), 'lab', i, 'split', cur, 'into', pair[0].mineralType, pair[1].mineralType)
      noteLab(room, 'err')
      continue
    }
    noteLab(room, 'busy')
    noteMade(room, '-' + cur, LAB_REACTION_AMOUNT)
    splits++
    if (splits > 1) stop = true
    if ((REACTION_TIME as { [res: string]: number })[cur] >= 10) stop = true
  }
}
