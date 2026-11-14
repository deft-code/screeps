import { getMetaManager } from "metastruct";
import type { Meta_boost } from "metaboot";
import type { JobCreep } from "job.creep";
import { fromXY } from "Rewalker";
import * as debug from "debug";

// Optional boosts at a room's boost pad (Nov 2026; first room W5N1). The
// pad is the boot meta Meta_boost (metaboot.ts): one lab, the terminal and
// the roads to them. Nothing unboosts (docs/boost-mechanics.md). A room
// opts in with a config in Memory.rooms[x].optboost, written and cleared
// by the Startup mission's `boost` switch (ms.startup.ts); every room
// without one behaves as before.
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
// tick (Upgrader, Ctrl through optBoost; Pioneer through optBoostTake after
// its renew). A Ctrl takes the boost only while its
// own mission asks for it too (Hub.ctrlBoost: RCL7 and under):
//
//   optBoostTake  a creep in the room with no boost on it and more than
//                 kBoostTTL ticks to live takes the boost when the boost lab
//                 holds the mineral and energy for every part `res`
//                 boosts; otherwise it just works. Nothing waits on a fill.
//                 The boost stays on to the creep's death: a boosted creep
//                 is never renewed (job.pioneer.ts, creep.role.ts
//                 idleImmortal).
//
// Read `status()` of the Startup mission.

// A creep takes the optional boost only with more than this many ticks to
// live (the boost is paid once for the rest of its life).
export const kBoostTTL = 1400;
// The roles the switch knows, all of them by default. `ctrl` is gated a
// second time by the Ctrl's own mission (job.ctrl.ts: Hub.ctrlBoost, RCL7
// and under), so listing it here only permits it.
export const kBoostRoles = ["upgrader", "pioneer", "ctrl"];
export const kKnownRoles = ["upgrader", "pioneer", "ctrl"];

export interface OptBoostMem {
    res: MineralBoostConstant
    roles: string[]
    // Tally: boosts taken.
    n?: { boosted?: number }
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
    // The unboost path's keys (removed 14 Nov 2026): a claim would never lapse.
    const old = cfg as OptBoostMem & { claim?: unknown, n?: { unboosted?: number, parts?: number } };
    delete old.claim;
    if (old.n) { delete old.n.unboosted; delete old.n.parts; }
}

export interface Pad {
    meta: Meta_boost
    // The pad's lab, when it stands, is ours and active.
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
        pad = { meta, boostLab: lab || null };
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
// the boost lab is claimed for the boost.
export function runPad(room: Room) {
    const cfg = room.memory.optboost;
    if (!cfg || !room.controller?.my) return;
    const labmem = room.memory.labs = room.memory.labs || {};
    labmem.managed = true;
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

function tallyBoost(cfg: OptBoostMem) {
    const t = cfg.n = cfg.n || {};
    t.boosted = (t.boosted || 0) + 1;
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
    if (!part) return quit();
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
        tallyBoost(cfg);
        debug.log("optboost", room.name, c.name, "boosted", n, part, "with", cfg.res);
    } else {
        debug.log("optboost", room.name, c.name, "boost failed", err);
    }
    return true;
}

// The boost for a job with no renew of its own (Upgrader, Ctrl). `take`
// false: none, for a creep whose mission does not want it boosted now (a
// Ctrl at RCL8), and a trip to the lab already started is dropped.
export function optBoost(job: JobCreep, role: string, take = true): boolean {
    if (take) return optBoostTake(job, role);
    if (job.c) delete job.c.memory.obgo;
    return false;
}

// One status part for the mission: the boost, the roles, the lab's load
// and the boosts taken.
export function padStatus(roomName: string): string {
    const cfg = boostConfig(roomName);
    if (!cfg) return "";
    const room = Game.rooms[roomName];
    const pad = room ? padOf(room) : null;
    const lab = pad?.boostLab;
    const load = lab ? `${lab.store[cfg.res] || 0}/${lab.store.energy}e` : pad ? "no lab" : "no pad";
    return ` boost:${cfg.res}[${cfg.roles.join(",")} lab:${load} boosted:${cfg.n?.boosted || 0}]`;
}
