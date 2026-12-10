import { register, Priority, Service } from "process";
import * as debug from "debug";
import { reactionInputs, boostSpare } from "labplan";
import { shareDecl, shareOptIn, shareOptOut, ShareDecl } from "ms.balance";
import { focusRoom } from "focus";

// LabCentral: one planner for the labs of every room (9 Dec 2026). A
// LabPlan (labplan.ts) chooses for its own room from its own stock; this
// service looks at what all our rooms hold together, gives each lab room
// one task toward one goal product, and has the terminals bring each room
// what its task eats. Built for Season 12's first boost: E6N7 held 1062 GO
// and 136 KO (loot), no O and no G, and the upgrade boost GH2O is G + H +
// O + H. So: split the GO and the KO, make GH and OH, make GH2O, and send
// it to the room Balance concentrates energy on, whose ctrl takes it
// (Hub's `ctrlBoosts`, job.ctrl.ts).
//
//   scheduleService('LabCentral')
//   getService('LabCentral').status()
//   getService('LabCentral').goal = 'GH2O'     // the product (the default); null = no tasks
//   getService('LabCentral').split('ZH', true) // split it whatever the rule says; false never; null = the rule
//   getService('LabCentral').hold = true       // no tasks, the rooms' LabPlans choose again; null resumes
//   getService('LabCentral').replan()          // choose again now
//
// Lab rooms: ours, with an active terminal and three labs or more, and no
// boost pad config (optboost.ts). Stock: terminal, storage, labs and our
// creeps' loads, per room and pooled over every room of ours.
//
// Every kPace ticks the candidate tasks are listed in priority order:
//
//   1. splits (reverse reactions, struct.lab.ts), most stock first: a
//      compound outside the goal's chain, not catalyzed, one of whose two
//      reagents is in the useful part of the chain (useful(): what we can
//      feed) and pooled under kPlenty (GO and KO for GH2O: O and G are
//      wanted; ZH and UH are not, H is plentiful and nothing makes ZK);
//      split(res, true / false) overrides the rule either way;
//   2. the goal itself when both its inputs are pooled at kMinInput;
//   3. the chain's other reactions whose inputs are pooled at kMinInput,
//      the product we hold least of first (the slower reaction on a tie:
//      OH before GH), so GH and OH grow together.
//
// A reaction some room already runs stays a candidate while 5 of each
// input are left. The first N candidates (N = lab rooms) are the wanted
// set. A room whose task is in it keeps it; a room whose task is still a
// candidate and younger than kHold keeps it too (the Chemist is not sent
// round the labs for every change of the list); the rest of the set goes,
// in priority order, to the free room holding the most of the task's
// inputs. No task twice: a room left over has none, and its own LabPlan,
// when one is scheduled, chooses for it (LabPlan stands back from a room
// with a task, labplan.ts centralTask).
//
// Pending tasks (10 Dec 2026): a room handed a task whose inputs it does
// not hold yet (under kMinInput of one, the terminals still have to bring
// them) keeps its labs on the task it has while that one can still run (5
// of each input in the room), and the new one waits as `pend`: the share
// declaration asks for the inputs of both, and the labs turn the tick the
// pending task's inputs are in the room or the running one is dry. Before,
// the labs were turned at once and stood empty until the terminal sends
// landed (labload.ts: E6N7's four labs idle `nostock` for a fifth of a
// window on GH2O with the OH in another room).
//
// Sharing: each lab room gets a share declaration (ms.balance.ts, the
// share pass; tagged `by`, a declaration made by hand or by a Startup is
// left alone): it wants kTaskWant of each input of its task, the room
// Balance concentrates energy on (focus.ts) wants all of the goal, and
// every lab room gives whatever else it holds of the resources in play
// (the chain, the split compounds and their reagents). So the split's O
// leaves for the room making OH, the KO goes to the room told to split it,
// and the GH2O ends up beside the controller it is for. Balance must be
// scheduled; nothing moves otherwise. What a room wants here it is also
// fed (ShareDecl.feed, 10 Dec 2026): any shortfall counts and a lot of 5 is
// sent, so a remnant under TERMINAL_MIN_SEND in the wrong terminal (50 OH
// held a GH2O task up for a day) still reaches the room that reacts it.

const kPace = 50;
const kHold = 500;
// Both inputs pooled this much for a reaction to become a candidate.
const kMinInput = 100;
// A reagent counts as obtainable at this much, held or in compounds that
// split into it (useful()).
const kUseful = 300;
// A reagent pooled under this is worth splitting a compound for.
const kPlenty = 5000;
// What a room wants on hand of each input of its task, and what the focus
// room wants of the goal (all of it).
const kTaskWant = 2000;
const kGoalWant = 1000000;
const kDefaultGoal = RESOURCE_GHODIUM_ACID;
const kBy = "LabCentral";

interface Cand {
    res: ResourceConstant
    reverse: boolean
    why: string
}

interface CentralMem {
    tasks?: { [room: string]: Task }
    // The goal product; absent = kDefaultGoal, null = none.
    goal?: ResourceConstant | null
    // Console overrides of the split rule, by compound.
    splits?: { [res: string]: boolean }
    hold?: boolean
    // Last tick plan() ran.
    planned?: number
}

// A room's task: what its labs run. `pend` is the task it was handed and
// turns to once the inputs are in the room (file header).
interface Task {
    res: ResourceConstant
    reverse?: boolean
    since: number
    at: number
    why: string
    pend?: { res: ResourceConstant, reverse?: boolean, why: string }
}

type Stock = { [res: string]: number };

const keyOf = (t: { res: string, reverse?: boolean }) => (t.reverse ? "-" : "+") + t.res;

@register
export class LabCentral extends Service {
    get mem(): CentralMem {
        return Memory.labcentral = Memory.labcentral || {};
    }

    get goal(): ResourceConstant | null {
        const g = this.mem.goal;
        return g === undefined ? kDefaultGoal : g;
    }

    set goal(res: ResourceConstant | null) {
        if (res !== null && !reactionInputs(res).length) throw new Error(`${res} is not a lab product`);
        this.mem.goal = res;
    }

    get hold(): boolean | null {
        return !!this.mem.hold;
    }

    set hold(on: boolean | null) {
        if (on) this.mem.hold = true;
        else delete this.mem.hold;
    }

    // Console: split `res` whatever the rule says (true), never (false),
    // or by the rule (null).
    split(res: ResourceConstant, on: boolean | null = true): string {
        if (!reactionInputs(res).length) throw new Error(`${res} is no compound`);
        const all = this.mem.splits = this.mem.splits || {};
        if (on === null) delete all[res];
        else all[res] = on;
        return this.replan();
    }

    replan(): string {
        this.plan();
        return this.status();
    }

    labRooms(): Room[] {
        return _.filter(Game.rooms, r => !!r.controller?.my && !!r.terminal?.my && r.terminal.isActive() &&
            !r.memory.optboost && r.findStructs(STRUCTURE_LAB).length >= 3);
    }

    // Everything a room holds: terminal, storage, labs, our creeps' loads.
    stockOf(room: Room): Stock {
        const out: Stock = {};
        const add = (store: StoreDefinition | undefined) => {
            if (!store) return;
            for (const r of Object.keys(store) as ResourceConstant[]) out[r] = (out[r] || 0) + store[r];
        };
        if (room.terminal?.my) add(room.terminal.store);
        if (room.storage?.my) add(room.storage.store);
        for (const lab of room.findStructs(STRUCTURE_LAB) as StructureLab[]) {
            if (lab.mineralType) out[lab.mineralType] = (out[lab.mineralType] || 0) + lab.store[lab.mineralType];
        }
        for (const c of room.find(FIND_MY_CREEPS)) add(c.store);
        return out;
    }

    // Per owned room, and the sum.
    stocks(): [Map<string, Stock>, Stock] {
        const per = new Map<string, Stock>();
        const pool: Stock = {};
        for (const room of _.filter(Game.rooms, r => !!r.controller?.my)) {
            const s = this.stockOf(room);
            per.set(room.name, s);
            for (const r of Object.keys(s)) pool[r] = (pool[r] || 0) + s[r];
        }
        return [per, pool];
    }

    // The goal and everything under it in the reaction table.
    chain(): string[] {
        const out: string[] = [];
        const walk = (res: string) => {
            if (_.contains(out, res)) return;
            out.push(res);
            for (const p of reactionInputs(res)) walk(p);
        };
        const goal = this.goal;
        if (goal) walk(goal);
        return out;
    }

    // The part of the chain worth feeding: the walk goes under a compound
    // only when both its inputs can be had, kUseful of each, held or in
    // compounds that split into it, or made the same way in turn. For GH2O
    // with GO in stock that is GH, OH, G, H, O: not the ZK and UL under G,
    // which nothing we hold makes, so ZH and UH are not split for Z and U.
    useful(pool: Stock): string[] {
        const compounds = Object.keys(pool).filter(d => reactionInputs(d).length && !_.contains(reactionInputs(d), RESOURCE_CATALYST));
        const have = (r: string) => (pool[r] || 0) + _.sum(compounds, d => _.contains(reactionInputs(d), r) ? pool[d] : 0);
        const can = (r: string, depth = 0): boolean => have(r) >= kUseful ||
            (depth < 6 && reactionInputs(r).length > 0 && _.every(reactionInputs(r), p => can(p, depth + 1)));
        const out: string[] = [];
        const walk = (res: string) => {
            if (_.contains(out, res)) return;
            out.push(res);
            const ins = reactionInputs(res);
            if (ins.length && _.every(ins, p => can(p))) for (const p of ins) walk(p);
        };
        const goal = this.goal;
        if (goal) walk(goal);
        return out;
    }

    // The compounds to split, most pooled stock first (file header, 1).
    splitList(pool: Stock, chain: string[]): Cand[] {
        const useful = this.useful(pool);
        const flags = this.mem.splits || {};
        const out: Cand[] = [];
        for (const d of Object.keys(pool) as ResourceConstant[]) {
            const ins = reactionInputs(d);
            if (!ins.length || pool[d] < LAB_REACTION_AMOUNT || flags[d] === false) continue;
            if (flags[d] === true) {
                out.push({ res: d, reverse: true, why: `split ${d} ${pool[d]} (console)` });
                continue;
            }
            if (_.contains(chain, d) || _.contains(ins, RESOURCE_CATALYST)) continue;
            const wanted = ins.filter(r => _.contains(useful, r) && (pool[r] || 0) < kPlenty);
            if (wanted.length) out.push({ res: d, reverse: true, why: `split ${d} ${pool[d]} for ${wanted.join(",")}` });
        }
        return _.sortBy(out, c => -pool[c.res]);
    }

    // The candidate tasks in priority order (file header).
    candidates(pool: Stock): Cand[] {
        const goal = this.goal;
        if (!goal || this.mem.hold) return [];
        const chain = this.chain();
        const splits = this.splitList(pool, chain);
        const running = new Set(_.map(this.mem.tasks || {}, t => keyOf(t)));
        const reacts: Cand[] = [];
        for (const res of chain as ResourceConstant[]) {
            const ins = reactionInputs(res);
            if (!ins.length || _.any(splits, s => s.res === res)) continue;
            const need = running.has(keyOf({ res })) ? LAB_REACTION_AMOUNT : kMinInput;
            if (!_.every(ins, p => (pool[p] || 0) >= need)) continue;
            reacts.push({ res, reverse: false, why: `${ins.join(" + ")} -> ${res} (${pool[res] || 0}) toward ${goal}` });
        }
        const time = REACTION_TIME as { [res: string]: number };
        const rest = _.sortBy(reacts.filter(c => c.res !== goal), c => (pool[c.res] || 0) * 1000 - (time[c.res] || 0));
        return [...splits, ...reacts.filter(c => c.res === goal), ...rest];
    }

    // What a task eats.
    inputsOf(t: { res: string, reverse?: boolean }): string[] {
        return t.reverse ? [t.res] : reactionInputs(t.res);
    }

    // Each lab room's task (file header): kept, held, or handed out.
    assign(rooms: Room[], per: Map<string, Stock>, cands: Cand[]): Map<string, Cand> {
        const tasks = this.mem.tasks || {};
        const out = new Map<string, Cand>();
        const taken = new Set<string>();
        const want = cands.slice(0, rooms.length);
        const give = (room: Room, c: Cand) => {
            out.set(room.name, c);
            taken.add(keyOf(c));
        };
        // What the room was last handed: the pending task when it has one.
        const handed = (room: Room) => tasks[room.name]?.pend || tasks[room.name];
        for (const room of rooms) {
            const cur = handed(room);
            const c = cur && _.find(want, w => keyOf(w) === keyOf(cur));
            if (c && !taken.has(keyOf(c))) give(room, c);
        }
        for (const room of rooms) {
            const cur = tasks[room.name];
            if (out.has(room.name) || !cur || cur.pend || Game.time - cur.since >= kHold) continue;
            const c = _.find(cands, w => keyOf(w) === keyOf(cur));
            if (c && !taken.has(keyOf(c))) give(room, c);
        }
        for (const c of want) {
            if (taken.has(keyOf(c))) continue;
            const free = rooms.filter(r => !out.has(r.name));
            if (!free.length) break;
            const held = (r: Room) => _.sum(this.inputsOf(c), p => Math.min(per.get(r.name)?.[p] || 0, kTaskWant));
            give(_.max(free, held), c);
        }
        return out;
    }

    run(): Priority {
        // From the last plan, not a modulo: a tick the CPU gate skips this
        // row on must not cost a whole pace (LabPlan takes a task 200 old
        // for gone).
        if (this.booted && Game.time - (this.mem.planned || 0) < kPace) return "low";
        this.booted = true;
        this.plan();
        return "low";
    }

    private booted = false;

    plan() {
        const mem = this.mem;
        mem.planned = Game.time;
        const tasks = mem.tasks = mem.tasks || {};
        const rooms = this.labRooms();
        const [per, pool] = this.stocks();
        const cands = this.candidates(pool);
        const assigned = this.assign(rooms, per, cands);
        for (const room of rooms) {
            const labmem = room.memory.labs = room.memory.labs || {};
            const cur = tasks[room.name];
            const c = assigned.get(room.name);
            if (!c) {
                if (cur) this.release(room, "no task");
                continue;
            }
            labmem.managed = true;
            const stock = per.get(room.name) || {};
            const holds = (t: { res: string, reverse?: boolean }, n: number) => _.every(this.inputsOf(t), p => (stock[p] || 0) >= n);
            let run: { res: ResourceConstant, reverse?: boolean } = c;
            if (!cur || keyOf(cur) === keyOf(c)) {
                if (cur) {
                    cur.at = Game.time;
                    cur.why = c.why;
                    delete cur.pend;
                } else {
                    tasks[room.name] = { res: c.res, reverse: c.reverse || undefined, since: Game.time, at: Game.time, why: c.why };
                    debug.log(this.name, room.name, "labs ->", c.reverse ? `split ${c.res}` : c.res, `(${c.why})`);
                }
            } else if (!holds(c, kMinInput) && holds(cur, LAB_REACTION_AMOUNT)) {
                // Pending (file header): the labs stay on `cur`.
                if (!cur.pend || keyOf(cur.pend) !== keyOf(c)) {
                    debug.log(this.name, room.name, "labs stay on", cur.res, "until the inputs of", c.reverse ? `split ${c.res}` : c.res, "are here");
                }
                cur.at = Game.time;
                cur.pend = { res: c.res, reverse: c.reverse || undefined, why: c.why };
                run = cur;
            } else {
                tasks[room.name] = { res: c.res, reverse: c.reverse || undefined, since: Game.time, at: Game.time, why: c.why };
                debug.log(this.name, room.name, "labs ->", c.reverse ? `split ${c.res}` : c.res, `(${c.why})`);
            }
            // Also after orderedLabs dropped the plan (a new lab).
            if (labmem.current !== run.res || !!labmem.reverse !== !!run.reverse) room.terminal!.setLabs(run.res, !!run.reverse);
        }
        for (const name of Object.keys(tasks)) {
            if (!_.any(rooms, r => r.name === name)) delete tasks[name];
        }
        this.declare(rooms, assigned, cands);
    }

    // Give a room's labs back: to its LabPlan when one is scheduled (it
    // chooses on its next run), else cleared for the Chemist to drain.
    release(room: Room, why: string) {
        delete this.mem.tasks?.[room.name];
        debug.log(this.name, room.name, "labs released:", why);
        if (_.contains(Memory.scheduler?.services || [], `LabPlan ${room.name}`)) return;
        const labmem = room.memory.labs;
        if (!labmem) return;
        for (const lab of room.orderedLabs()) lab.planType = null;
        delete labmem.current;
        delete labmem.reverse;
    }

    // The resources in play: the chain, the split compounds, their reagents.
    inPlay(cands: Cand[]): string[] {
        const out = this.chain();
        for (const c of cands) {
            for (const r of [c.res, ...reactionInputs(c.res)]) if (!_.contains(out, r)) out.push(r);
        }
        return out;
    }

    // The lab rooms' share declarations (file header, Sharing).
    declare(rooms: Room[], assigned: Map<string, Cand>, cands: Cand[]) {
        const goal = this.goal;
        const focus = focusRoom();
        const give = this.inPlay(cands).sort();
        const mine = (name: string) => shareDecl(name)?.by === kBy;
        for (const room of rooms) {
            const have = shareDecl(room.name);
            if (have && have.by !== kBy) continue;
            const c = assigned.get(room.name);
            const want: { [res: string]: number } = {};
            if (c) for (const p of this.inputsOf(c)) want[p] = kTaskWant;
            // The task the labs still run while `c` is pending keeps its inputs.
            const running = this.mem.tasks?.[room.name];
            if (running?.pend) for (const p of this.inputsOf(running)) want[p] = kTaskWant;
            if (goal && room.name === focus) want[goal] = kGoalWant;
            // The focus ctrl's fallback boosts (Hub.ctrlBoosts behind the
            // first: GH behind GH2O) while the labs make nothing of them
            // (labplan.ts boostSpare; a task that eats one ends the want).
            if (room.name === focus) {
                const list: string[] = (Memory.missions[`Hub ${focus}`] as any)?.ctrlboosts || [];
                list.forEach((r, i) => {
                    if (i > 0 && want[r] === undefined && boostSpare(r, list.slice(0, i))) want[r] = kTaskWant;
                });
            }
            // Fed (ms.balance.ts ShareDecl.feed): the other terminals send
            // these down to their last reaction's worth.
            const decl: ShareDecl = { want, give, by: kBy, feed: Object.keys(want).sort() };
            if (!give.length) {
                if (have) shareOptOut(room.name);
            } else if (!_.isEqual(have, decl)) {
                shareOptIn(room.name, decl);
            }
        }
        for (const name of Object.keys(Memory.balance?.share || {})) {
            if (mine(name) && !_.any(rooms, r => r.name === name)) shareOptOut(name);
        }
    }

    kill() {
        for (const room of this.labRooms()) {
            if (this.mem.tasks?.[room.name]) this.release(room, "LabCentral killed");
            if (shareDecl(room.name)?.by === kBy) shareOptOut(room.name);
        }
        delete this.mem.tasks;
        super.kill();
    }

    status(): string {
        const mem = this.mem;
        const [per, pool] = this.stocks();
        const goal = this.goal;
        const rooms = this.labRooms().map(room => {
            const t = mem.tasks?.[room.name];
            const s = per.get(room.name) || {};
            const ins = t ? this.inputsOf(t).map(p => `${p}:${s[p] || 0}`).join(" ") : "";
            const pend = t?.pend ? ` PENDING ${t.pend.reverse ? "split " : ""}${t.pend.res} [${this.inputsOf(t.pend).map(p => `${p}:${s[p] || 0}`).join(" ")}]` : "";
            return `\n  ${room.name} ${t ? `${t.reverse ? "split " : ""}${t.res} since:${Game.time - t.since} [${ins}] (${t.why})${pend}` : "no task"}`;
        });
        const cands = this.candidates(pool).map(c => (c.reverse ? "split " : "") + c.res).join(", ");
        const play = this.inPlay(this.candidates(pool)).map(r => `${r}:${pool[r] || 0}`).join(" ");
        const flags = _.map(mem.splits || {}, (on, res) => `${res}:${on ? "split" : "never"}`).join(" ");
        const balance = _.contains(Memory.scheduler?.services || [], "Balance") ? "" : " NO Balance scheduled: nothing is shared";
        return super.status() + ` goal:${goal || "none"}${mem.hold ? " HOLD" : ""} focus:${focusRoom() || "none"}${balance}` +
            `${flags ? ` splits[${flags}]` : ""} candidates[${cands}]${rooms.join("")}\n  pooled: ${play}`;
    }
}
