import { Mission, MissionMemory } from "mission";
import { Farm } from "ms.farm";
import { register, Priority, Service } from "process";
import { Scout } from "job.scout";
import { Reserver, reserveHoldPace } from "job.reserver";
import { coordsFromXY } from "Rewalker";
import { getMetaManager, MetaStructure } from "metastruct";
import { Harvester } from "job.harvester";
import { Trucker } from "job.trucker";
import { dist } from "routes";
import { RemotePlanner } from "metaremote";
import { PaveAll } from "ms.paveall";
import * as debug from "debug";

// Ticks between "waiting" log lines while the spawn room has no spawn.
const kLogPace = 100;
// Walking allowance per room of route distance when pacing civilians.
export const kTicksPerRoom = 50;
// One-way trucker trip per room of route distance when no leg was measured;
// real legs run container to storage and measure ~70 tiles per room.
const kTilesPerRoom = 70;
// Truckers are laid only while a container in the remote holds more energy
// than this (50 until 27 Oct 2026: a trucker walked out for a handful).
const kTruckMinEnergy = 500;
// Egg spacing while the room has fewer harvesters than sources (harvest).
const kRelayPace = 300;
// Spare carry a trucker is sized with over the energy its sources make in
// its lifetime (truckCarry): the waits at the container, traffic and swamp
// hops. One that still falls short is made up by truckPace, which lays the
// next one sooner.
const kTruckMargin = 1.2;

interface RemoteMemory extends MissionMemory {
    // room -> names of the metas this mission planned there (metaremote.ts).
    // Present (possibly empty) once planning has been attempted.
    metas?: { [room: string]: string[] }
    planned?: number
    // Steps of the longest source leg (one-way trucker trip), from planning.
    legSteps?: number
}

// Port of team.ts teamRemote to the mission system, in phases.
// Phase 1: visibility (Scout) and a held reservation (Reserver), plus the
// Farm defence: micro and pups for unarmed enemies, sized guards and wolves
// for armed hostiles (defense.ts), Wolf for an invader core.
// Phase 2: plans metas for the remote (container per source, full roads from
// the home storage to each source, swamp-only roads to the controller) into the per-room
// meta memory, tracks and draws them. ActiveStrat builds them in the unowned
// rooms, ClaimedStrat in the home room.
// Phase 3 (todo): harvester/paver/trucker.
//
// Extends Farm so the defence rules are shared, but run() and reserve() are
// replaced: no farmers are laid, and the reservation is maintained rather than
// only contested.
//
// Schedule from the console:
//   scheduleService('Remote W5N8 W6N8')        // args[1]=remote room, args[2]=home room
//   scheduleService('Remote W5N8 W6N8 W7N8')   // optional args[3]=the only room its creeps spawn from
//                                              // (as Farm; the roads still run from the home room)
// Retire with windDown(), not kill(): windDown removes the planned metas.
// evolve(cmd) also removes them before handing the creeps over.
@register
export class Remote extends Farm {
    get memory(): RemoteMemory {
        return super.memory as RemoteMemory;
    }

    // Farm's wait for a home spawn is not ported: run() is replaced below and
    // a Remote is only scheduled from an established room.
    homeReady(): boolean {
        return true;
    }

    // Farm's designated spawn room (args[3]) applies here too: Farm.getRoomName
    // answers "spawn" with it, JobRole.stratSpawn and Scout.spawn pin the
    // offroad jobs to it, and Harvester/Trucker.spawn take it over their own
    // home-first / nearest-first pools.

    run(): Priority {
        if (this.windingDown) return Mission.prototype.run.call(this);

        // Eggs for a designated spawn room with no spawn would never hatch.
        if (!this.spawnReady()) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: spawn room has no spawn");
            Mission.prototype.run.call(this);
            return "normal";
        }

        // Armed hostiles (Farm.defend, defense.ts), sight or not.
        this.defend();
        if (!this.room) {
            // No visibility: a scout parks in the room until a reserver arrives.
            this.nJobs(Scout, 1);
        } else {
            // During a raid (an armed creep that is no keeper seen within
            // 200 ticks) one scout stands in the room as a decoy: an NPC
            // Invader chases the nearest creep, and the scout keeps itself
            // that, out of reach, leading it away from the civilians
            // (Scout.decoy). 50 energy, 3 spawn ticks.
            const armedAt = Memory.rooms[this.roomName]?.armedAt;
            // A RaidPolice of the home room lays its own scout (policed).
            if (armedAt !== undefined && Game.time - armedAt < 200 && !this.policed()) this.nJobs(Scout, 1);
            // All may lay an egg in the same tick.
            this.suppressMicro();
            this.suppressPup();
            this.suppressInvaderCore();
            this.scavenge();
            this.reserve();
            if (!this.memory.metas) this.planMetas();
            this.harvest();
            this.truck();
        }
        this.schedulePavers();
        if (this.building()) this.drawMetas();
        // Farm.run() would lay farmers, so reach Mission.run() directly.
        Mission.prototype.run.call(this);
        return "normal";
    }

    // team.ts reserve() (line 693): keep the controller reserved for us. Farm
    // only lays reservers to undo a foreign (invader core) reservation; here
    // they are paced continuously (job.reserver reserveHoldPace). A foreign
    // reservation needs no special case: the Reserver job attacks it when
    // reserveController is refused. Nothing until a harvester of ours stands
    // in the room (harvesterHere, 27 Oct 2026): the reserver follows the
    // miners in rather than leading them, so a room that never gets its
    // harvesters (spawn queue, deaths on the walk) costs no CLAIM creeps.
    reserve() {
        if (!this.harvesterHere()) return null;
        const pace = reserveHoldPace(this.room!);
        if (pace === null) return null;
        return this.paceJobs(Reserver, pace);
    }

    // A live harvester of this mission in the remote room.
    harvesterHere(): boolean {
        return this.roleCreeps("harvester").some(c => c.c?.pos.roomName === this.roomName);
    }

    // Truckers have nothing to haul until a container in the room holds
    // more than kTruckMinEnergy energy: the harvester builds one on its rsrc tile (job.harvester.ts),
    // and an earlier plan's container counts too (the truckers load from
    // any). A dry room lays no truckers, which leaves the spawn queue to the
    // harvesters that will fill the containers.
    hasContainerEnergy(): boolean {
        const room = this.room!;
        return room.find(FIND_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_CONTAINER &&
                (s as StructureContainer).store.getUsedCapacity(RESOURCE_ENERGY) > kTruckMinEnergy
        }).length > 0;
    }

    // The rsrc metas planned in the remote room, in a stable order.
    rsrcMetas(): MetaStructure[] {
        const names = this.memory.metas?.[this.roomName] || [];
        const man = getMetaManager(this.roomName);
        return _.compact(names.filter(n => /^rsrc_/.test(n)).sort().map(n => man.getMeta(n))) as MetaStructure[];
    }

    // The metas the Harvesters claim (job.harvester HarvestMission).
    sourceMetas(): MetaStructure[] {
        return this.rsrcMetas();
    }

    // team.ts harvester(): one harvester per source per lifetime. Civilians
    // in a remote die to combat, so they are paced rather than replaced:
    // one egg every (lifetime - walk) / sources ticks, which slightly
    // overspawns. Held back by hostiles and by a foreign reservation.
    harvest() {
        const room = this.room!;
        if (room.hostiles.length) return null;
        if (this.foreignReserved()) return null;
        const n = this.rsrcMetas().length;
        if (!n) return null;
        const walk = kTicksPerRoom * dist(this.getRoomName("home")!, this.roomName);
        const rate = (CREEP_LIFE_TIME - walk) / n;
        // Fewer harvesters than sources (the start, or one that died
        // early): the next one follows kRelayPace after the last instead of
        // a full pace later. W4N1's only harvester was gone 200 ticks after
        // its egg and the source stood full for 1400 ticks (12 Nov 2026).
        const role = Harvester.name.toLowerCase();
        const have = this.roleCreeps(role).length + this.roleHatches(role).length + this.roleEggs(role).length;
        return this.paceJobs(Harvester, have < n ? Math.min(rate, kRelayPace) : rate);
    }

    // team.ts trucker(): enough truckers in flight to carry away what the
    // worked sources regenerate, all per creep lifetime:
    //   worked  = min(live harvesters, sources)       (a source nobody mines fills no container)
    //   energy  = 5 * worked * avg source capacity    (regen every 300 ticks)
    //   haul    = avg trucker carry * 1500 / roundTrip (roundTrip from the planned leg)
    //   pace    = 1500 / (energy / haul), capped at 1500 so one is always in flight;
    // 1500 while no trucker is alive to average or no harvester is alive.
    // Same gates as harvest(), plus a container in the room holding energy.
    truck() {
        const room = this.room!;
        if (room.hostiles.length) return null;
        if (this.foreignReserved()) return null;
        if (!this.rsrcMetas().length) return null;
        if (!this.hasContainerEnergy()) return null;
        return this.paceJobs(Trucker, this.truckPace());
    }

    truckPace(): number {
        const room = this.room!;
        const truckers = [...this.roleCreeps("trucker"), ...this.roleHatches("trucker")];
        const carries = _.compact(truckers.map(t => t.c?.store.getCapacity() || 0));
        if (!carries.length) return CREEP_LIFE_TIME;
        const avgCarry = _.sum(carries) / carries.length;

        // Paced harvesters overlap, so never count more than the sources.
        const sources = room.find(FIND_SOURCES);
        const worked = Math.min(this.roleCreeps("harvester").length, sources.length);
        if (!worked) return CREEP_LIFE_TIME;
        const avgCapacity = _.sum(sources, s => s.energyCapacity) / sources.length;
        const energy = 5 * worked * avgCapacity;
        const haul = avgCarry * CREEP_LIFE_TIME / this.truckRoundTrip();
        if (!haul || !energy) return CREEP_LIFE_TIME;
        return Math.min(CREEP_LIFE_TIME, CREEP_LIFE_TIME / (energy / haul));
    }

    // Ticks for a trucker's round trip: the planned leg both ways and 10 to
    // load and unload.
    truckRoundTrip(): number {
        const oneWay = this.memory.legSteps || kTilesPerRoom * dist(this.getRoomName("home")!, this.roomName);
        return 2 * oneWay + 10;
    }

    // The CARRY parts of the next trucker (Trucker.spawn): enough for one
    // trucker a lifetime to carry what the planned sources make, with
    // kTruckMargin spare. Every planned source counts, worked or not, so a
    // gap between harvesters does not shrink the body. Null with the room
    // out of sight or nothing planned: the full body. The body caps it, and
    // truckPace lays more truckers where one at the cap is not enough.
    // E6N8 (one source, a 45-tile leg): 24 CARRY against the 30 an RCL6
    // room builds (Dec 2026).
    truckCarry(): number | null {
        const room = this.room;
        if (!room) return null;
        const sources = room.find(FIND_SOURCES);
        const n = Math.min(this.rsrcMetas().length, sources.length);
        if (!n) return null;
        // A reserved source's 3000 at least: the reservation the mission keeps
        // up doubles an unreserved source's 1500 within the trucker's life.
        const avgCapacity = Math.max(SOURCE_ENERGY_CAPACITY, _.sum(sources, s => s.energyCapacity) / sources.length);
        const energy = n * avgCapacity * CREEP_LIFE_TIME / ENERGY_REGEN_TIME;
        const carry = energy * this.truckRoundTrip() / CREEP_LIFE_TIME / CARRY_CAPACITY;
        return Math.ceil(carry * kTruckMargin);
    }

    // Plan and save the metas for this remote. Needs vision of the remote
    // room and a storage (built or planned) in the home room. `force` removes
    // the current metas first; from the console:
    //   require('process').Service.getType('Remote W27S9 W26S8').planMetas(true)
    planMetas(force = false): boolean {
        const room = this.room;
        const home = this.getRoomName("home")!;
        if (!room) {
            debug.log(this.name, "planMetas: no vision of", this.roomName);
            return false;
        }
        if (this.memory.metas) {
            if (!force) return false;
            this.removeMetas();
        }
        const start = Game.cpu.getUsed();
        let planner: RemotePlanner;
        try {
            planner = new RemotePlanner(home, this.roomName);
        } catch (err) {
            debug.log(this.name, "planMetas:", err);
            // Record the attempt so we do not retry every tick; force replans.
            this.memory.metas = {};
            this.memory.planned = Game.time;
            return false;
        }
        for (const r of planner.sources(room.find(FIND_SOURCES))) {
            debug.log(this.name, "leg", r.leg, "steps", r.steps, "ops", r.ops, "incomplete", r.incomplete, "metas", r.metas.length);
        }
        if (room.controller && this.ctrlLeg()) {
            const r = planner.controller(room.controller);
            debug.log(this.name, "leg", r.leg, "steps", r.steps, "ops", r.ops, "incomplete", r.incomplete, "metas", r.metas.length);
        }
        this.memory.metas = planner.saveAll();
        this.memory.legSteps = planner.longestLeg;
        this.memory.planned = Game.time;
        debug.log(this.name, "planMetas used", Game.cpu.getUsed() - start, "cpu");
        return true;
    }

    // Is a road leg to the controller planned (RemotePlanner.controller:
    // swamp tiles only, inside the remote room)? It is the reservers' walk.
    // ClaimedRemote, which has none, says no.
    ctrlLeg(): boolean {
        return true;
    }

    // Any unclaimed room on the route with our construction sites in view
    // gets a "PaveAll <room>" (ms.paveall.ts), which paces pavers until the
    // room's sites are gone and then winds down.
    schedulePavers() {
        const tracked = this.memory.metas;
        if (!tracked) return;
        const home = this.getRoomName("home");
        for (const roomName in tracked) {
            if (roomName === home) continue;
            const room = Game.rooms[roomName];
            if (!room || room.controller?.owner) continue;
            if (!room.find(FIND_MY_CONSTRUCTION_SITES).length) continue;
            PaveAll.request(roomName, this.name);
        }
    }

    // More than one of our construction sites in the remote room: the roads
    // are going in, so draw the plan. False while the room is invisible.
    building(): boolean {
        return (this.room?.find(FIND_MY_CONSTRUCTION_SITES).length || 0) > 1;
    }

    // Draw every meta this mission planned, in every room, vision or not, and
    // each room's traffic plan, which holds the legs' roads.
    drawMetas() {
        const tracked = this.memory.metas;
        if (!tracked) return;
        for (const roomName in tracked) {
            const man = getMetaManager(roomName);
            const v = new RoomVisual(roomName);
            for (const name of tracked[roomName]) {
                man.getMeta(name)?.draw(v);
            }
            man.drawTraffic(v);
        }
    }

    // Delete the tracked metas from their rooms and drop our container sites
    // on their tiles where we can see them; each room's traffic replan (or
    // drop, with nothing left) removes the road sites. The rooms then evolve
    // back to NullStrat and whatever was built decays.
    removeMetas() {
        const tracked = this.memory.metas;
        if (!tracked) return;
        for (const roomName in tracked) {
            const man = getMetaManager(roomName);
            const room = Game.rooms[roomName];
            for (const name of tracked[roomName]) {
                const meta = man.getMeta(name);
                if (!meta) continue;
                if (room) {
                    for (const pos of meta.getSites(STRUCTURE_CONTAINER).map(xy => room.unpackPos(xy))) {
                        for (const site of pos.lookFor(LOOK_CONSTRUCTION_SITES)) {
                            if (site.my && site.structureType === STRUCTURE_CONTAINER) site.remove();
                        }
                    }
                }
                man.deleteMeta(name);
            }
            man.save();
        }
        debug.log(this.name, "removed metas", JSON.stringify(tracked));
        delete this.memory.metas;
        delete this.memory.planned;
        delete this.memory.legSteps;
    }

    windDown() {
        super.windDown();
        this.removeMetas();
    }

    // The planned metas are keyed to this mission's home room and tracked
    // only in this mission's memory, so drop them (and their sites) before
    // the creeps move; the new mission replans on its next visible run.
    evolve(cmd: string): Mission | null {
        if (cmd !== this.name) this.removeMetas();
        return super.evolve(cmd);
    }

    status(): string {
        const res = this.room?.controller?.reservation;
        const held = res ? ` reserved:${res.username}/${res.ticksToEnd}` : " reserved:-";
        const tracked = this.memory.metas;
        const metas = tracked ? ` metas:${_.sum(_.map(tracked, n => n.length))}@${_.keys(tracked).join(",")}` : " metas:unplanned";
        return super.status() + held + metas;
    }
}
