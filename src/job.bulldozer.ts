import { isNode } from "season12";
import { JobCreep } from "job.creep";
import { register, taskbroken, Task2Ret } from "mycreep";
import { closeSpawns } from "spawnold";
import { energyDef } from "spawn";
import { defaultRewalker, fromXY } from "Rewalker";

const rewalker = defaultRewalker();

// One WORK per MOVE: full speed on plains and roads, 2 ticks a tile in
// swamp. The 2:1 body (until 14 Oct 2026) out-worked it only within ~270
// plains tiles of the spawn; the W18S5 breach is a 12-room walk from
// W25S7, where the time on the road dominates.
const kWorkPerMove = 1;
// Body budget: 25 WORK + 25 MOVE is the 50-part cap.
const kMaxBodyEnergy = 25 * BODYPART_COST[WORK] + 25 * BODYPART_COST[MOVE];
// The dismantle boost.
export const kDozerBoost = RESOURCE_CATALYZED_ZYNTHIUM_ACID;
// A dozer waits at home for a boost the room holds until it has this many
// ticks left to live, then goes with what it has.
const kBoostBy = 1300;

// Structure types a bulldozer never counts as a target: walked over, not through.
const kWalkedOver: StructureConstant[] = [STRUCTURE_ROAD, STRUCTURE_CONTAINER];
// Has hits, yet dismantle does nothing to it.
const kUndozeable: StructureConstant[] = [STRUCTURE_INVADER_CORE, STRUCTURE_POWER_BANK];

declare global {
    interface CreepMemory {
        // Bulldozer: a lab refused us once, stop asking.
        noboost?: boolean
        // Bulldozer: the listed tile it is walking to, [xy, room]; kept
        // while the tile stays listed so the walk is planned once.
        dozeTo?: [number, string]
    }
}

interface DozerMission {
    dozePositions?(): RoomPosition[]
}

// The Bulldozer body from the spawns nearest `homeName` (or from `spawns`
// as given when `pinned`: the mission's own spawn room): one MOVE per
// kWorkPerMove WORK, sized to the energy on hand up to the 50-part cap.
// Shared with the Razer (job.razer.ts).
export function dozerSpawn(spawns: StructureSpawn[], homeName: string, pinned = false): [StructureSpawn | null, BodyPartConstant[]] {
    const close = pinned ? spawns : closeSpawns(spawns, homeName) as StructureSpawn[];
    const spawn = _.find(close, s => !s.spawning) || _.first(close);
    if (!spawn) return [null, []];
    const energy = Math.min(spawn.room.energyAvailable, kMaxBodyEnergy);
    return [spawn, energyDef({ move: kWorkPerMove, per: [WORK], energy } as any)];
}

// Could a bulldozer take this structure down? Not ours, has hits, and not one
// of the types above. Ramparts count (a hostile one blocks the tile).
export function dozeableStruct(s: Structure): boolean {
    if ((s as OwnedStructure).my) return false;
    // A terminal node (Season 12) refuses dismantle and holds 2M hits.
    if (isNode(s)) return false;
    // hits only: a rampart whose owner lost the controller reads hitsMax 0
    // and still stands with millions of hits.
    if (!s.hits) return false;
    return !_.contains(kWalkedOver, s.structureType) && !_.contains(kUndozeable, s.structureType);
}

// Stores a bulldozer opens and never takes down (18 Nov 2026, W4N2's
// storage and terminal under 1.1M ramparts): dismantled, what one holds
// goes into a ruin that decays; standing with its rampart off, the swipers
// withdraw from it (swipe.ts).
const kLootStores: StructureConstant[] = [STRUCTURE_STORAGE, STRUCTURE_TERMINAL, STRUCTURE_FACTORY];

// Is `s` one of those, of somebody else's, holding anything?
export function lootStore(s: Structure): boolean {
    if ((s as OwnedStructure).my || !_.contains(kLootStores, s.structureType)) return false;
    const store = (s as StructureStorage).store;
    return !!store && store.getUsedCapacity() > 0;
}

// What stands on a tile to be dismantled, the rampart first: it shields the
// rest; never a loot store (lootStore: its tile is clear once the rampart
// over it is gone). Empty without vision of the room.
export function dozeable(pos: RoomPosition): Structure[] {
    if (!Game.rooms[pos.roomName]) return [];
    const structs = _.filter(pos.lookFor(LOOK_STRUCTURES), s => dozeableStruct(s) && !lootStore(s));
    return _.sortBy(structs, s => s.structureType === STRUCTURE_RAMPART ? 0 : 1);
}

// The rampart shielding what is on `pos` from withdraw (one that is not
// ours and still has hits; withdraw through it is ERR_NOT_OWNER), or null.
// Needs vision.
export function coverAt(pos: RoomPosition): StructureRampart | null {
    return _.find(pos.lookFor(LOOK_STRUCTURES),
        s => s.structureType === STRUCTURE_RAMPART && dozeableStruct(s)) as StructureRampart || null;
}

// Dismantler for the Bulldoze mission ("Bulldoze <target> <home>"). The
// mission keeps the list of tiles to clear (dozePositions); the job plans one
// walk over all of them with the regular Rewalker matrix, so it ends up next
// to whichever it can reach cheapest (the outermost wall of the mission's
// planned breach, usually), and dismantles what stands there. Tiles vanish
// from the mission's list once they are clear.
//
// While in its home room with unboosted WORK parts it asks the labs for
// XZH2O (room.requestBoost; the Chemist fills the lab) and takes the boost
// when a lab has it ready. The mission asks too while the dozer is an egg or
// spawning, but the Chemist can be later than that (18 Nov 2026: 200 ticks
// to drain the claimed lab and fetch the boost from the terminal, and both
// W4N2 dozers left bare, a quarter of the dismantle), so while the room's
// stores hold the boost for its bare parts the dozer waits beside the
// claimed lab until the lab holds all of it, kBoostBy ticks to live at the
// latest (awaitBoost). It never waits for a boost the room does not hold.
@register
export class Bulldozer extends JobCreep {
    // From the mission's spawn room when it names one (JobCreep
    // spawnRoomSpawns), else the spawns nearest home; one MOVE per
    // kWorkPerMove WORK.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const pinned = this.spawnRoomSpawns(spawns);
        return dozerSpawn(pinned || spawns, this.homeName, !!pinned);
    }

    get targets(): RoomPosition[] {
        const m = this.mission as unknown as DozerMission;
        return m.dozePositions ? m.dozePositions() : [];
    }

    // A home lab holding a boost for us, provided we still have a bare WORK part.
    boostLab(): StructureLab | null {
        const c = this.c;
        if (this.memory.noboost || this.pos.roomName !== this.homeName) return null;
        if (!_.any(c.body, p => p.type === WORK && !p.boost)) return null;
        c.room.requestBoost(kDozerBoost);
        return _.find(c.room.findStructs(STRUCTURE_LAB) as StructureLab[], l =>
            l.my && l.mineralType === kDozerBoost &&
            l.mineralAmount >= LAB_BOOST_MINERAL && l.store.energy >= LAB_BOOST_ENERGY) || null;
    }

    // Bare WORK parts.
    get bare(): number {
        return this.c.body.filter(p => p.type === WORK && !p.boost).length;
    }

    // The claimed home lab to wait beside while the boost is on its way
    // (see the header), or null: not at home, nothing bare, too old, the
    // lab already holds it all, or the room does not hold it.
    awaitBoost(): StructureLab | null {
        const c = this.c;
        if (this.memory.noboost || this.pos.roomName !== this.homeName) return null;
        const bare = this.bare;
        if (!bare || (c.ticksToLive || 0) < kBoostBy) return null;
        const need = bare * LAB_BOOST_MINERAL;
        const lab = c.room.requestBoost(kDozerBoost);
        if (!lab) return null;
        const loaded = lab.mineralType === kDozerBoost ? lab.mineralAmount : 0;
        if (loaded >= need && lab.store.energy >= bare * LAB_BOOST_ENERGY) return null;
        const stores = (c.room.storage?.store[kDozerBoost] || 0) + (c.room.terminal?.store[kDozerBoost] || 0);
        const carried = _.sum(c.room.find(FIND_MY_CREEPS), o => o.store[kDozerBoost] || 0);
        return loaded + stores + carried >= need ? lab : null;
    }

    start(): Task2Ret {
        const wait = this.awaitBoost();
        if (wait) {
            if (!this.pos.isNearTo(wait)) return this.moveTarget(wait, 1);
            return "wait";
        }
        const lab = this.boostLab();
        if (lab) return this.boost(lab);

        const targets = this.targets;
        if (!targets.length) return "wait";

        // Already next to one: no walk to plan.
        const near = _.find(targets, t => this.pos.isNearTo(t) && dozeable(t).length);
        if (near) return this.doze(near.x * 100 + near.y, near.roomName);

        // On the way to a listed tile already (memory.dozeTo): keep going.
        // The walk to it is stored, and planning a 12-room search over
        // every target each tick was what ate the CPU (Oct 2026; @task does
        // not persist, see docs/known-issues.md, so the task cannot carry
        // it). A fresh plan only when the tile left the list.
        const kept = this.keptTarget(targets);
        if (kept) return this.doze(kept.x * 100 + kept.y, kept.roomName);

        // doze's moveTarget to the same tile follows the planned walk unchanged.
        const i = rewalker.planWalk(this.c, targets.map(pos => ({ pos, range: 1 })));
        if (i < 0) {
            this.log("no walk to any of", targets.length, "targets:", i);
            return "wait";
        }
        const t = targets[i];
        this.memory.dozeTo = [t.x * 100 + t.y, t.roomName];
        return this.doze(t.x * 100 + t.y, t.roomName);
    }

    @taskbroken
    boost(lab: StructureLab): Task2Ret {
        const c = this.c;
        if (!this.boostLab()) return "start";
        if (!this.pos.isNearTo(lab)) return this.moveTarget(lab, 1);
        const err = lab.boostCreep(c);
        if (err !== OK) {
            this.log("boost at", lab, "failed", err);
            this.memory.noboost = true;
        }
        // The boost shows on the body next tick.
        return "wait";
    }

    // The tile memory.dozeTo names while it is still one of `targets`,
    // else null (and forgotten).
    keptTarget(targets: RoomPosition[]): RoomPosition | null {
        const kept = this.memory.dozeTo;
        if (!kept) return null;
        const pos = fromXY(kept[0], kept[1]);
        if (_.any(targets, g => g.isEqualTo(pos))) return pos;
        delete this.memory.dozeTo;
        return null;
    }

    @taskbroken
    doze(xy: number, roomName: string): Task2Ret {
        const pos = fromXY(xy, roomName);
        // Dropped from the list (cleared, or the mission changed its mind).
        if (!_.any(this.targets, t => t.isEqualTo(pos))) return "start";
        if (!this.pos.isNearTo(pos)) return this.movePos(pos, 1);
        const struct = _.first(dozeable(pos));
        if (!struct) return "start";
        const err = this.c.dismantle(struct);
        if (err !== OK) {
            this.log("dismantle", struct, "failed", err);
            return "start";
        }
        return "wait";
    }
}
