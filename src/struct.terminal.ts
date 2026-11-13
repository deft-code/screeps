import * as debug from 'debug';
import * as k from 'constants';
import { extender } from 'roomobj';
import { mineralPlan } from 'struct.lab';
import { legacyInfo } from 'market';
import { kStandardPlan, planOf } from 'marketcfg';

// Terminal helpers of the 2017 base. energyFill/energyDrain are the hauler's
// thresholds (live); the rest is the market automation of 2017-2020, dead
// since the `return` in main (docs/legacy-systems.md): `run` is exported
// but nothing calls it.

const kEnergyLow = 50000
const kEnergyHi = 60000
// A room off the standard market plan (a startup room with a boost pad,
// stockrules.ts kPlans) has no hub creep levelling storage and terminal,
// and what its terminal buys or is sent is meant for the storage: the
// terminal keeps only what its deals and sends cost. Haulers fill it under
// the low mark and drain it over the high one, and the Chemist carries
// what is over the low mark to the storage (job.chemist.ts).
const kPlanEnergyLow = 10000
const kPlanEnergyHi = 15000
const kMaxMineral = 35000
const kMaxEnergy = 100000

// Set this really high while market code is new
const kMinCredits = 4000000 // 100000

declare global {
  interface StructureTerminal {
    // requestMineral and autoBuy: types.d.ts
    energyFill(): boolean
    energyDrain(): boolean
    energyBand(): [number, number]
    energySpare(): boolean
    sell(resource: ResourceConstant, amount?: number, safe?: number): ScreepsReturnCode
    buy(resource: ResourceConstant, amount?: number, max?: number): ScreepsReturnCode
    safeBuy(resource: ResourceConstant, amount?: number): ScreepsReturnCode
    doBuy(orders: Order[], amount: number): ScreepsReturnCode
    deal(order: Order | string, amount?: number): ScreepsReturnCode
    buyOrder(resource: ResourceConstant, amount?: number): ScreepsReturnCode
    sellOrder(resource: ResourceConstant, amount?: number): ScreepsReturnCode | undefined
    order(type: ORDER_BUY | ORDER_SELL, resource: ResourceConstant, price: number, amount: number): ScreepsReturnCode
  }
}

@extender
class TerminalExtra extends StructureTerminal {
  // [fill under, drain over], by the room's market plan.
  energyBand(): [number, number] {
    return planOf(this.room.name) === kStandardPlan ? [kEnergyLow, kEnergyHi] : [kPlanEnergyLow, kPlanEnergyHi]
  }

  energyFill() {
    return this.store.energy < this.energyBand()[0]
  }

  // Whether a recharging creep may draw energy here (taskRechargeLimit):
  // always in a standard room, where the hub creep keeps the terminal
  // level; off the standard plan only what is over the low mark, which is
  // what the terminal's deals and sends are paid from.
  energySpare() {
    return planOf(this.room.name) === kStandardPlan || !this.energyFill()
  }

  energyDrain() {
    return this.store.energy > this.energyBand()[1]
  }

  sell(resource: ResourceConstant, amount = 1000, safe = -Infinity) {
    const orders = _.filter(
      Game.market.getAllOrders({ resourceType: resource }),
      o => !Game.market.orders[o.id] &&
        o.type === ORDER_BUY &&
        o.amount > 0 &&
        o.price > safe);

    const order = _.max(orders, o =>
      100000 * o.price + Game.market.calcTransactionCost(1000, this.room.name, o.roomName!))
    // Order might be -Infinity, but it will result in ERR_INVALID_ARGS

    return this.deal(order, amount)
  }

  buy(resource: ResourceConstant, amount = 1000, max = 5) {
    const orders = _.filter(
      Game.market.getAllOrders({ resourceType: resource }),
      o => !Game.market.orders[o.id] && o.type === ORDER_SELL && o.amount > 0 && o.price < max)
    return this.doBuy(orders, amount)
  }

  safeBuy(resource: ResourceConstant, amount = 1000) {
    const m = legacyInfo(resource)
    if (!m) return ERR_NOT_FOUND
    const max = (1.1 * m.sell99!) / 1000
    const orders = _.filter(
      Game.market.getAllOrders({ resourceType: resource }),
      o => !Game.market.orders[o.id] && o.type === ORDER_SELL && o.amount > 0 && o.price < max)
    return this.doBuy(orders, amount)
  }

  doBuy(orders: Order[], amount: number) {
    const order = _.min(orders, o =>
      100000 * o.price + Game.market.calcTransactionCost(1000, this.room.name, o.roomName!))
    // Order might be Infinity, but it will result in ERR_INVALID_ARGS

    return this.deal(order, amount)
  }

  // Deal `amount` of an order (or as much as fits / is held) and log it.
  // Returns the deal's result (the JS original returned the log's undefined).
  deal(order: Order | string, amount = 1000): ScreepsReturnCode {
    if (!_.isObject(order)) {
      // An id, or the -Infinity/Infinity of a _.max/_.min over no orders.
      const found = Game.market.getOrderById(String(order))
      if (!found) {
        this.room.dlog('bad order', order)
        return ERR_INVALID_ARGS
      }
      order = found
    }
    const o = order as Order
    const most = o.type === ORDER_SELL ? this.store.getFreeCapacity() : this.store[o.resourceType as ResourceConstant];
    const n = Math.min(o.amount, amount, most);
    const err = Game.market.deal(o.id, n, this.room.name)
    debug.log('delt', err, n, JSON.stringify(o));
    return err
  }

  buyOrder(resource: ResourceConstant, amount = 10000) {
    const m = legacyInfo(resource)
    if (!m) return ERR_NOT_FOUND
    const p = Math.min(Math.max(m.buy! + 1, m.buy95!), Math.round(1.1 * m.buy99!))
    return this.order(ORDER_BUY, resource, p, amount)
  }

  sellOrder(resource: ResourceConstant, amount = 10000) {
    const m = legacyInfo(resource)
    if (!m || !m.sell) {
      this.room.dlog('Bad market', resource, amount)
      return
    }
    // 2020-05-20
    // TODO temporary hack to manipulate energy price.
    if (resource === RESOURCE_ENERGY) {
      const mbuy = Math.min(m.buy99!, m.buy95!);
      const eprice = mbuy / 1.7; // assume ~30 dist will cost .7 energy to actually sell my energy.
      const eso = eprice * 1.1; // cover the market tax + some fudge
      return this.order(ORDER_SELL, resource, eso, amount)
    }
    const p = Math.max(Math.min(m.sell - 1, m.sell95!), Math.round(0.9 * m.sell99!))
    return this.order(ORDER_SELL, resource, p, amount)
  }

  // Create or adjust our order of `type` for `resource` at `price`
  // (milli-credits) for `amount`.
  order(type: ORDER_BUY | ORDER_SELL, resource: ResourceConstant, price: number, amount: number): ScreepsReturnCode {
    let myOrder: Order | undefined;
    if (resource === RESOURCE_ENERGY || type === ORDER_SELL) {
      myOrder = _.find(
        Game.market.orders,
        o =>
          o.roomName === this.pos.roomName &&
          o.type === type &&
          o.resourceType === resource)

    } else {
      myOrder = _.find(
        Game.market.orders,
        o =>
          Game.map.getRoomLinearDistance(o.roomName!, this.room.name, true) < 10 &&
          o.type === type &&
          o.resourceType === resource)
    }

    if (myOrder) {
      const op = Math.round(myOrder.price * 1000)
      const dp = Math.abs(op - price)
      if (price < 10 * dp) {
        const err = Game.market.changeOrderPrice(myOrder.id, price / 1000)
        this.room.log(`Updating price:'${err}' to ${price} on ${JSON.stringify(myOrder)}`)
        if (err !== OK) {
          return err
        }
      }
      if (2 * myOrder.remainingAmount < amount) {
        const err = Game.market.extendOrder(myOrder.id, amount - myOrder.remainingAmount)
        this.room.log('Updating amount', debug.errStr(err), amount, JSON.stringify(myOrder));
        if (err !== OK) {
          return err
        }
      }
      return OK
    }

    const err = Game.market.createOrder({ type, resourceType: resource, price: price / 1000, totalAmount: amount, roomName: this.room.name })
    this.room.log(`Creating order:${debug.errStr(err)} ${resource} ${price}x${amount}`)
    return err
  }

  autoBuy(mineral: ResourceConstant) {
    if (!_.contains(k.CoreMinerals, mineral)) return false
    if (Game.market.credits < kMinCredits) return false
    const err = this.safeBuy(mineral)
    //this.room.errlog(err, 'AUTOBUY', mineral);
    if (err === ERR_FULL) {
      return err;
    }
    return this.buyOrder(mineral)
  }

  // Ask the fullest other terminal for up to `max` of `mineral`; the sender's
  // room name, or false when none has 200+ spare.
  requestMineral(mineral: ResourceConstant, max = 1200): string | false {
    const terminals: StructureTerminal[] = _.filter(Game.terminals,
      t => !t.cooldown && t.id !== this.id && t.store[mineral] > 200)
    if (terminals.length === 0) return false

    const best = _.max(terminals, t => t.store[mineral])
    const num = Math.min(max, Math.floor(best.store[mineral] / 2))
    const err = best.send(mineral, num, this.room.name)
    this.room.errlog(err, `Terminal send: ${best.room.name} ${mineral}x${num}`)
    return best.room.name
  }
}

function mineralBalance() {
  let autobuy = true;
  const terminals = _.shuffle(Game.terminals)
  const baseBoosts = _.map(mineralPlan(), e => e[0]);
  for (const t of terminals) {
    if (t.store.getUsedCapacity() > 250000) continue
    const rs = _.shuffle(_.uniq(_.map(t.room.findStructs(STRUCTURE_LAB), l => l.planType))).concat(baseBoosts);

    for (const r of rs) {
      if (!r) continue
      if (t.store[r] > 100) continue
      const ret = t.requestMineral(r)
      //t.room.log("request ret", ret, r, rs);
      if (ret) return ret
      if (autobuy) {
        const err = t.autoBuy(r);
        if (err !== false) t.room.errlog(err, "autobuying", r);
        autobuy = err != ERR_FULL;
      }
    }
  }
  return false
}

function sellAlloy() {
  const ts = _.shuffle(Game.terminals);
  for (const t of ts) {
    if (t.cooldown) continue;
    if (t.store[RESOURCE_ALLOY] < 200) continue;
    const ret = t.sell(RESOURCE_ALLOY, 500, 2.5);
    if (ret === OK) {
      return true;
    }
  }
  return false;
}

function sellMetal() {
  const ts = _.shuffle(Game.terminals);
  for (const t of ts) {
    if (t.cooldown) continue;
    if (t.store[RESOURCE_METAL] < 2000) continue;
    const ret = t.sell(RESOURCE_METAL, 500, 2.5);
    if (ret === OK) {
      return true;
    }
  }
  return false;
}

function sellOff() {
  const ts = _.shuffle(Game.terminals)
  for (const t of ts) {
    if (t.cooldown) continue
    if (t.store.getUsedCapacity() < 150000) continue
    const rs = _.shuffle(_.keys(t.store)) as ResourceConstant[]
    t.room.dlog('resources', rs)
    for (const r of rs) {
      if (r === RESOURCE_POWER) continue

      if (t.store[r] < kMaxMineral) continue
      if (r === RESOURCE_ENERGY && t.store[r] < kMaxEnergy) continue
      t.sellOrder(r)
      if (t.store.energy > 1000) {
        if (t.sell(r) === OK) {
          t.room.log('auto sale!', r)
          return 'sell:' + r
        }
      }
    }
  }
  return false
}

function energyBalance() {
  const max = _.max(Game.terminals, t => t.store.energy)
  // debug.log('max', max.room, max.store.energy)
  const send = _.find(Game.terminals, t =>
    t.store.energy >= max.store.energy - 10000 &&
    t.store.energy > 15000 &&
    !t.cooldown)
  if (!send) return false
  // debug.log('send', send.room, send.store.energy)

  const recv = _.find(Game.terminals, t =>
    send.store.energy - t.store.energy > 10000 &&
    t.store.getFreeCapacity() > 1 &&
    t.store.getFreeCapacity() >= t.store.energy)
  if (!recv) return false
  const delta = (send.store.energy - recv.store.energy) / 3
  const amount = Math.floor(Math.min(delta, recv.store.getFreeCapacity() / 2))
  // debug.log('recv', recv.room, recv.store.energy, delta, amount)
  const err = send.send(RESOURCE_ENERGY, amount, recv.room.name)
  debug.log('BALANCED', debug.errStr(err), send.room.name, recv.room.name, amount)
  return err === OK
}

function cleanup() {
  const n = _.size(Game.market.orders)
  if (n < MARKET_MAX_ORDERS - 1) return false
  const done = _.filter(Game.market.orders, o => o.remainingAmount <= 0)
  if (done.length) {
    debug.log(`Cleaning up ${done.length} orders`)
    for (const order of done) {
      debug.errlog(Game.market.cancelOrder(order.id), 'bad cancel', JSON.stringify(order));
    }
  } else {
    const o = _.sample(Game.market.orders);
    debug.errlog(Game.market.cancelOrder(o.id), JSON.stringify(o));
  }
  return true
}

function energySell() {
  const send = _.find(Game.terminals, t => t.store.energy > 70000 && !t.cooldown && t.room.storage && t.room.storage.store.energy > 500000);
  if (!send) return false;
  send.sellOrder(RESOURCE_ENERGY);
  if (send.sell(RESOURCE_ENERGY, 5000) === OK) {
    send.room.log('auto energy sale!')
    return 'sell: energy';
  }
  return true;
}

export function run() {
  cleanup() ||
    mineralBalance() ||
    energyBalance() ||
    energySell() ||
    sellAlloy() ||
    sellMetal() ||
    sellOff()
}
