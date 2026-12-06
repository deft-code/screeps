import { JobRole } from "job.role";
import { register, Task2Ret, getMyCreep } from "mycreep";
import { CreepRepair } from "creep.repair";
import { closeSpawns } from "spawnold";
import { energyDef } from "spawn";
import { isGeneralStoreStruct, isStoreStruct } from "guards";
import { defaultRewalker } from "Rewalker";
import type { Remote } from "ms.remote";

const rewalker = defaultRewalker();

// Port of role.trucker.js (team.ts trucker/truckaga) for the Remote mission.
// Shuttles energy from the containers in the remote room (any container
// there, not just the ones on the planned rsrc tiles: a replan can move a
// tile while the old container still holds energy) to the home storage, or
// while home has none (RCL3) into its containers, emptiest first.
// Offroad while empty, so it spawns from the spawns nearest the remote; the
// loaded trip home follows the roads the Remote planned. Never builds or
// repairs: the paver and harvester do that.

// With energy aboard and every container below this, the trucker heads
// home with what it has rather than waiting on a dribble. Also the least a
// container must hold to be worth walking to over an emptier one.
const kDryCont = 50;
// The most CARRY a trucker is built with (48 parts with its MOVE).
const kMaxCarry = 32;

declare global {
    interface CreepMemory {
        // Trucker: the container it is heading to load from (pickCont).
        contid?: Id<StructureContainer>
    }
}
@register
export class Trucker extends JobRole {
    // A Remote's civilians go ahead of the starved upgrader eggs (priority
    // 0, job.upgrader.ts) that share their spawn: the remotes come first,
    // the upgraders get the spawn time left over. Reserver eggs waited
    // 229-377 ticks on both spawns at 90% busy (t138188, 5 Dec 2026). The
    // harvester stays one ahead.
    priority = 1;
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        // A mission's designated spawn room (Farm/Remote args[3]) overrides
        // the nearest-first pool: those spawns and no others.
        const spawnName = this.mission.getRoomName("spawn");
        const pool = spawnName
            ? spawns.filter(s => s.room.name === spawnName)
            : closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        const carry = typeof this.remote.truckCarry === "function" ? this.remote.truckCarry() : null;
        return [spawn, Trucker.body(spawn.room.energyCapacityAvailable, carry ?? kMaxCarry)];
    }

    // 2 CARRY per MOVE (full speed on roads when loaded), sized to the spawn
    // room's energy capacity and to `carry` (Remote.truckCarry: what the
    // remote's sources fill), at most kMaxCarry CARRY, laid out CARRY, CARRY,
    // MOVE, CARRY, CARRY, MOVE, ... so a trucker under fire loses weight and
    // speed together instead of all its CARRY before any MOVE.
    static body(ecap: number, carry = kMaxCarry): BodyPartConstant[] {
        const max = Math.max(2, Math.min(kMaxCarry, carry));
        return energyDef({ move: 2, per: [CARRY], energy: Math.min(ecap, 2500), max, interleave: true } as any);
    }

    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    get remote(): Remote {
        return this.mission as Remote;
    }

    start(): Task2Ret {
        const c = this.cc;
        // Out of the remote while an armed creep is in it (JobCreep.evacuate).
        if (this.evacuate()) return "wait";
        if (c.idleRetreat(CARRY) || c.fleeHostiles()) return "wait";

        // More than half full, or holding energy while the containers have
        // run dry: go home (JobCreep.homeName) and unload until empty (JobCreep.unloadHome:
        // storage, terminal, else home containers).
        if (this.unloadLatch(c.store.getUsedCapacity() > c.store.getFreeCapacity() || this.dry())) {
            // Not home through a room with an armed creep in it.
            if (this.transitHold(this.homeName)) return "wait";
            return this.unloadHome(this.homeName) || this.dropHome();
        }

        // Anywhere but the remote, any energy goes home to the pile rather
        // than riding along. Empty, head straight for the picked container
        // when the remote is in view: the cheapest walk to it may cross
        // another room (from W27S4's south exit the route runs along W27S5's
        // edge and back in), and aiming at the room centre from there sent
        // truckers back and forth over the border every tick (Sept 2026).
        if (this.pos.roomName !== this.mission.roomName) {
            const drop = this.dropHome();
            if (drop) return drop;
            // Not into a room with an armed creep in it (JobCreep.holdOutside).
            if (this.holdOutside()) return "wait";
            const cont = this.pickCont();
            return cont ? this.moveTarget(cont, 1) : this.moveRoom(this.mission.roomName);
        }
        // Nothing to load: wait by the container.
        return this.load() || this.waitAtCont();
    }

    // In the remote with energy aboard while every container holds less
    // than kDryCont: nothing worth waiting for.
    dry(): boolean {
        if (this.pos.roomName !== this.mission.roomName) return false;
        if (!this.c.store.energy) return false;
        const cont = this.fullestCont();
        return !cont || cont.store.energy < kDryCont;
    }

    // With nowhere to unload at home (or nothing to load here) drop the load
    // by the home controller (JobCreep.dropAt), where Hub's pile upgraders
    // burn it. False when empty.
    dropHome(): Task2Ret {
        if (!this.c.store.getUsedCapacity()) return false;
        const home = Game.rooms[this.homeName];
        if (!home) return this.moveRoom(this.homeName);
        if (!home.controller) {
            this.log("no controller to drop at in", this.homeName);
            return "wait";
        }
        return this.dropAt(home.controller);
    }

    // Every container in the remote room; [] without vision.
    conts(): StructureContainer[] {
        const room = Game.rooms[this.mission.roomName];
        if (!room) return [];
        return room.find(FIND_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_CONTAINER,
        }) as StructureContainer[];
    }

    // The container in the remote room holding the most energy, if any.
    fullestCont(): StructureContainer | null {
        const conts = this.conts();
        if (!conts.length) return null;
        return _.max(conts, k => k.store.energy);
    }

    // The container to load from, by tiers: those holding a full load for
    // us (our free capacity), else those holding more than kDryCont, else
    // any. Within the tier the one with the cheapest walk (Rewalker.planWalk
    // over all of them, which also stores that walk as the creep's). The
    // pick is cached in memory.contid and kept while it is still in the
    // best tier, so the trucker keeps heading there instead of flip-flopping
    // as the containers fill; it is re-picked once a better tier appears or
    // the cached one drops out (drained by another trucker).
    pickCont(): StructureContainer | null {
        const conts = this.conts();
        if (!conts.length) {
            delete this.memory.contid;
            return null;
        }
        const free = this.c.store.getFreeCapacity();
        const full = conts.filter(k => k.store.energy >= free);
        const some = conts.filter(k => k.store.energy > kDryCont);
        const tier = full.length ? full : some.length ? some : conts;

        const cached = this.memory.contid ? Game.getObjectById(this.memory.contid) : null;
        if (cached && _.contains(tier, cached)) return cached;

        const i = rewalker.planWalk(this.c, tier.map(k => ({ pos: k.pos, range: 1 })));
        const pick = i >= 0 ? tier[i] : this.pos.findClosestByRange(tier);
        if (!pick) {
            delete this.memory.contid;
            return null;
        }
        this.dlog("picked container", pick.pos, "of", tier.length, "holding", pick.store.energy);
        this.memory.contid = pick.id;
        return pick;
    }

    // Head for the picked container and take from it; sweep dropped energy
    // on the way. False when there is no container, or the picked one is
    // empty on arrival (then waitAtCont).
    load(): Task2Ret {
        const c = this.cc;
        const dropped = _.find(
            c.room.lookForAtRange(LOOK_RESOURCES, this.pos, 1, true),
            r => r[LOOK_RESOURCES].resourceType === RESOURCE_ENERGY);
        if (dropped && c.goPickup(dropped[LOOK_RESOURCES], false)) return "wait";

        const cont = this.pickCont();
        if (!cont) return false;
        if (!this.pos.isNearTo(cont)) return this.moveTarget(cont, 1);
        if (!cont.store.energy) return false;
        c.goWithdraw(cont, RESOURCE_ENERGY);
        return "wait";
    }

    // Wait next to the picked container while the harvester fills it.
    waitAtCont(): Task2Ret {
        const cont = this.pickCont();
        if (cont && !this.pos.isNearTo(cont)) this.moveTarget(cont, 1);
        return "wait";
    }

    // Grab any energy lying next to the path (spilled drop-mining, tombstones),
    // else at home top up whatever structure beside us takes energy, else a
    // working creep beside us. No nom in the home room: with the home stores
    // full the load is dropped by the controller (dropHome), and a nom on
    // the way out picked that pile, or another trucker's, straight back up
    // and brought it round again (five truckers circled W5N1's full
    // containers that way, Nov 2026).
    after() {
        (this.pos.roomName !== this.homeName && this.cc.idleNom()) || this.idleFillHome() || this.idleShare();
    }

    // In the home room, transfer energy into an adjacent structure with room
    // for it: extensions, spawns, towers and the like first, then general
    // stores (storage, terminal, containers). One transfer per tick.
    idleFillHome(): string | false {
        const c = this.cc;
        if (this.pos.roomName !== this.homeName) return false;
        if (!c.intents.canTransfer() || !c.store.energy) return false;
        const structs = c.room.lookForAtRange(LOOK_STRUCTURES, this.pos, 1, true)
            .map(look => look[LOOK_STRUCTURES])
            .filter(s => isStoreStruct(s) && ((s.store as GenericStore).getFreeCapacity(RESOURCE_ENERGY) || 0) > 0) as AnyStoreStructure[];
        const target = _.find(structs, s => !isGeneralStoreStruct(s)) || _.first(structs);
        if (!target) return false;
        return c.goTransfer(target as XferStruct, RESOURCE_ENERGY, false);
    }

    // Hand energy to an adjacent creep of ours that will take it: each
    // neighbour's job says how much through MyCreep.donatable() (by default
    // a creep with WORK parts takes what it has room for; Thoreater, Farmer
    // at home and Pioneer away from their room take none). One transfer per
    // tick, the neighbour that takes the most first. Lives here for now;
    // meant for creep.carry.ts once every job wants it.
    idleShare(): string | false {
        const c = this.cc;
        if (!c.intents.canTransfer()) return false;
        const carried = c.store.energy;
        if (!carried) return false;
        const wants = new Map<string, number>();
        for (const o of this.pos.findInRange(FIND_MY_CREEPS, 1)) {
            if (o.name === c.name) continue;
            const n = getMyCreep(o.name).donatable();
            if (n > 0) wants.set(o.name, n);
        }
        if (!wants.size) return false;
        const name = _.max(Array.from(wants.keys()), k => wants.get(k)!) as string;
        const target = Game.creeps[name];
        if (!target) return false;
        const amount = Math.min(carried, wants.get(name)!);
        // donatable() is the taker's room next tick: hand it in through
        // receive(), which shows the API that room.
        const err = getMyCreep(name).receive(() => c.transfer(target, RESOURCE_ENERGY, amount));
        if (err !== OK) return false;
        c.intents.setTransfer(target, amount);
        return `share ${amount} ${target.name}`;
    }
}
