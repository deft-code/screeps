import type { MyPowerCreep } from "powercreep";
import { toXY } from "Rewalker";
import { effectLeft } from "newroomquest";
import { factoryOperator, factoryWantsOperate } from "factoryplan";

// The operate quest (19 Nov 2026): a power creep keeps a mature room's
// machines under its powers. MyPowerCreep.questOperate; the quest flag
// `operate<n>_<creep>` in the room has the creep's service run it
// (ms.furiosa.ts PowerCreepService; McDuck, ms.mcduck.ts), which also
// makes the renew trips to the home power spawn.
//
//   enable   the room's controller has no power enabled: enableRoom.
//   factory  PWR_OPERATE_FACTORY on the room's factory while its
//            FactoryPlan aims at a leveled product (factoryWantsOperate).
//            The creep tells the plan it is on duty with its power's level
//            every tick (factoryOperator), which is what lets the plan aim
//            that high; the first cast fixes the factory's level for good.
//   labs     PWR_OPERATE_LAB on every lab that is running the room's
//            reaction (struct.lab.ts runLabs: the output labs whose plan is
//            what the two input labs make, both inputs holding kLabInput).
//   ops      PWR_GENERATE_OPS on any tick no other power went out and the
//            store has room. Under the cost of the cast that is due it
//            fetches ops from the storage or terminal (up to kOpsFill);
//            over kOpsHigh, with nothing due, it banks the surplus there.
//
// A power is cast again once its effect has kLead ticks or fewer left; the
// factory goes ahead of the labs, the lab nearest its end first. The creep
// casts from, and with nothing due waits beside the target that comes due
// next on, a tile that is nobody's: no road, no structure, no site, no meta
// spot (parkTile: the quest flag's own tile when that is within reach of
// the target, so the flag picks the waiting place beside the hub; else the
// free tile with the most targets in reach, kept while it serves). It
// stays on the free tile it has until the next cast is kAhead ticks off. It renews in passing
// whenever it stands beside the power spawn under kRenewTop.

// Recast when the effect has this few ticks left.
const kLead = 3;
// Both input labs hold at least this for the labs to be worth the power.
const kLabInput = 50;
// Ops: fetch up to kOpsFill, bank down to it past kOpsHigh.
const kOpsFill = 500;
const kOpsHigh = 1500;
// Renew in passing under this many ticks to live.
const kRenewTop = 4000;
const kRange = 3;
// With nothing due it walks to the next target's waiting tile only this
// close to the cast.
const kAhead = 100;

export interface OperateQuestMemory {
    // Casts by kind, ops generated, for status().
    casts?: { [what: string]: number }
    // The waiting tile.
    park?: { x: number, y: number }
}

declare global {
    interface PowerCreepMemory {
        opq?: OperateQuestMemory
    }
}

interface Target {
    obj: StructureFactory | StructureLab
    power: PowerConstant
    label: string
    left: number
}

function opsOf(me: MyPowerCreep): number {
    return me.store?.[RESOURCE_OPS] || 0;
}

function count(mem: OperateQuestMemory, what: string, n = 1) {
    const casts = mem.casts = mem.casts || {};
    casts[what] = (casts[what] || 0) + n;
}

// The labs running the room's reaction right now.
export function reactingLabs(room: Room): StructureLab[] {
    if (!room.memory.labs) return [];
    const labs = room.orderedLabs().filter(l => !!l);
    if (labs.length < 3) return [];
    const a = labs[0], b = labs[1];
    if (!a.mineralType || !b.mineralType) return [];
    if (a.store[a.mineralType] < kLabInput || b.store[b.mineralType] < kLabInput) return [];
    const made = (REACTIONS as { [a: string]: { [b: string]: string } })[a.mineralType]?.[b.mineralType];
    if (!made) return [];
    return labs.slice(2).filter(l => l.planType === made && (!l.mineralType || l.mineralType === made));
}

// Everything the creep has a power for here, soonest to run out first, the
// factory ahead of a lab on a tie.
function targets(me: MyPowerCreep, room: Room): Target[] {
    const out: Target[] = [];
    if (me.hasPower(PWR_OPERATE_FACTORY)) {
        const f = factoryWantsOperate(room.name);
        if (f) out.push({ obj: f, power: PWR_OPERATE_FACTORY, label: "factory", left: effectLeft(f, PWR_OPERATE_FACTORY) });
    }
    if (me.hasPower(PWR_OPERATE_LAB)) {
        for (const lab of reactingLabs(room)) {
            out.push({ obj: lab, power: PWR_OPERATE_LAB, label: "lab", left: effectLeft(lab, PWR_OPERATE_LAB) });
        }
    }
    return _.sortBy(out, t => t.left * 2 + (t.label === "factory" ? 0 : 1));
}

// A tile to wait on: walkable, nothing built or planned to stand there.
function freeTile(room: Room, x: number, y: number, me: MyPowerCreep): boolean {
    if (x < 2 || y < 2 || x > 47 || y > 47) return false;
    if (room.getTerrain().get(x, y) === TERRAIN_MASK_WALL) return false;
    if (_.any(room.lookForAt(LOOK_STRUCTURES, x, y), s => s.structureType !== STRUCTURE_RAMPART || !(s as StructureRampart).my)) return false;
    if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).length) return false;
    const xy = toXY(new RoomPosition(x, y, room.name));
    if (_.any(room.meta.planned(), m => _.any(m.mem.points, p => p === xy))) return false;
    const pos = me.pos!;
    return _.every([...room.lookForAt(LOOK_CREEPS, x, y), ...room.lookForAt(LOOK_POWER_CREEPS, x, y)],
        c => c.pos.isEqualTo(pos) && c.name === me.name);
}

// The waiting tile within kRange of `anchor`: the one held in memory while
// it stays free and in reach, else `hint` when it qualifies, else the free
// tile that has the most of `others` (the other targets) in reach too, the
// nearest of those: one tile then serves a run of labs.
function parkTile(me: MyPowerCreep, mem: OperateQuestMemory, room: Room, anchor: RoomPosition, others: RoomPosition[],
    hint: RoomPosition | null): RoomPosition | null {
    const held = mem.park;
    if (held && Math.max(Math.abs(held.x - anchor.x), Math.abs(held.y - anchor.y)) <= kRange && freeTile(room, held.x, held.y, me)) {
        return new RoomPosition(held.x, held.y, room.name);
    }
    let best: RoomPosition | null = null;
    if (hint && hint.roomName === room.name && hint.inRangeTo(anchor, kRange) && freeTile(room, hint.x, hint.y, me)) {
        best = hint;
    } else {
        const pos = me.pos!;
        let bestScore = -Infinity;
        for (let dx = -kRange; dx <= kRange; dx++) {
            for (let dy = -kRange; dy <= kRange; dy++) {
                const x = anchor.x + dx, y = anchor.y + dy;
                const reach = _.sum(others, o => Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= kRange ? 1 : 0);
                const score = reach * 100 - Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y));
                if (score <= bestScore || !freeTile(room, x, y, me)) continue;
                best = new RoomPosition(x, y, room.name);
                bestScore = score;
            }
        }
    }
    if (best) mem.park = { x: best.x, y: best.y };
    else delete mem.park;
    return best;
}

// The room's store with ops to spare / room to bank them, beside or not.
function opsStore(room: Room, need: number): StructureStorage | StructureTerminal | null {
    return _.find([room.storage, room.terminal], s => !!s?.my && (s.store[RESOURCE_OPS] || 0) >= need) as StructureStorage | StructureTerminal | undefined || null;
}

function generate(me: MyPowerCreep, mem: OperateQuestMemory) {
    if (me.intents.has("power") || !me.powerReady(PWR_GENERATE_OPS)) return;
    const info = POWER_INFO[PWR_GENERATE_OPS] as { effect: number[] };
    const gain = info.effect[me.powerLevel(PWR_GENERATE_OPS) - 1] || 1;
    if (me.free < gain) return;
    if (me.generateOps() === OK) count(mem, "ops", gain);
}

// One tick of the quest in `roomName`; `hint` is the quest flag's tile.
// A status string.
export function questOperate(me: MyPowerCreep, roomName: string, hint: RoomPosition | null = null): string {
    const mem = me.memory.opq = me.memory.opq || {};
    const s = step(me, mem, roomName, hint);
    generate(me, mem);
    const casts = _.map(mem.casts || {}, (n, k) => `${k}:${n}`).join(" ");
    return `${s}; ops:${opsOf(me)}${casts ? " " + casts : ""}`;
}

function step(me: MyPowerCreep, mem: OperateQuestMemory, roomName: string, hint: RoomPosition | null): string {
    const pos = me.pos;
    if (!pos) return "not spawned";
    const room = Game.rooms[roomName];
    const ctrl = room?.controller;
    if (!room || !ctrl?.my) return `${roomName} is not ours`;
    if (pos.roomName !== roomName) {
        me.walkTo((room.storage || ctrl).pos, kRange);
        return `to ${roomName}`;
    }
    if (me.ticksToLive < kRenewTop) me.idleRenew();

    if (!ctrl.isPowerEnabled) {
        if (!pos.isNearTo(ctrl)) {
            me.walkTo(ctrl.pos, 1);
            return "enable: to controller";
        }
        const err = me.enableRoom(ctrl);
        if (err === OK) count(mem, "enable");
        return err === OK ? "enable: done" : `enable: failed ${err}`;
    }

    const flevel = me.powerLevel(PWR_OPERATE_FACTORY);
    if (flevel) factoryOperator(roomName, flevel, me.name);

    const all = targets(me, room);
    const due = _.find(all, t => t.left <= kLead);
    const ops = opsOf(me);

    if (due) {
        const cost = me.opsCost(due.power);
        if (ops < cost) return fetchOps(me, room, cost) || `${due.label}: no ops (${ops}/${cost})`;
        const at = `${due.obj.pos.x},${due.obj.pos.y}`;
        // Cast from the waiting tile, not from the road the walk came by.
        const tile = parkTile(me, mem, room, due.obj.pos, all.map(t => t.obj.pos), hint);
        const inRange = pos.inRangeTo(due.obj, kRange);
        if (tile && !pos.isEqualTo(tile)) me.walkTo(tile, 0);
        else if (!inRange) me.walkTo(due.obj.pos, kRange);
        if (!inRange) return `${due.label} ${at}: walking`;
        const cd = me.powerCooldown(due.power);
        if (cd > 0) return `${due.label} ${at}: cooldown ${cd}`;
        if (me.intents.has("power")) return `${due.label} ${at}: busy`;
        const err = me.usePower(due.power, due.obj);
        if (err !== OK) {
            me.log("operate quest:", due.label, "at", due.obj, "failed", err);
            return `${due.label} ${at}: failed ${err}`;
        }
        count(mem, due.label);
        return `${due.label} ${at}: cast`;
    }

    // Nothing due: bank a surplus, then wait beside what comes due next.
    if (ops > kOpsHigh) {
        const bin = _.find([room.storage, room.terminal], b => !!b?.my && b.store.getFreeCapacity() > ops) as StructureStorage | StructureTerminal | undefined;
        if (bin) {
            if (!pos.isNearTo(bin)) {
                me.walkTo(bin.pos, 1);
                return "ops: to the bank";
            }
            me.transfer(bin, RESOURCE_OPS, ops - kOpsFill);
            return `ops: banked ${ops - kOpsFill}`;
        }
    }
    const next = all[0];
    // Nothing comes due for a while and the tile is nobody's: stay. The
    // labs drop off the list whenever the Chemist is reloading them, and
    // walking to the hub and back each time is 20 tiles for nothing.
    if (next && next.left > kAhead && freeTile(room, pos.x, pos.y, me)) return `next ${next.label} in ${next.left}: staying`;
    const anchor = next ? next.obj.pos : (room.storage || ctrl).pos;
    const tile = parkTile(me, mem, room, anchor, all.map(t => t.obj.pos), hint);
    const what = next ? `next ${next.label} in ${next.left}` : "nothing to operate";
    if (tile && !pos.isEqualTo(tile)) {
        me.walkTo(tile, 0);
        return `${what}: to ${tile.x},${tile.y}`;
    }
    return `${what}: waiting`;
}

// Walk to a store with ops and take enough for `cost` (up to kOpsFill).
// null when the room has none.
function fetchOps(me: MyPowerCreep, room: Room, cost: number): string | null {
    const ops = opsOf(me);
    const from = opsStore(room, cost - ops);
    if (!from) return null;
    if (!me.isNearTo(from)) {
        me.walkTo(from.pos, 1);
        return "ops: to the store";
    }
    const amount = Math.min(Math.max(kOpsFill, cost) - ops, from.store[RESOURCE_OPS] || 0, me.free);
    if (amount <= 0) return null;
    me.withdraw(from, RESOURCE_OPS, amount);
    return `ops: took ${amount}`;
}
