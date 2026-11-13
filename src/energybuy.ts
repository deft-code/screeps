import * as debug from "debug";
import { getOrderById, marketDisabled } from "markethack";
import { affordable, energySellers, marketOrders, netPrice } from "ms.selloff";
import { energyValue, slowOf, trackOf, transferRate, tryGetSellOrderPrice } from "market";
import { isBlocked, isSuspect, planOf, terminalBusy, useTerminal } from "marketcfg";
import { kVeryGood, planResources, ruleForRoom } from "stockrules";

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
//
// buyPlanStock (below, Nov 2026) is the same buying generalised for a room
// on the startup market plan: each resource its plan lists, up to the
// rule's `stock`, under a cap from the tracker's fair buy.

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
    if (!terminalBusy(term) && space > 0) {
        const cap = have < floor / 2 || want <= 0 ? kMaxBid : Math.min(kMaxBid, want * kDealPremium);
        const order = _.find(energySellers(room.name), o => o.remainingAmount > 0);
        const net = order ? netPrice(order, room.name) : Infinity;
        if (order && net <= cap) {
            const byCredits = Math.floor(Game.market.credits / order.price);
            const amount = affordable(term, Math.min(kDealMax, space, order.remainingAmount, byCredits), order.roomName!);
            if (amount > 0) {
                const err = Game.market.deal(order.id, amount, room.name);
                if (err === OK) {
                    useTerminal(term);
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

// ---- the startup plan's own buying (Nov 2026)
//
// buyPlanStock(room, creditFloor, stockOf), every tick from the Startup
// mission for its room on the startup market plan (stockrules.ts kPlans;
// the trader leaves such a room alone): for every resource the room's plan
// lists (energy and the boost pad's XGH2O), while the room's stock
// (`stockOf`: storage + terminal, plus the pad's boost lab for the boost,
// optboost.ts padStock) is under the rule's `stock` boundary, the
// "standard amount", buy into the room's terminal the energybuy way, every
// kPace ticks:
//
//   - one standing buy order per resource, one kPlanBidStep over the best
//     bid of anyone else (at the cap with no other bid), never over the
//     cap; raised at once, lowered once filled or once the market is
//     kBidDrop under it; created for, and extended back up to, the
//     shortfall when what is left on it is under a fifth of that;
//   - with the terminal free this tick, one deal with the sell order
//     cheapest by its effective price (energy: price / (1 - transfer
//     rate); anything else: price plus the transfer energy at
//     market.energyValue) when that is within the cap, the order read
//     afresh first: at most the rule's chunk, the order, the terminal's
//     free space, the credits over the floor, and the shortfall (over
//     half the standard amount only the part of it the bid does not
//     already ask for).
//
// The bid is looked at whether or not anything is wanted: its price comes
// down with the cap, and it is cancelled while the resource is a suspect
// or the credits are under the floor (the fee already paid on what is
// left of it is lost). No order is created, extended or raised when its
// fee would take the credits under the floor. dropPlanBids cancels a
// room's bids when it leaves the plan.
//
// The cap: kPlanBuyMult x the tracker's fair buy (market.ts: the lower of
// the ask side's mid and slow, as the trader's), and the rule's `ceil`.
// Never a suspect resource (marketcfg), nothing off-market, nothing with
// credits under `creditFloor` (Startup's `creditFloor`), nothing a plan
// does not list, and never a sell.

// The startup room's buy cap as a multiple of fair buy: 1 - kVeryGood / 2,
// 0.925. A bit under fair buy, so it never pays the going rate, but above
// the 0.85 (1 - kVeryGood) the standard plan's trader pays in the stock
// band, which in a quiet book rarely fills: this room is buying what it
// needs to work, not trading, so it bids where sellers actually come.
export const kPlanBuyMult = 1 - kVeryGood / 2;
// The standing bid sits this fraction of the best other bid over it.
const kPlanBidStep = 0.01;
// MARKET_FEE of the engine: the share of an order's value charged when it
// is created, extended or raised.
const kMarketFee = 0.05;
// Most units one deal buys when the rule names no chunk.
const kPlanChunk = 5000;

interface PlanBuyRes {
    bid?: string
    bought?: number
    spent?: number
    last?: string
}

declare global {
    interface Memory {
        // Room -> resource -> the startup plan's buying (buyPlanStock).
        planbuy?: { [room: string]: { [res: string]: PlanBuyRes } }
    }
}

// Fair buy of `res` in credits (market.ts tracker, the ask side): the lower
// of mid and slow; undefined while either is unknown. Pricing it first
// keeps the tracker's sample fresh.
function fairBuy(res: ResourceConstant): number | undefined {
    tryGetSellOrderPrice(res);
    const t = trackOf(res, "sell");
    const slow = slowOf(t);
    if (t.mid === undefined || slow === undefined) return undefined;
    return Math.min(t.mid, slow) / 1000;
}

function myPlanBid(roomName: string, res: ResourceConstant, mem: PlanBuyRes): Order | undefined {
    let bid: Order | undefined = mem.bid ? Game.market.orders[mem.bid] : undefined;
    if (!bid) {
        bid = _.last(_.sortBy(_.filter(Game.market.orders, o => o.type === ORDER_BUY &&
            o.resourceType === res && o.roomName === roomName), o => o.price));
    }
    if (bid) mem.bid = bid.id;
    else delete mem.bid;
    return bid;
}

const nextPlanLook = new Map<string, number>();

// See above. Returns what it did this tick, joined, or null.
export function buyPlanStock(room: Room, creditFloor: number, stockOf: (room: Room, res: ResourceConstant) => number): string | null {
    if (marketDisabled()) return null;
    const plan = planOf(room.name);
    const list = planResources(plan);
    if (!list || !list.length) return null;
    const term = room.terminal;
    if (!term?.my || !term.isActive()) return null;
    if (Game.time < (nextPlanLook.get(room.name) || 0)) return null;
    nextPlanLook.set(room.name, Game.time + kPace);
    const all = Memory.planbuy = Memory.planbuy || {};
    const mems = all[room.name] = all[room.name] || {};
    const did: string[] = [];
    let dealt = false;
    for (const name of list) {
        const res = name as ResourceConstant;
        const mem = mems[res] = mems[res] || {};
        const note = (s: string) => {
            mem.last = `${s} (t${Game.time})`;
            did.push(`${res}: ${s}`);
        };
        const rule = ruleForRoom(res, room.name);
        const target = rule.stock;
        const have = stockOf(room, res);
        const mine = myPlanBid(room.name, res, mem);
        const credits = Game.market.credits;
        // The standing bid is answered for every look, wanted or not: one
        // left alone goes on filling under the credit floor, on a suspect
        // resource, or over a cap that has since come down.
        const stop = isSuspect(res) ? "suspect" : credits < creditFloor ? `credits under ${creditFloor}` : "";
        if (stop) {
            if (mine) {
                const err = Game.market.cancelOrder(mine.id);
                delete mem.bid;
                note(`bid cancelled (${stop}): ${err}`);
            } else {
                mem.last = `${stop}, not buying (t${Game.time})`;
            }
            continue;
        }
        const fair = fairBuy(res);
        if (fair === undefined) { mem.last = `no fair buy (t${Game.time})`; continue; }
        const cap = Math.floor(1000 * Math.min(kPlanBuyMult * fair, rule.ceil ?? Infinity)) / 1000;
        const wanted = !!target && have < target;
        const short = wanted ? target! - have : 0;
        // A fee is 5% of what an order is created, extended or raised by,
        // and comes out of the same credits the floor guards.
        const pays = (price: number, amount: number) => credits - kMarketFee * price * amount >= creditFloor;

        // The bid: one price change a look at most.
        let price = mine ? Math.min(mine.price, cap) : 0;
        let want = 0;
        if (wanted) {
            const top = _.find(marketOrders(ORDER_BUY, res, kPace), o => !Game.market.orders[o.id]);
            want = Math.floor(1000 * Math.min(cap, top ? top.price * (1 + kPlanBidStep) : cap)) / 1000;
        }
        if (mine) {
            if (want > price) {
                if (pays(want - price, mine.remainingAmount)) price = want;
            } else if (want > 0 && want < price && (mine.remainingAmount <= 0 || want < price * kBidDrop)) {
                price = want;
            }
            if (price > 0 && price !== mine.price) {
                const err = Game.market.changeOrderPrice(mine.id, price);
                note(`bid ${mine.price} -> ${price} (cap ${cap}): ${err}`);
            }
        }
        if (!wanted) continue;
        if (!mine) {
            if (want > 0 && pays(want, short)) {
                const err = Game.market.createOrder({ type: ORDER_BUY, resourceType: res, price: want, totalAmount: short, roomName: room.name });
                note(`bid created ${short} @${want} (cap ${cap}): ${err}`);
            }
        } else {
            const add = short - mine.remainingAmount;
            if (add >= short / 5 && add > 0 && pays(price, add)) {
                const err = Game.market.extendOrder(mine.id, add);
                note(`bid extended by ${add}: ${err}`);
            }
        }

        // A deal: one use of the terminal a tick. Over half the standard
        // amount the deals only buy what the bid does not already ask
        // for; under half the whole shortfall is dealt for, bid or no bid.
        const space = term.store.getFreeCapacity() - kTerminalSlack;
        if (dealt || terminalBusy(term) || space <= 0) continue;
        const asked = mine ? mine.remainingAmount : 0;
        const dealFor = have < target! / 2 ? short : short - asked;
        if (dealFor <= 0) continue;
        const energy = energyValue(room);
        const eff = (o: Order) => res === RESOURCE_ENERGY ? netPrice(o, room.name)
            : o.price + (o.roomName ? transferRate(room.name, o.roomName) * energy : 0);
        // Sorted here, for this room: energySellers keeps one sorted list
        // per cached book for whichever room asked first, and the home
        // room's buyEnergy must go on getting its own.
        const cached = _.find(_.sortBy(marketOrders(ORDER_SELL, res), eff), o => o.remainingAmount > 0 && !!o.roomName &&
            !Game.market.orders[o.id] && !isBlocked(res, o.roomName));
        if (!cached || eff(cached) > cap) continue;
        // The book is a cached copy up to 50 ticks old and a deal pays the
        // order's price as it stands: read the order itself before dealing.
        const order = getOrderById(cached.id);
        if (!order || !order.roomName || order.remainingAmount <= 0 || eff(order) > cap) {
            cached.remainingAmount = 0;
            continue;
        }
        const byCredits = Math.floor((credits - creditFloor) / order.price);
        const amount = affordable(term, Math.min(rule.chunk || kPlanChunk, dealFor, space, order.remainingAmount, byCredits), order.roomName);
        if (amount <= 0) continue;
        const err = Game.market.deal(order.id, amount, room.name);
        dealt = true;
        if (err === OK) {
            useTerminal(term);
            cached.remainingAmount = order.remainingAmount - amount;
            mem.bought = (mem.bought || 0) + amount;
            mem.spent = (mem.spent || 0) + amount * order.price;
        }
        note(`deal ${amount} @${order.price} (${eff(order).toFixed(2)} eff, cap ${cap}) <- ${order.roomName}: ${err}`);
    }
    if (did.length) debug.log("plan buy for", room.name, did.join("; "));
    return did.length ? did.join("; ") : null;
}

// The room leaves the plan (the boost switched off, the mission wound down
// or evolved): its standing bids are cancelled, or they would go on
// filling into its terminal with nobody answering for them, and the
// tallies go with them.
export function dropPlanBids(roomName: string) {
    const mems = Memory.planbuy?.[roomName];
    if (!mems) return;
    for (const res in mems) {
        const id = mems[res].bid;
        if (id && Game.market.orders[id]) {
            const err = Game.market.cancelOrder(id);
            debug.log("plan buy for", roomName, "cancelling the", res, "bid:", err);
        }
    }
    delete Memory.planbuy![roomName];
}

// One status part for the startup room's buying.
export function planBuyStatus(roomName: string): string {
    const mems = Memory.planbuy?.[roomName];
    if (!mems) return "";
    return _.map(mems, (mem, res) => {
        const bid = mem.bid ? Game.market.orders[mem.bid] : undefined;
        const order = bid ? ` bid:${bid.remainingAmount}@${bid.price}` : "";
        const bought = mem.bought ? ` dealt:${mem.bought} for ${Math.round(mem.spent || 0)}cr` : "";
        return ` buy ${res}[${order}${bought}${mem.last ? ` last:${mem.last}` : ""}]`;
    }).join("");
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
