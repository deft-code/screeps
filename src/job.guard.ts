import { JobRole } from "job.role";
import { register, taskbroken, Task2Ret } from "mycreep";
import { fighterWalk } from "mybasecreep";
import { CreepMove } from "creep.move";
import { roomCenterPos } from "intel";
import { healIdle } from "heal";
import { kGuardDef } from "spawnold";

// Port of role.guard.js (2017 flag-team era) to the 2022 mission/job system.
// A ranged skirmisher with a heal part, spawned in the mission's "home" room.
// It picks a fight by the number of melee enemies in the mission room
// (arena): none, hunt anything with ranged fire; one, duel it by kiting;
// more, kite the closest one. While the mission room is visible that choice
// is made from wherever the guard stands, so it walks straight at its target
// instead of to the room centre first; without vision it walks to the room.
// With no enemies it heals hurt friendlies and holds near the room centre.
// The Farm family (Farm, GrowFarm, Remote, ClaimedRemote) lays guards sized
// to the threat through defense.ts (Dec 2026; before, one per max(1500 -
// thostiles, 350) ticks at whatever size the pool afforded), and may take
// over another mission's idle guard (recruit). RaidPolice (Dec 2026) lays
// sized guards for all the remotes of a home and moves them by changing its
// roomName (the target), which the arena follows; while it runs the Farm
// family of that home lays none. SkFarm, Startup and PaveAll still lay
// theirs at the pool's size.

// role.guard.js idleRetreat(TOUGH, RANGED_ATTACK): go home once this many
// hits are lost, unless more than half alive with one of those parts active.
export const kRetreatHurts = 100;
// idleFlee range when kiting a melee enemy.
const kKiteRange = 5;
// hold(): ticks with nothing to do before drifting to the room centre. A
// friendly flickering across an exit (in view one tick, gone the next) keeps
// resetting the count, so the guard stays put and nudges toward it instead of
// pacing back to the middle every other tick.
const kHoldIdle = 3;
const kHoldRange = 3;
// engage(): close to this range on a target. Melee targets are kept at 3
// because kite() backs off at 2, and closing to 2 would fight it; but a
// melee that is fatigued cannot step this tick, so it is closed to 2, where
// rangedAttack does 10 instead of the 4 it does at 3 (Sept 2026).
const kEngageRange = 2;
const kEngageMeleeRange = 3;
const kEngageFatiguedRange = 2;
// A body with any of these was built to fight (Guard.isDisarmed).
const kCombatParts: BodyPartConstant[] = [ATTACK, RANGED_ATTACK, HEAL];

declare global {
    interface CreepMemory {
        // Guard.hold(): consecutive ticks spent holding.
        gidle?: number
    }
}

@register
export class Guard extends JobRole {
    // As Mini and Micro: ahead of the civilian eggs, behind srcers. At 0 a
    // guard laid at 30 hostile ticks was still an egg at 103 behind a
    // trucker and a hub on a one-spawn room (E5N7's Invader, 2 Dec 2026).
    priority = 7;

    // A fighter's walk: chase mode (mybasecreep.ts fighterWalk).
    walkOptions() {
        return fighterWalk;
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        // body key "guard" in spawnold.buildBody. energySpawn picks the first
        // close spawn whose room *capacity* is >= 550; energyDef then scales the
        // body to that room's energy *available* right now (docs/spawning.md):
        //   base [MOVE, HEAL] (300) + per level [TOUGH, RANGED_ATTACK] + 2 MOVE (260)
        //   level 1:  T 3M RA H             6 parts,  560 energy (the floor)
        //   level 2:  2T 5M 2RA H          10 parts,  820
        //   level n:  nT (2n+1)M nRA H      300 + 260n, up to
        //   level 12: 12T 25M 12RA H       50 parts, 3420 (the part cap)
        // Sorted TOUGH first, then every MOVE (movesFirst), RANGED_ATTACK, HEAL
        // last: damage costs speed only once the weapons are already gone.
        // An egg defense.ts sized (memory.size = level) gets that level and
        // waits for a pool that holds it (JobRole.sizedSpawn).
        const size = this.memory.size;
        if (size) return this.sizedSpawn(spawns, "remote", kGuardDef, size);
        return this.remoteSpawn(spawns, { body: "guard" });
    }

    // The room whose enemies the guard fights: the mission room while it is
    // visible (from anywhere), else the room the guard is in.
    get arena(): Room {
        return Game.rooms[this.mission.roomName] || this.c.room;
    }

    // A target still in play: in the arena or in the guard's own room.
    inArena(target: Creep): boolean {
        const name = target.pos.roomName;
        return name === this.arena.name || name === this.pos.roomName;
    }

    // The arena's enemies and melees with Source Keepers left out: a guard
    // is sent against players and invaders, and a keeper stays by its lair
    // (SkFarm guards work in a keeper room, Oct 2026).
    get arenaEnemies(): Creep[] {
        return (this.arena.enemies || []).filter(e => !e.keeper);
    }

    get arenaMelees(): Creep[] {
        return (this.arena.melees || []).filter(e => !e.keeper);
    }

    // Typed view of the prototype mixins this job leans on (intents, hurts,
    // activeByType, partsByType, idleFlee).
    get cc(): CreepMove {
        return this.c as CreepMove;
    }

    // Whether decide() ended in hold() this tick; anything else resets gidle.
    holding = false;

    start(): Task2Ret {
        this.holding = false;
        const ret = this.decide();
        if (!this.holding) delete this.memory.gidle;
        return ret;
    }

    decide(): Task2Ret {
        const c = this.cc;
        if (this.shouldRetreat()) return this.retreat();

        const away = c.room.name !== this.mission.roomName;
        // In the room with the batch still gathering: out again.
        if (!away && this.gatherHold()) return "wait";
        if (away) {
            // Fight whatever is in the way rather than walking through it,
            // except Source Keepers: they stay by their lair, and engaging one
            // from range 3 parks the guard there for good.
            const enemy = this.pickEnemy((c.room.enemies || []).filter(e => !e.keeper));
            if (enemy && this.pos.inRangeTo(enemy, 3) && !this.healFirst(enemy)) return this.engage(enemy);
            // The batch is not all here yet: wait at the border.
            if (this.gatherHold()) return "wait";
            // Blind: walk to the room. With vision the fight is picked from
            // here (arena) and the Rewalker carries the guard to it.
            if (!Game.rooms[this.mission.roomName]) return this.moveRoom(this.mission.roomName);
        }

        // role.guard.js taskGuard: pick the fight by melee count.
        const melees = this.arenaMelees;
        if (melees.length > 1) {
            const melee = this.pos.findClosestByRange(melees) || melees[0];
            return this.kite(melee);
        }
        if (melees.length === 1) return this.duel(melees[0]);
        // Armed enemies and disarmed fighters, then a hurt friendly
        // (role.guard.js taskGuardHealRoom, JobCreep.pickHurt), then civilians.
        const enemy = this.pickEnemy(this.arenaEnemies);
        if (enemy && !this.isCivilian(enemy)) return this.hunt(enemy);
        const hurt = this.pickHurt();
        if (hurt) return this.healCreep(hurt);
        if (enemy) return this.hunt(enemy);

        // Nothing to fight or heal seen from outside: go and stand watch.
        if (away) return this.moveRoom(this.mission.roomName);

        // role.guard.js movePeace(team): hold near the room centre.
        return this.hold();
    }

    // A fighter that cannot fight right now: no active ATTACK or
    // RANGED_ATTACK (not Creep.hostile) but a body built with ATTACK,
    // RANGED_ATTACK or HEAL parts. Its weapons are broken, or it is a
    // healer; either way it is worth more dead than a hauler or a scout,
    // and a broken one is armed again as soon as it is healed.
    isDisarmed(enemy: Creep): boolean {
        if (enemy.hostile) return false;
        return _.any(kCombatParts, part => (enemy as CreepMove).partsByType.get(part));
    }

    // Unarmed and not a disarmed fighter: haulers, harvesters, scouts.
    isCivilian(enemy: Creep): boolean {
        return !enemy.hostile && !this.isDisarmed(enemy);
    }

    // Healing one of ours outranks a civilian target: true when `enemy` is a
    // civilian and a friendly in the guard's room is hurt.
    healFirst(enemy: Creep): boolean {
        return this.isCivilian(enemy) && !!this.pickHurt();
    }

    // Anything that outranks healing: an armed enemy or a disarmed fighter.
    fighters(): Creep[] {
        return this.arenaEnemies.filter(e => !this.isCivilian(e));
    }

    // The enemy to fight: the closest one, civilians left out while a
    // disarmed fighter is among them. Armed enemies are ranked by range
    // against the disarmed ones as before.
    pickEnemy(enemies: Creep[]): Creep | null {
        if (!enemies.length) return null;
        let pool = enemies;
        if (_.any(enemies, e => this.isDisarmed(e))) {
            pool = enemies.filter(e => !this.isCivilian(e));
        }
        return this.pos.findClosestByRange(pool) || pool[0];
    }

    shouldRetreat(): boolean {
        const c = this.cc;
        if (c.hurts < kRetreatHurts) return false;
        if (c.hits > c.hurts) {
            for (const part of [TOUGH, RANGED_ATTACK] as BodyPartConstant[]) {
                if (!c.partsByType.get(part)) continue;
                if (c.activeByType.get(part)) return false;
            }
        }
        return true;
    }

    @taskbroken
    retreat(): Task2Ret {
        // Back to work once healed below the threshold (it self-heals on the way).
        if (this.cc.hurts < kRetreatHurts) return "start";
        const homeName = this.homeName;
        const ctrl = Game.rooms[homeName]?.controller;
        if (ctrl) {
            this.moveTarget(ctrl, 3);
        } else {
            this.moveRoom(homeName);
        }
        return "wait";
    }

    // role.guard.js taskHunt: chase an enemy while no melee is in the arena.
    @taskbroken
    hunt(target: Creep): Task2Ret {
        if (!this.inArena(target)) return "start";
        if (this.arenaMelees.length) return "start";
        // A civilian is dropped for a disarmed fighter that shows up (or
        // an enemy whose weapons break) while it is being chased.
        if (this.isCivilian(target) && _.any(this.arenaEnemies, e => this.isDisarmed(e))) return "start";
        // ...and for a hurt friendly.
        if (this.healFirst(target)) return "start";
        this.engage(target);
        return "wait";
    }

    // role.guard.js taskDuel: kite a lone melee; drop it once a second melee
    // shows up, or if the target lost its ATTACK parts while others remain.
    @taskbroken
    duel(target: Creep): Task2Ret {
        if (!this.inArena(target)) return "start";
        const nmelees = this.arenaMelees.length;
        if (nmelees > 1) return "start";
        if (!target.melee && nmelees) return "start";
        return this.kite(target);
    }

    // The range to keep from a melee target: 3, or 2 while it is fatigued
    // and cannot close the gap this tick.
    meleeHold(target: Creep): number {
        return target.fatigue > 0 ? kEngageFatiguedRange : kEngageMeleeRange;
    }

    // role.guard.js goKite: shoot, and back off from every melee when one is
    // nearer than the hold range (meleeHold); otherwise close to it.
    kite(target: Creep): Task2Ret {
        const c = this.cc;
        const range = this.pos.getRangeTo(target);
        if (range < this.meleeHold(target)) {
            this.shoot(target, range);
            c.idleFlee(c.room.melees || [], kKiteRange);
            return "wait";
        }
        return this.engage(target);
    }

    // Shoot the target and close to kEngageRange (a melee target: meleeHold,
    // see kite); every tick both, so it keeps closing while it fires. A
    // target that cannot hurt us (no active ATTACK or RANGED_ATTACK:
    // Creep.hostile) is chased instead (moveChase): up to it and then a
    // step at it every tick, so it is followed the tick it moves and never
    // slips out of range.
    engage(target: Creep): Task2Ret {
        const range = this.pos.getRangeTo(target);
        if (range <= 3) this.shoot(target, range);
        if (!target.hostile) {
            this.moveChase(target);
            return "wait";
        }
        const hold = target.melee ? this.meleeHold(target) : kEngageRange;
        if (range > hold) this.moveTarget(target, hold);
        return "wait";
    }

    // Mass attack when adjacent, ranged attack otherwise; one ranged intent per tick.
    shoot(target: Creep, range: number): boolean {
        const c = this.cc;
        if (!c.intents.canRange()) return false;
        const err = range <= 1 ? c.rangedMassAttack() : c.rangedAttack(target);
        if (err !== OK) return false;
        c.intents.setRange(range <= 1 ? "mass attack" : target);
        return true;
    }

    // role.guard.js taskGuardHeal: only while no melee is in the room and
    // no armed enemy or disarmed fighter is in the arena (they outrank it).
    @taskbroken
    healCreep(target: Creep): Task2Ret {
        const c = this.cc;
        if (target.pos.roomName !== this.pos.roomName) return "start";
        if (_.any(c.room.melees || [], m => !m.keeper)) return "start";
        if (this.fighters().length) return "start";
        if (target.hits >= target.hitsMax) return "start";
        const near = this.pos.isNearTo(target);
        if (near && c.heal(target) === OK) c.intents.setAttack(target);
        // moveChase: a Rewalker walk to range 1, then a plain step toward the
        // target, so it can keep moving without losing the heal and is never
        // bumped. Beside it the move intent is left unset for an idle to use,
        // and an earlier move this tick is not overridden.
        if (!near || c.intents.canMove()) this.moveChase(target);
        return "wait";
    }

    // Nothing to do: after kHoldIdle idle ticks, drift to within range of the
    // room centre (intel.roomCenterPos). An exit tile is left at once:
    // standing on it carries the guard back out, so gidle would never get
    // past 1.
    hold(range = kHoldRange): Task2Ret {
        this.holding = true;
        const { x, y } = this.pos;
        const onExit = x === 0 || y === 0 || x === 49 || y === 49;
        const idle = (this.memory.gidle || 0) + 1;
        this.memory.gidle = idle;
        if (idle < kHoldIdle && !onExit) return "wait";
        const center = roomCenterPos(this.pos.roomName);
        if (this.pos.inRangeTo(center, range)) return "wait";
        this.movePos(center, range);
        return "wait";
    }

    // role.guard.js afterGuard: opportunistic ranged fire, then idleHeal
    // (self, then an adjacent friendly, then a ranged heal within 3, then
    // overheal under fire).
    // What after() takes a shot at when nothing else used the ranged
    // intent: every enemy in the room but the Source Keepers.
    potshots(): Creep[] {
        return (this.c.room.enemies || []).filter(e => !e.keeper);
    }

    after() {
        if (!this.c) return;
        const c = this.cc;
        if (c.intents.canRange()) {
            const enemy = this.pos.findClosestByRange(this.potshots());
            if (enemy) this.shoot(enemy, this.pos.getRangeTo(enemy));
        }
        // Self while hurt, then the hurt friendlies within reach, then
        // overheal under fire (heal.ts healIdle).
        healIdle(c, (c.room.hostiles || []).length > 0);
    }
}
