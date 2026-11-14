import { getMetaManager } from "metastruct";
import type { Meta_boost } from "metaboot";
import type { JobCreep } from "job.creep";
import { fromXY } from "Rewalker";
import * as debug from "debug";

// Optional boosts at a room's boost pad (Nov 2026; first room W5N1). The
// pad is the boot meta Meta_boost (metaboot.ts): one lab, an unboost spot
// beside it (a container creeps stand on), the terminal. A room opts in
// with a config in Memory.rooms[x].optboost, written and cleared by the
// Startup mission's `boost` switch (ms.startup.ts); every room without one
// behaves as before.
//
//   config   { res: 'XGH2O', roles: ['upgrader', 'pioneer', 'ctrl'] }
//
// runPad(room), every tick from the mission: keeps the boost lab claimed
// for `res` (lab.boost, struct.lab.ts: the claim lasts 15 ticks), so the
// Chemist (job.chemist.ts) keeps it filled with the mineral (terminal, else
// storage) and energy, and sets Memory.rooms[x].labs.managed so runLabs
// never calls autoReactAll there (the room makes nothing).
//
// The jobs of the configured roles call the creep side at the top of their
// tick (Upgrader, Ctrl through optBoost; Pioneer through optUnboost and
// optBoostTake around its renew). A Ctrl takes the boost only while its own
// mission asks for it too (Hub.ctrlBoost: RCL7 and under):
//
//   optBoostTake  a creep in the room with no boost on it and more than
//                 kBoostTTL ticks to live takes the boost when the boost lab
//                 holds the mineral and energy for every part `res`
//                 boosts; otherwise it just works. Nothing waits on a fill.
//   optUnboost    a boosted creep near its end walks onto the unboost spot
//                 and the lab, off cooldown, unboosts it (the lab returns
//                 half the mineral into the container, the Chemist's stray
//                 gathering carries it back to the lab). Only when the lab
//                 is off cooldown before the creep could die there: an
//                 unboost puts the lab on a cooldown of thousands of ticks
//                 (about 420 per XGH2O part), so lab.cooldown is read every
//                 time and a creep that finds it busy works on to its end
//                 (the trip never starts early to wait out a cooldown).
//                 With the one lab that is most creeps: the cooldown stops
//                 no boost (boostCreep ignores it), only the next unboost.
//                 One creep at a time holds the spot (config.claim).
//
// Measured on no live room yet: the engine numbers above are from the
// game's docs and source; read `status()` of the Startup mission.

// A creep takes the optional boost only with more than this many ticks to
// live (the boost is paid once for the rest of its life).
export const kBoostTTL = 1400;
// Ticks spare on top of the walk (or the lab's cooldown) when the unboost
// trip starts: detours, a creep on the spot to bump aside.
const kUnboostMargin = 40;
// The trip is not started unless it ends this many ticks before the creep
// dies.
const kUnboostSlack = 5;
// Walk estimate: Chebyshev range times this for the path's detours.
const kPathFactor = 1.25;
// The roles the switch knows, all of them by default. `ctrl` is gated a
// second time by the Ctrl's own mission (job.ctrl.ts: Hub.ctrlBoost, RCL7
// and under), so listing it here only permits it.
export const kBoostRoles = ["upgrader", "pioneer", "ctrl"];
export const kKnownRoles = ["upgrader", "pioneer", "ctrl"];

export interface OptBoostMem {
    res: MineralBoostConstant
    roles: string[]
    // The creep the unboost spot is held for, until its death at the latest.
    claim?: { name: string, until: number }
    // Tallies: boosts taken, unboosts done, parts unboosted.
    n?: { boosted?: number, unboosted?: number, parts?: number }
}

declare global {
    interface RoomMemory {
        optboost?: OptBoostMem
    }
    interface CreepMemory {
        // optBoostTake: on its way to the boost lab.
        obgo?: boolean
    }
}

export function boostConfig(roomName: string): OptBoostMem | undefined {
    return Memory.rooms[roomName]?.optboost;
}

// Is `res` a boost of any body part?
export function isBoost(res: string): res is MineralBoostConstant {
    return !!boostPart(res as MineralBoostConstant);
}

// The body part `res` boosts, or null.
export function boostPart(res: MineralBoostConstant): BodyPartConstant | null {
    for (const part in BOOSTS) {
        if ((BOOSTS as any)[part][res]) return part as BodyPartConstant;
    }
    return null;
}

// Write (res set) or clear (res null) a room's config. Clearing also
// returns the labs to runLabs, unless a LabPlan service manages the room.
export function setBoostConfig(roomName: string, res: MineralBoostConstant | null, roles: string[]) {
    const mem = Memory.rooms[roomName] = Memory.rooms[roomName] || {} as RoomMemory;
    if (!res) {
        if (!mem.optboost) return;
        delete mem.optboost;
        const plan = _.contains(Memory.scheduler?.services || [], `LabPlan ${roomName}`);
        if (mem.labs && !plan) delete mem.labs.managed;
        debug.log("optboost", roomName, "off");
        return;
    }
    const cfg = mem.optboost = mem.optboost || { res, roles };
    if (cfg.res !== res || !_.isEqual(cfg.roles, roles)) {
        debug.log("optboost", roomName, res, roles.join(","));
    }
    cfg.res = res;
    cfg.roles = roles.slice();
}

export interface Pad {
    meta: Meta_boost
    spot: RoomPosition | null
    // The pad's lab, when it stands, is ours and active: it boosts and
    // unboosts.
    boostLab: StructureLab | null
}

const padCache = new Map<string, [number, Pad | null]>();

// The room's pad this tick, or null without a saved Meta_boost.
export function padOf(room: Room): Pad | null {
    const hit = padCache.get(room.name);
    if (hit && hit[0] === Game.time) return hit[1];
    const meta = getMetaManager(room.name).getMeta("boost") as Meta_boost | null;
    let pad: Pad | null = null;
    if (meta) {
        const xy = meta.labTile;
        const lab = xy === null ? undefined : _.find(fromXY(xy, room.name).lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_LAB &&
            (s as StructureLab).my && s.isActive()) as StructureLab | undefined;
        pad = { meta, spot: meta.spotPos, boostLab: lab || null };
    }
    padCache.set(room.name, [Game.time, pad]);
    return pad;
}

// A room's stock of `res` for the startup plan's buying and sharing:
// storage and terminal of ours, plus the boost lab's load of the room's
// boost.
export function padStock(room: Room, res: ResourceConstant): number {
    let n = 0;
    for (const s of [room.storage, room.terminal]) if (s?.my) n += s.store[res] || 0;
    const cfg = room.memory.optboost;
    if (cfg && cfg.res === res) {
        const lab = padOf(room)?.boostLab;
        if (lab) n += lab.store[res] || 0;
    }
    return n;
}

// Every tick for a room with a config: the labs are the pad's (managed),
// the boost lab is claimed for the boost, a claim on the unboost spot whose
// creep is gone lapses.
export function runPad(room: Room) {
    const cfg = room.memory.optboost;
    if (!cfg || !room.controller?.my) return;
    const labmem = room.memory.labs = room.memory.labs || {};
    labmem.managed = true;
    const claim = cfg.claim;
    if (claim && (claim.until <= Game.time || !Game.creeps[claim.name])) {
        debug.log("optboost", room.name, "unboost claim of", claim.name, "lapsed");
        delete cfg.claim;
    }
    const lab = padOf(room)?.boostLab;
    if (lab) lab.boost = cfg.res;
}

// The config when `role` is boosted in the creep's room, with the room.
function cfgFor(job: JobCreep, role: string): [Room, OptBoostMem] | null {
    const c = job.c;
    if (!c || c.spawning) return null;
    const room = c.room;
    // Through Memory.rooms, not room.memory: a pioneer walking through a
    // room would otherwise leave an empty entry for it.
    const cfg = Memory.rooms[room.name]?.optboost;
    if (!cfg || !room.controller?.my || !_.contains(cfg.roles, role)) return null;
    return [room, cfg];
}

// Ticks the creep needs to walk to `to`: steps (range, padded for detours)
// times the ticks a step takes on plain ground with its MOVE parts. CARRY
// parts weigh only while the creep carries something.
function walkTicks(c: Creep, to: RoomPosition): number {
    const moves = c.getActiveBodyparts(MOVE);
    if (!moves) return Infinity;
    const loaded = c.store.getUsedCapacity() > 0;
    const heavy = _.sum(c.body, p => p.type === MOVE || (p.type === CARRY && !loaded) ? 0 : 1);
    const perStep = Math.max(1, Math.ceil(heavy / moves));
    return Math.ceil(c.pos.getRangeTo(to) * kPathFactor) * perStep;
}

function tally(cfg: OptBoostMem, key: "boosted" | "unboosted" | "parts", n = 1) {
    const t = cfg.n = cfg.n || {};
    t[key] = (t[key] || 0) + n;
}

// The unboost side (header). `lead`: ticks the trip must leave before the
// creep's end beyond the walk (a pioneer unboosts before its renew, so its
// lead is the renew threshold). `start: false` never starts a trip (a
// pioneer in its renew session), only carries one on. True while it has
// the creep this tick.
export function optUnboost(job: JobCreep, role: string, opts: { lead?: number, start?: boolean } = {}): boolean {
    const got = cfgFor(job, role);
    if (!got) return false;
    const [room, cfg] = got;
    const c = job.c;
    const mine = cfg.claim?.name === c.name;
    const drop = () => {
        if (mine) delete cfg.claim;
        return false;
    };
    if (!_.any(c.body, p => !!p.boost)) return drop();
    const pad = padOf(room);
    const spot = pad?.spot;
    const lab = pad?.boostLab;
    if (!pad || !spot || !lab) return drop();
    const ttl = c.ticksToLive ?? CREEP_LIFE_TIME;
    const ready = lab.cooldown || 0;
    if (!mine) {
        if (opts.start === false) return false;
        const other = cfg.claim;
        if (other && other.until > Game.time && Game.creeps[other.name]) return false;
        // The trip starts at the end of the life, the walk and a margin
        // before it (plus `lead`), and only with a lab off cooldown by
        // about the time the creep is on the spot. The cooldown gates the
        // trip, it never brings it forward: as first written (the larger
        // of walk and cooldown) a creep with 940 ticks left and a lab 900
        // ticks from ready would have stood on the spot for those 900.
        const walk = walkTicks(c, spot);
        if (ttl > (opts.lead || 0) + walk + kUnboostMargin) return false;
        if (ready > walk + kUnboostMargin - kUnboostSlack) return false;
        if (walk + kUnboostSlack >= ttl) return false;
        cfg.claim = { name: c.name, until: Game.time + ttl };
        debug.log("optboost", room.name, c.name, "going to unboost: ttl", ttl, "walk", walk, "lab ready in", ready);
    }
    // The lab busy past the creep's end: give the spot up and work on.
    if (ready >= ttl - 1) {
        debug.log("optboost", room.name, c.name, "lab not off cooldown before its end (", ready, ">=", ttl, "); working on");
        delete cfg.claim;
        return false;
    }
    if (!c.pos.isEqualTo(spot)) {
        job.movePos(spot, 0);
        return true;
    }
    if (lab.cooldown) return true;
    const parts = _.filter(c.body, p => !!p.boost).length;
    const err = lab.unboostCreep(c);
    if (err === OK) {
        tally(cfg, "unboosted");
        tally(cfg, "parts", parts);
        debug.log("optboost", room.name, c.name, "unboosted", parts, "parts at", lab.pos.x, lab.pos.y, "ttl", ttl);
        delete cfg.claim;
    } else if (err !== ERR_TIRED) {
        debug.log("optboost", room.name, c.name, "unboost failed", err, "; working on");
        delete cfg.claim;
        return false;
    }
    return true;
}

// The pad's lab when it holds the boost and the energy for `n` parts.
function stockedLab(room: Room, cfg: OptBoostMem, n: number): StructureLab | null {
    const lab = padOf(room)?.boostLab;
    if (!lab || lab.mineralType !== cfg.res || (lab.store[cfg.res] || 0) < LAB_BOOST_MINERAL * n ||
        lab.store.energy < LAB_BOOST_ENERGY * n) return null;
    return lab;
}

// The pad's boost waits for this creep, its ticks to live aside: the room
// is configured for its role, it has the parts and no boost, and the lab
// holds enough. What a pioneer under kBoostTTL goes back to its renew for
// (Pioneer.renewing).
export function optBoostWaits(job: JobCreep, role: string): boolean {
    const got = cfgFor(job, role);
    const c = job.c;
    if (!got || !c) return false;
    const [room, cfg] = got;
    const part = boostPart(cfg.res);
    if (!part || _.any(c.body, p => !!p.boost)) return false;
    const n = _.filter(c.body, p => p.type === part).length;
    return !!n && !!stockedLab(room, cfg, n);
}

// The boost side (header). True while it has the creep this tick.
export function optBoostTake(job: JobCreep, role: string): boolean {
    const got = cfgFor(job, role);
    const c = job.c;
    const quit = () => {
        if (c) delete c.memory.obgo;
        return false;
    };
    if (!got) return quit();
    const [room, cfg] = got;
    const part = boostPart(cfg.res);
    if (!part || cfg.claim?.name === c.name) return quit();
    if (_.any(c.body, p => !!p.boost)) return quit();
    const n = _.filter(c.body, p => p.type === part).length;
    if (!n) return quit();
    const ttl = c.ticksToLive ?? CREEP_LIFE_TIME;
    if (!c.memory.obgo && ttl <= kBoostTTL) return false;
    const lab = stockedLab(room, cfg, n);
    if (!lab) return quit();
    if (!c.memory.obgo) debug.log("optboost", room.name, c.name, "going to boost", n, part, "with", cfg.res, "ttl", ttl);
    c.memory.obgo = true;
    if (!c.pos.isNearTo(lab)) {
        job.moveTarget(lab, 1);
        return true;
    }
    const err = lab.boostCreep(c);
    delete c.memory.obgo;
    if (err === OK) {
        tally(cfg, "boosted");
        debug.log("optboost", room.name, c.name, "boosted", n, part, "with", cfg.res);
    } else {
        debug.log("optboost", room.name, c.name, "boost failed", err);
    }
    return true;
}

// Both sides for a job with no renew of its own (Upgrader, Ctrl). `take`
// false: the unboost only, for a creep whose mission does not want it
// boosted now (a Ctrl boosted before its room reached RCL8 still hands its
// boost back).
export function optBoost(job: JobCreep, role: string, take = true): boolean {
    if (optUnboost(job, role)) return true;
    if (take) return optBoostTake(job, role);
    if (job.c) delete job.c.memory.obgo;
    return false;
}

// One status part for the mission: the boost, the roles, the lab's load
// and cooldown, the claim and the tallies.
export function padStatus(roomName: string): string {
    const cfg = boostConfig(roomName);
    if (!cfg) return "";
    const room = Game.rooms[roomName];
    const pad = room ? padOf(room) : null;
    const lab = pad?.boostLab;
    const load = lab ? `${lab.store[cfg.res] || 0}/${lab.store.energy}e` : pad ? "no lab" : "no pad";
    const cds = lab ? ` cd:${lab.cooldown || 0}` : "";
    const claim = cfg.claim ? ` unboosting:${cfg.claim.name}` : "";
    const t = cfg.n || {};
    return ` boost:${cfg.res}[${cfg.roles.join(",")} lab:${load}${cds}${claim} boosted:${t.boosted || 0} unboosted:${t.unboosted || 0}/${t.parts || 0}p]`;
}
