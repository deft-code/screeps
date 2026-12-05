import { workEnergyOf } from "intents";
import { CreepBuild, buildRange } from "creep.build";
import { injecter } from "roomobj";
import { TaskRet } from "Tasker";
import { defaultRewalker } from "Rewalker";

const rewalker = defaultRewalker();

declare global {
    interface CreepMemory {
        repairid?: Id<Structure>
    }
    interface CreepTaskMem {
        max?: number
    }
}

export function repairable(struct: Structure): boolean {
    return struct.hits < struct.room.maxHits(struct);
}

// A repair task stops this far above where it started (and never above the
// room's maxHits), so the pick is made again before one rampart eats the
// whole budget while roads rot. Until Oct 2026 this was the only bound: a
// task ran to hits + 100k whatever maxHits said, and taskRepairOrdered
// always found the lowest rampart again, so ramparts climbed for ever
// (66M in W25S7 against a 20M max).
const kRepairChunk = 100000;
// Ramparts and walls read this much lower on the scale than they are, so
// they win ties and near-ties against roads and containers: a freshly
// raised rampart ceiling (an RCL up) gets its upkeep without the worker
// bouncing to every road first.
const kRampartBias = 0.1;
// Ramparts and walls are raised in waves: one is a candidate only while its
// hits are within this of the lowest candidate rampart or wall's, so the
// whole shell climbs a chunk at a time. Until Nov 2026 the only gate was
// the worse half of every candidate, roads included, and a room with many
// worn roads made that half hold every rampart: W3N4's worker1 kept taking
// the 1.2M rampart beside the spawn over 30 ramparts under 2.5k.
const kWaveBand = kRepairChunk;
// A road or container is left alone until it is down to this fraction of
// its ceiling: repair restores up to the creep's power a tick (100 hits
// per WORK) at 1 energy per 100 hits, so topping up a shallow gap spends a
// whole intent and most of the WORK on little; letting the wear build up
// means one visit does a road's worth. Until Oct 2026 the road gate was
// one tick of the creep's repair, which with 8-16 WORK workers left every
// plain road above 3400 of 5000 for good, and the container gate an
// absolute 100k of hurts.
const kWearFraction = 0.5;

function rampartish(struct: Structure): boolean {
    return struct.structureType === STRUCTURE_RAMPART || struct.structureType === STRUCTURE_WALL;
}

// Roads, containers, ramparts and walls: what loses hits on its own (walls
// do not, but are kept with the ramparts).
function decaying(struct: Structure): boolean {
    return rampartish(struct) || struct.structureType === STRUCTURE_ROAD || struct.structureType === STRUCTURE_CONTAINER;
}

function shouldRepair(struct: Structure, repairPower: number): boolean {
    return repairable(struct) && (struct.hurts >= repairPower || struct.hitsMax < repairPower);
}

// Hits of repair work standing in `room` now, by the rules repairPick
// follows: every hurt structure of ours that does not decay up to its
// hitsMax, every rampart and wall under the room's maxHits up to it, and
// every road and container worn to kWearFraction of its maxHits or lower
// up to it. A scan of every structure: callers cache it (ms.hub.ts).
export function repairNeed(room: Room): number {
    let hits = 0;
    for (const struct of room.find(FIND_STRUCTURES)) {
        if (!decaying(struct)) {
            if ((struct as OwnedStructure).my && struct.hits < struct.hitsMax) hits += struct.hitsMax - struct.hits;
            continue;
        }
        const max = room.maxHits(struct as Structure<BuildableStructureConstant>);
        if (!(max > 0) || struct.hits >= max) continue;
        if (!rampartish(struct) && struct.hits / max > kWearFraction) continue;
        hits += max - struct.hits;
    }
    return hits;
}

@injecter(Creep)
export class CreepRepair extends CreepBuild {
    idleRepairAny() {
        this.dlog('start idle repair, melee/range intents:', this.intents.melee, this.intents.range);
        if (!this.intents.canWork()) return false;
        let repair = this.memory.repairid ? Game.getObjectById<Structure>(this.memory.repairid) : null;
        this.dlog('idle repair', repair);
        // Kept while it is under the room's ceiling for it, not while it is
        // short of hitsMax: a wall or rampart never reaches that, and until
        // Nov 2026 a creep standing by one kept at it for as long as it
        // stayed in range (kraken walls meant for 1000 hits stood at 6000).
        if (!repair || !repairable(repair)) {
            this.dlog('New idle repair target');
            const repairPower = this.info.repair;
            repair = _(this.room.lookForAtRange(LOOK_STRUCTURES, this.pos, 3, true))
                .map(spot => spot[LOOK_STRUCTURES])
                .find(struct => shouldRepair(struct, repairPower)) || null;
            this.dlog('repair found', repair);
            this.memory.repairid = repair?.id;
        }
        const what = this.goRepair(repair!, false);
        this.dlog('idleRepair', what, repair);
        if (!what) {
            delete this.memory.repairid;
        }
        return what;
    }

    // The room's upkeep, one task at a time (Worker, Mason, Farmer, Cart,
    // Bootstrap, Paver): first the most damaged of our own structures that only
    // lose hits to attack (a spawn, extension, tower, ...: lowest hits /
    // hitsMax), then the most damaged of the decaying structures
    // (repairScale: lowest hits / maxHits first, ramparts and walls read
    // kRampartBias lower), one kRepairChunk at a time. Nothing at or over
    // its maxHits is touched. `wear` is the fraction of its ceiling a road
    // or container must be down to (kWearFraction); 1 takes any under it,
    // the Paver's last resort.
    taskRepairOrdered(wear = kWearFraction) {
        const pick = this.repairPick(this.room.find(FIND_STRUCTURES), wear);
        return pick ? this.taskRepair(pick) : false;
    }

    // Where `struct` stands on the repair scale: hits / maxHits, ramparts
    // and walls kRampartBias lower; Infinity for what is not to be repaired
    // now (at or over its max, no max, a road or container above `wear`
    // of its max, or not a decaying type).
    repairScale(struct: Structure, wear = kWearFraction): number {
        if (!decaying(struct)) return Infinity;
        const max = this.room.maxHits(struct);
        if (max <= 0 || struct.hits >= max) return Infinity;
        const scale = struct.hits / max;
        if (!rampartish(struct) && scale > wear) return Infinity;
        return rampartish(struct) ? scale - kRampartBias : scale;
    }

    // What to repair next: the most damaged hurt structure of ours that
    // does not decay (lowest hits / hitsMax; foreign ones, an invader core
    // or another player's leftovers, are never ours to mend), else the
    // nearest of the worse half of the decaying structures on the repair
    // scale (repairScale, Infinity left out; ramparts and walls only in the
    // current wave, within kWaveBand hits of the lowest of them; the half
    // rounds up, so one candidate is itself): nearest by the Rewalker's walk to repair range
    // (planWalk, which also stores the walk for the task); the nearest of
    // the better half when no walk leads to the worse one, the lowest scale
    // when none leads anywhere. Null with nothing to do.
    repairPick(structs: Structure[], wear = kWearFraction): Structure | null {
        let hurt: Structure | null = null;
        let hurtScale = Infinity;
        const scored: { struct: Structure, scale: number }[] = [];
        for (const struct of _.shuffle(structs)) {
            if (!decaying(struct)) {
                if (!(struct as OwnedStructure).my || !(struct.hurts > 0)) continue;
                const scale = struct.hits / struct.hitsMax;
                if (scale < hurtScale) {
                    hurtScale = scale;
                    hurt = struct;
                }
                continue;
            }
            if (hurt) continue;
            const scale = this.repairScale(struct, wear);
            if (scale < Infinity) scored.push({ struct, scale });
        }
        if (hurt) return hurt;
        if (!scored.length) return null;
        let lowWall = Infinity;
        for (const x of scored) {
            if (rampartish(x.struct)) lowWall = Math.min(lowWall, x.struct.hits);
        }
        const wave = scored.filter(x => !rampartish(x.struct) || x.struct.hits <= lowWall + kWaveBand);
        wave.sort((a, b) => a.scale - b.scale);
        const worst = wave.slice(0, Math.ceil(wave.length / 2)).map(x => x.struct);
        const rest = wave.slice(worst.length).map(x => x.struct);
        // No walk to any of the worse half (walled in: the kraken's inner
        // walls, ms.kraken.ts): the better half before giving up, so what
        // can be reached is not starved by what cannot. The worst of all
        // when there is no walk to anything.
        return this.nearestRepair(worst) || this.nearestRepair(rest) || worst[0];
    }

    // The one of `structs` already in repair range (no walk, so no search),
    // else the nearest by the Rewalker's walk to repair range, the walk
    // stored for the task; null when there is no walk to any.
    nearestRepair(structs: Structure[]): Structure | null {
        if (!structs.length) return null;
        const near = _.find(structs, s => this.pos.inRangeTo(s, buildRange(s.pos)));
        if (near) return near;
        const i = rewalker.planWalk(this, structs.map(s => ({ pos: s.pos, range: buildRange(s.pos) })));
        return i >= 0 ? structs[i] : null;
    }

    // Repair `struct` up to `max`: by default kRepairChunk above where it
    // started, never past the room's maxHits for a decaying structure
    // (hitsMax for the rest: they only lose hits to attack and are made
    // whole, whatever a retired tile's meta says). The bound is kept in the
    // task's memory, so it holds across ticks and the pick is made again
    // once it is reached.
    taskRepair(struct: Structure | null, max?: number) {
        struct = this.checkId<Structure>('repair', struct)
        if (!struct) return false
        if (!struct.hurts) return false
        if (!max) {
            max = this.memory.task!.max;
            if (!max) {
                const cap = decaying(struct) ? this.room.maxHits(struct) || struct.hitsMax : struct.hitsMax;
                max = this.memory.task!.max = Math.min(cap, struct.hits + kRepairChunk);
            }
        }
        if (struct.hits >= max) return false;
        return this.goRepair(struct)
    }

    idleRepair(struct: Structure): TaskRet {
        return this.goRepair(struct, false);
    }

    goRepair(struct: Structure | null, move = true): TaskRet {
        if (!struct) return false;
        const err = this.repair(struct);
        this.dlog(`gorepair ${err}`);
        let ret: TaskRet = false;
        if (err === OK) {
            this.intents.setWork(struct, workEnergyOf(this, "repair", struct));
            ret = 'repaired';
        }
        // Same edge rule as goBuild: repair from closer in near exits so the
        // creep never settles on an exit tile.
        const range = buildRange(struct.pos);
        if (move && (err === ERR_NOT_IN_RANGE || !this.pos.inRangeTo(struct, range))) {
            return this.moveRange(struct, { range });
        }
        return ret;
    }
}