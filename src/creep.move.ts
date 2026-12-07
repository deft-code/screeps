import * as lib from 'lib';
import { injecter } from 'roomobj';
import { CreepRole } from 'creep.role';
import { errStr, dirStr } from 'debug';
import { defaultRewalker, Rewalker } from 'Rewalker';

type HasPos = { pos: RoomPosition };
type ObjPos = RoomPosition | HasPos;

// Walk options. Only `range` is read (the Rewalker plans the walk);
// allowHostile/ignoreCreeps are what the 2017 roles passed to the old mover.
export interface MoveOpts {
  range?: number
  allowHostile?: boolean
  ignoreCreeps?: boolean
}

const rewalker = defaultRewalker();

declare global {
  interface CreepMemory {
    // Walk keeper rooms on matrices without their keeper layer
    // (Rewalker walkTo/planWalk ignoreSK): a creep sent at the keepers.
    // Missing means false.
    rewalksk?: boolean
  }
}

// The walks of the 2017 roles go through the creep's MyCreep (Creep.t,
// creep.ts): moveDir and moveTarget call MyCreep.moveDir and MyCreep.walkTo,
// which record the move intent and pass the job's WalkOptions (rewalksk and
// the fighters' chase mode) to the Rewalker. Until 7 Nov 2026 moveTarget
// called the Rewalker itself with rewalksk alone.
@injecter(Creep)
export class CreepMove extends CreepRole {
  moveDir(dir: DirectionConstant) {
    return this.moveHelper(this.t.moveDir(dir), dir)
  }

  movePos(target: ObjPos, opts: any = {}) {
    opts = _.defaults(opts, { range: 0 })
    return this.moveTarget(target, opts)
  }

  moveNear(target: ObjPos, opts: any = {}) {
    opts = _.defaults(opts, { range: 1 })
    return this.moveTarget(target, opts)
  }

  moveRange(target: ObjPos, opts: any = {}) {
    opts = _.defaults(opts, { range: 3 })
    const what = this.moveTarget(target, opts)
    this.dlog(`moveRange ${what}`)
    return what
  }

  moveTarget(target: ObjPos, opts: MoveOpts & { range: number }) {
    const pos = lib.getPos(target);
    if (!pos) {
      this.dlog('moveTarget: no position', target);
      return false;
    }
    // MyCreep.walkTo records the step as the move intent (the record is
    // this creep's tick.intents).
    const ret = this.t.walkTo(pos, opts.range);
    switch (ret) {
      case ERR_TIRED:
      case ERR_BUSY:
        this.say(errStr(ret));
        // The error takes the move slot for the tick, as it always has, so
        // the rest of the role does not walk again this tick.
        this.intents.setMove(ret as unknown as DirectionConstant);
      // fallthrough

      case TOP:
      case TOP_LEFT:
      case LEFT:
      case BOTTOM_LEFT:
      case BOTTOM:
      case BOTTOM_RIGHT:
      case RIGHT:
      case TOP_RIGHT:
        return `move ${dirStr(ret as DirectionConstant)}@${pos}`;
      case OK:
        return false;
    }
    this.errlog(ret as ScreepsReturnCode, `Move Error!@${pos}`);
    return false;
  }

  moveHelper(err: ScreepsReturnCode, intent: any) {
    switch (err) {
      case ERR_TIRED:
      case ERR_BUSY:
        if (this.debug) this.say(errStr(err));
      // fallthrough
      case OK:
        this.intents.setMove(intent)
        return `move ${intent}`
    }
    this.dlog('Move Error!', err, intent)
    return false
  }

  movePeace(target: HasPos) {
    if (this.room.memory.tenemies) return false
    return this.moveRange(target)
  }

  moveBump(target: (HasPos & { id: string }) | null) {
    if (!target || !this.pos.isNearTo(target) || this.id === target.id) return false
    return this.moveDir(this.pos.getDirectionTo(target))
  }

  fleeHostiles() {
    if (!this.room.hostiles.length) return false

    if (this.hurts) return this.idleFlee(this.room.hostiles, 5)

    return this.idleFlee(this.room.hostiles, 3)
  }

  // Step away until every creep is at least `range` away; `range` may be a
  // per-creep function. The search stays in this room unless `maxRooms` is
  // more than 1: then a larger range can carry the flight over an exit,
  // through the Rewalker's matrices for the rooms beyond, never into a room
  // that costs as much as a hostile base to route through (its towers are
  // worse than whatever is being fled; a chaos in W23S4 fled into the
  // Nidoran base next door, Sept 2026).
  idleFlee(creeps: Creep[], range: number | ((c: Creep) => number), maxRooms = 1) {
    const rangeOf = typeof range === 'number' ? () => range : range
    const room = this.room
    const callback = (roomName: string) => {
      if (roomName !== room.name) {
        if (maxRooms > 1 && rewalker._getRoomCost(roomName) < Rewalker.routeCost.hostileClaimed) {
          return rewalker.getMatrix(roomName)
        }
        console.log('Unexpected room', roomName)
        return false
      }
      const mat = new PathFinder.CostMatrix()
      for (let struct of room.find(FIND_STRUCTURES)) {
        const p = struct.pos
        if (struct.structureType === STRUCTURE_ROAD) {
          mat.set(p.x, p.y, 1)
        } else if (struct.obstacle) {
          mat.set(p.x, p.y, 255)
        }
      }
      for (let pos of room.find(FIND_EXIT)) {
        mat.set(pos.x, pos.y, 6)
      }
      for (let creep of room.find(FIND_CREEPS)) {
        if (creep.name === this.name) continue
        mat.set(creep.pos.x, creep.pos.y, 20)
      }
      return mat
    }
    const ret = PathFinder.search(
      this.pos, _.map(creeps, creep => ({ pos: creep.pos, range: rangeOf(creep) })), {
      flee: true,
      maxRooms,
      roomCallback: callback
    })

    const next = _.first(ret.path)
    if (!next) return false

    return this.moveDir(this.pos.getDirectionTo(next))
  }

  idleRetreat(...parts: BodyPartConstant[]) {
    if (this.hurts < 100) return false
    if (this.hits > this.hurts) {
      for (const part of parts) {
        if (!this.partsByType.get(part)) continue;
        if (this.activeByType.get(part)) return false;
      }
    }
    this.dlog('retreating', this.hits, this.hurts, parts)
    return this.moveRange(this.home.controller!)
  }

  actionHospital() {
    if (this.hurts > 100 || (this.hurts > 0 && this.hits < 100)) {
      return this.moveRange(this.home.controller!)
    }
    return false
  }

  moveRoom(obj: HasPos | null, opts: MoveOpts = { range: 1 }) {
    if (!obj) return false
    const x = this.pos.x
    const y = this.pos.y
    if (obj.pos.roomName === this.room.name) {
      if (x === 0) {
        this.moveDir(RIGHT)
      } else if (x === 49) {
        this.moveDir(LEFT)
      } else if (y === 0) {
        this.moveDir(BOTTOM)
      } else if (y === 49) {
        this.moveDir(TOP)
      }
      this.dlog('moveRoom done')
      return false
    }

    const ox = obj.pos.x
    const oy = obj.pos.y
    const range = Math.max(1, Math.min(ox, oy, 49 - ox, 49 - oy) - 1)
    this.dlog('moveRoom', range, obj.pos.roomName, this.room)
    opts = _.defaults(opts, { range: range })
    return this.moveTarget(obj, opts as MoveOpts & { range: number })
  }

  // A controller is walked to within 3 (upgrade range), never range 1: a
  // controller walled in (Meta_ctrlwall; our own wall sites are obstacles
  // to the Rewalker) has no tile beside it, and the failed walk's
  // unrestricted fallback took pioneer0 from E6N7 into keeper room E5N6
  // to die (7 Dec 2026). Pioneers, farmers and the 2017 roles head for a
  // room by its controller this way.
  taskMoveRoom(obj: (RoomObject & _HasId) | null) {
    obj = this.checkId('move room', obj)
    if (obj instanceof StructureController) return this.moveRoom(obj, { range: 3 })
    return this.moveRoom(obj)
  }

  taskMoveFlag(flag: Flag | null, opts: MoveOpts = { range: 1 }) {
    flag = this.checkFlag('move flag', flag)
    return this.moveRoom(flag, opts)
  }

  moveSpot() {
    const where = this.memory.spot || this.role
    const p = this.teamRoom.getSpot(where)
    if (!p) return false;
    if (!this.pos.isEqualTo(p)) {
      this.dlog("moving to", p);
      return this.movePos(p)
    }
    return false
  }
}
