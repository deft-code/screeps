import { JobCreep } from "job.creep";
import { CreepCarry } from "creep.carry";
import { register, Task2Ret } from "mycreep";
import { closeSpawns } from "spawnold";
import { combatCarrier } from "spawn";
import { roomCenterPos } from "intel";
import { AverseSpec, WalkOptions } from "Rewalker";
import { averseHold, averseStep, averseViable } from "averse";

// Source Keeper room scavenger for the SK farm (ms.skfarm.ts): the hauler
// that follows the Skhunter (job.skhunter.ts) around and picks the room
// clean. Body: spawn.ts's combat carrier of kUnits pairs (17 CARRY, 17
// MOVE, 1700 energy, 850 carry; CARRY in front so a hit leaves it faster,
// not slower; [CARRY, MOVE] x 17 until 7 Nov 2026), spawned in the
// mission's home room (else the spawns nearest the mission room), only
// when that room has the whole cost in hand.
//
// It walks averse (Rewalker WalkOptions.averse, averse.ts) to every armed
// hostile, Source Keepers included (kSkvultureAverse): no walk of it ends or
// passes within 3 of a keeper or ranged hostile, 1 of a melee one. Since
// 15 Nov 2026; until then only the flee below kept it off them.
//
// Each tick, in order:
//   flee    averseStep: within 4 of a keeper or ranged hostile (2 of a
//           melee one) flee to 6 (4) on a PathFinder flee search, nothing
//           else this tick; within 5 (3) drop the stored walk so the next
//           one is planned on this tick's positions. (Until 15 Nov 2026:
//           idleFlee to 5 from anything within 4.)
//   home    full, or under kRetireTTL ticks to live: carry the load home
//           (JobCreep.unloadHome: storage, terminal, else a container; a
//           home with nowhere to put it gets the load dropped at its
//           controller). memory.unload latches the trip until it is empty,
//           so a partial transfer does not send it back half loaded. Empty
//           and too old for another trip it waits in the home room.
//   loot    the locked target (memory.vid, memory.vkind "pile" | "tomb"):
//           walk beside it and pickup (a pile) or withdraw (a tombstone)
//           one resource a tick, the largest boost compound first, then
//           energy (tombResource): a boosted invader's tombstone holds the
//           compounds it carried. Only energy and boost compounds are taken
//           (lootable), never thorium or raw minerals. The lock holds until
//           the id goes bad: the object is gone or has nothing lootable.
//           Only then is a new one picked: the largest (lootOf: a pile's
//           energy, a tombstone's lootable store) of the mission room's
//           energy piles and tombstones with loot. A bigger pile appearing
//           elsewhere does not change its mind. Since 15 Nov 2026 a locked
//           target no averse walk can end beside (a keeper's tombstone or
//           pile inside a live keeper's rings) gives way to the largest one
//           that can; with none it stays locked and the vulture waits out
//           of every ring (averseHold) until the hunter has killed the
//           keeper.
//   follow  nothing to loot: within kFollowRange of the mission's Skhunter,
//           else within kCenterRange of the mission room's centre
//           (intel.center, roomCenterPos). A hunter beside a live keeper
//           cannot be tailed that close: the vulture waits out of every
//           ring (averseHold) instead.
// After all of that, outside the home room, idleNom takes whatever energy
// lies within reach (after()).
//
// All of it runs from init() (decide(), through MyCreep.perTick) rather than
// start(), which only answers "wait": the vulture holds no task locks, and
// per-tick logic belongs in init() so a task added later cannot skip it
// (the @task migration, Oct 2026). Behaviour is unchanged by the move.
//
// While looting it walks with memory.rewalksk set (avoidKeepers(false)): the
// Rewalker plans the keeper room without its keeper layer, as the hunter
// does, so the walk to a pile beside a lair is the straight one. Going home
// or retiring the layer is back on (avoidKeepers(true)), so that walk goes
// around the lairs; each switch drops the cached path. The flee is its own
// search, on the same keeper layer setting. The live keepers' averse rings
// replace the remembered keeper tiles while looting; they do not add them
// back.

// Every armed hostile, Source Keepers included.
export const kSkvultureAverse: Readonly<AverseSpec> = Object.freeze({ keepers: true });
const kSkvultureWalk: Readonly<WalkOptions> = Object.freeze({ averse: kSkvultureAverse });
const kRetireTTL = 100;
// A target the walk found no way to is left out of picks this long.
const kSkipTicks = 20;
const kFollowRange = 2;
const kCenterRange = 3;
const kUnits = 17;

type VultureKind = "pile" | "tomb";

// Every boost compound: the resource keys of each body part's BOOSTS table.
const kBoosts = new Set<ResourceConstant>(
    _.flatten(Object.keys(BOOSTS).map(part => Object.keys((BOOSTS as Record<string, object>)[part]))) as ResourceConstant[]);

declare global {
    interface CreepMemory {
        // Skvulture: the locked loot target and what it is.
        vid?: Id<Resource> | Id<Tombstone>
        vkind?: VultureKind
    }
}

@register
export class Skvulture extends JobCreep {
    static readonly body: BodyPartConstant[] = combatCarrier(Infinity, kUnits);

    static readonly cost = _.sum(Skvulture.body, part => BODYPART_COST[part]);

    // The mission's home room when it names one, else the spawns nearest
    // the mission room; one idle with the whole cost in hand, else wait.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const home = this.mission.getRoomName("home");
        const pool = home
            ? spawns.filter(s => s.room.name === home)
            : closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const ready = pool.filter(s => !s.spawning && s.room.energyAvailable >= Skvulture.cost);
        if (!ready.length) return [null, []];
        return [_.sample(ready), Skvulture.body];
    }

    // Every walk averse to every armed hostile, keepers included; ignoreSK
    // still comes from memory.rewalksk (avoidKeepers).
    walkOptions(): WalkOptions | null {
        return kSkvultureWalk;
    }

    // Typed view of the prototype mixins this job leans on (idleNom).
    get cc(): CreepCarry {
        return this.c as CreepCarry;
    }

    // Away from home, grab energy within reach each tick (idleNom: an
    // adjacent pile, tombstone or ruin) whatever the main task did; at home
    // it is unloading, and would only pick up what it just put down.
    // The swamp hop first (MyCreep.idleSwampHop, any room); a tick that
    // drops the load to hop does not nom.
    after() {
        if (!this.c || this.idleSwampHop()) return;
        if (this.pos.roomName === this.homeName) return;
        this.cc.idleNom();
    }

    // The whole per-tick logic (decide), every tick, before any task would
    // resume. rewalksk is set per mode in decide() (avoidKeepers).
    init(): boolean {
        this.perTick(() => this.decide());
        return true;
    }

    // Nothing to decide here: init() did it.
    start(): Task2Ret {
        return "wait";
    }

    get full(): boolean {
        return this.c.store.getFreeCapacity() === 0;
    }

    get carrying(): number {
        return this.c.store.getUsedCapacity();
    }

    // Walk home with the Rewalker's keeper layer on (the path goes around
    // the lairs) and loot with it off (the piles lie beside them). A change
    // drops the cached path: a home walk planned without the layer led
    // skvulture3 straight past a keeper, whose range-4 flee then threw it
    // back every tick (Oct 2026).
    avoidKeepers(avoid: boolean) {
        const want = !avoid;
        if (!!this.memory.rewalksk === want) return;
        this.memory.rewalksk = want;
        delete this.memory._walk;
    }

    // One pass of the per-tick logic, in the order the header lists.
    decide(): Task2Ret {
        if (averseStep(this, kSkvultureAverse) === "flee") return "wait";

        const old = this.ticksToLive < kRetireTTL;
        if (this.unloadLatch(this.full || (old && this.carrying > 0))) {
            this.avoidKeepers(true);
            return this.goHome();
        }
        if (old) {
            this.avoidKeepers(true);
            return this.retire();
        }

        this.avoidKeepers(false);
        const target = this.target();
        if (target) return this.loot(target);
        return this.follow();
    }

    // Carry the load home; a home with nowhere to put it gets it dropped
    // at the controller.
    goHome(): Task2Ret {
        const homeName = this.homeName;
        const ret = this.unloadHome(homeName);
        if (ret !== null) return ret;
        const ctrl = Game.rooms[homeName]?.controller;
        if (ctrl) return this.dropAt(ctrl);
        this.log("nowhere to unload in", homeName);
        return "wait";
    }

    // Too old for another trip and empty: wait in the home room.
    retire(): Task2Ret {
        const homeName = this.homeName;
        if (this.pos.roomName !== homeName) return this.moveRoom(homeName);
        const center = roomCenterPos(homeName);
        if (!this.pos.inRangeTo(center, kCenterRange)) this.movePos(center, kCenterRange);
        return "wait";
    }

    // Can an averse walk end beside `o` now (not inside a live keeper's or
    // hostile's rings)?
    static viable(o: Resource | Tombstone): boolean {
        return averseViable(o.pos, 1, kSkvultureAverse);
    }

    // Target id -> the tick it may be picked again (loot). Heap only.
    private skip = new Map<string, number>();

    skipped(o: { id: string }): boolean {
        const until = this.skip.get(o.id);
        if (until === undefined) return false;
        if (until > Game.time) return true;
        this.skip.delete(o.id);
        return false;
    }

    // The locked target while its id is good and it is viable, else a fresh
    // pick among the viable ones (or null). A locked target that is good but
    // not viable stays locked when nothing else is viable: loot() then
    // waits out of the rings for it.
    target(): Resource | Tombstone | null {
        const mem = this.memory;
        let kept = mem.vid ? Game.getObjectById(mem.vid) : null;
        if (kept && !(Skvulture.lootOf(kept) > 0)) kept = null;
        if (kept && Skvulture.viable(kept)) return kept;
        const room = Game.rooms[this.mission.roomName];
        const piles = room ? room.find(FIND_DROPPED_RESOURCES, { filter: r => r.resourceType === RESOURCE_ENERGY && r.amount > 0 }) : [];
        const tombs = room ? room.find(FIND_TOMBSTONES, { filter: t => Skvulture.tombLoot(t).length > 0 }) : [];
        const all = ([...piles, ...tombs] as (Resource | Tombstone)[]).filter(o => !this.skipped(o) && Skvulture.viable(o));
        if (!all.length) {
            if (kept) return kept;
            delete mem.vid;
            delete mem.vkind;
            return null;
        }
        const pick = _.max(all, o => Skvulture.lootOf(o)) as Resource | Tombstone;
        mem.vid = pick.id;
        mem.vkind = pick instanceof Resource ? "pile" : "tomb";
        this.dlog("locked", mem.vkind, pick.id, "with", Skvulture.lootOf(pick), "at", pick.pos);
        return pick;
    }

    // What the vulture takes: energy and boost compounds (every resource in
    // the BOOSTS tables, the compounds a dead boosted invader carried). Not
    // thorium (a load of it ages the carrier, and Thormine ships it) nor raw
    // minerals.
    static lootable(res: ResourceConstant): boolean {
        return res === RESOURCE_ENERGY || kBoosts.has(res);
    }

    // What a target is worth: a pile only its energy, a tombstone every
    // lootable resource it holds.
    static lootOf(o: Resource | Tombstone): number {
        if (o instanceof Resource) return o.resourceType === RESOURCE_ENERGY ? o.amount : 0;
        return _.sum(Skvulture.tombLoot(o), r => o.store[r]);
    }

    // The lootable resources a tombstone holds.
    static tombLoot(t: Tombstone): ResourceConstant[] {
        return (Object.keys(t.store) as ResourceConstant[]).filter(r => t.store[r] > 0 && Skvulture.lootable(r));
    }

    // The resource to take from a tombstone this tick: the largest boost
    // stack first (worth more than energy), else energy; undefined for one
    // with nothing lootable.
    static tombResource(t: Tombstone): ResourceConstant | undefined {
        const held = Skvulture.tombLoot(t);
        const boosts = held.filter(r => r !== RESOURCE_ENERGY);
        if (boosts.length) return _.max(boosts, r => t.store[r]) as ResourceConstant;
        return _.first(held);
    }

    // Beside the target, take from it: pickup for a pile (no amount: it
    // takes what fits), withdraw one resource (tombResource) of what fits
    // for a tombstone; the lock holds, so the rest follows next tick.
    // A target inside the rings (not viable): wait out of them. One the
    // averse walk finds no way to (its only way in through a ring) loses
    // the lock and is left out of picks for kSkipTicks.
    loot(target: Resource | Tombstone): Task2Ret {
        if (!this.pos.isNearTo(target)) {
            if (!Skvulture.viable(target)) {
                averseHold(this, kSkvultureAverse);
                return "wait";
            }
            if (this.walkTo(target.pos, 1) === ERR_NO_PATH) {
                this.skip.set(target.id, Game.time + kSkipTicks);
                delete this.memory.vid;
                delete this.memory.vkind;
            }
            return "wait";
        }
        const c = this.c;
        let err: ScreepsReturnCode;
        if (this.memory.vkind === "pile") {
            err = c.pickup(target as Resource);
        } else {
            const tomb = target as Tombstone;
            const res = Skvulture.tombResource(tomb);
            if (!res) return "wait";
            const amount = Math.min(tomb.store[res], c.store.getFreeCapacity());
            err = c.withdraw(tomb, res, amount);
        }
        if (err !== OK) this.log(this.memory.vkind, "loot failed", err, target);
        return "wait";
    }

    // Nothing to loot: stay with the mission's hunter, else near the
    // mission room's centre. A hunter fighting a keeper stands inside its
    // rings: wait out of them.
    follow(): Task2Ret {
        const hunter = _.find(this.mission.roleCreeps("skhunter"), h => !!h.c);
        if (hunter) {
            if (this.pos.inRangeTo(hunter.pos, kFollowRange)) return "wait";
            if (!averseViable(hunter.pos, kFollowRange, kSkvultureAverse)) {
                averseHold(this, kSkvultureAverse);
                return "wait";
            }
            this.moveTarget(hunter, kFollowRange);
            return "wait";
        }
        const center = roomCenterPos(this.mission.roomName);
        if (!this.pos.inRangeTo(center, kCenterRange)) this.movePos(center, kCenterRange);
        return "wait";
    }
}
