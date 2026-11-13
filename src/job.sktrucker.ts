import { JobCreep } from "job.creep";
import { CreepCarry } from "creep.carry";
import { register, Task2Ret } from "mycreep";
import { closeSpawns } from "spawnold";
import { combatCarrier } from "spawn";
import { roomCenterPos } from "intel";
import { dodgeKeepers, fleeKeepers } from "job.skharvester";
import type { SkFarm } from "ms.skfarm";

// The SK farm's hauler (ms.skfarm.ts): carries the energy the Skharvesters
// drop-mine into their containers home. Body: spawn.ts's combat carrier of
// kUnits pairs (25 CARRY, 25 MOVE, 2500 energy, 1250 carry; CARRY in front
// so a hit keeper or invader leaves it faster, not slower; [CARRY, MOVE] x 25
// until 7 Nov 2026), spawned in the mission's home room (else the spawns
// nearest the mission room), only with the whole cost in hand. SkFarm paces
// as many as there are containers holding at least 500 energy.
//
// Each tick, in order:
//   flee    the keeper rules shared with Skharvester (fleeKeepers): a keeper
//           within 5, or a lair within 5 about to spawn one, is fled to 6;
//           at 6 it holds still.
//   retreat an armed enemy other than a keeper in the mission room (seen;
//           threatened, as the Prospector): with anything aboard it carries
//           that home (the unload latch), empty it waits in the home room.
//           The retreat comes before the keeper rules and replaces them:
//           the walk out has the Rewalker's keeper layer on
//           (memory.rewalksk off, avoidKeepers) and only a keeper within
//           its reach is stepped away from (dodgeKeepers). fleeKeepers'
//           hold at 6 from a keeper would keep it standing there under
//           fire. Until 12 Nov 2026 it went on fetching: two Invader
//           rangers in W4N4 killed one trucker beside its container and
//           had another, loaded, held 6 from a keeper and 3 from them.
//   home    full, or under kRetireTTL ticks to live with a load: carry it
//           home (JobCreep.unloadHome; dropped at the controller when home
//           has no store), latched by memory.unload until empty. Empty and
//           too old for another trip it waits in the home room.
//   fetch   walk beside the farm container with the most energy and
//           withdraw what fits. None with energy: wait within kCenterRange
//           of the room centre.
// After all of that, outside the home room, idleNom takes whatever energy
// lies within reach (after()). It walks with memory.rewalksk set, but for
// the retreat.
//
// Looter (job.looter.ts) reuses it for the Loot mission's stronghold
// containers through the overridable pieces: containers, loadOf, fetch,
// flee, retire and retireTTL.

const kRetireTTL = 50;
const kCenterRange = 3;
const kUnits = 25;

@register
export class Sktrucker extends JobCreep {
    static readonly body: BodyPartConstant[] = combatCarrier(Infinity, kUnits);

    static readonly cost = _.sum(Sktrucker.body, part => BODYPART_COST[part]);

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const home = this.mission.getRoomName("home");
        const pool = home
            ? spawns.filter(s => s.room.name === home)
            : closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const ready = pool.filter(s => !s.spawning && s.room.energyAvailable >= Sktrucker.cost);
        if (!ready.length) return [null, []];
        return [_.sample(ready), Sktrucker.body];
    }

    get cc(): CreepCarry {
        return this.c as CreepCarry;
    }

    get farm(): SkFarm {
        return this.mission as SkFarm;
    }

    // Every tick, before any task would resume: the whole per-tick logic
    // (decide, through MyCreep.perTick); start() only answers "wait". No
    // task locks here, and per-tick logic belongs in init() so a task added
    // later cannot skip it (the @task migration, Oct 2026). Behaviour is
    // unchanged by the move. Looter inherits it.
    init(): boolean {
        this.perTick(() => this.decide());
        return true;
    }

    // The Rewalker's keeper layer: off for the farm's work (memory.rewalksk
    // set: the containers stand beside the lairs, and fleeKeepers keeps the
    // distance), on for a retreat (the walk goes round the keepers by
    // itself). A change drops the stored walk, planned the other way.
    avoidKeepers(avoid: boolean) {
        const want = !avoid;
        if (!!this.memory.rewalksk === want) return;
        this.memory.rewalksk = want;
        delete this.memory._walk;
    }

    start(): Task2Ret {
        return "wait";
    }

    get full(): boolean {
        return this.c.store.getFreeCapacity() === 0;
    }

    get carrying(): number {
        return this.c.store.getUsedCapacity();
    }

    // The containers to empty: the farm's source containers.
    get containers(): StructureContainer[] {
        return this.farm.containers();
    }

    // What a container holds that this hauler is after: its energy.
    loadOf(cont: StructureContainer): number {
        return cont.store.energy;
    }

    // Under this many ticks to live it carries what it has home and retires.
    get retireTTL(): number {
        return kRetireTTL;
    }

    // Keepers and lairs about to spawn one (fleeKeepers); true when fleeing
    // or holding at the safe range.
    flee(): boolean {
        return fleeKeepers(this.cc);
    }

    // An armed enemy other than a Source Keeper in the mission room, while
    // the room is in sight. The Looter is not: the defenders of a beaten
    // stronghold keep their tiles for good.
    get threatened(): boolean {
        const room = this.mission.room;
        return !!room && _.any(room.hostiles || [], h => !h.keeper);
    }

    // One pass of the per-tick logic, in the order the header lists.
    decide(): Task2Ret {
        if (this.threatened) {
            this.avoidKeepers(true);
            if (dodgeKeepers(this.cc)) return "wait";
            if (this.unloadLatch(this.carrying > 0)) return this.goHome();
            return this.waitHome();
        }
        this.avoidKeepers(false);
        if (this.flee()) return "wait";

        const old = this.ticksToLive < this.retireTTL;
        if (this.unloadLatch(this.full || (old && this.carrying > 0))) return this.goHome();
        if (old) return this.retire();

        const cont = _.max(this.containers, k => this.loadOf(k)) as StructureContainer | number;
        if (!(cont instanceof StructureContainer) || !this.loadOf(cont)) return this.park();
        return this.fetch(cont);
    }

    // Nothing to fetch: wait within kCenterRange of the mission room's centre.
    park(): Task2Ret {
        if (this.pos.roomName !== this.mission.roomName) return this.moveRoom(this.mission.roomName);
        const center = roomCenterPos(this.mission.roomName);
        if (!this.pos.inRangeTo(center, kCenterRange)) this.movePos(center, kCenterRange);
        return "wait";
    }

    // Beside the container, withdraw what energy fits.
    fetch(cont: StructureContainer): Task2Ret {
        if (!this.pos.isNearTo(cont)) {
            this.moveTarget(cont, 1);
            return "wait";
        }
        const amount = Math.min(cont.store.energy, this.c.store.getFreeCapacity());
        const err = this.c.withdraw(cont, RESOURCE_ENERGY, amount);
        if (err !== OK) this.log("withdraw from", cont, "failed", err);
        return "wait";
    }

    goHome(): Task2Ret {
        const homeName = this.homeName;
        const ret = this.unloadHome(homeName);
        if (ret !== null) return ret;
        const ctrl = Game.rooms[homeName]?.controller;
        if (ctrl) return this.dropAt(ctrl);
        this.log("nowhere to unload in", homeName);
        return "wait";
    }

    retire(): Task2Ret {
        return this.waitHome();
    }

    // Empty and not wanted in the farm: wait by the home room's centre.
    waitHome(): Task2Ret {
        const homeName = this.homeName;
        if (this.pos.roomName !== homeName) return this.moveRoom(homeName);
        const center = roomCenterPos(homeName);
        if (!this.pos.inRangeTo(center, kCenterRange)) this.movePos(center, kCenterRange);
        return "wait";
    }

    // The swamp hop first (MyCreep.idleSwampHop, any room); a tick that
    // drops the load to hop does not nom.
    after() {
        if (!this.c || this.idleSwampHop()) return;
        if (this.pos.roomName === this.homeName) return;
        this.cc.idleNom();
    }
}
