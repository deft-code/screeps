import { Mission, MissionMemory } from "mission";
import { register, Priority } from "process";
import { Worker } from "job.worker";
import { Ctrl } from "job.ctrl";
import { Hub as HubJob } from "job.hub";
import { Reboot } from "job.reboot";
import { Upgrader, upgraderAsker } from "job.upgrader";
import { CtrlHauler } from "job.ctrlhauler";
import { Chemist } from "job.chemist";
import { Hubminer } from "job.hubminer";
import { Hubminecart } from "job.hubminecart";
import { Spawnminer } from "job.spawnminer";
import { suppressMicro, suppressPup } from "suppress";
import { RCL2Energy } from "constants";
import { defaultRewalker, toXY } from "Rewalker";
import * as debug from "debug";

// Ticks between "waiting" log lines while the room is not ours or has no spawn.
const kLogPace = 100;

// Hauler scaling by energy lying on the floor: one hauler up to
// kEnergyTolerance dropped energy, one more per kHaulerScale above it, never
// more than kMaxHaulers.
const kEnergyTolerance = 1000;
const kHaulerScale = 2000;
const kMaxHaulers = 3;
// A single energy pile this big on the floor earns an upgrader to burn it
// (below RCL8), storage or not.
const kPileUpgrade = 1500;

// A srcer is replaced this many ticks before its predecessor dies on top of
// the walk from the spawn to its spot: spawning plus slack.
const kSrcerLead = 30;
// Ticks a cached spawn -> src spot walk stays good; roads and spawns change.
const kSrcDistPace = 5000;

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
// one Worker; one Ctrl; one
// Hub once the room has storage (Hub.spawn also waits for the 'hub' spot);
// and one Chemist (job.chemist.ts) while the room has a terminal and a lab;
// one Hubminer (job.hubminer.ts) while the Meta_min extractor stands on a
// non-thorium mineral with something left in it (Hubminer.want), and its
// Hubminecarts (job.hubminecart.ts): one while the mineral container holds
// anything, two past half full (Hubminecart.want);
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
        ecap >= 550 && ((bsrc && this.nCreeps('bsrc', this.nSrcers(room, 'bsrc'))) ||
            (asrc && this.nCreeps('asrc', this.nSrcers(room, 'asrc')))) ||
            this.nCreeps('hauler', this.nHaulers(room));

        this.nJobs(Worker, 1);
        // One ctrl is replaced as it dies (nJobs); several are a head count
        // (paceNJobs: nJobs(n) keeps ~2n-1, more creeps than spots).
        const ctrls = this.nCtrls(room);
        if (ctrls > 1) this.paceNJobs(Ctrl, ctrls);
        else this.nJobs(Ctrl, ctrls);

        room.storage && this.nJobs(HubJob, 1);
        this.nJobs(Upgrader, this.nUpgraders(room));
        this.nJobs(CtrlHauler, this.nCtrlHaulers());
        this.nJobs(Chemist, Chemist.want(room));
        this.nJobs(Hubminer, Hubminer.want(room));
        this.nJobs(Hubminecart, Hubminecart.want(room));

        // Unarmed enemies in the room: a micro after 50 ticks of them, then pups
        // until they are all down within 500 ticks (suppress.ts, shared with Farm and Remote).
        suppressMicro(this);
        suppressPup(this);

        super.run();
        return "critical";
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

    // Upgraders wanted: Upgrader.want (storage surplus below RCL8) or one for
    // a big pile, and at least one below RCL8 while another mission asks
    // for it (upgraderAsker: a running Startup of the room, Nov 2026).
    // Subclasses (Thorhub) override to lay none.
    nUpgraders(room: Room): number {
        const own = Math.max(Upgrader.want(room, this.memory.reserve), this.pileUpgraders(room));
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
        return CtrlHauler.want(this);
    }

    // Energy capacity the Ctrl job sizes its body to, or null for Ctrl.spawn's
    // own rule (full size until the storage is under the reserve, small at
    // RCL8). Subclasses (Thorhub) pin it small. With `reserve = n` the
    // storage rule is the mission's: small under n, full size from n up.
    ctrlCap(room: Room): number | null {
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
        return Math.min(kMaxHaulers, 1 + extra);
    }

    status(): string {
        const room = this.room;
        const lvl = room?.controller?.level;
        if (room?.controller?.my && !room.findStructs(STRUCTURE_SPAWN).length) {
            return super.status() + ` rcl:${lvl} no-spawn`;
        }
        const ctrls = room && room.meta.getSpots("ctrl").length > 1 ? ` ctrls:${this.nCtrls(room)}/${room.meta.getSpots("ctrl").length}` : "";
        const reserve = this.memory.reserve !== undefined ? ` reserve:${this.memory.reserve}` : "";
        const asker = room ? upgraderAsker(room.name) : null;
        const upg = asker ? ` upgrader:[${asker}]` : "";
        const haul = room ? ` dropped:${this.droppedEnergy(room)} haulers:${this.nHaulers(room)}${ctrls}${reserve}${upg}` : "";
        return super.status() + ` rcl:${lvl === undefined ? "?" : lvl}` + haul;
    }
}
