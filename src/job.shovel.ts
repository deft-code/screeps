import { JobCreep } from "job.creep";
import { register, Task2Ret } from "mycreep";
import { factoryBusy, factoryOrders, outDest } from "factoryplan";

// The factory's loader (19 Nov 2026): the job-layer replacement of the
// 2020 shovel role (role.shovel.ts, removed: a second hub creep that also
// fed the power spawn, topped up the tower and spawn beside it and
// balanced energy between storage and terminal; the hub creep balances,
// and nothing feeds the power spawn now).
//
// It stands on the hub meta's `shovel` spot, the pocket between the
// storage, the terminal and the factory, and carries what the room's
// FactoryPlan orders (factoryplan.ts orders()), one withdraw or transfer a
// tick:
//   in hand   a component the factory is short of goes into the factory,
//             anything else to the terminal or the storage (outDest:
//             finished targets and leveled commodities to the terminal);
//   empty     the first component the factory holds less of than its load
//             (a full hand's worth short, or under its `low` mark) comes
//             out of the storage or the terminal, whichever holds more;
//             else the first thing the plan wants out of the factory.
//
// Laid by Hub with nJobs(Shovel, Shovel.want(room)): one while the room
// has the spot and its FactoryPlan has work (factoryBusy). Body: CARRY x n
// and one MOVE (20 CARRY at most), from a spawn of the mission room, the
// one beside the spot hatching it straight onto it. It renews at that
// spawn, so one body lasts while there is work; idle for kIdleQuit ticks
// with empty hands it recycles there instead.

const kMaxCarry = 20;
// renewCreep's cost and gain (spawn.renewCreep): ceil(cost / 2.5 / parts)
// energy for floor(600 / parts) ticks.
const kRenewRatio = 1.2;
// Idle this long with nothing ordered: recycle.
const kIdleQuit = 300;
const kLogPace = 100;

declare global {
    interface CreepMemory {
        // Ticks a shovel has had nothing to do.
        shidle?: number
    }
}

type Bin = StructureStorage | StructureTerminal;

@register
export class Shovel extends JobCreep {
    static body(ecap: number): BodyPartConstant[] {
        const n = Math.min(kMaxCarry, Math.floor((ecap - BODYPART_COST[MOVE]) / BODYPART_COST[CARRY]));
        if (n < 1) return [];
        return [..._.times(n, () => CARRY as BodyPartConstant), MOVE];
    }

    static spot(room: Room | null | undefined): RoomPosition | null {
        return room ? room.meta.getSpot("shovel") : null;
    }

    // How many Hub should keep: one while the room's FactoryPlan has work
    // and there is a spot to do it from.
    static want(room: Room | null | undefined): number {
        if (!room?.controller?.my || !Shovel.spot(room)) return 0;
        return factoryBusy(room.name) ? 1 : 0;
    }

    // A spawn of the mission room with the energy for the whole body, the
    // one beside the spot first.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const room = this.mission.room;
        const spot = Shovel.spot(room);
        if (!room || !spot) return [null, []];
        const body = Shovel.body(room.energyCapacityAvailable);
        if (!body.length) return [null, []];
        if (room.energyAvailable < _.sum(body, part => BODYPART_COST[part])) return [null, []];
        const local = spawns.filter(s => s.room.name === room.name && !s.spawning);
        if (!local.length) return [null, []];
        return [_.find(local, s => s.pos.isNearTo(spot)) || local[0], body];
    }

    // SpawnDaemon: the spawn beside the spot hatches onto it.
    spawnDirections(spawn: StructureSpawn): DirectionConstant[] | undefined {
        const spot = Shovel.spot(spawn.room);
        if (!spot || !spawn.pos.isNearTo(spot) || spot.lookFor(LOOK_CREEPS).length) return undefined;
        return [spawn.pos.getDirectionTo(spot)];
    }

    // The spawn beside the creep, if any.
    nearSpawn(): StructureSpawn | null {
        const c = this.c;
        return _.find(c.room.findStructs(STRUCTURE_SPAWN) as StructureSpawn[], s => s.my && c.pos.isNearTo(s)) || null;
    }

    renew() {
        const c = this.c;
        const spawn = this.nearSpawn();
        if (!spawn || spawn.spawning) return;
        const parts = c.body.length;
        const ttl = c.ticksToLive || CREEP_LIFE_TIME;
        if (ttl > CREEP_LIFE_TIME - Math.floor(kRenewRatio * CREEP_LIFE_TIME / CREEP_SPAWN_TIME / parts)) return;
        const cost = Math.ceil(kRenewRatio * _.sum(c.body, p => BODYPART_COST[p.type]) / CREEP_SPAWN_TIME / parts);
        if (spawn.room.energyAvailable < cost) return;
        const err = spawn.renewCreep(c);
        if (err !== OK) this.dlog("renew failed", err);
    }

    start(): Task2Ret {
        const c = this.c;
        const room = this.mission.room;
        const spot = Shovel.spot(room);
        if (!room || !spot) {
            if (Game.time % kLogPace === 0) this.log("no shovel spot in", this.mission.roomName);
            return "wait";
        }
        if (!c.pos.isEqualTo(spot)) return this.movePos(spot, 0) || "wait";

        const o = factoryOrders(room.name);
        const fact = o?.factory && c.pos.isNearTo(o.factory) ? o.factory : null;
        const bins = _.filter([room.storage, room.terminal], s => !!s?.my && c.pos.isNearTo(s)) as Bin[];
        const held = (Object.keys(c.store) as ResourceConstant[]).filter(r => c.store[r] > 0);

        if (held.length) {
            delete this.memory.shidle;
            this.renew();
            this.deliver(held[0], fact, bins);
            return "wait";
        }
        if (o && fact && (this.loadOne(fact, bins) || this.takeOut(fact))) {
            delete this.memory.shidle;
            this.renew();
            return "wait";
        }
        const idle = this.memory.shidle = (this.memory.shidle || 0) + 1;
        if (idle > kIdleQuit) return this.recycleAt(this.nearSpawn());
        this.renew();
        return "wait";
    }

    // What is in hand: into the factory when it is a component the factory
    // is short of, else to its bin.
    deliver(res: ResourceConstant, fact: StructureFactory | null, bins: Bin[]) {
        const c = this.c;
        const o = factoryOrders(c.room.name);
        const want = o?.load[res] || 0;
        if (fact && want > fact.store[res]) {
            const amount = Math.min(c.store[res], want - fact.store[res], fact.store.getFreeCapacity(res));
            if (amount > 0) {
                this.transfer(fact, res, amount);
                return;
            }
        }
        const first = outDest(c.room.name, res) === "terminal" ? STRUCTURE_TERMINAL : STRUCTURE_STORAGE;
        const order = _.sortBy(bins, b => b.structureType === first ? 0 : 1);
        for (const bin of order) {
            const amount = Math.min(c.store[res], bin.store.getFreeCapacity(res));
            if (amount <= 0) continue;
            this.transfer(bin, res, amount);
            return;
        }
        if (Game.time % kLogPace === 0) this.log("nowhere to put", res);
    }

    // Take one hand of the first component the factory is short of.
    loadOne(fact: StructureFactory, bins: Bin[]): boolean {
        const c = this.c;
        const o = factoryOrders(c.room.name);
        if (!o) return false;
        const cap = c.store.getCapacity();
        for (const res of Object.keys(o.load) as ResourceConstant[]) {
            const want = o.load[res];
            const have = fact.store[res];
            const need = want - have;
            if (need <= 0) continue;
            if (have >= o.low[res] && need < Math.min(cap, want)) continue;
            const src = _.max(bins, b => b.store[res]);
            if (!(src instanceof Structure) || src.store[res] <= 0) continue;
            const amount = Math.min(need, cap, src.store[res], fact.store.getFreeCapacity(res));
            if (amount <= 0) continue;
            this.withdraw(src, res, amount);
            return true;
        }
        return false;
    }

    // Take one hand of the first thing the plan wants out of the factory.
    takeOut(fact: StructureFactory): boolean {
        const c = this.c;
        const o = factoryOrders(c.room.name);
        if (!o) return false;
        for (const res of Object.keys(o.out) as ResourceConstant[]) {
            const amount = Math.min(o.out[res], fact.store[res], c.store.getCapacity());
            if (amount <= 0) continue;
            this.withdraw(fact, res, amount);
            return true;
        }
        return false;
    }
}
