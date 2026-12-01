import { register, Priority, Service } from "process";
import * as debug from "debug";
import { terminalConnected } from "season12";
import { factoryReserved } from "factoryplan";
import { terminalBusy, useTerminal } from "marketcfg";

// NpcSell: Season 12's score (season12/rules.md). The season's market holds
// only NPC orders; every unit of a commodity sold into an NPC trader's buy
// order scores, a higher-level commodity more, and a trader deals only with
// terminals the terminal network joins to its room this tick. This service
// is that sale, and the purchase of minerals from NPC sell orders when a
// room is told to keep a stock of one.
//
//   scheduleService('NpcSell')            every room of ours with a terminal
//   getService('NpcSell').status()        per room: what it would sell, the best bid in reach, what is cut off
//   getService('NpcSell').dry = true      look, deal nothing (persisted; null = deal)
//   getService('NpcSell').hold('wire')    never sell this (hold('wire', false) lifts it)
//   getService('NpcSell').allow('utrium_bar')   sell a resource outside the default set (allow(res, false) lifts it)
//   getService('NpcSell').keep('switch', 500)   hold this much back in every room (0 = none)
//   getService('NpcSell').buy('L', 6000, 2)     keep 6000 of L in every terminal room by NPC sell orders at 2 credits or under (buy('L') drops it)
//   getService('NpcSell').floor = 0.5     no sale under this price (credits a unit; null = any)
//
// What is sold by default: the factory products that are ends in themselves
// (the four regional chains and composite, crystal, liquid), most valuable
// level first, never an input of the room's FactoryPlan (factoryReserved).
// Bars and batteries are compressed minerals and energy, the labs' and the
// factory's own stock, so they go only by allow(). One deal a terminal a
// tick (a deal puts it on cooldown), ten a tick in all (the engine's cap).
// Among the buy orders in reach the best price wins, then the nearer room
// (the transfer energy is ours to pay). Where several players hit one order
// in a tick the engine serves the nearest terminal first, so a sale is
// booked the tick after, from what left the terminal.
//
// Idle off the seasonal shard: shard2's market belongs to the Trader.

type Lot = { res: ResourceConstant, amount: number, price: number, to: string, order: string, buy?: boolean };
type Pending = Lot & { room: string, before: number, at: number };

type NpcSellMemory = {
    dry?: boolean
    floor?: number
    hold?: string[]
    allow?: string[]
    keep?: { [res: string]: number }
    buy?: { [res: string]: { stock: number, max: number } }
    pending?: { [room: string]: Pending }
    sold?: { [res: string]: number }
    bought?: { [res: string]: number }
    earned?: number
    spent?: number
    missed?: number
    last?: string[]
};

declare global {
    interface Memory {
        npcsell?: NpcSellMemory
    }
}

// The engine's cap on deals in one tick (screeps/engine market.js).
const kDealsPerTick = 10;
// Fills remembered for status().
const kLastKept = 20;
// A terminal that found nothing to deal looks again after this many ticks
// (the order scan is the cost; a deal's own cooldown is 10).
const kRest = 10;
const kLogPace = 100;

// The compressed forms: not sold unless allowed.
const kCompressed = new Set<string>([
    RESOURCE_UTRIUM_BAR, RESOURCE_LEMERGIUM_BAR, RESOURCE_ZYNTHIUM_BAR, RESOURCE_KEANIUM_BAR,
    RESOURCE_GHODIUM_MELT, RESOURCE_OXIDANT, RESOURCE_REDUCTANT, RESOURCE_PURIFIER, RESOURCE_BATTERY,
]);

function commodityLevel(res: string): number {
    const recipe = (COMMODITIES as { [res: string]: { level?: number } })[res];
    return recipe ? recipe.level || 0 : -1;
}

// A factory product that is not a mineral, energy or a compressed form.
function isProduct(res: string): boolean {
    if (commodityLevel(res) < 0 || kCompressed.has(res)) return false;
    return res.length > 1 && res !== RESOURCE_ENERGY;
}

// Units of an order our terminals took earlier this tick: two rooms that
// pick one small order would otherwise both deal on it and one would miss.
let takenTick = -1;
let taken = new Map<string, number>();
function take(orderId: string, amount: number) {
    if (takenTick !== Game.time) {
        takenTick = Game.time;
        taken = new Map();
    }
    taken.set(orderId, (taken.get(orderId) || 0) + amount);
}

// What an order still takes: `amount` is what can trade now, and for a
// player's order it can be under `remainingAmount` (NPC orders show both
// the same); less what we dealt on it this tick.
function left(o: Order): number {
    const used = takenTick === Game.time ? taken.get(o.id) || 0 : 0;
    return Math.min(o.amount, o.remainingAmount ?? o.amount) - used;
}

function seasonMarket(): boolean {
    return Game.shard.name === "shardSeason";
}

@register
export class NpcSell extends Service {
    // What each room did or why not, for status(); heap.
    notes = new Map<string, string>();
    // Rooms resting after a scan that found no deal: room -> tick to look again.
    rest = new Map<string, number>();
    tickDeals = 0;
    dealTick = -1;

    get memory(): NpcSellMemory {
        return Memory.npcsell = Memory.npcsell || {};
    }

    get dry(): boolean | null {
        return this.memory.dry || null;
    }
    set dry(on: boolean | null) {
        if (on) this.memory.dry = true; else delete this.memory.dry;
    }

    get floor(): number | null {
        return this.memory.floor ?? null;
    }
    set floor(price: number | null) {
        if (price && price > 0) this.memory.floor = price; else delete this.memory.floor;
    }

    private toggle(key: "hold" | "allow", res: string, on: boolean): string {
        const list = this.memory[key] = this.memory[key] || [];
        _.pull(list, res);
        if (on) list.push(res);
        return `${key}: ${list.join(", ") || "none"}`;
    }

    hold(res: string, on = true): string {
        return this.toggle("hold", res, on);
    }

    allow(res: string, on = true): string {
        return this.toggle("allow", res, on);
    }

    keep(res: string, amount: number): string {
        const keep = this.memory.keep = this.memory.keep || {};
        if (amount > 0) keep[res] = amount; else delete keep[res];
        return `keep: ${JSON.stringify(keep)}`;
    }

    buy(res: string, stock?: number, max?: number): string {
        const buy = this.memory.buy = this.memory.buy || {};
        if (stock && stock > 0 && max && max > 0) buy[res] = { stock, max }; else delete buy[res];
        return `buy: ${JSON.stringify(buy)}`;
    }

    sellable(roomName: string, res: string): boolean {
        const mem = this.memory;
        if (_.contains(mem.hold || [], res)) return false;
        if (!isProduct(res) && !_.contains(mem.allow || [], res)) return false;
        return !factoryReserved(roomName, res);
    }

    // The units of `res` the room's terminal may sell now.
    spare(term: StructureTerminal, res: ResourceConstant): number {
        return Math.max(0, (term.store[res] || 0) - (this.memory.keep?.[res] || 0));
    }

    terminals(): StructureTerminal[] {
        const out: StructureTerminal[] = [];
        for (const room of _.values<Room>(Game.rooms)) {
            const term = room.terminal;
            if (room.controller?.my && term?.my && term.isActive()) out.push(term);
        }
        return out;
    }

    // The most `amount` the terminal's energy pays the transfer of.
    affordable(term: StructureTerminal, amount: number, to: string, res: ResourceConstant): number {
        if (amount <= 0) return 0;
        const energy = term.store.energy;
        const cost = Game.market.calcTransactionCost(amount, term.room.name, to);
        if (cost <= energy) return amount;
        if (energy <= 0) return 0;
        return Math.floor(amount * energy / cost);
    }

    // The sale the terminal should make now: the highest-level sellable
    // resource with a buy order in reach, at that order's best price.
    pickSale(term: StructureTerminal, bids: Order[]): Lot | string {
        const room = term.room.name;
        const floor = this.memory.floor || 0;
        const stock = (Object.keys(term.store) as ResourceConstant[])
            .filter(res => this.sellable(room, res) && this.spare(term, res) > 0);
        if (!stock.length) return "nothing to sell";
        let cut = 0;
        let cheap = 0;
        let broke = 0;
        for (const res of _.sortBy(stock, r => -commodityLevel(r))) {
            const book = bids.filter(o => o.resourceType === res && left(o) > 0 && o.roomName);
            if (!book.length) continue;
            const reach = book.filter(o => terminalConnected(room, o.roomName!));
            if (!reach.length) { cut++; continue; }
            const priced = reach.filter(o => o.price >= floor);
            if (!priced.length) { cheap++; continue; }
            const far = (o: Order) => Game.map.getRoomLinearDistance(room, o.roomName!);
            const best = priced.slice().sort((a, b) => b.price - a.price || far(a) - far(b))[0];
            const amount = this.affordable(term, Math.min(this.spare(term, res), left(best)), best.roomName!, res);
            if (amount <= 0) { broke++; continue; }
            return { res, amount, price: best.price, to: best.roomName!, order: best.id };
        }
        if (cut) return `NO PATH to the buyers of ${cut} resource(s)`;
        if (broke) return "no energy for the transfer";
        if (cheap) return `bids under the floor ${floor}`;
        return "no buy order for what it holds";
    }

    // The purchase the terminal should make now, from the buy() list.
    pickBuy(term: StructureTerminal, asks: Order[]): Lot | null {
        const room = term.room;
        for (const [res, rule] of Object.entries(this.memory.buy || {})) {
            const have = (term.store[res as ResourceConstant] || 0) + (room.storage?.store[res as ResourceConstant] || 0);
            const short = rule.stock - have;
            if (short <= 0) continue;
            const reach = asks.filter(o => o.resourceType === res && left(o) > 0 && o.roomName &&
                o.price <= rule.max && terminalConnected(room.name, o.roomName));
            if (!reach.length) continue;
            const far = (o: Order) => Game.map.getRoomLinearDistance(room.name, o.roomName!);
            const best = reach.slice().sort((a, b) => a.price - b.price || far(a) - far(b))[0];
            const money = Math.floor(Game.market.credits / best.price);
            const fits = term.store.getFreeCapacity(res as ResourceConstant) || 0;
            // The buyer pays the transfer too: the lot its energy covers.
            const amount = this.affordable(term, Math.min(short, left(best), money, fits), best.roomName!, res as ResourceConstant);
            if (amount <= 0) continue;
            return { res: res as ResourceConstant, amount, price: best.price, to: best.roomName!, order: best.id, buy: true };
        }
        return null;
    }

    // Book last tick's deal of the room from what its terminal holds now.
    settle(term: StructureTerminal) {
        const mem = this.memory;
        const p = mem.pending?.[term.room.name];
        if (!p || p.at >= Game.time) return;
        delete mem.pending![term.room.name];
        const now = term.store[p.res] || 0;
        const moved = p.buy ? now - p.before : p.before - now;
        const line = `${Game.time} ${p.room} ${p.buy ? "bought" : "sold"} ${Math.max(0, moved)}/${p.amount} ${p.res} @${p.price} ${p.buy ? "from" : "to"} ${p.to}`;
        if (moved <= 0) {
            mem.missed = (mem.missed || 0) + 1;
            debug.log(this.name, "deal did not happen:", line);
        } else if (p.buy) {
            mem.bought = mem.bought || {};
            mem.bought[p.res] = (mem.bought[p.res] || 0) + moved;
            mem.spent = (mem.spent || 0) + moved * p.price;
        } else {
            mem.sold = mem.sold || {};
            mem.sold[p.res] = (mem.sold[p.res] || 0) + moved;
            mem.earned = (mem.earned || 0) + moved * p.price;
        }
        const last = mem.last = mem.last || [];
        last.push(line);
        if (last.length > kLastKept) last.splice(0, last.length - kLastKept);
    }

    deal(term: StructureTerminal, lot: Lot): boolean {
        const room = term.room.name;
        const what = `${lot.buy ? "buy" : "sell"} ${lot.amount} ${lot.res} @${lot.price} ${lot.buy ? "from" : "to"} ${lot.to}`;
        if (this.memory.dry) {
            this.notes.set(room, "dry: would " + what);
            this.rest.set(room, Game.time + kRest);
            return false;
        }
        const err = Game.market.deal(lot.order, lot.amount, room);
        if (err !== OK) {
            this.rest.set(room, Game.time + kRest);
            this.notes.set(room, `deal failed ${err}: ${what}`);
            if (Game.time % kLogPace === 0) debug.log(this.name, room, "deal failed", err, what);
            return false;
        }
        useTerminal(term);
        take(lot.order, lot.amount);
        this.tickDeals++;
        const pending = this.memory.pending = this.memory.pending || {};
        pending[room] = { ...lot, room, before: term.store[lot.res] || 0, at: Game.time };
        this.notes.set(room, what);
        debug.log(this.name, room, what);
        return true;
    }

    run(): Priority {
        if (!seasonMarket()) return "late";
        if (this.dealTick !== Game.time) {
            this.dealTick = Game.time;
            this.tickDeals = 0;
        }
        const terms = this.terminals();
        for (const term of terms) this.settle(term);
        const ready = terms.filter(t => !terminalBusy(t) && (this.rest.get(t.room.name) || 0) <= Game.time);
        if (!ready.length) return "low";
        // A room with nothing to sell and nothing to buy costs no order scan.
        const buying = !_.isEmpty(this.memory.buy);
        const wants = ready.filter(t => buying ||
            (Object.keys(t.store) as ResourceConstant[]).some(res => this.sellable(t.room.name, res) && this.spare(t, res) > 0));
        for (const t of ready) if (!_.contains(wants, t)) this.notes.set(t.room.name, "nothing to sell");
        if (!wants.length) return "low";

        const orders = Game.market.getAllOrders();
        const bids = orders.filter(o => o.type === ORDER_BUY);
        const asks = buying ? orders.filter(o => o.type === ORDER_SELL) : [];
        for (const term of wants) {
            if (this.tickDeals >= kDealsPerTick) break;
            const sale = this.pickSale(term, bids);
            if (typeof sale !== "string") {
                this.deal(term, sale);
                continue;
            }
            const purchase = buying ? this.pickBuy(term, asks) : null;
            if (purchase) {
                this.deal(term, purchase);
                continue;
            }
            this.notes.set(term.room.name, sale);
            this.rest.set(term.room.name, Game.time + kRest);
        }
        return "low";
    }

    status(): string {
        const mem = this.memory;
        const lines = [super.status() +
            ` ${seasonMarket() ? "" : "IDLE (not the seasonal shard) "}${mem.dry ? "DRY " : ""}credits:${Math.floor(Game.market.credits)}` +
            ` earned:${Math.floor(mem.earned || 0)} spent:${Math.floor(mem.spent || 0)} missed:${mem.missed || 0}` +
            ` floor:${mem.floor || "-"} hold:[${(mem.hold || []).join(",")}] allow:[${(mem.allow || []).join(",")}]` +
            ` keep:${JSON.stringify(mem.keep || {})} buy:${JSON.stringify(mem.buy || {})}`];
        lines.push(`  sold ${JSON.stringify(mem.sold || {})} bought ${JSON.stringify(mem.bought || {})}`);
        for (const term of this.terminals()) {
            const room = term.room.name;
            const stock = (Object.keys(term.store) as ResourceConstant[])
                .filter(res => this.sellable(room, res) && this.spare(term, res) > 0)
                .map(res => `${res}:${this.spare(term, res)}`);
            lines.push(`  ${room} cd:${term.cooldown} energy:${term.store.energy} sellable[${stock.join(" ")}] ${this.notes.get(room) || ""}`);
        }
        for (const line of (mem.last || []).slice(-5)) lines.push("  " + line);
        return lines.join("\n");
    }
}
