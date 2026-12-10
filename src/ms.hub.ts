import { Mission, MissionMemory } from "mission";
import { register, Priority } from "process";
import { Worker, kBoostBy, kWorkerBoost, workerWork } from "job.worker";
import { repairNeed } from "creep.repair";
import { homeStock } from "job.wicktwo";
import { Ctrl } from "job.ctrl";
import { Hub as HubJob } from "job.hub";
import { Reboot } from "job.reboot";
import { Upgrader, upgraderAsker } from "job.upgrader";
import { CtrlHauler } from "job.ctrlhauler";
import { Chemist } from "job.chemist";
import { Hubminer } from "job.hubminer";
import { Hubminecart } from "job.hubminecart";
import { Shovel } from "job.shovel";
import { Spawnminer } from "job.spawnminer";
import { suppressMicro, suppressPup } from "suppress";
import { RCL2Energy } from "constants";
import { defaultRewalker, toXY } from "Rewalker";
import * as debug from "debug";
import { boostSpare } from "labplan";
import { focusCoast, focusRole, focusRoom, kBankUpgraders } from "focus";

// Ticks between "waiting" log lines while the room is not ours or has no spawn.
const kLogPace = 100;

// Hauler scaling by energy lying on the floor: one hauler up to
// kEnergyTolerance dropped energy, one more per kHaulerScale above it, never
// more than kMaxHaulers.
const kEnergyTolerance = 1000;
const kHaulerScale = 2000;
// Energy in a source container from which the room gets one more hauler.
const kSrcBacklog = 1500;
const kMaxHaulers = 3;
// Capacity from which the srcers are full size (5 WORK), and that size.
const kSrcerCap = 550;
// Worker load (lifetimes of work, workerPlan) under which a coasting room
// lays no worker.
const kCoastWork = 0.1;
// Upgraders of a room with no storage: one more per kYoungStock energy in
// its containers and piles, kYoungUpgraders at most.
const kYoungStock = 1500;
const kYoungUpgraders = 3;
const kSrcerWorks = 5;
// A single energy pile this big on the floor earns an upgrader to burn it
// (below RCL8), storage or not.
const kPileUpgrade = 1500;

// A srcer is replaced this many ticks before its predecessor dies on top of
// the walk from the spawn to its spot: spawning plus slack.
const kSrcerLead = 30;
// Ticks a cached spawn -> src spot walk stays good; roads and spawns change.
const kSrcDistPace = 5000;

// Workers (workerPlan). Head count caps by RCL: 2 up to RCL6, 3 at RCL7, 4
// at RCL8.
const kWorkerCaps = [0, 2, 2, 2, 2, 2, 2, 3, 4];
// Construction progress a worker is counted on for per energy of its
// lifetime budget (one energy per WORK per tick, 24k for a 16-WORK
// worker): one worker per 24k of progress wanted. The engine's BUILD_POWER
// is 5 a WORK a tick, which a worker reaches only while it stands at a site
// with energy aboard; the rest of its life is walking and refilling.
const kBuildPerEnergy = 1;
// Hits repaired per energy (REPAIR_POWER 100 a WORK a tick at 1 energy).
const kRepairPerEnergy = 100;
// The room's repair need is a scan of every structure: redone every
// kRepairScan ticks, give or take kRepairJitter.
const kRepairScan = 15;
const kRepairJitter = 5;
// The head count from which the build boost is looked at (RCL7 and 8).
const kBoostWorkers = 3;
const kBoostRCL = 7;

export interface WorkerPlan {
    // Workers wanted (a head count).
    n: number
    // New workers take the build boost (kWorkerBoost).
    boost: boolean
    // What it was computed from, for status(): progress to build, hits to
    // repair, the load in unboosted worker lifetimes, the plain (unboosted)
    // count, the RCL cap and the energy gate.
    build: number
    repair: number
    load: number
    plain: number
    cap: number
    gate: number
}

interface SrcDist {
    xy: number   // the meta spot the walk was measured to
    dist: number // steps from the nearest spawn
    at: number   // Game.time measured
}

// Energy beside the first ctrl spot per extra Ctrl creep (nCtrls): with a
// storage, and before it (two containers, 4000 at most).
const kCtrlStock = 15000;
const kCtrlStockEarly = 1500;

interface HubMemory extends MissionMemory {
    // Fixed Ctrl head count (ctrls = n); unset = by stock (nCtrls).
    ctrls?: number
    // Storage energy banked before the controller gets it (reserve = n);
    // unset = the stock rules (EnergyReserve for the ctrl size, kEnergyPer
    // per upgrader).
    reserve?: number
    // RCL from which the room coasts (coast = n).
    coast?: number
    // Lab boosts its ctrl may take while the room is the focus (ctrlBoosts).
    ctrlboosts?: MineralBoostConstant[]
    // role (asrc/bsrc) -> Rewalker-costed walk from the nearest spawn.
    srcDist?: { [role: string]: SrcDist }
}

// Run an owned room's economy from its own spawns: GlobalRespawn without the
// startup creeps.
//
//   scheduleService('Hub W25S7')   // args[1]=owned room
//
// Every tick, as GlobalRespawn does for Game.spawns.Home's room: one Reboot
// (job.reboot.ts) while the mission has no creeps at all; once energyCapacity
// reaches 550 one bsrc (only if a Meta_bsrc is planned) then one asrc
// (job.srcer.ts; they need the room's Meta_bsrc/Meta_asrc), each counted as
// 1 + (walk from spawn + 30) / 1500 so the replacement arrives as the old
// one dies; otherwise nHaulers() haulers (1 + one per
// kHaulerScale of dropped energy over kEnergyTolerance, max kMaxHaulers);
// one Worker, up to the RCL's cap (2, 3 at RCL7, 4 at RCL8) while there is
// much to build or repair and the storage holds the energy (workerPlan); one Ctrl; one
// Hub once the room has storage (Hub.spawn also waits for the 'hub' spot);
// and one Chemist (job.chemist.ts) while the room has a terminal, a lab and
// work for it (Chemist.want);
// one Hubminer (job.hubminer.ts) while the Meta_min extractor stands on a
// non-thorium mineral with something left in it (Hubminer.want), and its
// Hubminecarts (job.hubminecart.ts): one while the mineral container holds
// anything, two past half full (Hubminecart.want); one Shovel
// (job.shovel.ts) on the hub's shovel spot while the room's FactoryPlan
// has work (Shovel.want);
// a Micro and Pups against unarmed enemy creeps (suppress.ts).
// Everything spawns "local", and nothing is laid until the room has a spawn
// of its own: until then the Startup mission's pioneers (spawned elsewhere,
// homed here) carry the room; both can run until Startup winds down at RCL4.
@register
export class Hub extends Mission {
    get roomName(): string {
        return this.args[1];
    }

    get memory(): HubMemory {
        return super.memory as HubMemory;
    }

    run(): Priority {
        if (this.windingDown) return super.run();

        const room = this.room;
        if (!room?.controller?.my) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: room is not ours");
            super.run();
            return "normal";
        }
        // "local" falls back to the nearest room with a spawn, so without one
        // of its own the room would draw oversized creeps from a neighbour.
        // Startup's pioneers carry it until the first spawn stands. Living
        // creeps still run, so a room that loses its spawn keeps its crew.
        if (!room.findStructs(STRUCTURE_SPAWN).length) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: room has no spawn");
            super.run();
            return "normal";
        }
        const ecap = room.energyCapacityAvailable;

        if (!this.creeps.length) {
            this.nJobs(Reboot, 1);
        }

        // A source with a Meta_spawnsrc has its own miner (job.spawnminer.ts),
        // hatched onto its spot by the meta's spawn at any capacity.
        Spawnminer.keep(this, room);

        // A srcer only where its meta is planned: single-source rooms have
        // no bsrc, a room booted around a spawnsrc may have no asrc.
        const bsrc = !!room.meta.getMeta('bsrc');
        const asrc = !!room.meta.getMeta('asrc');
        // Under 550 capacity a small drop miner per source, as
        // GlobalRespawn lays them (youngSrcer); from 550 the full ones.
        const srcer = ecap >= kSrcerCap
            ? (bsrc && this.nCreeps('bsrc', this.nSrcers(room, 'bsrc'))) ||
                (asrc && this.nCreeps('asrc', this.nSrcers(room, 'asrc')))
            : (asrc && this.youngSrcer(room, 'asrc')) || (bsrc && this.youngSrcer(room, 'bsrc'));
        srcer || this.nCreeps('hauler', this.nHaulers(room));
        asrc && this.upsizeSrcer(room, 'asrc', ecap);
        bsrc && this.upsizeSrcer(room, 'bsrc', ecap);

        // One worker, more while there is much to build or repair
        // (workerPlan). One is replaced as it dies (nJobs); several are a
        // head count (paceNJobs), as the ctrls below.
        const plan = this.workerPlan(room);
        // A coasting room lays no worker while there is next to nothing to
        // build or repair: an idle worker upgrades, which is what coasting
        // is there to stop. E6N7's 32-part worker took 96 ticks of a
        // saturated spawn a life and put 7 a tick into the controller
        // (4 Dec 2026). The living one works on.
        const idle = this.coasting(room) && plan.load < kCoastWork;
        const wegg = plan.n > 1 ? this.paceNJobs(Worker, plan.n) : idle ? null : this.nJobs(Worker, 1);
        if (wegg && plan.boost) Memory.creeps[wegg.name].wboost = true;
        this.tendWorkers(room, plan);
        // One ctrl is replaced as it dies (nJobs); several are a head count
        // (paceNJobs: nJobs(n) keeps ~2n-1, more creeps than spots).
        const ctrls = this.nCtrls(room);
        if (ctrls > 1) this.paceNJobs(Ctrl, ctrls);
        else this.nJobs(Ctrl, ctrls);

        room.storage && this.nJobs(HubJob, 1);
        // With a `reserve` the count is a head count, kBankUpgraders at
        // most (paceNJobs): nJobs keeps about 2n-1 alive, and a storage
        // rising past 90k under a 20k reserve had seven 16-part upgraders
        // and an eighth egg on E8N8's one spawn while a remote's trucker
        // egg waited 314 ticks (tick 130815, 5 Dec 2026).
        const nUp = this.nUpgraders(room);
        if (this.memory.reserve !== undefined && nUp >= 2) {
            this.paceNJobs(Upgrader, Math.min(kBankUpgraders, Math.floor(nUp)));
        } else {
            this.nJobs(Upgrader, nUp);
        }
        this.nJobs(CtrlHauler, this.nCtrlHaulers());
        // 1.1: the next chemist is laid 150 ticks before this one dies, and
        // its egg goes ahead of the remote crews (Chemist.priority): laid at
        // the death at priority 0 it waited behind Port's SK crews while the
        // labs stood (labload.ts, 10 Dec 2026: 37% of a window).
        this.nJobs(Chemist, Chemist.want(room) * 1.1);
        this.nJobs(Hubminer, Hubminer.want(room));
        this.nJobs(Hubminecart, Hubminecart.want(room));
        this.nJobs(Shovel, Shovel.want(room));

        // Unarmed enemies in the room: a micro after 50 ticks of them, then pups
        // until they are all down within 500 ticks (suppress.ts, shared with Farm and Remote).
        suppressMicro(this);
        suppressPup(this);

        super.run();
        return "critical";
    }

    // Under kSrcerCap: one srcer of the role, replaced as it dies. None
    // while another creep stands on its spot: a Startup of the room that is
    // not `lean` keeps a Harvester there below RCL3 (ms.startup.ts), and a
    // srcer for a held spot is spawn energy for a miner that cannot mine.
    youngSrcer(room: Room, role: string) {
        const spot = room.meta.getSpot(role);
        const held = spot && _.any(spot.lookFor(LOOK_CREEPS), c => c.my && !_.startsWith(c.name, role));
        return held ? null : this.nCreeps(role, 1);
    }

    // A srcer smaller than the room can now build (a young room's WORK
    // WORK MOVE from 300 capacity, 5 WORK at 550) is replaced at once, from
    // a full pool, and goes when the bigger one has hatched
    // (GlobalRespawn.srcers' rule). E8N8 stood at 500 capacity with a spawn,
    // four extensions and no miner on either source: the Hub laid srcers
    // only from 550 (4 Dec 2026). Never between two of one size: nSrcers
    // overlaps a srcer with its replacement on purpose.
    upsizeSrcer(room: Room, role: string, ecap: number) {
        const alive = _.filter(this.roleCreeps(role), c => c.c && !c.c.spawning);
        if (!alive.length) return;
        // The body as built: a srcer shot down to two live WORK is not small.
        const works = (c: typeof alive[0]) => _.sum(c.c!.body, p => p.type === WORK ? 1 : 0);
        const small = _.min(alive, works);
        if (alive.length > 1) {
            // Only once the bigger one stands beside it: retired as the
            // new one hatched, E8N8's source stood unmined for its walk
            // (tick 102539).
            const big = _.max(alive, works);
            if (works(small) < works(big) && works(small) < kSrcerWorks && big.c!.pos.isNearTo(small.c!)) {
                debug.log(this.name, "retiring small srcer", small.c!.name);
                small.c!.suicide();
            }
            return;
        }
        if (this.hasEgg(role) || this.roleHatches(role).length) return;
        // A bigger miner is a luxury: not while another egg of the room
        // waits (an upgrader's aside: it waits for a full pool for good in
        // a young room) or no hauler lives. E8N8's asrc3 egg, first in the
        // queue at 550, kept the pool from the hauler egg behind it while
        // 2,500 lay on the floor (tick 102553, 4 Dec 2026).
        if (_.any(this.eggs, e => e.role !== "upgrader") || !this.roleCreeps("hauler").length) return;
        // What srcerBody (spawnold.ts) builds at this capacity: one MOVE
        // under 550, three from there (4 WORK at 550, 5 from 650).
        const can = Math.min(kSrcerWorks, Math.floor((ecap - (ecap >= kSrcerCap ? 150 : 50)) / 100));
        if (works(small) >= can || room.energyAvailable < ecap) return;
        debug.log(this.name, "laying a bigger", role, works(small), "->", can);
        this.layEgg(role);
    }

    // One srcer, plus the fraction of a lifetime its replacement needs to
    // walk to the spot, so the next one arrives as the last one dies.
    nSrcers(room: Room, role: string): number {
        const dist = this.srcDist(room, role);
        return 1 + (dist + kSrcerLead) / CREEP_LIFE_TIME;
    }

    // Steps from the room's nearest spawn to the role's meta spot as
    // Rewalker.planRoad walks them (a srcer keeps full speed on roads only),
    // cached in memory.srcDist until the spot moves or kSrcDistPace ticks
    // pass. 0 without a spot or a spawn.
    srcDist(room: Room, role: string): number {
        const spot = room.meta.getSpot(role);
        if (!spot) return 0;
        const xy = toXY(spot);
        const cache = this.memory.srcDist = this.memory.srcDist || {};
        const old = cache[role];
        if (old && old.xy === xy && old.at + kSrcDistPace > Game.time) return old.dist;

        const spawns = room.findStructs(STRUCTURE_SPAWN);
        if (!spawns.length) return 0;
        const ret = defaultRewalker().planRoad(spot, spawns.map(s => ({ pos: s.pos, range: 1 })));
        const dist = ret.path.length;
        if (ret.incomplete) debug.log(this.name, "srcDist incomplete", role, spot, "steps", dist);
        cache[role] = { xy, dist, at: Game.time };
        debug.log(this.name, "srcDist", role, spot, "steps", dist);
        return dist;
    }

    // Energy lying on the floor of the room.
    droppedEnergy(room: Room): number {
        return _.sum(room.find(FIND_DROPPED_RESOURCES, {
            filter: r => r.resourceType === RESOURCE_ENERGY,
        }), r => r.amount);
    }

    // A source container nearly full (kSrcBacklog): the one hauler is not
    // keeping up, and the floor shows nothing of it until the container
    // overflows. One more hauler then (nHaulers). E6N7's asrc container
    // stood at 1870 with 91 dropped and one hauler (tick 89699, 4 Dec 2026).
    srcBacklog(room: Room): boolean {
        const sources = room.find(FIND_SOURCES);
        return _.any(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[], c =>
            c.store.energy >= kSrcBacklog && _.any(sources, s => s.pos.isNearTo(c)));
    }

    // The room's repair need (creep.repair.ts repairNeed), scanned every
    // kRepairScan +- kRepairJitter ticks and kept on the heap between.
    private repairScan: { hits: number, next: number } | null = null;

    repairNeed(room: Room): number {
        const kept = this.repairScan;
        if (kept && Game.time < kept.next) return kept.hits;
        const hits = repairNeed(room);
        this.repairScan = { hits, next: Game.time + kRepairScan - kRepairJitter + _.random(2 * kRepairJitter) };
        return hits;
    }

    // Workers of the mission that have the build boost on, or are marked
    // for it and still young enough to take it (eggs and hatches too).
    boostedWorkers(): number {
        const all = [...this.roleCreeps("worker"), ...this.roleHatches("worker"), ...this.roleEggs("worker")];
        return all.filter(w => {
            const c = w.c;
            if (c && !c.spawning) {
                if (_.any(c.body, p => p.type === WORK && p.boost === kWorkerBoost)) return true;
                return !!w.memory.wboost && (c.ticksToLive || 0) >= kBoostBy;
            }
            return !!w.memory.wboost;
        }).length;
    }

    // How many workers, and whether new ones take the build boost
    // (16 Nov 2026; one worker whatever the work until then).
    //   budget  the energy one worker spends in a life: its WORK parts
    //           (workerWork: the largest worker the room's capacity
    //           builds, 16 from 3300 up) x 1500, 24k at most.
    //   load    work standing in the room in worker lifetimes: progress
    //           left on our construction sites / (budget x kBuildPerEnergy)
    //           + hits to repair (repairNeed, cached) / (budget x
    //           kRepairPerEnergy).
    //   plain   ceil(load), at least 1, at most the RCL's cap (kWorkerCaps)
    //           and at most one per budget of energy in the storage (the
    //           energy gate; under one budget: one worker).
    //   boost   at RCL7 and 8 with plain at 3 or more, and the room able to
    //           boost (a lab for it, and kWorkerBoost in the room's stores
    //           and labs for every worker the boosted count wants that is
    //           not boosted or marked yet): the count is ceil(load / the
    //           boost's multiplier) under the same cap and the same energy
    //           gate (a boosted worker spends no more energy), and the eggs
    //           laid are marked. Without the boost: plain.
    workerPlan(room: Room): WorkerPlan {
        const rcl = room.controller?.level || 0;
        const cap = kWorkerCaps[rcl] || 1;
        const work = Math.max(1, workerWork(room.energyCapacityAvailable));
        const budget = work * CREEP_LIFE_TIME;
        const build = _.sum(room.find(FIND_MY_CONSTRUCTION_SITES), s => s.progressTotal - s.progress);
        const repair = this.repairNeed(room);
        const load = build / (budget * kBuildPerEnergy) + repair / (budget * kRepairPerEnergy);
        const gate = Math.max(1, Math.floor((room.storage?.store.energy || 0) / budget));
        const count = (x: number) => Math.max(1, Math.min(Math.ceil(x), cap, gate));
        const plain = count(load);
        const plan: WorkerPlan = { n: plain, boost: false, build, repair, load, plain, cap, gate };
        if (rcl < kBoostRCL || plain < kBoostWorkers) return plan;
        const mult = (BOOSTS[WORK] as any)[kWorkerBoost]?.build || 1;
        if (!(mult > 1) || !room.findBoostLab(kWorkerBoost)) return plan;
        const boosted = count(load / mult);
        const short = Math.max(0, boosted - this.boostedWorkers());
        if (homeStock(room, kWorkerBoost) < short * work * LAB_BOOST_MINERAL) return plan;
        plan.n = boosted;
        plan.boost = true;
        return plan;
    }

    // Per tick upkeep of the workers alive: the lab is asked for the boost
    // while a marked worker has yet to take it (an egg or hatch included,
    // so the Chemist has it loaded by the time the worker steps out), and
    // memory.norenew is set on the workers that are to live their lives
    // out instead of renewing (idleImmortal): the surplus over the head
    // count (boosted and marked ones kept first, then the youngest), and
    // every unboosted, unmarked one while boosted workers are wanted, so
    // its replacement is laid marked.
    tendWorkers(room: Room, plan: WorkerPlan) {
        const isBoosted = (c: Creep) => _.any(c.body, p => p.type === WORK && !!p.boost);
        const pending = [...this.roleHatches("worker"), ...this.roleEggs("worker")].filter(w => w.memory.wboost);
        const alive = this.roleCreeps("worker").filter(w => !!w.c);
        const waiting = alive.filter(w => w.memory.wboost && !isBoosted(w.c) && (w.c.ticksToLive || 0) >= kBoostBy);
        if (pending.length || waiting.length) room.requestBoost(kWorkerBoost);

        const rank = (w: typeof alive[0]) => (isBoosted(w.c) || w.memory.wboost ? 1e6 : 0) + (w.c.ticksToLive || 0);
        const sorted = _.sortBy(alive, w => -rank(w));
        sorted.forEach((w, i) => {
            const plainOne = !isBoosted(w.c) && !w.memory.wboost;
            if (i >= plan.n || (plan.boost && plainOne)) w.memory.norenew = true;
            else delete w.memory.norenew;
        });
    }

    // Upgraders wanted: Upgrader.want (storage surplus below RCL8) or one for
    // a big pile, and at least one below RCL8 while another mission asks
    // for it (upgraderAsker: a running Startup of the room, Nov 2026).
    // Subclasses (Thorhub) override to lay none.
    nUpgraders(room: Room): number {
        if (this.coasting(room)) return 0;
        const own = Math.max(Upgrader.want(room, this.memory.reserve), this.pileUpgraders(room), this.youngUpgraders(room));
        const asked = room.controller!.level < 8 && !!upgraderAsker(room.name);
        return asked ? Math.max(own, 1) : own;
    }

    // `reserve = n` (console, persisted; null clears): what the storage
    // banks before the controller gets the rest. A mature room keeps
    // EnergyReserve (150k) before its ctrls are full size and kEnergyPer
    // (100k) per upgrader; a room being booted toward its next RCL has no
    // use for that bank, and W5N1 upgraded with two 4-WORK ctrls for the
    // 4000 ticks after its storage stood (Nov 2026). With a reserve the
    // ctrls are full size once the storage holds it, and there is one
    // upgrader per `reserve` energy in the storage.
    get reserve(): number | null {
        return this.memory.reserve ?? null;
    }

    // `coast = n` (console, persisted; null clears): from RCL n the room
    // stops pushing its controller, whatever the storage holds and
    // whatever `reserve` says: one RCL2-sized ctrl, no upgraders, no
    // ctrlhaulers. The energy and the spawn time go elsewhere (E6N7 from
    // RCL6, Dec 2026: to the second room and the remotes).
    get coast(): number | null {
        return this.memory.coast ?? null;
    }

    set coast(n: number | null) {
        if (n === null || n === undefined) delete this.memory.coast;
        else this.memory.coast = n;
    }

    // Balance's concentration (focus.ts) decides first for a room in it:
    // the focus never coasts, a supporter as Balance says; `coast` applies
    // to the rooms outside it.
    coasting(room: Room): boolean {
        const auto = focusCoast(room.name);
        if (auto !== null) return auto;
        const n = this.memory.coast;
        return n !== undefined && !!room.controller && room.controller.level >= n;
    }

    set reserve(n: number | null) {
        if (n === null || n === undefined) delete this.memory.reserve;
        else this.memory.reserve = n;
    }

    // Ctrl creeps wanted: one, and in a room whose metas give more than one
    // ctrl spot (Meta_dumper: ctrl, ctrl2, ...) one more per kCtrlStock
    // energy (kCtrlStockEarly before the storage stands) held by the stores
    // beside the first spot, up to the number of spots. `ctrls = n` (console,
    // persisted) fixes the count instead; null clears it.
    nCtrls(room: Room): number {
        const spots = room.meta.getSpots("ctrl");
        if (spots.length <= 1) return 1;
        const fixed = this.memory.ctrls;
        if (fixed !== undefined) return Math.max(0, Math.min(fixed, spots.length));
        const stock = _.sum(room.lookForAtArea(LOOK_STRUCTURES, spots[0].y - 1, spots[0].x - 1, spots[0].y + 1, spots[0].x + 1, true)
            .map(l => l.structure)
            .filter(s => s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_CONTAINER),
            s => (s as StructureStorage | StructureContainer).store.energy);
        const piles = _.sum(spots[0].findInRange(FIND_DROPPED_RESOURCES, 1, { filter: r => r.resourceType === RESOURCE_ENERGY }), r => r.amount);
        const per = room.storage?.my ? kCtrlStock : kCtrlStockEarly;
        return Math.min(spots.length, 1 + Math.floor((stock + piles) / per));
    }

    get ctrls(): number | null {
        return this.memory.ctrls ?? null;
    }

    set ctrls(n: number | null) {
        if (n === null || n === undefined) delete this.memory.ctrls;
        else this.memory.ctrls = n;
    }

    // CtrlHaulers wanted: CtrlHauler.want (storage surplus, empty ctrl
    // container). Subclasses (Thorhub) override to lay none.
    nCtrlHaulers(): number {
        if (this.room && this.coasting(this.room)) return 0;
        return CtrlHauler.want(this);
    }

    // Energy capacity the Ctrl job sizes its body to, or null for Ctrl.spawn's
    // own rule (full size until the storage is under the reserve, small at
    // RCL8). Subclasses (Thorhub) pin it small. With `reserve = n` the
    // storage rule is the mission's: small under n, full size from n up.
    ctrlCap(room: Room): number | null {
        if (this.coasting(room)) return RCL2Energy;
        const reserve = this.memory.reserve;
        if (reserve === undefined) return null;
        if (!room.storage?.my || room.controller!.level > 7) return null;
        return room.storage.store.energy < reserve ? RCL2Energy : room.energyCapacityAvailable;
    }

    // Whether this mission's Ctrl creeps take a boost pad's optional boost
    // (job.ctrl.ts; the room's optboost config must list `ctrl` as well,
    // so this says nothing in a room without a pad): up to RCL7, while the
    // boost buys controller levels. At RCL8 the Ctrl is the small keeper
    // of the downgrade timer and a boost on it is wasted.
    ctrlBoost(room: Room): boolean {
        return !!room.controller && room.controller.level <= 7;
    }

    // `ctrlBoosts = 'GH2O'` (console, persisted; a list in order of
    // preference too; null clears): the boosts this room's ctrl may take
    // from the room's labs (job.ctrl.ts labBoost), which it does only
    // while the room is the one Balance concentrates energy on (focus.ts)
    // and at RCL7 or under. Off by default: no ctrl takes a lab boost
    // unasked. Set it on every room that may become the focus; only the
    // focus uses it, and LabCentral sends the goal boost there.
    get ctrlBoosts(): MineralBoostConstant[] | MineralBoostConstant | null {
        return this.memory.ctrlboosts || null;
    }

    set ctrlBoosts(list: MineralBoostConstant[] | MineralBoostConstant | null) {
        const all = (list ? (Array.isArray(list) ? list : [list]) : []).filter(r => !!(BOOSTS.work as any)[r]?.upgradeController);
        if (all.length) this.memory.ctrlboosts = all;
        else delete this.memory.ctrlboosts;
    }

    // The lab boosts a Ctrl of this mission may take now, best first.
    ctrlLabBoosts(room: Room): MineralBoostConstant[] {
        const list = this.memory.ctrlboosts;
        if (!list || !room.controller || room.controller.level > 7 || focusRoom() !== room.name) return [];
        // A fallback (GH behind GH2O) only while the labs make nothing of
        // it (labplan.ts boostSpare): no reaction or LabCentral task eats
        // it, and the better boost it goes into cannot be made right now.
        return list.filter((r, i) => i === 0 || boostSpare(r, list.slice(0, i)));
    }

    // A room with no storage yet (below RCL4) has nowhere to bank what its
    // miners and farmers bring in beyond the pool: one upgrader, and one
    // more per kYoungStock energy standing in its containers and piles, up
    // to kYoungUpgraders. They hatch only from a full pool (Upgrader), so a
    // room short of energy lays none. E8N8 at RCL3 mined 20 a tick into a
    // full pool with a 5-WORK ctrl and one 2-WORK upgrader to spend it:
    // 4.6 a tick on the controller (tick 109446, 4 Dec 2026).
    youngUpgraders(room: Room): number {
        if (room.storage || !room.controller || room.controller.level >= 8) return 0;
        if (!room.findStructs(STRUCTURE_SPAWN).length) return 0;
        const stock = _.sum(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[], c => c.store.energy)
            + this.droppedEnergy(room);
        return Math.min(kYoungUpgraders, 1 + Math.floor(stock / kYoungStock));
    }

    // One upgrader while some pile in the room holds kPileUpgrade energy.
    pileUpgraders(room: Room): number {
        if (!room.controller || room.controller.level >= 8) return 0;
        const big = room.find(FIND_DROPPED_RESOURCES, {
            filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= kPileUpgrade,
        });
        return big.length ? 1 : 0;
    }

    nHaulers(room: Room): number {
        const extra = Math.floor(Math.max(0, this.droppedEnergy(room) - kEnergyTolerance) / kHaulerScale);
        return Math.min(kMaxHaulers, 1 + extra + (this.srcBacklog(room) ? 1 : 0));
    }

    // " workers:2/3 gate:4 build:31000 repair:1200000 load:2.1" and
    // " boosted" while new workers take the boost.
    workerStatus(room: Room): string {
        const p = this.workerPlan(room);
        return ` workers:${p.n}/${p.cap} gate:${p.gate} build:${p.build} repair:${p.repair} load:${p.load.toFixed(1)}`
            + (p.boost ? ` boosted(plain ${p.plain})` : "");
    }

    status(): string {
        const room = this.room;
        const lvl = room?.controller?.level;
        if (room?.controller?.my && !room.findStructs(STRUCTURE_SPAWN).length) {
            return super.status() + ` rcl:${lvl} no-spawn`;
        }
        const ctrls = room && room.meta.getSpots("ctrl").length > 1 ? ` ctrls:${this.nCtrls(room)}/${room.meta.getSpots("ctrl").length}` : "";
        const reserve = (this.memory.reserve !== undefined ? ` reserve:${this.memory.reserve}` : "")
            + (this.memory.coast !== undefined ? ` coast:${this.memory.coast}${room && this.coasting(room) ? "(on)" : ""}` : "")
            + (focusRole(this.roomName) ? ` ${focusRole(this.roomName)}` : "")
            + (this.memory.ctrlboosts ? ` ctrlBoosts:${this.memory.ctrlboosts.join(",")}${room && this.ctrlLabBoosts(room).length ? "(on)" : ""}` : "");
        const asker = room ? upgraderAsker(room.name) : null;
        const upg = asker ? ` upgrader:[${asker}]` : "";
        const haul = room ? ` dropped:${this.droppedEnergy(room)} haulers:${this.nHaulers(room)}${ctrls}${reserve}${upg}${this.workerStatus(room)}${Chemist.wantStatus(room)}` : "";
        return super.status() + ` rcl:${lvl === undefined ? "?" : lvl}` + haul;
    }
}
