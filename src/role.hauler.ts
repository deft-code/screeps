import { injecter } from 'roomobj';
import { CreepHeal } from 'creep.heal';

// The base hauler (Hub/GlobalRespawn through job.hauler.ts's JobRole
// bridge): towers first, then the spawn pool, then drains source
// containers and the terminal into labs, towers, containers and storage.
// The ctrl creep the haulers of a room without a storage drop their loads
// beside (feedCtrl); piles within 2 of it are the controller's.
export function ctrlFed(room: Room): Creep | null {
  if (room.storage) return null
  return _.find(room.find(FIND_MY_CREEPS), c => /^ctrl[0-9]+$/.test(c.name) && !c.spawning) || null
}

@injecter(Creep)
export class CreepHauler extends CreepHeal {
  roleHauler () {
    let what = this.taskTask()
    if (what) return what

    if (!this.atTeam) return this.taskMoveFlag(this.team)

    if (this.room.storage && this.room.storage.storeCapacity &&
      this.ticksToLive < 2 * this.pos.getRangeTo(this.room.storage)) {
      return this.taskTransferStorage()
    }

    what = this.taskTransferTowers(200)
    if (what) return what

    if (this.room.energyFreeAvailable) {
      this.dlog('refill pools')
      // Sink containers feed upgraders: only touch them when nothing else
      // in the room (drops, tombstones, ruins, other structures) has energy.
      if (!this.store.energy) return this.taskDrainNear() || this.taskRecharge({ noSink: true }) || this.taskRecharge()
      return this.taskTransferPool()
    }

    if (this.store.getFreeCapacity()) {
      const fed = ctrlFed(this.room)
      what = this.taskPickupAny([], fed)
      if (what) return what

      // Only clear drains when we have significant space.
      // This prevents hauler thrashing.
      if (this.store.getFreeCapacity() > this.store.getUsedCapacity()) {
        const drains = _.filter(
            this.room.findStructs(STRUCTURE_TERMINAL, STRUCTURE_CONTAINER),
            (struct) => {
              switch (struct.structureType) {
                case STRUCTURE_TERMINAL:
                  return struct.energyDrain()
                case STRUCTURE_CONTAINER:
                  return struct.mode === 'src' && struct.store.energy
              }
              return false
            }) as (StructureTerminal | StructureContainer)[]

        const drain = this.pos.findClosestByRange(drains)
        this.dlog('hauler drain', drain)
        if (drain) return this.taskWithdraw(drain, RESOURCE_ENERGY)
      } else {
        this.dlog(`skipping drain; too full: ${this.store.energy}`)
      }
    }

    const nonE = this.store.getUsedCapacity() - this.store.energy
    if (nonE) return this.taskTransferMinerals()

    if (!this.store.energy) {
      if (this.room.storage && this.room.storage.store.energy > 100000) {
        return this.taskWithdraw(this.room.storage, RESOURCE_ENERGY)
      }
      return false
    }

    what = this.taskTransferTowers(750)
    if (what) return what

    const structs = _.shuffle(this.room.findStructs(
        STRUCTURE_CONTAINER, STRUCTURE_LAB, STRUCTURE_TERMINAL,
        STRUCTURE_TOWER, STRUCTURE_NUKER, STRUCTURE_POWER_SPAWN))

    for (let struct of structs) {
      switch (struct.structureType) {
        case STRUCTURE_CONTAINER:
          // Not a sink container with a link beside it: the link feeds
          // that spot. With E6N7's ctrl link built, a hauler still walked
          // 600 at a time to the old ctrl container 22 tiles off, 70
          // ticks a round, while the source container beside the storage
          // overflowed (tick 57790, 3 Dec 2026).
          if (struct.mode === 'sink' && struct.pos.findInRange(this.room.findStructs(STRUCTURE_LINK), 2).length) break
          if (struct.mode !== 'src' && struct.store.getFreeCapacity() > 500) {
            return this.taskTransfer(struct, RESOURCE_ENERGY)
          }
          break
        case STRUCTURE_TERMINAL:
          if (struct.energyFill()) {
            this.dlog(`hauler fill, ${struct}`)
            return this.taskTransfer(struct, RESOURCE_ENERGY)
          }
          break
        case STRUCTURE_TOWER:
        case STRUCTURE_LAB:
        case STRUCTURE_NUKER:
        case STRUCTURE_POWER_SPAWN:
          if ((struct.store as StoreDefinition).getFreeCapacity(RESOURCE_ENERGY)) return this.taskTransfer(struct, RESOURCE_ENERGY)
          break
      }
    }
    return this.taskTransferStorage() || this.feedCtrl()
  }

  // Refilling the pool: a source container that fills this hauler and is
  // no more than kDrainDetour tiles further than the storage goes first.
  // A busy spawn keeps the pool short every tick, so the drain branch
  // below is hardly reached and the haulers loaded at the storage beside
  // a source container that had lost its link: it filled to 2,000 in 600
  // ticks and the miner dropped the rest (E6N7, tick 57281, 3 Dec 2026).
  taskDrainNear () {
    const free = this.store.getFreeCapacity()
    const drains = _.filter(this.room.findStructs(STRUCTURE_CONTAINER),
        c => c.mode === 'src' && c.store.energy >= free)
    const drain = this.pos.findClosestByRange(drains)
    if (!drain) return false
    const storage = this.room.storage
    const kDrainDetour = 5
    if (storage && storage.store.energy &&
      this.pos.getRangeTo(drain) > this.pos.getRangeTo(storage) + kDrainDetour) return false
    return this.taskWithdraw(drain, RESOURCE_ENERGY)
  }

  // A room with no storage and nowhere else to put a load (1 Dec 2026):
  // carry it to the ctrl creep and drop it at its feet, where the ctrl
  // picks it up (job.ctrl.ts) and the startups building or upgrading there
  // recharge. In E6N7 the controller is a 35-tile walk round a wall band
  // from the nearer source: the haulers stood full beside a full spawn
  // while 100-carry startups fed the controller's container site 2.7
  // energy a tick and 4,000 lay in piles at the sources.
  feedCtrl () {
    if (this.room.storage || !this.store.energy) return false
    if (this.store.getFreeCapacity() > this.store.getUsedCapacity()) return false
    const ctrl = ctrlFed(this.room)
    if (!ctrl) return false
    if (this.pos.isNearTo(ctrl)) {
      return this.drop(RESOURCE_ENERGY) === OK && 'success'
    }
    return this.moveNear(ctrl)
  }

  taskTransferStorage () {
    if (!this.room.storage) return false
    const res = _.sample(_.keys(this.store)) as ResourceConstant
    if (!this.store[res]) return false
    return this.taskTransfer(this.room.storage, res)
  }

  afterHauler () {
    // Not the pile it just dropped for the ctrl (feedCtrl).
    const fed = ctrlFed(this.room)
    if (fed && this.pos.inRangeTo(fed, 2)) {
      // nothing to nom here
    } else if (this.room.terminal && this.room.terminal.my) {
      this.idleNomNom()
    } else {
      this.idleNom()
    }

    if (this.room.energyFreeAvailable) {
      this.idleRecharge({ noSink: true })
    } else {
      this.dlog('idle withdraw', this.idleWithdrawExtra())
    }

    this.idleTransferExtra()
    this.idleImmortal()
  }
}
