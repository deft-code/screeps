import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { energyDef } from "spawn";

// The room's builder and repairer (role.worker.ts roleWorker through the
// JobRole bridge), laid by Hub and GlobalRespawn. Hub lays more than one
// while there is much to build or repair (ms.hub.ts workerPlan) and, at
// RCL7 and 8 when three would be wanted, marks the eggs for the build boost
// (memory.wboost): a marked worker with bare WORK parts and over kBoostBy
// ticks to live asks the room's labs for kWorkerBoost every tick
// (room.requestBoost; the Chemist loads the lab, and the mission asks too
// while the worker is an egg) and takes it the tick a lab holds enough for
// every bare part; until then it works on unboosted. Past kBoostBy the mark
// is dropped. A boosted worker is never renewed (idleImmortal), and
// memory.norenew (set by the Hub on its surplus workers) stops the renewing
// of any other.

// XLH2O: build and repair doubled at the same energy cost.
export const kWorkerBoost: MineralBoostConstant = RESOURCE_CATALYZED_LEMERGIUM_ACID;
// The boost is taken only above this many ticks to live: the start of a life.
export const kBoostBy = CREEP_LIFE_TIME - 200;
// spawnold.ts 'worker': the body costs this much at most (16 WORK).
export const kWorkerMaxEnergy = 3300;

declare global {
    interface CreepMemory {
        // Worker: take the build boost at the start of its life (Hub).
        wboost?: boolean
        // No renewing at a spawn (idleImmortal): a surplus worker, or an
        // unboosted one where boosted workers are wanted (Hub).
        norenew?: boolean
    }
}

const workMemo = new Map<number, number>();

// WORK parts of the largest worker a room with `ecap` energy capacity
// builds (spawnold.ts 'worker': the same energyDef), 16 from 3300 up.
export function workerWork(ecap: number): number {
    const energy = Math.min(ecap, kWorkerMaxEnergy);
    let n = workMemo.get(energy);
    if (n === undefined) {
        const body = energyDef({ move: 2, base: [MOVE, CARRY], per: [WORK, CARRY], energy });
        n = body.filter(p => p === WORK).length;
        workMemo.set(energy, n);
    }
    return n;
}

@register
export class Worker extends JobRole {
    // Energy sharing (MyCreep.sharePull): pulls from a shareable neighbour
    // after a tick it worked, and shares with its neighbours in turn.
    pullsShare(): boolean { return true; }
    get shareable(): boolean { return this.canShare(); }
    spawn(spawns: StructureSpawn[]) {
        // The room's only worker goes with the Remote harvesters (2), ahead
        // of their truckers and reservers: with those at 1, a worker egg at
        // the default 0 waited 450 ticks beside fresh 1-hit ramparts and
        // nobody to repair them (E6N7, t142885, 5 Dec 2026). A second
        // worker stays at 0. runSpawns sorts before it calls this, so the
        // change counts from the next tick.
        const room = this.mission?.room;
        const alive = room ? _.any(room.find(FIND_MY_CREEPS), c => c.name !== this.name && /^worker\d+$/.test(c.name)) : true;
        this.priority = alive ? 0 : 2;
        return this.localSpawn(spawns, {});
    }

    start(): Task2Ret {
        if (this.takeBoost()) return "wait";
        return super.start();
    }

    // Bare WORK parts.
    get bare(): number {
        return this.c.body.filter(p => p.type === WORK && !p.boost).length;
    }

    // The build boost for a marked worker (see the header). True while it
    // walks to the lab or boosts: nothing else that tick.
    takeBoost(): boolean {
        const c = this.c;
        const mem = this.memory;
        if (!mem.wboost) return false;
        const bare = this.bare;
        if (!bare) return false;
        if ((c.ticksToLive || 0) < kBoostBy) {
            this.log("too old for the boost, mark dropped");
            delete mem.wboost;
            return false;
        }
        if (c.room.name !== this.mission.roomName) return false;
        const lab = c.room.requestBoost(kWorkerBoost);
        if (!lab || lab.mineralType !== kWorkerBoost) return false;
        if (lab.mineralAmount < bare * LAB_BOOST_MINERAL || lab.store.energy < bare * LAB_BOOST_ENERGY) return false;
        if (!this.pos.isNearTo(lab)) {
            this.moveTarget(lab, 1);
            return true;
        }
        const err = lab.boostCreep(c);
        this.log("boost", kWorkerBoost, "at", lab, err === OK ? `on ${bare} WORK` : `failed ${err}`);
        return true;
    }
}
