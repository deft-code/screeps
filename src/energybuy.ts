import * as debug from "debug";
import { marketDisabled } from "markethack";
import { affordable, energySellers, marketOrders, netPrice } from "ms.selloff";

// Keep a room's energy above a floor by buying it: buyEnergy(room, floor),
// called every tick by a mission that drains the room (Startup feeding a
// new room with fedexes from its home). Nothing happens while the room's
// storage and terminal together hold `floor` or more, on a shard without a
// market, or without a terminal of ours.
//
// Below the floor, every kPace ticks:
//
//   - a standing buy order for the room is kept at kBidAmount units, one
//     step over the best bid of anyone else, never over kMaxBid, raised at
//     once and lowered once filled or once the market is 10% under it (sellers pay
//     the transfer of a buy order, so this is the cheap way in; the order
//     is extended back to kBidAmount each look, as Selloff's bid is);
//   - with the terminal off cooldown, one deal with the sell order that is
//     cheapest per unit gained (the buyer pays the transfer in energy), as
//     long as that net price is within kDealPremium of our bid; under half
//     the floor anything up to kMaxBid net is taken.
//
// The order is remembered in Memory.energybuy[room] and left to fill once
// the room is back over the floor; it is not cancelled.

const kPace = 10;
const kBidAmount = 50000;
const kBidStep = 1;
// The bid comes down when the best other bid is this far under it.
const kBidDrop = 0.9;
// Never pay more than this per unit, bid or net of a deal.
const kMaxBid = 150;
// A deal may cost this much more per unit gained than our standing bid.
const kDealPremium = 1.25;
// Most energy one deal buys.
const kDealMax = 20000;
// Leave the terminal this much free space.
const kTerminalSlack = 20000;

interface EnergyBuyMem {
    // Id of the buy order kept for the room.
    bid?: string
    // Last action, for status lines.
    last?: string
    // Energy bought by deals, and credits spent on them.
    bought?: number
    spent?: number
}

declare global {
    interface Memory {
        energybuy?: { [room: string]: EnergyBuyMem }
    }
}

const nextLook = new Map<string, number>();

// Energy in the room's storage and terminal.
export function roomEnergy(room: Room): number {
    return _.sum([room.storage, room.terminal], s => (s?.my && s.store.energy) || 0);
}

function myBid(roomName: string, mem: EnergyBuyMem): Order | undefined {
    let bid: Order | undefined = mem.bid ? Game.market.orders[mem.bid] : undefined;
    if (!bid) {
        bid = _.last(_.sortBy(_.filter(Game.market.orders, o => o.type === ORDER_BUY &&
            o.resourceType === RESOURCE_ENERGY && o.roomName === roomName), o => o.price));
    }
    if (bid) mem.bid = bid.id;
    else delete mem.bid;
    return bid;
}

// See the header. Returns what it did this tick, or null.
export function buyEnergy(room: Room, floor: number): string | null {
    if (marketDisabled()) return null;
    const term = room.terminal;
    if (!term?.my || !term.isActive()) return null;
    const have = roomEnergy(room);
    if (have >= floor) return null;
    if (Game.time < (nextLook.get(room.name) || 0)) return null;
    nextLook.set(room.name, Game.time + kPace);

    const all = Memory.energybuy = Memory.energybuy || {};
    const mem = all[room.name] = all[room.name] || {};

    // The bid.
    const mine = myBid(room.name, mem);
    const top = _.find(marketOrders(ORDER_BUY, RESOURCE_ENERGY, kPace), o => !Game.market.orders[o.id]);
    let want = mine ? mine.price : 0;
    if (top) want = Math.min(top.price + kBidStep, kMaxBid);
    let did: string | null = null;
    if (want > 0) {
        if (!mine) {
            const err = Game.market.createOrder({
                type: ORDER_BUY, resourceType: RESOURCE_ENERGY, price: want,
                totalAmount: kBidAmount, roomName: room.name,
            });
            did = `bid created ${kBidAmount} @${want}: ${err}`;
        } else {
            // Up at once; down once it has filled, or when the market has
            // dropped kBidDrop under it (a passing high bid must not leave
            // ours standing at its price).
            if (want > mine.price || (want < mine.price && (mine.remainingAmount <= 0 || want < mine.price * kBidDrop))) {
                const err = Game.market.changeOrderPrice(mine.id, want);
                did = `bid ${mine.price} -> ${want}: ${err}`;
            }
            const add = kBidAmount - mine.remainingAmount;
            if (add >= kBidAmount / 5) {
                const err = Game.market.extendOrder(mine.id, add);
                did = `${did ? did + "; " : ""}bid extended by ${add}: ${err}`;
            }
        }
    }

    // A deal.
    const space = term.store.getFreeCapacity() - kTerminalSlack;
    if (!term.cooldown && space > 0) {
        const cap = have < floor / 2 || want <= 0 ? kMaxBid : Math.min(kMaxBid, want * kDealPremium);
        const order = _.find(energySellers(room.name), o => o.remainingAmount > 0);
        const net = order ? netPrice(order, room.name) : Infinity;
        if (order && net <= cap) {
            const byCredits = Math.floor(Game.market.credits / order.price);
            const amount = affordable(term, Math.min(kDealMax, space, order.remainingAmount, byCredits), order.roomName!);
            if (amount > 0) {
                const err = Game.market.deal(order.id, amount, room.name);
                if (err === OK) {
                    order.remainingAmount -= amount;
                    mem.bought = (mem.bought || 0) + amount;
                    mem.spent = (mem.spent || 0) + amount * order.price;
                }
                did = `${did ? did + "; " : ""}deal ${amount} @${order.price} (${Math.round(net)} net) <- ${order.roomName}: ${err}`;
            }
        }
    }
    if (did) {
        mem.last = `${did} (t${Game.time}, room at ${have}/${floor})`;
        debug.log("energy for", room.name, mem.last);
    }
    return did;
}

// One line for a mission's status().
export function energyBuyStatus(roomName: string): string {
    const mem = Memory.energybuy?.[roomName];
    if (!mem) return "";
    const bid = mem.bid ? Game.market.orders[mem.bid] : undefined;
    const order = bid ? ` bid:${bid.remainingAmount}@${bid.price}` : "";
    const bought = mem.bought ? ` dealt:${mem.bought} for ${Math.round(mem.spent || 0)}cr` : "";
    return `${order}${bought}${mem.last ? ` last:[${mem.last}]` : ""}`;
}
