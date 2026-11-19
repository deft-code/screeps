import { register, Priority, Service } from "process";
import * as debug from "debug";

// FactoryPlan <room>: what the room's factory makes (19 Nov 2026), the
// factory's counterpart of LabPlan (labplan.ts). It replaces
// struct.factory.ts (2020: alloy toward 1000 in the terminal, driven from
// the strat every tick, fed by the 2017 shovel role).
//
//   scheduleService('FactoryPlan W3N4')
//   getService('FactoryPlan W3N4').status()
//   getService('FactoryPlan W3N4').add('composite')     // append a target
//   getService('FactoryPlan W3N4').remove('composite')
//   getService('FactoryPlan W3N4').reset()              // back to the default plan
//   getService('FactoryPlan W3N4').mineralFloor = 20000 // persisted; null = kMineralFloor
//
// The plan is an ordered list of products with no quotas: the factory turns
// everything it can into the higher commodity, so a target is worked until
// its chain runs dry and then the next one is. The default plan, read
// afresh every time:
//   1. the commodities of the factory's level (level 1: switch, phlegm,
//      tube, concentrate, composite), the regional ones (a deposit resource
//      somewhere in the chain) first, by name, then the rest (composite);
//   2. the level-0 regional commodities (alloy, cell, condensate, wire), so
//      what deposit resource is left when the step above is blocked still
//      becomes its commodity.
// A console plan (add / remove) replaces it until reset().
//
// The level: a recipe with a level only runs in a factory of that level
// under PWR_OPERATE_FACTORY, and the first use of that power on a factory
// fixes its level for good. The plan therefore aims at leveled products
// only while a power creep says it is on duty here (factoryOperator, called
// every tick by the operate quest, operatequest.ts, with its power's level)
// and the factory has no level yet or that same one. Without one the plan
// is the level-0 list alone. factoryWantsOperate() tells the operator the
// factory is worth the power: the plan's target is a leveled product.
//
// Each tick the first target with a makeable step is taken (choose): the
// target itself when the room holds every component of one batch, else the
// first component that is short and can be made, deepest first (wire for
// switch, utrium_bar for wire). A short component that cannot be made
// blocks the target. Stock is everything in the room: storage, terminal,
// factory and the loads of our creeps there. Two reserves stay out of it:
// kMineralFloor of each base mineral (Balance levels RCL8 rooms to 10k; the
// labs live on it) and kEnergyFloor of energy. Bars are compressed from
// minerals only for a regional target: composite and its like are made
// from the bars the room already holds, never by melting the mineral stock
// down. The decompressions (COMMODITIES lists U from utrium_bar, energy
// from battery) are no recipes here.
//
// The factory itself only produces. The shovel (job.shovel.ts, laid by Hub
// while the plan has work, Shovel.want) reads orders(): `load`, what the
// factory should hold of each component of the running step (kBatches
// batches, less when the room has less), `low`, the level under which a
// component is topped up even by a small load, and `out`, what the factory
// holds that the target's chain has no use for: the finished target (from
// kOutMin up, so not five units a trip) and leftovers of other chains.
// Finished plan targets and anything of level 1 or more go to the terminal
// (for sale, or for a factory of the next level), the rest to the storage
// (outDest).
//
// The plan's inputs are not for sale: factoryReserved(room, res) is true
// for every commodity and deposit resource under one of the targets, and
// the Trader (ms.trader.ts) makes no sell candidate for those in this room.
// The targets themselves, and anything the plan has no use for, sell as
// their stock rules say.

// Batches of the running step the factory is loaded for.
const kBatches = 10;
// A finished target is taken out of the factory from this much.
const kOutMin = 50;
// Reserves the plan never touches.
const kMineralFloor = 10000;
const kEnergyFloor = 20000;
// The operator's note lapses this long after its last call.
const kOperatorTTL = 200;
// The plan counts as busy (a shovel wanted) this long after its last work.
const kBusyTTL = 200;
const kLogPace = 500;

interface Recipe {
    amount: number
    cooldown: number
    level?: number
    components: { [res: string]: number }
}

const Recipes = COMMODITIES as unknown as { [res: string]: Recipe };

// What the factory is never asked to make: the decompressions.
const kRaw = new Set<string>([
    RESOURCE_ENERGY, RESOURCE_GHODIUM, RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_UTRIUM,
    RESOURCE_LEMERGIUM, RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM, RESOURCE_CATALYST,
]);
const kDeposits = new Set<string>([RESOURCE_SILICON, RESOURCE_METAL, RESOURCE_BIOMASS, RESOURCE_MIST]);

// The recipe that makes `res` out of lower things, or null.
export function recipeOf(res: string): Recipe | null {
    if (kRaw.has(res)) return null;
    return Recipes[res] || null;
}

// A compression: every component is a mineral or energy.
function isBar(res: string): boolean {
    const rec = recipeOf(res);
    return !!rec && _.every(Object.keys(rec.components), c => kRaw.has(c));
}

const chains = new Map<string, string[]>();

// Every resource under `res` in the recipe tree, `res` itself first.
export function chainOf(res: string): string[] {
    let out = chains.get(res);
    if (out) return out;
    out = [];
    const walk = (r: string) => {
        if (_.contains(out!, r)) return;
        out!.push(r);
        const rec = recipeOf(r);
        if (rec) for (const c of Object.keys(rec.components)) walk(c);
    };
    walk(res);
    chains.set(res, out);
    return out;
}

// A deposit resource somewhere in its chain.
function regional(res: string): boolean {
    return _.any(chainOf(res), r => kDeposits.has(r));
}

// The default plan for a factory working at `level` (0: no leveled recipes).
export function defaultFactoryPlan(level: number): ResourceConstant[] {
    const all = Object.keys(Recipes).filter(r => !!recipeOf(r)).sort();
    const leveled = level > 0 ? all.filter(r => Recipes[r].level === level) : [];
    const basics = all.filter(r => !Recipes[r].level && _.any(Object.keys(Recipes[r].components), c => kDeposits.has(c)));
    return [...leveled.filter(regional), ...leveled.filter(r => !regional(r)), ...basics] as ResourceConstant[];
}

interface FactoryPlanMem {
    // The console-edited plan; absent = defaultFactoryPlan.
    plan?: ResourceConstant[]
    mineralFloor?: number
    // The step being made and the plan target it serves, for status().
    current?: ResourceConstant | null
    target?: ResourceConstant | null
    // Last tick the plan had a step or something to take out.
    busy?: number
    // A power creep with PWR_OPERATE_FACTORY on duty here (factoryOperator).
    operator?: { level: number, by: string, until: number }
    // Units produced, by product.
    made?: { [res: string]: number }
    // The last produce() error, for status().
    err?: string
}

declare global {
    interface Memory {
        factoryplan?: { [room: string]: FactoryPlanMem }
    }
}

export interface FactoryOrders {
    factory: StructureFactory
    // The step to produce now and the plan target it serves; null: idle.
    product: ResourceConstant | null
    target: ResourceConstant | null
    // Component -> what the factory should hold of it / top up under.
    load: { [res: string]: number }
    low: { [res: string]: number }
    // Resource -> amount to take out of the factory.
    out: { [res: string]: number }
}

// The FactoryPlan service of a room, or null.
export function factoryPlanOf(roomName: string): FactoryPlan | null {
    return Service.getType<FactoryPlan>(`FactoryPlan ${roomName}`);
}

// This tick's orders for the room's shovel; null with no plan or factory.
export function factoryOrders(roomName: string): FactoryOrders | null {
    return factoryPlanOf(roomName)?.orders() || null;
}

// The plan has (or just had) work for a shovel.
export function factoryBusy(roomName: string): boolean {
    const plan = factoryPlanOf(roomName);
    if (!plan) return false;
    plan.orders();
    return Game.time - (plan.mem.busy ?? -Infinity) < kBusyTTL;
}

// A power creep with PWR_OPERATE_FACTORY at `level` is on duty in the room.
// Call it every tick it is; the note lapses kOperatorTTL after the last.
export function factoryOperator(roomName: string, level: number, by: string) {
    const all = Memory.factoryplan = Memory.factoryplan || {};
    const mem = all[roomName] = all[roomName] || {};
    mem.operator = { level, by, until: Game.time + kOperatorTTL };
}

// The factory when the plan wants PWR_OPERATE_FACTORY on it (its target is
// a leveled product), else null.
export function factoryWantsOperate(roomName: string): StructureFactory | null {
    const o = factoryOrders(roomName);
    if (!o?.target || !recipeOf(o.target)?.level) return null;
    return o.factory;
}

// Where a resource taken out of the factory goes: plan targets and leveled
// commodities to the terminal, the rest to the storage.
export function outDest(roomName: string, res: string): "terminal" | "storage" {
    const plan = factoryPlanOf(roomName);
    if (recipeOf(res)?.level || (plan && _.contains(plan.plan, res))) return "terminal";
    return "storage";
}

// Is `res` an input the room's factory plan will use: a commodity or
// deposit resource under one of its targets (not a target itself unless it
// feeds another, not a base mineral or energy, which have their own
// reserve). The Trader sells none of these: on the plan's first day the
// live trader sold 800 keanium_bar out of W3N4 in the hundred ticks after
// the factory started on condensate, and the factory spent the next cycles
// compressing K to replace them (19 Nov 2026).
export function factoryReserved(roomName: string, res: string): boolean {
    if (kRaw.has(res)) return false;
    const plan = factoryPlanOf(roomName);
    return !!plan && plan.inputs().has(res);
}

function effectLeft(obj: RoomObject, power: PowerConstant): number {
    const e = _.find(obj.effects || [], x => (x.effect ?? (x as { power?: number }).power) === power);
    return e ? e.ticksRemaining : 0;
}

@register
export class FactoryPlan extends Service {
    get roomName(): string {
        return this.args[1];
    }

    get room(): Room | null {
        return Game.rooms[this.roomName] || null;
    }

    get mem(): FactoryPlanMem {
        const all = Memory.factoryplan = Memory.factoryplan || {};
        return all[this.roomName] = all[this.roomName] || {};
    }

    get factory(): StructureFactory | null {
        const room = this.room;
        return (room && _.find(room.findStructs(STRUCTURE_FACTORY) as StructureFactory[], f => f.my)) || null;
    }

    // The level the plan works at: the on-duty operator's, when the factory
    // has none yet or that same one; else 0 (level-0 recipes only).
    get level(): number {
        const op = this.mem.operator;
        if (!op || op.until < Game.time) return 0;
        const have = this.factory?.level;
        return !have || have === op.level ? op.level : 0;
    }

    get plan(): ResourceConstant[] {
        return this.mem.plan || defaultFactoryPlan(this.level);
    }

    get isDefault(): boolean {
        return !this.mem.plan;
    }

    // Console: `mineralFloor = n` (persisted), `= null` back to kMineralFloor.
    get mineralFloor(): number | null {
        return this.mem.mineralFloor ?? null;
    }

    set mineralFloor(n: number | null) {
        if (n === null || n === undefined) delete this.mem.mineralFloor;
        else this.mem.mineralFloor = n;
    }

    get floor(): number {
        return this.mem.mineralFloor ?? kMineralFloor;
    }

    // Console: edit the plan. The first edit copies the default plan.
    edited(): ResourceConstant[] {
        const mem = this.mem;
        return mem.plan = mem.plan || defaultFactoryPlan(this.level);
    }

    add(res: ResourceConstant): ResourceConstant[] {
        if (!recipeOf(res)) throw new Error(`${res} is not a factory product`);
        const plan = this.edited();
        if (!_.contains(plan, res)) plan.push(res);
        return plan;
    }

    remove(res: ResourceConstant): ResourceConstant[] {
        const plan = this.edited();
        _.pull(plan, res);
        return plan;
    }

    reset(): ResourceConstant[] {
        delete this.mem.plan;
        return this.plan;
    }

    private inputsOf?: [string, Set<string>];

    // Everything under the plan's targets in the recipe tree, base
    // minerals and energy aside (factoryReserved).
    inputs(): Set<string> {
        const plan = this.plan;
        const key = plan.join(",");
        if (this.inputsOf && this.inputsOf[0] === key) return this.inputsOf[1];
        const out = new Set<string>();
        for (const target of plan) {
            for (const r of chainOf(target).slice(1)) if (!kRaw.has(r)) out.add(r);
        }
        this.inputsOf = [key, out];
        return out;
    }

    private tallyAt = -1;
    private tallied: { [res: string]: number } = {};

    // Everything the room holds: storage, terminal, factory, our creeps.
    tally(): { [res: string]: number } {
        if (this.tallyAt === Game.time) return this.tallied;
        const out: { [res: string]: number } = {};
        const add = (store: StoreDefinition | undefined) => {
            if (!store) return;
            for (const r of Object.keys(store) as ResourceConstant[]) out[r] = (out[r] || 0) + store[r];
        };
        const room = this.room;
        if (room) {
            add(room.terminal?.my ? room.terminal.store : undefined);
            add(room.storage?.my ? room.storage.store : undefined);
            add(this.factory?.store);
            for (const c of room.find(FIND_MY_CREEPS)) add(c.store);
        }
        this.tallyAt = Game.time;
        return this.tallied = out;
    }

    stock(res: string): number {
        return this.tally()[res] || 0;
    }

    // Stock the plan may use: all of it, less the reserves.
    avail(res: string): number {
        const have = this.stock(res);
        if (res === RESOURCE_ENERGY) return Math.max(0, have - kEnergyFloor);
        if (kRaw.has(res)) return Math.max(0, have - this.floor);
        return have;
    }

    // The product to run now on the way to `res`: `res` itself when every
    // component of a batch is to hand, else the step toward the first short
    // component, provided every short one can be made; null when blocked.
    // `compress`: bars may be made from minerals for it.
    makeable(res: string, compress: boolean): ResourceConstant | null {
        const rec = recipeOf(res);
        if (!rec) return null;
        if (rec.level && rec.level !== this.level) return null;
        let first: ResourceConstant | null = null;
        for (const c of Object.keys(rec.components)) {
            if (this.avail(c) >= rec.components[c]) continue;
            if (!compress && isBar(c)) return null;
            const step = this.makeable(c, compress);
            if (!step) return null;
            first = first || step;
        }
        return first || res as ResourceConstant;
    }

    // [step, target] of the first plan target with a makeable step.
    choose(): [ResourceConstant | null, ResourceConstant | null] {
        for (const target of this.plan) {
            const step = this.makeable(target, regional(target));
            if (step) return [step, target];
        }
        return [null, null];
    }

    private ordersAt = -1;
    private ordered: FactoryOrders | null = null;

    orders(): FactoryOrders | null {
        if (this.ordersAt === Game.time) return this.ordered;
        this.ordersAt = Game.time;
        const factory = this.factory;
        if (!factory || !this.room?.controller?.my) return this.ordered = null;
        const [product, target] = this.choose();
        const load: { [res: string]: number } = {};
        const low: { [res: string]: number } = {};
        if (product) {
            const rec = recipeOf(product)!;
            for (const c of Object.keys(rec.components)) {
                const per = rec.components[c];
                const batches = Math.max(1, Math.min(kBatches, Math.floor(this.avail(c) / per)));
                load[c] = per * batches;
                low[c] = per * Math.min(2, batches);
            }
        }
        const keep = target ? chainOf(target) : [];
        const out: { [res: string]: number } = {};
        for (const r of Object.keys(factory.store) as ResourceConstant[]) {
            const have = factory.store[r];
            if (have <= 0) continue;
            if (r === target) {
                // Finished: out in lots, or all of it once it is not being made.
                if (have >= kOutMin) out[r] = have;
            } else if (!_.contains(keep, r)) {
                out[r] = have;
            }
        }
        const mem = this.mem;
        mem.current = product;
        mem.target = target;
        if (product || Object.keys(out).length) mem.busy = Game.time;
        return this.ordered = { factory, product, target, load, low, out };
    }

    run(): Priority {
        const room = this.room;
        if (!room?.controller?.my) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "no owned room at", this.roomName);
            return "low";
        }
        const o = this.orders();
        if (!o) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "no factory in", this.roomName);
            return "low";
        }
        const factory = o.factory;
        if (!o.product || factory.cooldown) return "low";
        const mem = this.mem;
        const rec = recipeOf(o.product)!;
        // Loaded by the shovel; until then there is nothing to try.
        const short = _.find(Object.keys(rec.components), c => (factory.store[c as ResourceConstant] || 0) < rec.components[c]);
        if (short) {
            mem.err = `waiting for ${short} in the factory`;
            return "low";
        }
        if (rec.level && !effectLeft(factory, PWR_OPERATE_FACTORY)) {
            mem.err = "waiting for PWR_OPERATE_FACTORY";
            return "low";
        }
        const err = factory.produce(o.product as CommodityConstant);
        if (err === OK) {
            const made = mem.made = mem.made || {};
            made[o.product] = (made[o.product] || 0) + rec.amount;
            delete mem.err;
        } else {
            mem.err = `produce ${o.product} failed ${err}`;
            if (Game.time % 50 === 0) debug.log(this.name, mem.err);
        }
        return "low";
    }

    status(): string {
        const mem = this.mem;
        const f = this.factory;
        if (!f) return super.status() + ` room:${this.roomName} no factory`;
        const o = this.orders();
        const op = mem.operator && mem.operator.until >= Game.time ? ` operator:${mem.operator.by}@${mem.operator.level}` : "";
        const fact = `factory:lvl${f.level || 0} effect:${effectLeft(f, PWR_OPERATE_FACTORY)} cd:${f.cooldown || 0}${op}`;
        const doing = o?.product ? `making:${o.product}${o.target !== o.product ? " toward " + o.target : ""}` : "idle";
        const fmt = (m: { [res: string]: number }) => _.map(m, (n, r) => `${r}:${n}`).join(" ") || "-";
        const plan = this.plan.map(r => `${r}:${this.stock(r)}`).join(" ");
        const chain = o?.target ? chainOf(o.target).slice(1).map(r => `${r}:${this.stock(r)}`).join(" ") : "-";
        return super.status() + ` room:${this.roomName} ${fact} ${doing}${mem.err ? ` (${mem.err})` : ""}` +
            ` load[${o ? fmt(o.load) : "-"}] out[${o ? fmt(o.out) : "-"}] in factory[${fmt(f.store as unknown as { [res: string]: number })}]` +
            ` plan[${this.isDefault ? "default" : "console"}]: ${plan || "none"} | chain: ${chain} | made: ${fmt(mem.made || {})}`;
    }
}
