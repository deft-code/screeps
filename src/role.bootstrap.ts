import { injecter } from 'roomobj';
import { CreepHeal } from 'creep.heal';
import { LegacyRet } from 'Tasker';

// The room bootstrap worker: `startup` (GlobalRespawn, job.startup.ts),
// `pioneer` (Startup, job.pioneer.ts), `graffiti` (Kraken, job.graffiti.ts)
// and `reboot` (role.reboot.ts) all run
// roleBootstrap: harvest, fill, build, repair, upgrade. taskRechargeHarvest
// is also the worker's, paver's and upgrader's recharge.

declare global {
  interface Creep {
    roleBootstrap(): LegacyRet
    afterBootstrap(): void
    taskRechargeHarvest(): LegacyRet
  }
}

@injecter(Creep)
export class CreepBootstrap extends CreepHeal {
  roleStartup() { return this.roleBootstrap() }
  afterStartup() { return this.afterBootstrap() }
  // Pioneer (job.pioneer.ts): a startup for another room, laid by ms.startup.ts.
  rolePioneer() { return this.roleBootstrap() }
  afterPioneer() { return this.afterBootstrap() }
  // Graffiti (job.graffiti.ts): a small pioneer for the Kraken's walls.
  roleGraffiti() { return this.roleBootstrap() }
  afterGraffiti() { return this.afterBootstrap() }

  roleBootstrap() {
    let what = this.idleEmergencyUpgrade() || this.taskTask()
    if (what) return what

    if (!this.atHome) {
      // `home` falls back to the current room without vision of memory.home,
      // which parked pioneers on the wrong controller; head for the room itself.
      const home = Game.rooms[this.memory.home!]
      if (home && home.controller) return this.taskMoveRoom(home.controller)
      return this.moveRoom({ pos: new RoomPosition(25, 25, this.memory.home!) })
    }

    // Upgrading from what the haulers bring (1 Dec 2026): E6N7's controller
    // is a 35-tile walk from the nearer source, and a startup that went
    // back for every 100 energy spent its life walking. With a hauler in
    // the room and nothing but roads to build, a startup near the
    // controller takes from the container or the piles there and upgrades.
    const feed = this.ctrlFeed()
    if (feed) {
      if (this.store.energy) return this.taskUpgradeRoom()
      what = feed instanceof Resource ? this.taskPickup(feed) : this.taskWithdraw(feed, RESOURCE_ENERGY)
      if (what) return what
    }

    if (!this.store.energy) {
      what = this.taskRechargeHarvest()
      if (what) return what
    }

    // Only in a room we own: a pioneer sent ahead of the claim (ms.startup.ts)
    // cannot upgrade, and returning here would keep it from ever building.
    const ctrl = this.home.controller
    // With a spawn short of energy the spawn comes first (1 Dec 2026): a
    // fresh room's spawn makes one creep per 300 ticks by itself, and every
    // startup's first loads walked past it to the controller (47 tiles in
    // E6N7) while the eggs behind it waited.
    const pool = this.room.energyAvailable < this.room.energyCapacityAvailable
    if (ctrl && ctrl.my && ctrl.level < 2 && !pool) {
      this.dlog('controller override')
      return this.taskUpgradeRoom()
    }

    return this.taskTransferTowers(100) ||
      (this.room.assaulters.length && this.taskTransferTowers(400)) ||
      this.taskTransferPool() ||
      this.taskBuildStructs(STRUCTURE_TOWER) ||
      this.taskTurtleMode() ||
      // Capacity before roads (1 Dec 2026): taskBuildOrdered starts with
      // the roads, and a swamp road is 1500 energy, three RCL2 extensions.
      this.taskBuildStructs(STRUCTURE_SPAWN) ||
      this.taskBuildStructs(STRUCTURE_EXTENSION) ||
      this.taskBuildStructs(STRUCTURE_CONTAINER) ||
      this.taskBuildOrdered() ||
      this.taskRepairOrdered() ||
      this.taskUpgradeRoom() ||
      this.taskCampSrcs()
  }

  // The container or pile near our controller a startup standing there
  // upgrades from, or null when it should carry on as a generalist.
  ctrlFeed(): StructureContainer | Resource | null {
    const ctrl = this.room.controller
    if (!ctrl || !ctrl.my || ctrl.level >= 8 || !this.pos.inRangeTo(ctrl, 6)) return null
    if (this.room.storage || this.room.hostiles.length) return null
    if (!_.any(this.room.find(FIND_MY_CREEPS), c => /^hauler[0-9]+$/.test(c.name))) return null
    if (_.any(this.room.find(FIND_MY_CONSTRUCTION_SITES), s => s.structureType !== STRUCTURE_ROAD)) return null
    const cont = _.find(this.room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[],
      c => c.pos.inRangeTo(ctrl, 4) && c.store.energy >= 50)
    if (cont) return cont
    return _.find(ctrl.pos.findInRange(FIND_DROPPED_RESOURCES, 5),
      r => r.resourceType === RESOURCE_ENERGY && r.amount >= 50) || null
  }

  taskRechargeHarvest() {
    // Don't drain Srcs if we're under attack
    if (this.room.memory.thostiles && _.any(this.room.findStructs(STRUCTURE_TOWER), s => s.store.getFreeCapacity(RESOURCE_ENERGY))) {
      return this.taskRechargeLimit(1) ||
        this.taskHarvestSpots()
    }
    return this.taskRechargeLimit(this.store.getFreeCapacity() / 3) ||
      this.taskHarvestSpots() ||
      this.taskRechargeLimit(1)
  }

  afterBootstrap() {
    // (A flag-team branch that dumped energy away from the team was behind
    // an `if (true || ...)` here; gone.)
    this.idleNom()
    this.idleRecharge()
    this.idleTransferExtra()
    // This drains all energy on Storage and prevents extension filling
    // this.idleBuild() || this.idleRepairAny()

    if (this.store.getUsedCapacity() > this.store.getFreeCapacity()) {
      // Below RCL3 no road is built in passing (1 Dec 2026): in E6N7 two
      // startups stood on a source for 500 ticks, building the swamp road
      // site beside it faster than they mined (10 a tick against 4), never
      // full, never leaving, the second with no tile on the source at all.
      if ((this.room.controller?.level || 0) < 3) {
        const site = _.find(this.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 3), s => s.structureType !== STRUCTURE_ROAD)
        if (site && this.intents.canWork()) this.goBuild(site, false)
      } else {
        this.idleBuild() || this.idleRepairAny() || this.idleUpgrade()
      }
    }
    this.idleHarvest()
  }
}
