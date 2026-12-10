import { register, Priority, Service } from "process";
import * as debug from "debug";
import { kStandardPlan, planOf, planResources, ruledResources, ruleForPlan } from "stockrules";
import { padStock } from "optboost";
import { terminalBusy, useTerminal } from "marketcfg";
import { terminalConnected } from "season12";
import { FocusMem, kBankUpgraders, kSupportBank } from "focus";
import { kEnergyPer } from "job.upgrader";
import { kHomeFloor } from "ms.xfer";

// Smallest energy gap between the fullest and emptiest terminal that is
// worth a send; half the gap goes.
const kMinGap = 5000;
// Ticks between "no terminal" and "holding" log lines.
const kLogPace = 100;
// Every RCL8 room is brought up to this much of each base mineral (terminal
// + storage) by the RCL8 room holding the most of it, which keeps this much
// itself.
const kBaseFloor = 10000;
const kBaseMinerals: ResourceConstant[] = [
    RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_UTRIUM, RESOURCE_LEMERGIUM,
    RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM, RESOURCE_CATALYST,
];
// The catalyzed boosts (tier 3) the RCL8 rooms level among themselves
// (shareBoosts, since 31 Oct 2026): the room holding the most of one sends
// the room holding the least a kBoostShare-th of the difference when it
// holds kBoostRatio times as much and at least kBoostGap more. The gap
// makes the share at least TERMINAL_MIN_SEND.
const kBoosts: ResourceConstant[] = [
    RESOURCE_CATALYZED_UTRIUM_ACID, RESOURCE_CATALYZED_UTRIUM_ALKALIDE,
    RESOURCE_CATALYZED_KEANIUM_ACID, RESOURCE_CATALYZED_KEANIUM_ALKALIDE,
    RESOURCE_CATALYZED_LEMERGIUM_ACID, RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE,
    RESOURCE_CATALYZED_ZYNTHIUM_ACID, RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,
    RESOURCE_CATALYZED_GHODIUM_ACID, RESOURCE_CATALYZED_GHODIUM_ALKALIDE,
];
const kBoostRatio = 2;
const kBoostGap = 3 * TERMINAL_MIN_SEND;
const kBoostShare = 3;
// Where every terminal's thorium goes when neither Memory.balance.thorium
// nor a scheduled ReactorDepot mission (its home room, ms.reactordepot.ts)
// says otherwise.
const kThoriumRoom = "W25S7";
// RCL at which a room has labs and shares base minerals with its peers.
const kLabRCL = 8;

// Share declarations (the share pass, Nov 2026): what a terminal wants
// kept (resource -> amount, terminal + storage, plus a boost pad's lab for
// its boost) and what it gives away above that ("all" = anything it holds
// over its want, 0 for what it does not want; {except} = all but those;
// a list = only those). A preset is resolved from the room's market plan
// every time it is read (sharePresets).
export interface ShareDecl {
    preset?: string
    want?: { [res: string]: number }
    give?: "all" | { except: string[] } | string[]
    // Who wrote it, when not the console (LabCentral rewrites its own).
    by?: string
    // Wanted resources the room is fed (LabCentral: the inputs of its lab
    // task, the goal boost of the focus room): any shortfall counts and a
    // lot of kFeedMin is worth a send, so the other terminals empty
    // themselves of it down to the last reaction's worth instead of
    // sitting on a remnant under TERMINAL_MIN_SEND.
    feed?: string[]
}

// Sends kept for status().
const kShareLog = 20;
// A share is sent once the wanting room is this share of its want short: a
// room using a resource steadily would otherwise draw a send every time it
// was TERMINAL_MIN_SEND down, and every send is ten ticks the giving
// terminal cannot deal in (W3N4's is the live trader's).
const kShareMinFrac = 0.1;
// Energy a giving terminal keeps for itself: its fees, the trader's.
const kShareKeepEnergy = 20000;
// The smallest lot sent to a room that is fed the resource (ShareDecl.feed):
// one reaction's worth.
const kFeedMin = 5;

// Concentration (focusPass, Dec 2026; focus.ts). A supporter sends the
// focus energy once its surplus is this much (one send is ten ticks of its
// terminal).
const kFocusMinSend = 5000;
// Energy a supporter's terminal keeps for its own fees and sales.
const kFocusTermKeep = 10000;
// Most surplus a supporter's hub creep stages in the terminal at a time.
const kFocusFillMax = 50000;
// What a room that is the home of a Startup, Xfer or XferStartup keeps on
// top of Xfer's kHomeFloor (under which the fedexes stop) as a supporter.
const kFocusHomeCushion = 25000;

declare global {
    interface Memory {
        balance?: {
            // Rooms whose terminals share energy and minerals (addRoom / removeRoom).
            rooms: string[]
            // Rooms opted in to the share pass (share / unshare), and the
            // last kShareLog sends it made.
            share?: { [room: string]: ShareDecl }
            shared?: string[]
            // Room every other terminal sends its thorium to (setThoriumRoom);
            // kThoriumRoom when unset.
            thorium?: string
            // The single mineral room of before 27 Oct 2026; deleted on sight.
            minerals?: string
            // Energy concentration (focus.ts): the focus room and its
            // supporters, rewritten each run; `concentrate` false turns it off.
            focus?: FocusMem
            concentrate?: boolean
        }
    }
}

// "Balance": energy and minerals between the terminals of the rooms it has
// been given (docs/balance-design.md). Each tick every listed terminal off
// cooldown makes at most one send, the first rule that applies:
//
//   1. thorium: all of it to the thorium room (every room but that one);
//   2. a room under RCL8 (no labs): one non-energy resource to the nearest
//      RCL8 terminal in the list, only what it holds more of than that room
//      (terminal + storage, Balance.stock), at most the gap;
//   3. an RCL8 room: a base mineral it holds the most of among the RCL8
//      rooms and more than kBaseFloor of, to the RCL8 room holding the
//      least of it while that is under the floor; the donor keeps the floor;
//   4. an RCL8 room: a catalyzed boost (kBoosts) it holds the most of among
//      the RCL8 rooms, kBoostRatio times the least holder's stock and
//      kBoostGap more, to that holder: a kBoostShare-th of the difference.
//
// Every send is capped by the destination's room and by what the sender's
// energy pays the fee on; a partial send that would strand under
// TERMINAL_MIN_SEND goes whole when it can, else waits. Then the fullest
// terminal off cooldown that did not send this tick sends half the energy
// gap to the emptiest listed one when the gap is kMinGap or more.
//
//   scheduleService('Balance')
//   getService('Balance').addRooms('W26S8', 'W25S7')
//   getService('Balance').addRoom('W27S5')
//   getService('Balance').removeRoom('W25S7')
//   getService('Balance').setThoriumRoom('W25S7')   // no argument: back to the default
//   getService('Balance').stocks()                  // base minerals per RCL8 room
//   getService('Balance').boosts()                  // catalyzed boosts per RCL8 room
//
// Rooms without vision, without a terminal we own, or whose terminal is
// inactive (an unclaimed room keeps our structures: W27S5, Oct 2026; a send
// into such a terminal destroys the energy) are skipped (logged every
// kLogPace ticks), so a room may be added before its terminal stands.
//
// The share pass (Nov 2026), after all of the above, for the terminals
// opted in to it (Memory.balance.share, a ShareDecl each; independent of
// the rooms list: a room only opted in is touched by this pass alone):
// each one off cooldown that did not send this tick sends one resource it
// gives and holds a surplus of (over its own want) to the opted-in
// terminal furthest under its want of it, min(deficit, surplus) (sharePass).
// Presets come from the market plans (stockrules.ts): `startup` wants the
// standard amount (`stock`) of the plan's resources and gives everything
// else, `standard` wants the `stock` of every ruled resource and gives what
// it holds above it. The Startup mission opts its room in (startup) and its
// home (standard, unless it already has a declaration).
//
//   getService('Balance').share('W5N1', 'startup')   // preset, or a ShareDecl; default preset = the room's plan
//   getService('Balance').unshare('W5N1')
//   getService('Balance').shares()                   // declarations, resolved, and the last sends
@register
export class Balance extends Service {
    get memory(): NonNullable<Memory["balance"]> {
        return Memory.balance = Memory.balance || { rooms: [] };
    }

    get rooms(): string[] {
        return this.memory.rooms;
    }

    addRoom(roomName: string): string[] {
        if (!_.contains(this.rooms, roomName)) this.rooms.push(roomName);
        return this.rooms;
    }

    addRooms(...roomNames: string[]): string[] {
        for (const name of roomNames) this.addRoom(name);
        return this.rooms;
    }

    removeRoom(roomName: string): string[] {
        _.pull(this.rooms, roomName);
        return this.rooms;
    }

    // The thorium room: the console override, else the home of the scheduled
    // ReactorDepot (the terminal its warrunners load from), else kThoriumRoom.
    get thoriumRoom(): string {
        if (this.memory.thorium) return this.memory.thorium;
        const depot = _.find(Memory.scheduler?.services || [], s => /^ReactorDepot /.test(s));
        return depot ? depot.split(" ")[1] : kThoriumRoom;
    }

    // Console: the room that collects thorium; no argument restores the default.
    setThoriumRoom(roomName: string | null = null): string {
        if (roomName) this.memory.thorium = roomName;
        else delete this.memory.thorium;
        return this.thoriumRoom;
    }

    // Our active terminal in each listed room that is visible and has one.
    terminals(): StructureTerminal[] {
        const terms: StructureTerminal[] = [];
        for (const name of this.rooms) {
            const term = Game.rooms[name]?.terminal;
            if (term?.my && term.isActive()) {
                terms.push(term);
            } else if (Game.time % kLogPace === 0) {
                debug.log(this.name, term?.my ? "inactive terminal in" : "no terminal of ours in", name);
            }
        }
        return terms;
    }

    static isLabRoom(term: StructureTerminal): boolean {
        return (term.room.controller?.level || 0) >= kLabRCL;
    }

    // Largest amount, at most `amount`, that `term` can send to `dest` with
    // the transfer fee paid from the same energy, `energy` of it at most
    // (all the terminal holds by default); the fee falls with the amount,
    // so a few passes settle it.
    affordable(term: StructureTerminal, amount: number, dest: string, energy = term.store.energy): number {
        const cost = (n: number) => Game.market.calcTransactionCost(n, term.room.name, dest);
        for (let i = 0; i < 8 && amount >= TERMINAL_MIN_SEND && amount + cost(amount) > energy; i++) {
            amount = Math.min(amount, energy - cost(amount));
        }
        return amount >= TERMINAL_MIN_SEND ? amount : 0;
    }

    // What a room holds of `res` in its terminal and storage.
    static stock(room: Room, res: ResourceConstant): number {
        return (room.terminal?.store[res] || 0) + (room.storage?.store[res] || 0);
    }

    // Send up to `amount` of `res` from `term` to `dest`: capped by the
    // destination's room and the fee the sender's energy covers, never
    // under TERMINAL_MIN_SEND, and never a partial send that would strand
    // under TERMINAL_MIN_SEND behind (that remainder could never ship by
    // itself): the lot goes instead when it fits and the fee covers it,
    // else the terminal holds until it can. True when it went.
    ship(term: StructureTerminal, res: ResourceConstant, amount: number, dest: StructureTerminal, why: string, min: number = TERMINAL_MIN_SEND): boolean {
        const have = term.store[res] || 0;
        const to = dest.room.name;
        if (this.cutOff(term, to, why)) return false;
        const room = dest.store.getFreeCapacity(res) || 0;
        const fee = (n: number) => Game.market.calcTransactionCost(n, term.room.name, to);
        amount = Math.min(amount, have, room);
        if (amount < have && have - amount < min && have <= room && fee(have) <= term.store.energy) amount = have;
        const cost = fee(amount);
        if (cost > term.store.energy) amount = Math.floor(amount * term.store.energy / cost);
        if (amount < min) return false;
        if (amount < have && have - amount < min) {
            if (Game.time % kLogPace === 0) debug.log(this.name, term.room.name, "holds", have, res, "until it can send all of it", `(${why})`);
            return false;
        }
        const err = term.send(res, amount, to, this.name);
        if (err !== OK) {
            debug.log(this.name, "send failed", err, amount, res, term.room.name, "->", to, `(${why})`);
            return false;
        }
        debug.log(this.name, "sent", amount, res, term.room.name, "->", to, `(${why})`);
        return true;
    }

    // Season 12: a send between rooms the terminal network does not join
    // this tick would return ERR_NO_PATH (season12.ts). Every rule asks
    // here first, so a cut pair is passed over and the next rule or the
    // next destination gets the terminal.
    cutOff(term: StructureTerminal, to: string, why: string): boolean {
        if (terminalConnected(term.room.name, to)) return false;
        if (Game.time % kLogPace === 0) debug.log(this.name, term.room.name, "has no terminal path to", to, `(${why})`);
        return true;
    }

    // Rule 1: thorium to the thorium room.
    sendThorium(term: StructureTerminal, terms: StructureTerminal[]): boolean {
        // RESOURCE_THORIUM is typed optional (reactor.ts): no such resource off the season shard.
        const thorium = RESOURCE_THORIUM;
        if (!thorium) return false;
        const to = this.thoriumRoom;
        if (term.room.name === to) return false;
        const have = term.store[thorium] || 0;
        if (have < TERMINAL_MIN_SEND) return false;
        const dest = _.find(terms, t => t.room.name === to);
        if (!dest) return false;
        return this.ship(term, thorium, have, dest, "thorium");
    }

    // Rule 2: a feeder room's minerals and compounds to its nearest RCL8
    // room, the first resource that ships, what it holds more of than that
    // room.
    feedLabRoom(term: StructureTerminal, labTerms: StructureTerminal[]): boolean {
        const hubs = labTerms.filter(t => t.id !== term.id);
        if (!hubs.length) return false;
        const hub = _.min(hubs, t => Game.map.getRoomLinearDistance(term.room.name, t.room.name));
        for (const res of Object.keys(term.store) as ResourceConstant[]) {
            if (res === RESOURCE_ENERGY || res === RESOURCE_THORIUM || term.store[res] < TERMINAL_MIN_SEND) continue;
            const gap = Balance.stock(term.room, res) - Balance.stock(hub.room, res);
            if (gap < TERMINAL_MIN_SEND) continue;
            if (this.ship(term, res, Math.min(term.store[res], gap), hub, "feeding " + hub.room.name)) return true;
        }
        return false;
    }

    // Rule 3: an RCL8 room tops up a peer under kBaseFloor of a base
    // mineral, when it is the peer holding the most of it and keeps the
    // floor itself.
    shareBase(term: StructureTerminal, labTerms: StructureTerminal[]): boolean {
        if (labTerms.length < 2) return false;
        for (const res of kBaseMinerals) {
            if ((term.store[res] || 0) < TERMINAL_MIN_SEND) continue;
            const donor = _.max(labTerms, t => Balance.stock(t.room, res));
            if (donor.id !== term.id) continue;
            const spare = Balance.stock(term.room, res) - kBaseFloor;
            if (spare < TERMINAL_MIN_SEND) continue;
            const peers = labTerms.filter(t => t.id !== term.id);
            const low = _.min(peers, t => Balance.stock(t.room, res));
            const short = kBaseFloor - Balance.stock(low.room, res);
            if (short < TERMINAL_MIN_SEND) continue;
            if (this.ship(term, res, Math.min(spare, short), low, "floor " + res)) return true;
        }
        return false;
    }

    // Rule 4: an RCL8 room levels a catalyzed boost down to the peer holding
    // the least, when it is the peer holding the most, has kBoostRatio times
    // the least holder's stock and kBoostGap more: a kBoostShare-th of the
    // difference goes (at least TERMINAL_MIN_SEND by the gap), so repeated
    // sends close in without the two rooms swapping the lead.
    shareBoosts(term: StructureTerminal, labTerms: StructureTerminal[]): boolean {
        if (labTerms.length < 2) return false;
        for (const res of kBoosts) {
            if ((term.store[res] || 0) < TERMINAL_MIN_SEND) continue;
            const donor = _.max(labTerms, t => Balance.stock(t.room, res));
            if (donor.id !== term.id) continue;
            const peers = labTerms.filter(t => t.id !== term.id);
            const low = _.min(peers, t => Balance.stock(t.room, res));
            const have = Balance.stock(term.room, res);
            const theirs = Balance.stock(low.room, res);
            const diff = have - theirs;
            if (have < kBoostRatio * theirs || diff < kBoostGap) continue;
            const share = Math.floor(diff / kBoostShare);
            if (this.ship(term, res, Math.min(share, term.store[res]), low, "levelling " + res)) return true;
        }
        return false;
    }

    // The energy leveller: the fullest terminal off cooldown that did not
    // send this tick (`sent`) sends half the gap to the emptiest listed one
    // (receiving needs no cooldown).
    levelEnergy(terms: StructureTerminal[], sent: Set<string>) {
        if (terms.length < 2) return;
        const senders = terms.filter(t => !terminalBusy(t) && !sent.has(t.id));
        if (!senders.length) return;
        const high = _.max(senders, t => t.store.energy);
        // The emptiest terminal the sender reaches (all of them off Season 12).
        const reach = terms.filter(t => terminalConnected(high.room.name, t.room.name));
        if (reach.length < 2) return;
        const low = _.min(reach, t => t.store.energy);
        if (high.id === low.id) return;
        const gap = high.store.energy - low.store.energy;
        if (gap < kMinGap) return;

        const dest = low.room.name;
        const want = Math.min(Math.floor(gap / 2), low.store.getFreeCapacity(RESOURCE_ENERGY));
        const amount = this.affordable(high, want, dest);
        if (!amount) {
            debug.log(this.name, high.room.name, "cannot afford to send", want, "to", dest);
            return;
        }
        const err = high.send(RESOURCE_ENERGY, amount, dest, this.name);
        if (err !== OK) {
            debug.log(this.name, "send failed", err, amount, high.room.name, "->", dest);
        } else {
            debug.log(this.name, "sent", amount, high.room.name, "->", dest, "gap was", gap);
            // The share pass runs after this in the same tick.
            sent.add(high.id);
            useTerminal(high);
        }
    }

    run(): Priority {
        if (this.memory.minerals) {
            debug.log(this.name, "dropping the old mineral room", this.memory.minerals, "(rules in docs/balance-design.md)");
            delete this.memory.minerals;
        }
        const terms = this.terminals();
        const labTerms = terms.filter(Balance.isLabRoom);
        // A terminal that sent this tick shows no cooldown until next tick.
        const sent = new Set<string>();
        for (const term of terms) {
            if (term.cooldown > 0) continue;
            const went = this.sendThorium(term, terms) ||
                (Balance.isLabRoom(term)
                    ? this.shareBase(term, labTerms) || this.shareBoosts(term, labTerms)
                    : this.feedLabRoom(term, labTerms));
            if (went) sent.add(term.id);
        }
        if (!this.focusPass(terms, sent)) this.levelEnergy(terms, sent);
        this.sharePass(sent);
        return "low";
    }

    // ---- concentration (Dec 2026, focus.ts)

    // `concentrate = false` (console, persisted) turns the concentration
    // off: the energy levelling runs as before and every Hub follows its
    // own `coast`. null or true turns it back on.
    get concentrate(): boolean | null {
        return this.memory.concentrate !== false;
    }

    set concentrate(on: boolean | null) {
        if (on === false) this.memory.concentrate = false;
        else delete this.memory.concentrate;
    }

    // The focus among the listed terminals: the RCL6 room with the least
    // controller progress left, else the RCL7 room with the least.
    static pickFocus(terms: StructureTerminal[]): StructureTerminal | null {
        for (const level of [6, 7]) {
            const at = terms.filter(t => t.room.controller?.my && t.room.controller.level === level);
            if (at.length) return _.min(at, t => t.room.controller!.progressTotal - t.room.controller!.progress);
        }
        return null;
    }

    // Energy a room holds in its storage and terminal (a supporter's stock).
    static energy(room: Room): number {
        return Balance.stock(room, RESOURCE_ENERGY);
    }

    // Storage energy per upgrader of the room's Hub: its `reserve`, else
    // the stock kEnergyPer.
    static perUpgrader(roomName: string): number {
        const mem = Memory.missions[`Hub ${roomName}`] as { reserve?: number } | undefined;
        return mem?.reserve || kEnergyPer;
    }

    // Energy a supporter keeps: its Hub's per-upgrader energy (its reserve),
    // and Xfer's kHomeFloor plus a cushion while a Startup, Xfer or
    // XferStartup takes its fedexes from it (they stop under the floor).
    // A Startup with no home argument is homed at its nearest spawn room
    // (Startup.homeName), which only the live service knows.
    static supportKeep(roomName: string): number {
        const homes = (Memory.scheduler?.services || []).some(s => {
            const m = /^(Startup|Xfer|XferStartup) \S+(?: (\S+))?/.exec(s);
            if (!m) return false;
            const home = m[2] ?? (m[1] === "Startup" ? Service.getType<Service & { homeName?: string | null }>(s)?.homeName : null);
            return home === roomName;
        });
        return Math.max(Balance.perUpgrader(roomName), homes ? kHomeFloor + kFocusHomeCushion : 0);
    }

    // The concentration: pick the focus, decide whether it is full and what
    // each supporter (every other listed terminal the network joins to it)
    // keeps, whether it coasts and what its terminal is filled to; then each
    // supporter off cooldown that did not send this tick sends the focus its
    // surplus, never past the focus's full mark. Writes Memory.balance.focus
    // (focus.ts reads it for the Hubs); false, with the record dropped, when
    // there is no focus or nobody to support it (the levelling runs then).
    focusPass(terms: StructureTerminal[], sent: Set<string>): boolean {
        const focus = this.concentrate ? Balance.pickFocus(terms) : null;
        const supporters = focus ? terms.filter(t => t.id !== focus.id && terminalConnected(t.room.name, focus.room.name)) : [];
        if (!focus || !supporters.length) {
            delete this.memory.focus;
            return false;
        }
        const name = focus.room.name;
        const per = Balance.perUpgrader(name);
        const full = per * kBankUpgraders;
        const resume = full - per;
        // The storage alone: what the Hub counts its upgraders from
        // (Upgrader.want); the terminal's share is passing through.
        let stock = focus.room.storage?.store.energy || 0;
        const prev = this.memory.focus;
        let paused = prev?.room === name ? prev.paused : false;
        if (stock >= full) paused = true;
        else if (stock < resume) paused = false;

        const support: FocusMem["support"] = {};
        for (const term of supporters) {
            const room = term.room;
            const keep = Balance.supportKeep(room.name);
            const surplus = Balance.energy(room) - keep;
            // An RCL8 supporter keeps its own `coast` (null): its
            // controller takes 15 a tick whatever it holds.
            const coast = (room.controller?.level || 0) >= 8 ? null : !paused || surplus < kSupportBank;
            const fill = !paused && surplus >= kFocusMinSend ? kFocusTermKeep + Math.min(surplus, kFocusFillMax) : 0;
            support[room.name] = { keep, surplus, coast, fill };
            if (paused || surplus < kFocusMinSend || terminalBusy(term) || sent.has(term.id)) continue;
            const want = Math.min(surplus, full - stock, focus.store.getFreeCapacity(RESOURCE_ENERGY) || 0);
            if (want < kFocusMinSend) continue;
            const n = this.affordable(term, want, name, term.store.energy - kFocusTermKeep);
            if (n < kFocusMinSend) continue;
            const err = term.send(RESOURCE_ENERGY, n, name, this.name);
            if (err !== OK) {
                debug.log(this.name, "send failed", err, n, room.name, "->", name, "(focus)");
                continue;
            }
            debug.log(this.name, "sent", n, room.name, "->", name, `(focus: ${stock}/${full}, ${room.name} keeps ${keep})`);
            sent.add(term.id);
            useTerminal(term);
            stock += n;
            support[room.name].surplus -= n + Game.market.calcTransactionCost(n, room.name, name);
        }
        if (prev?.room !== name || prev.paused !== paused) {
            debug.log(this.name, "focus", name, paused ? "full" : "taking energy", `${stock}/${full}`, "supporters", Object.keys(support).join(","));
        }
        // The focus room's own `coast` (Hub, console) is dropped for good:
        // the focus never coasts, but with this record stale (50 ticks,
        // focus.ts) the Hub fell back to it and could lay an RCL2-sized
        // ctrl for a whole life (E8N8 kept coast = 6 from before it was
        // the focus, 10 Dec 2026).
        const hub = Memory.missions[`Hub ${name}`] as { coast?: number } | undefined;
        if (hub && hub.coast !== undefined) {
            debug.log(this.name, "focus", name, "cleared its Hub's coast", hub.coast);
            delete hub.coast;
        }
        this.memory.focus = { at: Game.time, room: name, stock, full, resume, paused, support };
        return true;
    }

    // Console: the concentration, one line per room.
    focus(): string {
        const f = this.memory.focus;
        if (!this.concentrate) return "concentration off (concentrate = false)";
        if (!f) return "no focus (needs an RCL6 or RCL7 room and a supporter among the listed terminals)";
        const lines = [`t${f.at} focus ${f.room} ${f.paused ? "FULL" : "taking"} energy ${f.stock}/${f.full} (takes again under ${f.resume})`];
        for (const name in f.support) {
            const s = f.support[name];
            lines.push(`  ${name} keeps ${s.keep} surplus ${s.surplus} ${s.coast === null ? "own coast (RCL8)" : s.coast ? "coasting" : "upgrading itself"}${s.fill ? ` fill terminal to ${s.fill}` : ""}`);
        }
        return lines.join("\n");
    }

    // ---- the share pass (Nov 2026)

    // Our active terminal in each opted-in room that is visible and has one.
    shareTerminals(): StructureTerminal[] {
        const out: StructureTerminal[] = [];
        for (const name in this.memory.share || {}) {
            const term = Game.rooms[name]?.terminal;
            if (term?.my && term.isActive() && term.room.controller?.my) out.push(term);
        }
        return out;
    }

    // Each opted-in terminal off cooldown that did not send this tick sends
    // at most one resource: the first resource it holds that it gives and
    // holds a surplus of (stock over its own want, 0 when it wants none),
    // to the opted-in terminal furthest under its want of it, min(deficit,
    // surplus) within ship()'s caps (destination room, the fee from the
    // sender's energy, TERMINAL_MIN_SEND); energy goes with its fee paid
    // from the same store (affordable).
    sharePass(sent: Set<string>) {
        const terms = this.shareTerminals();
        if (terms.length < 2) return;
        const decls = new Map(terms.map(t => [t.id, resolveShare(t.room.name, this.memory.share![t.room.name])] as [string, ResolvedShare]));
        for (const term of terms) {
            if (terminalBusy(term) || sent.has(term.id)) continue;
            const mine = decls.get(term.id)!;
            for (const res of Object.keys(term.store) as ResourceConstant[]) {
                const held = term.store[res] || 0;
                if (held < kFeedMin || !mine.gives(res)) continue;
                const surplus = padStock(term.room, res) - (mine.want[res] || 0);
                if (surplus < kFeedMin) continue;
                let best: StructureTerminal | null = null;
                let deficit = 0;
                let min = TERMINAL_MIN_SEND;
                for (const other of terms) {
                    if (other.id === term.id) continue;
                    const decl = decls.get(other.id)!;
                    const want = decl.want[res];
                    if (!want) continue;
                    const short = want - padStock(other.room, res);
                    // Worth a send (kShareMinFrac) from a terminal lot of
                    // TERMINAL_MIN_SEND; a fed room (ShareDecl.feed) also
                    // takes a remnant under that, from kFeedMin up (a big
                    // stock is not dribbled out 5 at a time). The most
                    // short wins.
                    const normal = held >= TERMINAL_MIN_SEND && surplus >= TERMINAL_MIN_SEND &&
                        short >= Math.max(TERMINAL_MIN_SEND, kShareMinFrac * want);
                    const remnant = decl.feeds(res) && Math.min(held, surplus) < TERMINAL_MIN_SEND && short >= kFeedMin;
                    if (!normal && !remnant) continue;
                    const least = normal ? TERMINAL_MIN_SEND : kFeedMin;
                    if (short > deficit) {
                        deficit = short;
                        best = other;
                        min = least;
                    }
                }
                if (!best) continue;
                const amount = Math.min(deficit, surplus);
                const why = `share ${res}: ${best.room.name} short ${deficit}, ${term.room.name} spare ${surplus}`;
                if (this.shareSend(term, res, amount, best, why, min)) {
                    sent.add(term.id);
                    break;
                }
            }
        }
    }

    shareSend(term: StructureTerminal, res: ResourceConstant, amount: number, dest: StructureTerminal, why: string, min: number = TERMINAL_MIN_SEND): boolean {
        if (this.cutOff(term, dest.room.name, why)) return false;
        let went = false;
        if (res === RESOURCE_ENERGY) {
            // The giver's terminal keeps kShareKeepEnergy for its own fees.
            const spare = term.store.energy - kShareKeepEnergy;
            const n = this.affordable(term, Math.min(amount, spare, dest.store.getFreeCapacity(RESOURCE_ENERGY) || 0), dest.room.name);
            if (n < TERMINAL_MIN_SEND) return false;
            const err = term.send(RESOURCE_ENERGY, n, dest.room.name, this.name);
            if (err !== OK) {
                debug.log(this.name, "send failed", err, n, res, term.room.name, "->", dest.room.name, `(${why})`);
                return false;
            }
            debug.log(this.name, "sent", n, res, term.room.name, "->", dest.room.name, `(${why})`);
            amount = n;
            went = true;
        } else {
            const before = term.store[res] || 0;
            went = this.ship(term, res, amount, dest, why, min);
            amount = Math.min(amount, before);
        }
        if (went) {
            useTerminal(term);
            const log = this.memory.shared = this.memory.shared || [];
            log.push(`${Game.time} ${term.room.name}->${dest.room.name} ~${amount} ${res}`);
            if (log.length > kShareLog) log.splice(0, log.length - kShareLog);
        }
        return went;
    }

    // Console: opt a room in to the share pass with a preset ('startup',
    // 'standard'; default: the room's market plan) or a declaration of its
    // own ({ want: { energy: 50000 }, give: 'all' | { except: [...] } |
    // [...] }); unshare(room) opts it out. Shows the declarations.
    //   getService('Balance').share('W3N4')
    //   getService('Balance').share('W5N1', 'startup')
    //   getService('Balance').unshare('W5N1')
    share(roomName: string, decl?: string | ShareDecl): string {
        shareOptIn(roomName, decl);
        return this.shares();
    }

    unshare(roomName: string): string {
        shareOptOut(roomName);
        return this.shares();
    }

    // Console: every declaration, resolved: wants (with the room's stock)
    // and gives; then the last sends.
    shares(): string {
        const lines: string[] = [];
        for (const name in this.memory.share || {}) {
            const decl = this.memory.share![name];
            const r = resolveShare(name, decl);
            const room = Game.rooms[name];
            const wants = _.map(r.want, (n, res) => `${res}:${room ? padStock(room, res as ResourceConstant) : "?"}/${n}`).join(" ");
            const term = room?.terminal;
            const what = decl.preset ? `preset ${decl.preset}` : "own";
            lines.push(`${name} (${what}${term?.my && term.isActive() ? "" : ", no active terminal"}) gives ${r.desc}; wants ${wants || "nothing"}`);
        }
        const log = this.memory.shared || [];
        return (lines.length ? lines.join("\n") : "no room shares") + (log.length ? "\nlast sends:\n" + log.slice(-10).join("\n") : "");
    }

    // Console: base mineral stock (terminal + storage) per RCL8 room.
    stocks(): string {
        const rooms = this.rooms.map(n => Game.rooms[n]).filter(r => r && (r.controller?.level || 0) >= kLabRCL) as Room[];
        const head = "room  " + kBaseMinerals.map(r => _.padLeft(r, 7)).join("");
        const rows = rooms.map(r => r.name + " " + kBaseMinerals.map(m => _.padLeft(String(Balance.stock(r, m)), 7)).join(""));
        return [head, ...rows].join("\n");
    }

    // Console: catalyzed boost stock (terminal + storage) per RCL8 room.
    boosts(): string {
        const rooms = this.rooms.map(n => Game.rooms[n]).filter(r => r && (r.controller?.level || 0) >= kLabRCL) as Room[];
        const head = "room  " + kBoosts.map(r => _.padLeft(r, 7)).join("");
        const rows = rooms.map(r => r.name + " " + kBoosts.map(m => _.padLeft(String(Balance.stock(r, m)), 7)).join(""));
        return [head, ...rows].join("\n");
    }

    status(): string {
        const levels = this.rooms.map(name => {
            const term = Game.rooms[name]?.terminal;
            const rcl = term?.room.controller?.level ?? "?";
            return `${name}:${!term?.my ? "-" : term.isActive() ? term.store.energy : "inactive"}(${rcl})`;
        });
        const shares = _.keys(this.memory.share || {}).map(name => {
            const decl = this.memory.share![name];
            return `${name}:${decl.preset || "own"}`;
        });
        const last = _.last(this.memory.shared || []);
        const f = this.memory.focus;
        const focus = !this.concentrate ? " focus:off" : f ? ` focus:${f.room}${f.paused ? "(full)" : ""} ${f.stock}/${f.full} support:${_.keys(f.support).join(",")}` : "";
        return super.status() + " terminals " + (levels.join(",") || "none") + ` thorium:${this.thoriumRoom} floor:${kBaseFloor}` + focus +
            (shares.length ? ` share:${shares.join(",")}${last ? ` last:[${last}]` : ""}` : "");
    }
}

interface ResolvedShare {
    want: { [res: string]: number }
    gives: (res: string) => boolean
    feeds: (res: string) => boolean
    desc: string
}

// A declaration with its preset resolved (the room's market plan's rules,
// stockrules.ts ruleForPlan): `startup` (any plan but the standard one)
// wants the `stock` of each resource the plan lists and gives everything
// else it holds; `standard` wants the `stock` of every ruled resource that
// has one and gives whatever it holds above its want. A declaration's own
// want/give fields override the preset's.
export function resolveShare(roomName: string, decl: ShareDecl): ResolvedShare {
    // The standard preset walks every ruled resource: kept kShareCache ticks.
    const key = `${roomName}|${planOf(roomName)}|${JSON.stringify(decl)}`;
    const hit = shareCache.get(key);
    if (hit && Game.time - hit[0] < kShareCache) return hit[1];
    const out = resolveShareNow(decl);
    shareCache.set(key, [Game.time, out]);
    return out;
}

const kShareCache = 100;
const shareCache = new Map<string, [number, ResolvedShare]>();

function resolveShareNow(decl: ShareDecl): ResolvedShare {
    let want: { [res: string]: number } = {};
    let give: ShareDecl["give"] = "all";
    if (decl.preset) {
        const plan = decl.preset;
        const list = planResources(plan) || ruledResources();
        for (const res of list) {
            const stock = ruleForPlan(res, plan).stock;
            if (stock) want[res] = stock;
        }
        if (plan !== kStandardPlan) give = { except: list };
    }
    if (decl.want) want = decl.want;
    if (decl.give) give = decl.give;
    const g = give;
    const gives = (res: string) => g === "all" ? true : Array.isArray(g) ? _.contains(g, res) : !_.contains(g.except, res);
    const desc = g === "all" ? "all over its want" : Array.isArray(g) ? g.join(",") : `all but ${g.except.join(",")}`;
    const feed = decl.feed || [];
    const feeds = (res: string) => _.contains(feed, res);
    return { want, gives, feeds, desc: desc + (feed.length ? `; fed ${feed.join(",")}` : "") };
}

function balanceMem(): NonNullable<Memory["balance"]> {
    return Memory.balance = Memory.balance || { rooms: [] };
}

// The room's share declaration, or undefined.
export function shareDecl(roomName: string): ShareDecl | undefined {
    return Memory.balance?.share?.[roomName];
}

// Opt a room in (a preset name, default its market plan, or a declaration).
export function shareOptIn(roomName: string, decl?: string | ShareDecl) {
    const mem = balanceMem();
    const all = mem.share = mem.share || {};
    all[roomName] = typeof decl === "object" ? decl : { preset: decl || planOf(roomName) };
}

export function shareOptOut(roomName: string) {
    const all = Memory.balance?.share;
    if (all) delete all[roomName];
}
