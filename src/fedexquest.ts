import type { MyBaseCreep } from "mybasecreep";
import { getMyCreep } from "mycreep";

// The fedex quest: carry energy from one room's storage to another room,
// for any MyBaseCreep (written for a power creep, MyPowerCreep.questFedex:
// Furiosa's 2,600 store and 26,000 hits make a sturdy courier that costs no
// spawn time; the Fedex job, job.fedex.ts, is the creep version with its
// own trip accounting and is not built on this yet).
//
// One tick of it, questFedex(me, destRoom, srcRoom, opts), answers a status
// string. Only energy is handled: whatever else the creep holds (a power
// creep's ops) stays aboard.
//
//   - No energy aboard: walk to srcRoom's storage and fill the free space
//     with energy. A partial load leaves once the storage is dry.
//   - Energy aboard: deliver it (latched until the energy is gone, so a
//     partial transfer does not send the creep back half loaded) to
//     destRoom: its storage or terminal with room, else the container with
//     the most free space (never a source container), as swipe.unloadStore;
//     with no store, the creep of ours nearest that takes a hand-out
//     (MyCreep.donatable: a working creep's free capacity, kMinHandout or
//     more), and with nobody to take it a pile beside the room's ctrl spot
//     (within kDropRange of the controller in a room without one).
//   - opts.hold (a guarded route, Startup.hold): a creep in srcRoom loads
//     and then waits beside the storage instead of setting out.
//
// State in memory.fedexq: the latch, the container being filled, and the
// running totals (trips, energy delivered).

const kDropRange = 3;
// The least a creep must take for the courier to walk to it: a load is
// thousands, and chasing a one-CARRY creep around the room for 50 at a
// time (Furiosa's first trip, Nov 2026) costs more than the pile below.
const kMinHandout = 100;

export interface FedexQuestMemory {
    // Delivering until the energy aboard is gone.
    unload?: boolean
    // Container being filled while the room has no storage or terminal space.
    dropid?: Id<StructureContainer>
    // Loads set out with, and energy handed over, since the quest began.
    trips?: number
    hauled?: number
}

declare global {
    interface CreepMemory {
        fedexq?: FedexQuestMemory
    }
    interface PowerCreepMemory {
        fedexq?: FedexQuestMemory
    }
}

export interface FedexQuestOpts {
    // Why not to set out (a guarded route room), or null/undefined to go.
    hold?: string | null
}

type Dest = StructureStorage | StructureTerminal | StructureContainer;

export function fedexMemory(me: MyBaseCreep): FedexQuestMemory {
    const mem = me.memory as { fedexq?: FedexQuestMemory };
    return mem.fedexq = mem.fedexq || {};
}

function energyOf(me: MyBaseCreep): number {
    return me.store?.energy || 0;
}

// Where a load goes in `room`: see the header.
function destStore(mem: FedexQuestMemory, room: Room): Dest | null {
    for (const s of [room.storage, room.terminal]) {
        if (s?.my && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0) return s;
    }
    const kept = mem.dropid && Game.getObjectById(mem.dropid);
    if (kept && kept.pos.roomName === room.name && kept.store.getFreeCapacity(RESOURCE_ENERGY) > 0) return kept;
    const conts = (room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[])
        .filter(k => k.mode !== "src" && k.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (!conts.length) {
        delete mem.dropid;
        return null;
    }
    const cont = _.max(conts, k => k.store.getFreeCapacity(RESOURCE_ENERGY));
    mem.dropid = cont.id;
    return cont;
}

// The creep of ours in `room` to hand energy to: the nearest that takes
// kMinHandout or more, or null.
function taker(me: MyBaseCreep, room: Room): Creep | null {
    const pos = me.pos!;
    const takers = room.find(FIND_MY_CREEPS).filter(c => !c.spawning && c.name !== me.name
        && getMyCreep(c.name).donatable() >= kMinHandout);
    return pos.findClosestByRange(takers) || null;
}

function give(me: MyBaseCreep, mem: FedexQuestMemory, target: Dest | Creep, room: number): ScreepsReturnCode {
    const amount = Math.min(energyOf(me), room);
    // A creep's room is its room next tick (donatable): receive() shows the
    // API that room.
    const err = target instanceof Creep
        ? getMyCreep(target.name).receive(() => me.transfer(target, RESOURCE_ENERGY, amount))
        : me.transfer(target, RESOURCE_ENERGY, amount);
    if (err === OK) mem.hauled = (mem.hauled || 0) + amount;
    else me.log("fedex quest: transfer to", target, "failed", err, amount);
    return err;
}

function deliver(me: MyBaseCreep, mem: FedexQuestMemory, destRoom: string): string {
    // One target from wherever the creep is, never "the room" first and
    // the store once inside: the nearest way into a room can be an exit
    // into a pocket that does not reach the store, and the two targets
    // then send the creep back and forth over that border for good
    // (Furiosa on W3N4's west edge, 800 ticks, Nov 2026).
    const room = Game.rooms[destRoom];
    const pos = me.pos!;
    if (!room) {
        me.walkRoom(destRoom);
        return `to ${destRoom}`;
    }
    const inDest = pos.roomName === destRoom;
    if (!me.intents.canTransfer()) return "busy";
    const dest = destStore(mem, room);
    if (dest) {
        if (!me.isNearTo(dest)) {
            me.walkTo(dest.pos, 1);
            return `to ${dest.structureType}`;
        }
        const free = dest.store.getFreeCapacity(RESOURCE_ENERGY) || 0;
        give(me, mem, dest, free);
        if (dest.structureType === STRUCTURE_CONTAINER && energyOf(me) >= free) delete mem.dropid;
        return `unloading into ${dest.structureType}`;
    }
    const creep = inDest ? taker(me, room) : null;
    if (creep) {
        if (!me.isNearTo(creep)) {
            me.walkTo(creep.pos, 1);
            return `to ${creep.name}`;
        }
        give(me, mem, creep, getMyCreep(creep.name).donatable());
        return `handing to ${creep.name}`;
    }
    // A pile: beside the room's ctrl spot when its metas plan one (the
    // Ctrl creep standing there picks it up, job.ctrl.ts), else within
    // kDropRange of the controller.
    const spot = room.meta.getSpot("ctrl");
    const ctrl = room.controller;
    if (!spot && !ctrl) return "stuck: nowhere to deliver";
    const arrived = spot ? me.walkTo(spot, 1) : me.walkTo(ctrl!.pos, kDropRange);
    if (arrived !== OK) return spot ? "to the ctrl spot" : "to controller";
    const amount = energyOf(me);
    if (me.drop(RESOURCE_ENERGY, amount) === OK) mem.hauled = (mem.hauled || 0) + amount;
    return spot ? "dropping at the ctrl spot" : "dropping at the controller";
}

export function questFedex(me: MyBaseCreep, destRoom: string, srcRoom: string, opts: FedexQuestOpts = {}): string {
    const pos = me.pos;
    if (!pos) return "not spawned";
    const mem = fedexMemory(me);
    const energy = energyOf(me);
    const inSrc = pos.roomName === srcRoom;
    if (!energy) delete mem.unload;
    // Energy aboard away from the source (left from another quest, or a
    // latch lost to a memory wipe) is a delivery, not a reason to go back.
    else if (!inSrc) mem.unload = true;

    if (mem.unload) {
        if (inSrc && opts.hold) return `held: ${opts.hold}`;
        return deliver(me, mem, destRoom);
    }

    // Loading: straight to the storage from wherever the creep is (see
    // deliver() on why not to the room first).
    const storage = Game.rooms[srcRoom]?.storage;
    if (!storage) {
        if (inSrc) return `no storage in ${srcRoom}`;
        me.walkRoom(srcRoom);
        return `to ${srcRoom}`;
    }
    if (!me.isNearTo(storage)) {
        me.walkTo(storage.pos, 1);
        return "to storage";
    }
    const amount = Math.min(me.free, storage.store.energy);
    if (amount > 0) {
        if (!me.intents.canWithdraw()) return "busy";
        const err = me.withdraw(storage, RESOURCE_ENERGY, amount);
        if (err !== OK) me.log("fedex quest: withdraw failed", err, amount);
        return `loading ${amount}`;
    }
    // Full, or the storage is dry: set out with what is aboard.
    if (!energy) return "storage dry";
    mem.unload = true;
    mem.trips = (mem.trips || 0) + 1;
    if (opts.hold) return `held: ${opts.hold}`;
    return deliver(me, mem, destRoom);
}
