import { JobCreep } from "job.creep";
import { CreepCarry } from "creep.carry";
import { register, Task2Ret } from "mycreep";
import { closeSpawns } from "spawnold";
import { combatCarrier } from "spawn";
import { AverseSpec, defaultRewalker, WalkOptions } from "Rewalker";
import { averseHold, averseStep, averseViable } from "averse";
import { dist } from "routes";

// The scavenger of a remote room (15 Nov 2026): after a fight in a Farm,
// Remote or ClaimedRemote room (ms.farm.ts scavenge) it carries the dropped
// energy and the tombstones' contents home before they decay. Body:
// spawn.ts's combat carrier of memory.size CARRY + MOVE pairs (set on the
// egg from lootEstimate, 25 at most), from the nearest spawns that can
// afford the whole body, else as much as the largest room builds (Coyote's
// rule); the mission's spawn room when it names one.
//
// It walks averse (Rewalker WalkOptions.averse, averse.ts) to every armed
// hostile but Source Keepers: hostiles only stop the mission laying one,
// a vulture already out keeps working round them.
//
// Each tick, in order:
//   averse  averseStep: within 4 of a ranged / 2 of a melee hostile it
//           flees to 6 / 4 and does nothing else; within 5 / 3 it drops its
//           target and picks again on a fresh plan.
//   done    memory.vdone (nothing left, the wait ran out, or too old for
//           another round trip): carry any load home, then recycle at the
//           spawn it came from (recycleAt).
//   home    full: carry the load to the home storage (JobCreep.unloadHome:
//           storage, terminal, else a container; dropped at the controller
//           when home has none), latched until empty (memory.unload). Then
//           out again.
//   loot    the locked target (memory.vid, vkind "pile" | "tomb") while it
//           holds anything and an averse walk can end beside it; else a
//           fresh pick (choose): the mission room's dropped energy piles
//           (beside a source too) by planWalk on the averse matrix, the
//           nearest by path first, dropping a pile that holds less energy
//           than the steps to it and planning again (kMaxPlans searches at
//           most); with none, the tombstone holding anything that decays
//           first, by planWalk too while hostiles are in the room. Beside
//           it: pickup a pile, withdraw a tombstone's largest stack (any
//           resource) one a tick.
//   idle    nothing to take: with a load and nothing left in the room
//           (as opposed to loot no averse walk reaches now), done. Else
//           wait in the mission room, out of every hostile's rings
//           (averseHold), kWait ticks (memory.vwait), then done. Back home
//           after a trip with the room in sight and nothing in it: done.
// After all of that, outside the home room: the swamp hop, else idleNom
// (after()).

const kRetireSlack = 50;
// Ticks it waits in the mission room with nothing to take.
const kWait = 50;
// planWalk searches per pick at most (per kind: piles, then tombstones);
// kForcedPlans for a forced pick, which runs every tick near a threat.
const kMaxPlans = 5;
const kForcedPlans = 2;
// A target the walk found no way to is left out of picks this long.
const kSkipTicks = 20;
// A pick that found loot but no walk to it is retried this often, not
// every tick (a forced pick, averseStep's "replan", always runs).
const kChooseEvery = 5;

// CARRY + MOVE pairs in a 50 part body.
export const kVultureMaxSize = 25;
export const kVulturePairCost = BODYPART_COST[CARRY] + BODYPART_COST[MOVE];
// One-way trip allowance per room of route distance (as ms.remote.ts
// kTicksPerRoom; this module cannot import that one: ms.remote imports
// ms.farm, which imports this).
export const kVultureTicksPerRoom = 50;
// One egg per this many ticks at most (Farm.scavenge).
export const kVulturePace = CREEP_LIFE_TIME;
// Hostiles but Source Keepers.
export const kVultureAverse: Readonly<AverseSpec> = Object.freeze({ keepers: false });
const kVultureWalk: Readonly<WalkOptions> = Object.freeze({ averse: kVultureAverse });
// The window lootEstimate decays the loot over, in one-way trips: the
// first arrival after one trip, then three more round trips (1 + 2 + 2 + 2).
const kWindowTrips = 7;

declare global {
    interface CreepMemory {
        // Vulture: the tick it began waiting with nothing to take (kWait).
        vwait?: number
        // Vulture: finished; unload what it carries, then recycle.
        vdone?: boolean
        // Vulture: loads unloaded at home.
        vtrips?: number
    }
}

// The one-way trip between home and the mission room: kVultureTicksPerRoom
// per room of route distance (routes.dist), at least one room's worth.
export function vultureTrip(home: string, roomName: string): number {
    return kVultureTicksPerRoom * Math.max(1, dist(home, roomName));
}

// A dropped pile of `amount` after `ticks` of decay at the engine's rate,
// ceil(amount / ENERGY_DECAY) a tick, a band of ENERGY_DECAY at a time; at
// least 0.
export function decayed(amount: number, ticks: number): number {
    let a = amount;
    let t = ticks;
    while (a > 0 && t > 0) {
        const rate = Math.ceil(a / ENERGY_DECAY);
        const floor = (rate - 1) * ENERGY_DECAY;
        const steps = Math.min(t, Math.ceil((a - floor) / rate));
        a -= steps * rate;
        t -= steps;
    }
    return Math.max(0, a);
}

export interface LootEstimate {
    // Energy expected to be left to take, summed over piles and tombstones.
    energy: number
    // CARRY parts to send for it: energy / 100, at most kVultureMaxSize.
    size: number
    // Piles and tombstones counted (energy left after the window).
    piles: number
    tombs: number
}

// What a vulture would find in `room`, `trip` ticks of walking from home
// (vultureTrip; 50 for a neighbour): every dropped energy pile not beside
// a source (a harvester's drop) decayed over kWindowTrips trips, and every
// tombstone's energy decayed only for the part of that window after the
// tombstone is gone (its store does not decay while it stands). Other
// resources and containers are not counted. Pure, for the console too
// (this module's lootEstimate with the room object and the trip ticks; the
// gulp cycle check reads a literal require of a module in its own file as a
// cycle, so the call is not spelled out here).
export function lootEstimate(room: Room, trip: number): LootEstimate {
    const window = kWindowTrips * trip;
    const sources = room.find(FIND_SOURCES);
    let energy = 0;
    let piles = 0;
    let tombs = 0;
    for (const r of room.find(FIND_DROPPED_RESOURCES)) {
        if (r.resourceType !== RESOURCE_ENERGY) continue;
        if (_.any(sources, s => s.pos.inRangeTo(r.pos, 1))) continue;
        const left = decayed(r.amount, window);
        if (left <= 0) continue;
        energy += left;
        piles++;
    }
    for (const t of room.find(FIND_TOMBSTONES)) {
        const e = t.store.energy;
        if (!e) continue;
        const left = decayed(e, Math.max(0, window - t.ticksToDecay));
        if (left <= 0) continue;
        energy += left;
        tombs++;
    }
    const size = Math.min(kVultureMaxSize, Math.floor(energy / kVulturePairCost));
    return { energy, size, piles, tombs };
}

@register
export class Vulture extends JobCreep {
    // The last pick that planned (choose) and whether it found loot it
    // could not reach; heap only, a reset just picks again.
    private chooseAt = -Infinity;
    private chooseBlocked = false;
    // Target id -> the tick it may be picked again: a walk to it came back
    // ERR_NO_PATH (loot). Heap only.
    private skip = new Map<string, number>();

    skipped(o: { id: string }): boolean {
        const until = this.skip.get(o.id);
        if (until === undefined) return false;
        if (until > Game.time) return true;
        this.skip.delete(o.id);
        return false;
    }

    static body(size: number): BodyPartConstant[] {
        const n = Math.max(1, Math.min(kVultureMaxSize, Math.floor(size)));
        return combatCarrier(Infinity, n);
    }

    // The mission's spawn room when it names one, else the nearest spawns
    // whose room can afford the whole body; when none can, the largest
    // room builds as much as its capacity allows.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const size = this.memory.size || 1;
        const pool = this.spawnRoomSpawns(spawns) || closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const able = pool.filter(s => s.room.energyCapacityAvailable >= size * kVulturePairCost);
        if (able.length) return [_.find(able, s => !s.spawning) || able[0], Vulture.body(size)];
        const best = _.max(pool.length ? pool : spawns, s => s.room.energyCapacityAvailable);
        if (!(best instanceof StructureSpawn)) return [null, []];
        return [best, Vulture.body(Math.floor(best.room.energyCapacityAvailable / kVulturePairCost))];
    }

    walkOptions(): WalkOptions | null {
        return kVultureWalk;
    }

    get cc(): CreepCarry {
        return this.c as CreepCarry;
    }

    get carrying(): number {
        return this.c.store.getUsedCapacity();
    }

    get full(): boolean {
        return this.c.store.getFreeCapacity() === 0;
    }

    // The whole per-tick logic, every tick (decide); start() only waits.
    init(): boolean {
        this.perTick(() => this.decide());
        return true;
    }

    start(): Task2Ret {
        return "wait";
    }

    // The swamp hop first; outside the home room, whatever energy is in
    // reach (idleNom).
    after() {
        if (!this.c || this.idleSwampHop()) return;
        if (this.pos.roomName === this.homeName) return;
        this.cc.idleNom();
    }

    // One pass of the per-tick logic, in the order the header lists.
    decide(): Task2Ret {
        const act = averseStep(this, kVultureAverse);
        if (act === "flee") return "wait";
        const forced = act === "replan";
        if (forced) this.forget();

        const mem = this.memory;
        const carrying = this.carrying;
        // A load just unloaded: one trip. The latch is cleared here, as
        // unloadLatch would, so a second pass this tick does not count it
        // again.
        if (mem.unload && !carrying) {
            mem.vtrips = (mem.vtrips || 0) + 1;
            delete mem.unload;
            delete mem.dropid;
        }
        if (mem.vdone) {
            if (this.unloadLatch(carrying > 0)) return this.goHome();
            return this.recycleAt(this.originSpawn());
        }
        const old = this.ticksToLive < 2 * vultureTrip(this.homeName, this.mission.roomName) + kRetireSlack;
        if (old) return this.finish();
        if (this.unloadLatch(this.full)) return this.goHome();

        const target = this.target(forced);
        if (target) {
            delete mem.vwait;
            return this.loot(target);
        }
        if (carrying > 0 && !this.chooseBlocked) return this.finish();
        return this.idle();
    }

    // Done here: unload whatever is aboard, then recycle (memory.vdone).
    finish(): Task2Ret {
        this.memory.vdone = true;
        this.forget();
        return "again";
    }

    forget() {
        delete this.memory.vid;
        delete this.memory.vkind;
    }

    // Carry the load home; a home with nowhere to put it gets it dropped at
    // the controller.
    goHome(): Task2Ret {
        const homeName = this.homeName;
        const ret = this.unloadHome(homeName);
        if (ret !== null) return ret;
        const ctrl = Game.rooms[homeName]?.controller;
        if (ctrl) return this.dropAt(ctrl);
        this.log("nowhere to unload in", homeName);
        return "wait";
    }

    // What a target still holds: a pile its energy, a tombstone everything.
    static worth(o: Resource | Tombstone): number {
        if (o instanceof Resource) return o.resourceType === RESOURCE_ENERGY ? o.amount : 0;
        return o.store.getUsedCapacity();
    }

    // The locked target while it holds anything and an averse walk can end
    // beside it; else a fresh pick (choose), or null.
    target(forced: boolean): Resource | Tombstone | null {
        const mem = this.memory;
        const kept = mem.vid ? Game.getObjectById(mem.vid) : null;
        if (kept && Vulture.worth(kept) > 0 && averseViable(kept.pos, 1, kVultureAverse)) return kept;
        this.forget();
        return this.choose(forced);
    }

    // Pick the next target in the mission room (see the header) and lock
    // it, the walk to it stored by planWalk. Sets chooseBlocked: loot is
    // there but no averse walk reaches it now. A pick that ended blocked is
    // not repeated for kChooseEvery ticks unless forced.
    choose(forced: boolean): Resource | Tombstone | null {
        const room = Game.rooms[this.mission.roomName];
        if (!room) {
            this.chooseBlocked = false;
            return null;
        }
        if (!forced && this.chooseBlocked && Game.time - this.chooseAt < kChooseEvery) return null;
        this.chooseAt = Game.time;
        this.chooseBlocked = false;
        const pos = this.pos;
        const opts = this.walkOpts();
        const plans = forced ? kForcedPlans : kMaxPlans;
        // A pile smaller than the straight-line walk to it is gone before
        // any path gets there.
        const piles = room.find(FIND_DROPPED_RESOURCES, {
            filter: r => r.resourceType === RESOURCE_ENERGY && r.amount > 0 && !this.skipped(r) &&
                (r.pos.roomName !== pos.roomName || r.amount >= pos.getRangeTo(r)),
        });
        for (let n = 0; piles.length && n < plans; n++) {
            const i = this.planWalk(piles.map(p => ({ pos: p.pos, range: 1 })), opts);
            if (i < 0) {
                this.chooseBlocked = true;
                break;
            }
            const steps = defaultRewalker().walkSteps(this.c);
            if (piles[i].amount >= steps) return this.lock(piles[i], "pile", steps);
            this.dlog("pile", piles[i].id, piles[i].amount, "under", steps, "steps");
            piles.splice(i, 1);
        }
        if (piles.length) this.chooseBlocked = true;

        const tombs = _.sortBy(room.find(FIND_TOMBSTONES, { filter: t => t.store.getUsedCapacity() > 0 && !this.skipped(t) }),
            t => t.ticksToDecay);
        if (!tombs.length) return null;
        if (!defaultRewalker().threats(room.name, kVultureAverse.keepers).length) {
            return this.lock(tombs[0], "tomb", -1);
        }
        for (const t of tombs.slice(0, plans)) {
            if (this.planWalk([{ pos: t.pos, range: 1 }], opts) >= 0) {
                return this.lock(t, "tomb", defaultRewalker().walkSteps(this.c));
            }
        }
        this.chooseBlocked = true;
        return null;
    }

    lock<T extends Resource | Tombstone>(o: T, kind: "pile" | "tomb", steps: number): T {
        this.memory.vid = o.id;
        this.memory.vkind = kind;
        this.chooseBlocked = false;
        this.dlog("locked", kind, o.id, "with", Vulture.worth(o), "at", o.pos, "steps", steps);
        return o;
    }

    // planWalk on this job's walk options (averse), from the creep.
    planWalk(goals: { pos: RoomPosition, range: number }[], opts: WalkOptions | null): number {
        return defaultRewalker().planWalk(this.c, goals, opts);
    }

    // Beside the target, take from it: pickup a pile, withdraw a
    // tombstone's largest stack (what fits). Not beside it: walk there; an
    // averse walk that finds no way there drops the lock and leaves the
    // target out of picks for kSkipTicks.
    loot(target: Resource | Tombstone): Task2Ret {
        if (!this.pos.isNearTo(target)) {
            const ret = this.walkTo(target.pos, 1);
            if (ret === ERR_NO_PATH) {
                this.skip.set(target.id, Game.time + kSkipTicks);
                this.forget();
            }
            return "wait";
        }
        const c = this.c;
        if (target instanceof Resource) {
            if (this.intents.canPickup()) this.pickup(target);
            return "wait";
        }
        if (!this.intents.canWithdraw()) return "wait";
        const res = _.max(Object.keys(target.store) as ResourceConstant[], r => target.store[r]) as ResourceConstant | number;
        if (typeof res !== "string" || !target.store[res]) return "wait";
        this.withdraw(target, res, Math.min(target.store[res], c.store.getFreeCapacity()));
        return "wait";
    }

    // Nothing to take now. Outside the mission room: back home after a
    // trip with the room in sight and nothing left in it, done; else walk
    // in. Inside: wait out of every ring (averseHold), kWait ticks.
    idle(): Task2Ret {
        const mem = this.memory;
        const roomName = this.mission.roomName;
        if (this.pos.roomName !== roomName) {
            // The wait counts from the last arrival in the room.
            delete mem.vwait;
            if ((mem.vtrips || 0) > 0 && this.pos.roomName === this.homeName && Game.rooms[roomName] && !this.chooseBlocked) {
                return this.finish();
            }
            return this.moveRoom(roomName);
        }
        if (mem.vwait === undefined) mem.vwait = Game.time;
        if (Game.time - mem.vwait >= kWait) return this.finish();
        if (!averseHold(this, kVultureAverse)) this.stepOffEdge();
        return "wait";
    }
}
