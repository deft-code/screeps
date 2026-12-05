import { workEnergyOf } from "intents";
import * as lib from 'lib';
import { injecter } from 'roomobj';
import { CreepRepair } from 'creep.repair';
import { LegacyRet } from 'Tasker';
import { defaultRewalker } from 'Rewalker';

const rewalker = defaultRewalker();

// Upgrade, reserve and harvest-spot tasks of the 2017 roles (startup,
// worker, pioneer and the dead roles). First link of the legacy mixin
// chain: CreepWork -> CreepOldRepair -> CreepAttack -> CreepDismantle ->
// CreepHeal, which the role.*.ts classes extend for typing; every link is
// @injecter(Creep) so the methods land on Creep.prototype as the JS
// mixins did (lib.merge).

declare global {
  interface CreepTaskMem {
    // taskHarvest: the tile beside the source the creep harvests from.
    spot?: RoomPosition
  }
  interface CreepMemory {
    // Remembered targets of the legacy roles (role.*.ts), by id.
    src?: Id<Source>
    store?: Id<AnyStoreStructure>
    tower?: Id<StructureTower>
    link?: Id<StructureLink>
    repair?: Id<Structure>
    dismantle?: Id<Structure>
    // Rooms a hauling role returns to (role.trucker, role.farmer).
    drop?: string
    dropRoom?: string
    // Tick a harvester reached its spot (role.harvester).
    active?: number
    // upgradePark: the tile (x * 50 + y) the creep is walking to, to
    // upgrade from.
    upark?: number
  }
  interface Creep {
    idleEmergencyUpgrade(): LegacyRet
    idleUpgrade(): LegacyRet
    taskUpgradeRoom(): LegacyRet
    taskUpgrade(controller?: StructureController | null): LegacyRet
    taskReserveRoom(): LegacyRet
    taskReserve(controller?: StructureController | null): LegacyRet
    goUpgradeController(controller: StructureController | undefined | null, move?: boolean): LegacyRet
    upgradePark(controller: StructureController): RoomPosition | null
    idleHarvest(): LegacyRet
    taskHarvestSpots(): LegacyRet
    taskHarvest(src?: Source | null, spot?: RoomPosition): LegacyRet
    taskCampSrcs(): LegacyRet
    taskCampSrc(src?: Source | null): LegacyRet
  }
}

@injecter(Creep)
export class CreepWork extends CreepRepair {
  idleEmergencyUpgrade () {
    if (!this.store.energy) return false
    const controller = this.room.controller
    if (!controller || !controller.my) return false
    if (controller.level === 8 && controller.ticksToDowngrade > 2000) return false
    if (controller.progress < controller.progressTotal && controller.ticksToDowngrade > 2000) return false
    if (Game.shard.ptr && controller.ticksToDowngrade > 2000) return false

    return this.taskUpgradeRoom()
  }

  idleUpgrade () {
    if (!this.intents.canWork()) return false

    return this.goUpgradeController(this.room.controller, false)
  }

  taskUpgradeRoom () {
    return this.taskUpgrade(this.room.controller)
  }

  taskUpgrade (controller?: StructureController | null) {
    if (!this.store.energy) return false
    controller = this.checkId('upgrade', controller)
    if (!controller || !controller.my) return false
    return this.goUpgradeController(controller)
  }

  taskReserveRoom () {
    return this.taskReserve(this.room.controller)
  }

  taskReserve (controller?: StructureController | null) {
    controller = this.checkId('reserve', controller)
    if (!controller) return false

    let err = this.reserveController(controller)
    if (err === ERR_INVALID_TARGET) {
      err = this.attackController(controller);
    }
    if (err === OK) {
      return controller.resTicks || "attacked";
    }

    if (err === ERR_NOT_IN_RANGE) {
      return this.moveNear(controller)
    }
    this.say(`bad reserve ${err}`)
    return false
  }

  goUpgradeController (controller: StructureController | undefined | null, move = true) {
    if (!controller) return false
    const err = this.upgradeController(controller)
    if (err === OK) {
      this.intents.setWork(controller, workEnergyOf(this, "upgrade", controller))
      // In range, but maybe in the way: keep walking to a parking tile
      // (a step and an upgrade share a tick).
      if (move) {
        const park = this.upgradePark(controller)
        if (park && !this.movePos(park)) delete this.memory.upark
      }
      return controller.progress || 'MAX!'
    }
    if (move && err === ERR_NOT_IN_RANGE) {
      const park = this.upgradePark(controller)
      // No walk to the parking tile (it was closed off after it was
      // picked): forget it and close in on the controller instead.
      const what = park && this.movePos(park)
      if (what) return what
      delete this.memory.upark
      return this.moveRange(controller)
    }
    return false
  }

  // Where to stand while upgrading `controller`, or null when the creep
  // already stands well (or no tile is free: it then upgrades from the
  // first tile in range, as before). A parking tile is within 3 of the
  // controller and in nobody's way: no road or other structure on it (a
  // rampart of ours aside), not a spot a meta gives the ctrl job, no creep.
  // The nearest to the creep by walk (one Rewalker search over every free
  // tile, which also stores the walk) is picked and kept in memory.upark
  // while it stays free. By walk, not by range: the nearest by range can be
  // a tile no walk leads to (W5N1's 9,18, a swamp tile behind the
  // extensions: a worker with a full load stood on the road at 7,16 asking
  // for a path to it every tick, Nov 2026).
  //
  // Until Nov 2026 every upgrading creep stopped on the first tile in range,
  // which in W5N1 is the three-tile row between the storage and the
  // controller's pocket: two ctrl spots and a pioneer on the third plugged
  // it, and two 16-WORK pioneers stood behind them at range 4.
  upgradePark (controller: StructureController): RoomPosition | null {
    const room = controller.room
    if (this.pos.roomName !== room.name) return null
    const terrain = room.getTerrain()
    const spots = room.meta.getSpots('ctrl')
    const free = (x: number, y: number, mine: boolean) => {
      if (x < 1 || x > 48 || y < 1 || y > 48) return false
      if (terrain.get(x, y) & TERRAIN_MASK_WALL) return false
      if (_.any(spots, s => s.x === x && s.y === y)) return false
      if (_.any(room.lookForAt(LOOK_STRUCTURES, x, y), s => s.structureType !== STRUCTURE_RAMPART)) return false
      return mine || !room.lookForAt(LOOK_CREEPS, x, y).length
    }
    const mem = this.memory
    if (this.pos.inRangeTo(controller, 3) && free(this.pos.x, this.pos.y, true)) {
      delete mem.upark
      return null
    }
    if (mem.upark !== undefined) {
      const x = Math.floor(mem.upark / 50)
      const y = mem.upark % 50
      if (controller.pos.inRangeTo(x, y, 3) && free(x, y, false)) return new RoomPosition(x, y, room.name)
      delete mem.upark
    }
    const tiles: RoomPosition[] = []
    for (let x = controller.pos.x - 3; x <= controller.pos.x + 3; x++) {
      for (let y = controller.pos.y - 3; y <= controller.pos.y + 3; y++) {
        if (free(x, y, false)) tiles.push(new RoomPosition(x, y, room.name))
      }
    }
    if (!tiles.length) return null
    const i = rewalker.planWalk(this, tiles.map(pos => ({ pos, range: 0 })))
    if (i < 0) return null
    const best = tiles[i]
    mem.upark = best.x * 50 + best.y
    return best
  }

  idleHarvest () {
    if (!this.intents.canWork()) return false
    const srcs = this.room.find(FIND_SOURCES_ACTIVE)
    const src = _.find(srcs, s => this.pos.isNearTo(s))
    if (!src) return false
    return this.goHarvest(src, false)
  }

  taskHarvestSpots () {
    for (const src of this.room.find(FIND_SOURCES_ACTIVE)) {
      if (!this.pos.isNearTo(src)) continue
      return this.taskHarvest(src)
    }

    const srcs = _(this.room.find(FIND_SOURCES))
      .filter(s => s.energy || this.pos.getRangeTo(s) > s.ticksToRegeneration)
      .sortBy(s => this.pos.getRangeTo(s))
      .value()
    this.dlog('harvest spots', srcs)
    for (const src of srcs) {
      const spots = _.shuffle(src.spots)
      for (const spot of spots) {
        this.dlog('harvest spot', src, spot)
        const creeps = this.room.lookForAt(LOOK_CREEPS, spot)
        if (creeps.length) continue
        return this.taskHarvest(src, spot)
      }
    }
    return false
  }

  // `spot` is advisory only (as in the JS): the spot is picked below.
  taskHarvest (src?: Source | null, _spot?: RoomPosition) {
    if (!this.store.getFreeCapacity()) return false
    src = this.checkId('harvest', src)
    this.dlog('harvest', src)
    if (!src || !src.energy) return false

    const tmem = this.memory.task!
    let spot = lib.roomposFromMem(tmem.spot)
    this.dlog('harvest spot', spot)
    if (!spot) {
      // debug.warn(this, 'BAD SPOT')
      const where = this.moveRange(src)
      if (where) return where

      if (this.pos.isNearTo(src)) {
        spot = this.pos
      } else {
        const spots = _.shuffle(src.spots)
        for (const s of spots) {
          spot = s
          const creeps = this.room.lookForAt(LOOK_CREEPS, s)
          if (!creeps.length) break
        }
      }
      tmem.spot = spot || undefined
    }

    // Bumped onto another tile that still touches the source: adopt it rather
    // than walking back and bumping whoever took the old spot (farmer churn).
    if (spot && !this.pos.isEqualTo(spot) && this.pos.isNearTo(src)) {
      this.dlog('harvest adopt spot', this.pos)
      spot = this.pos
      tmem.spot = spot
    }

    // Close by with every tile of the source taken by someone else: give
    // the task up, so the next pick is a source with room (a second startup
    // waited 500 ticks behind the one tile of E6N7's east source).
    if (!this.pos.isNearTo(src) && this.pos.inRangeTo(src, 3)) {
      const room = _.any(src.spots, s => {
        const cs = this.room.lookForAt(LOOK_CREEPS, s)
        return !cs.length || cs[0].name === this.name
      })
      if (!room) return false
    }

    const where = spot ? this.movePos({pos: spot}) : false
    const err = this.harvest(src)
    if (err === OK) {
      this.intents.setWork(src, workEnergyOf(this, "harvest", src))
      this.dlog('harvest', where, err, src.energy)
      return src.energy
    }
    this.dlog('err', where, err)
    return where
  }

  taskCampSrcs () {
    const src = _.min(
      this.room.find(FIND_SOURCES),
      s => (s.ticksToRegeneration || 0) + s.energy)
    return this.taskCampSrc(src)
  }

  taskCampSrc (src?: Source | null) {
    if (this.store.energy) return false

    src = this.checkId('camp src', src)
    if (!src || src.energy) return false

    return this.moveNear(src)
  }
}
