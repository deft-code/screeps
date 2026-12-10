import { register, Priority, Service } from "process";
import * as debug from "debug";
import * as k from "constants";
import { ruleForRoom } from "stockrules";

// LabPlan <room>: a stock-aware chooser for the room's labs, in place of
// struct.lab.js's autoReactAll (which picks from a fixed boost list and
// assumes every base mineral is to hand; it parked W25S7 on LH with no L
// in the room, Oct 2026). The labs themselves, the Chemist, lab.planType,
// fill/drain thresholds and boosts are all unchanged: this only decides
// what terminal.setLabs() is called with.
//
//   scheduleService('LabPlan W25S7')
//   getService('LabPlan W25S7').status()
//   getService('LabPlan W25S7').add('XZHO2', 3000)          // append a target (or set its quota)
//   getService('LabPlan W25S7').setQuota('XLHO2', 6000)
//   getService('LabPlan W25S7').remove('XGHO2')
//   getService('LabPlan W25S7').reset()                     // back to the default plan
//   getService('LabPlan W25S7').replan()                    // choose again now
//
// The plan is an ordered list of products with quotas: the console-edited
// one (Memory.labplan[room].plan, written on the first add/remove/
// setQuota) when there is one, else the default derived from the room's
// market plan every time it is read (defaultPlan, 13 Nov 2026: every lab
// product with a `stock` boundary at that quota; before, a hardcoded
// four-entry plan copied into memory, so every room planned before then
// keeps its copy as a console plan until reset()). A room whose market
// plan has no lab product (startup) and no console plan is left alone. It
// is a static ladder,
// new targets appended at the end (an insert-ahead argument on add() was
// dropped 31 Oct 2026 as unneeded; two boosts put ahead of XLHO2 with it
// had every room making them first). Every kPace ticks the
// first entry whose stock (terminal, storage, the labs and the loads of our
// creeps in the room; stock()) is under quota is walked
// down the Reactions table, deepest first as autoReact did, but a reaction
// is only chosen when both of its inputs are stocked at kMinInput or more;
// an intermediate (quota: its own entry, else kIntermediate) is made before
// the step above it once it is under kMinInput, and then up to its quota
// (while it is the labs' current product), one that cannot be made is
// skipped and the step above runs on what there is. Until 14 Nov 2026 any
// intermediate under its quota was made first: W3N4 left XGH2O to make 30
// OH (970 of 1000), a reload of ten labs each way. With the step above
// blocked on something else, an intermediate anywhere under its quota is
// still made. An entry with nothing makeable in its
// chain gives way to the next, and with nothing at all the labs are
// cleared (the Chemist then drains them).
//
// Demands (labDemand, 14 Nov 2026): a product another mission needs made
// here, standing ahead of the plan, console or default, for as long as the
// mission keeps asking (it lapses kDemandTTL ticks after the last call).
// Startup's boost pad asks its home room for the pad's boost this way: the
// boost is no product of the standard market plan, so the default plan
// never makes it, and W5N1's pad ran dry with the makings of 3000 XGH2O
// lying in W3N4. A demand whose product the plan lists too stands once, at
// the larger quota. Balance's share pass moves what is made (the home gives
// what is over its own rule's `stock`), so the quota is only reached once
// the asking room is full.
//
// Switching: the choice is applied at once when the labs are idle, the
// current product cannot run (an input gone from stock and labs) or has
// reached its quota; otherwise the current product holds for kHold ticks
// before a different choice replaces it, so the Chemist is not sent to
// refill the labs every cycle. A choice from the current product's own
// chain (one of its inputs has dropped under its quota) waits longer, until
// the current product's inputs are down to kMinInput (14 Nov 2026): a
// reaction eats its inputs' quotas as soon as it starts, and going down to
// refill them every kHold ticks spent more time on the Chemist's rounds
// than on reacting.
//
// Idle ladder (idle(), docs/balance-design.md): when no plan entry has a
// makeable step (plan done, or blocked on stock) the labs run, in order,
// the first rung whose inputs are stocked at kMinInput: X with the tier-2
// compound held most of (its catalyzed product); OH with the tier-1 held
// most of (its tier-2); O and H into OH while OH is under kIdleHydroxide;
// ZK and UL into G. An idle choice (memory.idle) has no quota and no hold,
// but a running one is kept while its inputs last and its rung is still
// the top one that applies, so the labs do not hop between two tier-2s.
//
// Splits (9 Dec 2026): a reverse reaction (StructureLab.reverseReaction,
// struct.lab.ts) takes a compound apart into its two reagents, 5 a cooldown
// of the compound's REACTION_TIME in each outer lab. This service splits
// only on the console's word: split('GO', 500) splits GO down to 500 ahead
// of everything (the demands and plan included), split(null) cancels. A
// compound split within kSplitGuard ticks is not made forward again (makeable
// and the idle ladder skip it). Which room splits or reacts what across the
// rooms is LabCentral's business (labcentral.ts): while it holds a task for
// this room (centralTask) this service stands back, and chooses afresh when
// the task is gone. status() shows `labs:split GO ...`.
//
// While the service runs, Memory.rooms[x].labs.managed stops runLabs from
// calling autoReactAll in that room; kill() clears it.

export interface LabPlanEntry {
    res: ResourceConstant
    quota: number
}

interface LabPlanMem {
    // The console-edited plan; absent = the default derived from the room's
    // market plan (defaultPlan), read afresh every time.
    plan?: LabPlanEntry[]
    // The product the labs are set to (null: cleared), since when, and why.
    current?: ResourceConstant | null
    since?: number
    why?: string
    // The current product came from the idle ladder, not the plan.
    idle?: boolean
    // Products asked for by other missions (labDemand), by resource.
    demand?: { [res: string]: { quota: number, by: string, until: number } }
    // The current product is being split (a reverse reaction) down to
    // split.keep.
    reverse?: boolean
    split?: SplitWhy
    // Console: split this compound down to keep ahead of everything.
    force?: { res: ResourceConstant, keep: number }
    // Last tick each compound was split (kSplitGuard).
    splitAt?: { [res: string]: number }
    // LabCentral held the labs last run (centralTask).
    yielded?: boolean
}

interface SplitWhy {
    keep: number
}

// What choose() picks: a product (null: clear the labs), why, whether it is
// an idle-ladder choice, and for a split why it is split.
interface Choice {
    res: ResourceConstant | null
    why: string
    idle: boolean
    split?: SplitWhy
}

declare global {
    interface Memory {
        labplan?: { [room: string]: LabPlanMem }
        // LabCentral's tasks by room (labcentral.ts); read here so this
        // module needs nothing of that one.
        labcentral?: { tasks?: { [room: string]: { res: ResourceConstant, reverse?: boolean, since: number, at: number, why: string } }, [key: string]: any }
    }
    interface Room {
        orderedLabs(): StructureLab[]
    }
    interface StructureTerminal {
        setLabs(res: ResourceConstant, reverse?: boolean): void
    }
    interface RoomMemory {
        labs?: { current?: string, reverse?: boolean, order?: string[], managed?: boolean, [id: string]: any }
    }
}

// product -> its two inputs; base minerals map to [] (constants.js).
const Reactions = (k as any).Reactions as { [res: string]: string[] };
// The game's input -> input -> product table, loosely typed for lookups by
// resource variable (its declared type is a literal map per reagent).
const ReactionOf = REACTIONS as unknown as { [a: string]: { [b: string]: ResourceConstant } };

// The head of the default plan, in this order (the hardcoded plan until 13
// Nov 2026, quotas 10000, 10000, 1000, 2000; XLHO2 and XGHO2 at 3000 each
// until 27 Oct 2026, 20000 until 31 Oct 2026, when XZHO2 and XKHO2 joined).
const kDefaultHead: ResourceConstant[] = [
    RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE,
    RESOURCE_CATALYZED_GHODIUM_ALKALIDE,
    RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,
    RESOURCE_CATALYZED_KEANIUM_ALKALIDE,
];

// A demand lapses this long after it was last asked for.
const kDemandTTL = 1000;

// Ask `roomName`'s LabPlan to make `res` up to `quota` in its stores, ahead
// of its plan (file header). Call it again within kDemandTTL to keep it;
// a null quota withdraws it (only the asker's own). Nothing happens in a
// room with no LabPlan scheduled but the note in memory.
export function labDemand(roomName: string, res: ResourceConstant, quota: number | null, by: string) {
    const all = Memory.labplan = Memory.labplan || {};
    const have = all[roomName]?.demand?.[res];
    if (!quota || !(Reactions[res] || []).length) {
        if (have && have.by === by) dropDemand(all[roomName], res);
        return;
    }
    const mem = all[roomName] = all[roomName] || {};
    const demand = mem.demand = mem.demand || {};
    demand[res] = { quota, by, until: Game.time + kDemandTTL };
}

function dropDemand(mem: LabPlanMem, res: string) {
    if (!mem.demand) return;
    delete mem.demand[res];
    if (!Object.keys(mem.demand).length) delete mem.demand;
}

// The default plan of a room (since 13 Nov 2026), derived from its market
// plan's stock rules (stockrules.ts ruleForRoom, console overrides
// included) every time it is read: every lab product whose rule has a
// `stock` boundary, quota = that boundary; kDefaultHead first in its order,
// then the rest by tier, deepest last (tier 3, 2, 1, then G) and by name.
// A plan with no lab products (startup) gives an empty plan.
export function defaultPlan(roomName: string): LabPlanEntry[] {
    const out: LabPlanEntry[] = [];
    const quota = (res: string) => ruleForRoom(res, roomName).stock;
    const products = Object.keys(Reactions).filter(r => (Reactions[r] || []).length > 0);
    const tier = (r: string) => r === RESOURCE_GHODIUM ? 9 : r.length >= 5 ? 0 : r.length === 4 ? 1 : 2;
    const rest = _.sortBy(products.filter(r => !_.contains(kDefaultHead, r)), r => `${tier(r)}${r}`);
    for (const res of [...kDefaultHead, ...rest]) {
        if (!_.contains(products, res)) continue;
        const q = quota(res);
        if (q) out.push({ res: res as ResourceConstant, quota: q });
    }
    return out;
}
// Stock to build of an intermediate with no entry of its own before the
// step above it runs.
const kIntermediate = 2000;
// Both inputs must be stocked this much for a reaction to be chosen.
const kMinInput = 300;
// Ticks between choices, and the least a running product holds before a
// different choice replaces it.
const kPace = 100;
const kHold = 500;
const kLogPace = 500;

// The idle ladder's rungs: tier-1 compounds (base + H or O), tier-2
// (tier-1 + OH), and how much OH the O + H rung builds.
const kTier1: ResourceConstant[] = [
    RESOURCE_UTRIUM_HYDRIDE, RESOURCE_UTRIUM_OXIDE, RESOURCE_KEANIUM_HYDRIDE, RESOURCE_KEANIUM_OXIDE,
    RESOURCE_LEMERGIUM_HYDRIDE, RESOURCE_LEMERGIUM_OXIDE, RESOURCE_ZYNTHIUM_HYDRIDE, RESOURCE_ZYNTHIUM_OXIDE,
    RESOURCE_GHODIUM_HYDRIDE, RESOURCE_GHODIUM_OXIDE,
];
const kTier2: ResourceConstant[] = [
    RESOURCE_UTRIUM_ACID, RESOURCE_UTRIUM_ALKALIDE, RESOURCE_KEANIUM_ACID, RESOURCE_KEANIUM_ALKALIDE,
    RESOURCE_LEMERGIUM_ACID, RESOURCE_LEMERGIUM_ALKALIDE, RESOURCE_ZYNTHIUM_ACID, RESOURCE_ZYNTHIUM_ALKALIDE,
    RESOURCE_GHODIUM_ACID, RESOURCE_GHODIUM_ALKALIDE,
];
const kIdleHydroxide = 2000;

// Which rung of the idle ladder makes `res`: 1 catalyze, 2 hydrate, 3 OH,
// 4 G; 0 for anything else.
function rungOf(res: string): number {
    const ins = Reactions[res] || [];
    if (_.contains(ins, RESOURCE_CATALYST)) return 1;
    if (_.contains(ins, RESOURCE_HYDROXIDE)) return 2;
    if (res === RESOURCE_HYDROXIDE) return 3;
    if (res === RESOURCE_GHODIUM) return 4;
    return 0;
}

// A compound split within this many ticks is not made forward again.
const kSplitGuard = 3000;
// A LabCentral task older than this is not obeyed (the service stopped).
const kCentralStale = 200;

// LabCentral's task for the room while it is fresh, else null.
export function centralTask(roomName: string) {
    const t = Memory.labcentral?.tasks?.[roomName];
    return t && Game.time - t.at <= kCentralStale ? t : null;
}

// Whether `res` is free to be used up as a boost (the ctrl's fallback
// boost, Hub.ctrlLabBoosts): false while some room's labs turn it into
// something (the labs' current forward reaction, or a LabCentral task,
// running or pending, has it as an input), and while a product in
// `better` (the boosts preferred to it) is made from it and that
// reaction's other input is on hand in our stores (kSpareInput pooled) or
// being made (OH for GH2O), so it is about to be made. GH is the ctrl's boost only while no GH2O comes
// of it. Per tick: the answers are memoised.
const kSpareInput = 100;
let spareAt = 0;
let spareMemo: { [key: string]: boolean } = {};
export function boostSpare(res: string, better: string[] = []): boolean {
    if (spareAt !== Game.time) { spareAt = Game.time; spareMemo = {}; }
    const key = res + "<" + better.join(",");
    if (spareMemo[key] !== undefined) return spareMemo[key];
    const eats = (prod: string | undefined, reverse?: boolean) =>
        !!prod && !reverse && _.contains(Reactions[prod] || [], res);
    let spare = true;
    const mine = _.filter(Game.rooms, r => r.controller?.my);
    // What the labs make forward now, running or pending.
    const made: string[] = [];
    for (const room of mine) {
        const labs = Memory.rooms[room.name]?.labs as { current?: string, reverse?: boolean } | undefined;
        if (labs?.current && !labs.reverse) made.push(labs.current);
        const t = centralTask(room.name) as { res: string, reverse?: boolean, pend?: { res: string, reverse?: boolean } } | null;
        if (t && !t.reverse) made.push(t.res);
        if (t?.pend && !t.pend.reverse) made.push(t.pend.res);
    }
    if (_.any(made, m => eats(m))) spare = false;
    if (spare) {
        const pooled = (r: string) => _.sum(mine, room =>
            _.sum([room.terminal, room.storage], s => s && s.my ? (s.store as any)[r] || 0 : 0) +
            _.sum(room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LAB }) as StructureLab[],
                l => l.mineralType === r ? l.mineralAmount || 0 : 0));
        for (const b of better) {
            const ins = Reactions[b] || [];
            if (!_.contains(ins, res)) continue;
            if (_.every(ins, i => i === res || pooled(i) >= kSpareInput || _.contains(made, i))) spare = false;
        }
    }
    return spareMemo[key] = spare;
}

// product -> its two inputs, [] for a base mineral (and anything else).
export function reactionInputs(res: string): string[] {
    return Reactions[res] || [];
}

@register
export class LabPlan extends Service {
    get roomName(): string {
        return this.args[1];
    }

    get room(): Room | null {
        return Game.rooms[this.roomName] || null;
    }

    get mem(): LabPlanMem {
        const all = Memory.labplan = Memory.labplan || {};
        return all[this.roomName] = all[this.roomName] || {};
    }

    private derived?: [number, LabPlanEntry[]];

    // The console-edited plan when there is one, else the default derived
    // from the room's market plan (defaultPlan; memoised for the tick).
    get basePlan(): LabPlanEntry[] {
        const mine = this.mem.plan;
        if (mine) return mine;
        if (!this.derived || this.derived[0] !== Game.time) this.derived = [Game.time, defaultPlan(this.roomName)];
        return this.derived[1];
    }

    // The demands in force (labDemand), oldest request first; lapsed ones
    // are dropped here.
    get demands(): LabPlanEntry[] {
        const mem = this.mem;
        const out: LabPlanEntry[] = [];
        for (const res of Object.keys(mem.demand || {})) {
            const d = mem.demand![res];
            if (d.until < Game.time) dropDemand(mem, res);
            else out.push({ res: res as ResourceConstant, quota: d.quota });
        }
        return out;
    }

    // What the labs work down: the demands, then the base plan. A product
    // in both stands once, among the demands, at the larger quota.
    get plan(): LabPlanEntry[] {
        const base = this.basePlan;
        const head = this.demands;
        if (!head.length) return base;
        const quota = (res: string) => _.find(base, e => e.res === res)?.quota || 0;
        return [
            ...head.map(e => ({ res: e.res, quota: Math.max(e.quota, quota(e.res)) })),
            ...base.filter(e => !_.any(head, h => h.res === e.res)),
        ];
    }

    // Is the plan in force the derived default?
    get isDefault(): boolean {
        return !this.mem.plan;
    }

    // The plan to edit: the console plan, made from the default on the
    // first edit.
    edited(): LabPlanEntry[] {
        const mem = this.mem;
        return mem.plan = mem.plan || _.cloneDeep(defaultPlan(this.roomName));
    }

    // Console: edit the plan. add() appends; an existing entry has its
    // quota updated in place. The first edit copies the default plan into
    // memory, and from then on the console plan wins until reset().
    add(res: ResourceConstant, quota: number): LabPlanEntry[] {
        if (!Reactions[res]) throw new Error(`${res} is not a lab product`);
        const plan = this.edited();
        const have = _.find(plan, e => e.res === res);
        if (have) have.quota = quota;
        else plan.push({ res, quota });
        return plan;
    }

    remove(res: ResourceConstant): LabPlanEntry[] {
        const plan = this.edited();
        _.remove(plan, e => e.res === res);
        return plan;
    }

    setQuota(res: ResourceConstant, quota: number): LabPlanEntry[] {
        return this.add(res, quota);
    }

    // Back to the default plan derived from the room's market plan.
    reset(): LabPlanEntry[] {
        delete this.mem.plan;
        return this.plan;
    }

    replan(): string {
        this.step(true);
        return this.status();
    }

    // Everything of it the room holds: terminal, storage, the labs and the
    // loads of our creeps there (the Chemist's). Terminal and storage alone
    // until 14 Nov 2026: a running reaction's inputs sit in the labs, 800 a
    // lab, so OH at 2105 read 755 once W3N4's GH2O run had loaded it, under
    // its quota of 1000; the labs went to OH, the Chemist carried the lab's
    // OH back, OH read over quota, and the labs went back to GH2O.
    stock(res: string): number {
        return this.tally()[res] || 0;
    }

    private tallyAt = -1;
    private tallied: { [res: string]: number } = {};

    tally(): { [res: string]: number } {
        if (this.tallyAt === Game.time) return this.tallied;
        const out: { [res: string]: number } = {};
        const add = (store: StoreDefinition | undefined) => {
            if (!store) return;
            for (const r of Object.keys(store) as ResourceConstant[]) out[r] = (out[r] || 0) + store[r];
        };
        const room = this.room;
        if (room) {
            add(room.terminal?.store);
            add(room.storage?.store);
            for (const lab of room.findStructs(STRUCTURE_LAB) as StructureLab[]) {
                if (lab.mineralType) out[lab.mineralType] = (out[lab.mineralType] || 0) + lab.store[lab.mineralType];
            }
            for (const c of room.find(FIND_MY_CREEPS)) add(c.store);
        }
        this.tallyAt = Game.time;
        return this.tallied = out;
    }

    inputs(res: string): string[] {
        return Reactions[res] || [];
    }

    isBase(res: string): boolean {
        return !this.inputs(res).length;
    }

    // Its own quota when listed, else kIntermediate.
    quotaOf(res: string): number {
        return _.find(this.plan, e => e.res === res)?.quota ?? kIntermediate;
    }

    // The reaction to run toward `res`: a compound input that is low (under
    // kMinInput) or being refilled (the current product, under its quota)
    // and can be made, deepest first; else `res` when both inputs are
    // stocked; else any compound input under its quota that can be made;
    // else null.
    makeable(res: string): ResourceConstant | null {
        const ins = this.inputs(res);
        if (!ins.length) return null;
        // A split's compound is not being refilled: it is going the other way.
        const cur = this.mem.idle || this.mem.reverse ? undefined : this.mem.current;
        const under = ins.filter(p => !this.isBase(p) && this.stock(p) < this.quotaOf(p));
        for (const part of under) {
            if (part !== cur && this.stock(part) >= kMinInput) continue;
            const sub = this.makeable(part);
            if (sub) return sub;
        }
        if (_.every(ins, p => this.stock(p) >= kMinInput) && !this.recentSplit(res)) return res as ResourceConstant;
        for (const part of under) {
            const sub = this.makeable(part);
            if (sub) return sub;
        }
        return null;
    }

    // The first plan entry under quota with something makeable in its chain,
    // else the idle ladder's rung, else nothing. The third value says the
    // choice is an idle one.
    // A console split first while it has something to split, then the first
    // plan entry under quota with something makeable in its chain, then
    // the idle ladder's rung, else nothing.
    choose(): Choice {
        const forced = this.forcedSplit();
        if (forced) return forced;
        for (const e of this.plan) {
            const have = this.stock(e.res);
            if (have >= e.quota) continue;
            const r = this.makeable(e.res);
            if (r) return { res: r, why: `toward ${e.res} ${have}/${e.quota}`, idle: false };
        }
        const idle = this.idle();
        if (idle && !this.recentSplit(idle[0])) return { res: idle[0], why: idle[1], idle: true };
        return { res: null, why: "nothing makeable under quota", idle: false };
    }

    // Was `res` split within kSplitGuard ticks?
    recentSplit(res: string): boolean {
        const at = this.mem.splitAt?.[res];
        return at !== undefined && Game.time - at < kSplitGuard;
    }

    // The console split while its compound is over its keep; a finished
    // one is dropped.
    forcedSplit(): Choice | null {
        const f = this.mem.force;
        if (!f) return null;
        if (this.stock(f.res) - f.keep < LAB_REACTION_AMOUNT) {
            debug.log(this.name, "console split of", f.res, "done at", this.stock(f.res));
            delete this.mem.force;
            return null;
        }
        return { res: f.res, why: `split ${f.res} to ${f.keep} (console)`, idle: false, split: { keep: f.keep } };
    }

    // What is left of the running split.
    splitLeft(d: ResourceConstant): number {
        return this.stock(d) - (this.mem.split?.keep || 0);
    }

    // Console: split `res` in the labs down to `keep` ahead of everything;
    // null cancels.
    split(res: ResourceConstant | null, keep = 0): string {
        if (res === null) {
            delete this.mem.force;
        } else {
            if (!this.inputs(res).length) throw new Error(`${res} is no compound`);
            this.mem.force = { res, keep };
        }
        return this.replan();
    }

    // Of `list`, the resource stocked at kMinInput or more that we hold the
    // most of; null when none is.
    richest(list: ResourceConstant[]): ResourceConstant | null {
        const have = list.filter(r => this.stock(r) >= kMinInput);
        return have.length ? _.max(have, r => this.stock(r)) : null;
    }

    // The idle ladder (file header). A running idle product whose inputs
    // are still stocked is kept while its rung is still the first that
    // applies.
    idle(): [ResourceConstant, string] | null {
        const s = (r: string) => this.stock(r);
        const mem = this.mem;
        const cur = mem.idle && mem.current ? mem.current : null;
        const keep = (rung: number): [ResourceConstant, string] | null =>
            cur && rungOf(cur) === rung && _.every(this.inputs(cur), p => s(p) >= kMinInput) ? [cur, mem.why || "idle"] : null;

        // REACTIONS[a][b] is the game's product table (ReactionOf); every
        // tier-1 has an OH product and every tier-2 an X product.
        if (s(RESOURCE_CATALYST) >= kMinInput) {
            const t2 = this.richest(kTier2);
            if (t2) return keep(1) || [ReactionOf[RESOURCE_CATALYST][t2], `idle: catalyzing ${t2}`];
        }
        if (s(RESOURCE_HYDROXIDE) >= kMinInput) {
            const t1 = this.richest(kTier1);
            if (t1) return keep(2) || [ReactionOf[t1][RESOURCE_HYDROXIDE], `idle: ${t1} + OH`];
        }
        if (s(RESOURCE_HYDROXIDE) < kIdleHydroxide && s(RESOURCE_OXYGEN) >= kMinInput && s(RESOURCE_HYDROGEN) >= kMinInput) {
            return [RESOURCE_HYDROXIDE, `idle: OH toward ${kIdleHydroxide}`];
        }
        if (s(RESOURCE_ZYNTHIUM_KEANITE) >= kMinInput && s(RESOURCE_UTRIUM_LEMERGITE) >= kMinInput) {
            return [RESOURCE_GHODIUM, "idle: ZK + UL"];
        }
        return null;
    }

    // Whether the current product can still run (each input in stock, the
    // labs included) and is still wanted (under its quota; an idle product
    // has none).
    viable(res: ResourceConstant): boolean {
        if (!this.room) return false;
        // A split: while there is a reaction's worth left to split.
        if (this.mem.reverse) return this.splitLeft(res) >= LAB_REACTION_AMOUNT && this.stock(res) >= LAB_REACTION_AMOUNT;
        if (!this.mem.idle && this.stock(res) >= this.quotaOf(res)) return false;
        return _.every(this.inputs(res), p => this.stock(p) >= LAB_REACTION_AMOUNT);
    }

    // Whether `part` is somewhere in the reaction chain under `res`.
    feeds(part: string, res: string): boolean {
        return _.any(this.inputs(res), p => p === part || this.feeds(part, p));
    }

    // True on the first run after a global reset, so the choice is made at
    // once rather than at the next pace tick.
    private booted = false;

    run(): Priority {
        const room = this.room;
        if (!room?.controller?.my || !room.terminal?.my) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "no owned room with a terminal at", this.roomName);
            return "low";
        }
        // A room whose market plan makes nothing (the startup plan: its labs
        // are a boost pad's, optboost.ts) and no console plan: hands off.
        if (this.isDefault && !this.plan.length) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "no lab products on", this.roomName, "'s market plan; leaving its labs alone");
            return "low";
        }
        const labmem = room.memory.labs = room.memory.labs || {};
        labmem.managed = true;
        // LabCentral holds the labs (file header, Splits): stand back, and
        // choose afresh when it lets go.
        if (centralTask(this.roomName)) {
            this.mem.yielded = true;
            return "low";
        }
        if (this.mem.yielded) {
            const mem = this.mem;
            delete mem.yielded;
            delete mem.reverse;
            delete mem.split;
            mem.current = (labmem.reverse ? null : labmem.current as ResourceConstant) || null;
            mem.idle = true;
            this.booted = false;
        }
        if (room.findStructs(STRUCTURE_LAB).length < 3) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "under 3 labs in", this.roomName);
            return "low";
        }
        if (this.booted && (Game.time + room.terminal.pos.xy) % kPace !== 0) return "low";
        this.booted = true;
        this.step();
        return "low";
    }

    step(force = false) {
        const choice = this.choose();
        const { res: want, why, idle } = choice;
        const reverse = !!choice.split;
        const mem = this.mem;
        const cur = mem.current || null;
        if (want === cur && reverse === !!mem.reverse) {
            // The same product, but now the plan's (or the ladder's): note it.
            if (cur && idle !== !!mem.idle) {
                mem.idle = idle;
                mem.why = why;
            }
            // A split still running, to the console's keep as it is now.
            if (reverse) {
                mem.split = choice.split;
                mem.why = why;
            }
            if (cur) this.stamp(cur, reverse);
            // Idle from the start, with the labs still on autoReactAll's last
            // plan (W26S8 held L/H/LH from before its LabPlan, 27 Oct 2026):
            // clear them, or the Chemist keeps filling a lab nobody runs.
            if (!cur && this.room?.memory.labs?.current) this.apply({ res: null, why, idle: false });
            return;
        }
        // An idle choice has no hold: the ladder's answer rules at once; nor
        // has anything a console split replaces.
        const stale = !cur || !!mem.idle || !this.viable(cur) || Game.time - (mem.since || 0) >= kHold || reverse;
        if (!force && !stale) return;
        // A step down the current product's own chain waits while the current
        // product still has its inputs (file header, Switching).
        if (!force && cur && want && !mem.idle && !mem.reverse && !idle && !reverse && this.viable(cur) &&
            this.feeds(want, cur) && _.every(this.inputs(cur), p => this.stock(p) >= kMinInput)) return;
        this.apply(choice);
    }

    // Note the tick `res` was last split (kSplitGuard), dropping notes
    // older than the guard.
    stamp(res: string, split: boolean) {
        if (!split) return;
        const map = this.mem.splitAt = this.mem.splitAt || {};
        map[res] = Game.time;
        for (const r of Object.keys(map)) if (Game.time - map[r] >= kSplitGuard) delete map[r];
    }

    apply(choice: Choice) {
        const { res, why, idle, split } = choice;
        const room = this.room!;
        if (res) {
            room.terminal!.setLabs(res, !!split);
        } else {
            for (const lab of room.orderedLabs()) lab.planType = null as unknown as ResourceConstant;
            delete room.memory.labs!.current;
            delete room.memory.labs!.reverse;
        }
        const mem = this.mem;
        mem.current = res;
        mem.since = Game.time;
        mem.why = why;
        mem.idle = idle;
        if (split) {
            mem.reverse = true;
            mem.split = split;
        } else {
            delete mem.reverse;
            delete mem.split;
        }
        if (res) this.stamp(res, !!split);
        debug.log(this.name, "labs ->", res ? (split ? `split ${res}` : res) : "idle", `(${why})`);
    }

    kill() {
        const labmem = Memory.rooms[this.roomName]?.labs;
        if (labmem) {
            delete labmem.managed;
            // autoReactAll's next choice is a forward one (setLabs).
            delete labmem.reverse;
        }
        super.kill();
    }

    // Every compound and base mineral in the plan's chains, plan order,
    // deepest last; then the current idle product's, if any.
    chain(): string[] {
        const out: string[] = [];
        const walk = (res: string) => {
            if (_.contains(out, res)) return;
            out.push(res);
            for (const p of this.inputs(res)) walk(p);
        };
        for (const e of this.plan) walk(e.res);
        if ((this.mem.idle || this.mem.reverse) && this.mem.current) walk(this.mem.current);
        return out;
    }

    status(): string {
        const mem = this.mem;
        const cur = mem.current ? `${mem.reverse ? "split " : ""}${mem.current} since:${Game.time - (mem.since || 0)}` : "idle";
        const plan = this.plan.map(e => `${e.res}:${this.stock(e.res)}/${e.quota}`).join(" ");
        const stock = this.chain().map(r => `${r}:${this.stock(r)}`).join(" ");
        const which = this.isDefault ? "default (market plan)" : "console";
        const asked = _.map(mem.demand || {}, (d, res) => `${res}:${d.quota} by ${d.by}`).join(", ");
        const demand = asked ? ` demand[${asked}]` : "";
        const splits = mem.force ? ` force:${mem.force.res}>${mem.force.keep}` : "";
        const central = centralTask(this.roomName);
        if (central) return super.status() + ` room:${this.roomName} labs:LabCentral's (${central.reverse ? "split " : ""}${central.res})`;
        return super.status() + ` room:${this.roomName} labs:${cur} (${mem.why || "-"})${demand}${splits} plan[${which}]: ${plan || "none"} | stock: ${stock}`;
    }
}
