import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { fighterWalk } from "mybasecreep";
import { CreepRepair } from "creep.repair";
import { closeSpawns } from "spawnold";
import { roomCenterPos } from "intel";
import { EnemyCreep } from "creep.enemy";

// The cheapest answer to an unarmed enemy loitering in a mission's room
// (a scout, a hauler, a lone healer): one RANGED_ATTACK and one MOVE, 200
// energy. Farm, Remote, Hub and Thorhub lay one per lifetime (paceNJobs(Micro, 1)) once
// enemy creeps have been in the room for 50 ticks (memory.tenemies) with no
// armed hostile among them (suppress.ts suppressMicro).
//
// It only ever targets enemies without RANGED_ATTACK (never Source Keepers):
// those cannot shoot back at range. From anything that can it runs. A melee
// target is shot from range 3 and kited; anything else is chased to range 1
// so a fleeing target stays in reach, and mass attacked from there (the same
// damage on it, more on its neighbours).

// Distance kept from ranged enemies and from a melee target.
const kFleeRange = 5;
const kKiteRange = 3;
// Ticks a target out of sight is still waited for where it was last seen.
const kRemember = 100;

@register
export class Micro extends JobRole {
    // A fighter's walk: chase mode (mybasecreep.ts fighterWalk).
    walkOptions() {
        return fighterWalk;
    }

    // As Mini: ahead of the civilian eggs, behind srcers.
    priority = 7;

    static readonly body: BodyPartConstant[] = [RANGED_ATTACK, MOVE];

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const pool = closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Micro.body];
    }

    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    // Enemy creeps in the current room, Source Keepers excluded.
    get enemies(): Creep[] {
        return (this.cc.room.enemies || []).filter(e => !e.keeper);
    }

    // The latest target and where it was last seen (heap only: a global
    // reset forgets it, which costs nothing but a walk to the centre).
    lastTarget: EnemyCreep | null = null;

    start(): Task2Ret {
        const c = this.cc;
        const enemies = this.enemies;
        const ranged = enemies.filter(e => e.getActiveBodyparts(RANGED_ATTACK) > 0);
        const target = this.pos.findClosestByRange(enemies.filter(e => !e.getActiveBodyparts(RANGED_ATTACK)));
        if (target) {
            this.shoot(target);
            if (this.lastTarget?.id !== target.id) this.lastTarget = new EnemyCreep(target);
            else this.lastTarget.pos;
        }

        if (ranged.length && c.idleFlee(ranged, kFleeRange)) return "wait";
        if (!target) {
            if (ranged.length) return "wait";
            if (this.pos.roomName !== this.mission.roomName) return this.moveRoom(this.mission.roomName);
            return this.lurk() || this.hold();
        }
        if (target.melee) {
            if (c.idleFlee([target], kKiteRange)) return "wait";
            if (!this.pos.inRangeTo(target, kKiteRange)) this.moveTarget(target, kKiteRange);
            return "wait";
        }
        if (!this.pos.isNearTo(target)) this.moveTarget(target, 1);
        return "wait";
    }

    shoot(target: Creep) {
        const c = this.cc;
        if (!c.intents.canRange() || !this.pos.inRangeTo(target, 3)) return;
        // Beside the target a mass attack deals it the same 10 and hits
        // every other enemy within 3 as well (as Guard).
        const mass = this.pos.isNearTo(target);
        const err = mass ? c.rangedMassAttack() : c.rangedAttack(target);
        if (err === OK) c.intents.setRange(mass ? "mass attack" : target);
        else this.log(mass ? "rangedMassAttack failed" : "rangedAttack failed", err, target);
    }

    // A target that slipped out of sight lately: wait beside the tile it was
    // last seen on in this room instead of drifting back to the centre. A
    // scout bouncing on an exit is visible only every other tick, and until
    // Oct 2026 the micro stepped toward it and back to the centre in turn
    // (micro10, W27S5) and never closed. Range 1 of an exit tile is the
    // tile beside it: the scout's next bounce lands within shooting range.
    // Given up kRemember ticks after the last sighting, or when the target
    // was last seen in another room (lastSeen stays the recorded tile).
    lurk(): Task2Ret {
        const t = this.lastTarget;
        if (!t) return false;
        if (Game.time - t.seenAt > kRemember) {
            this.lastTarget = null;
            return false;
        }
        const last = t.lastSeen;
        if (last.roomName !== this.pos.roomName) return false;
        if (!this.pos.inRangeTo(last, 1)) this.movePos(last, 1);
        return "wait";
    }

    hold(): Task2Ret {
        const center = roomCenterPos(this.pos.roomName);
        if (!this.pos.inRangeTo(center, 3)) this.movePos(center, 3);
        return "wait";
    }
}
