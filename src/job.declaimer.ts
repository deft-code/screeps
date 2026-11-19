import { JobCreep } from "job.creep";
import { getMyCreep, register, Task2Ret } from "mycreep";
import { closeSpawns } from "spawnold";
import { towerAttackPower } from "lib";
import { defaultRewalker } from "Rewalker";
import { damageAt } from "baitquest";

// One MOVE and one CLAIM.
export const kPairCost = BODYPART_COST[MOVE] + BODYPART_COST[CLAIM];
// Pairs in the largest body.
export const kMaxPairs = Math.floor(MAX_CREEP_SIZE / 2);
// A declaimer with fewer ticks to live than this fires whatever it has.
const kLastTicks = 5;

// Ticks an attack with `claims` CLAIM parts takes off a controller's
// downgrade timer.
export function declaimPower(claims: number): number {
    return claims * CONTROLLER_CLAIM_DOWNGRADE;
}

// The tiles beside a controller a creep can stand on: not terrain wall and
// under no blocking structure (a rampart of another player's blocks too).
// Creeps are not looked at: this is the room there is, not what is free.
export function ctrlSpots(controller: StructureController): RoomPosition[] {
    const room = controller.room;
    const terrain = room.getTerrain();
    const spots: RoomPosition[] = [];
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const x = controller.pos.x + dx;
            const y = controller.pos.y + dy;
            if ((!dx && !dy) || x < 1 || y < 1 || x > 48 || y > 48) continue;
            if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
            const blocked = _.any(room.lookForAt(LOOK_STRUCTURES, x, y), s =>
                _.contains(OBSTACLE_OBJECT_TYPES, s.structureType) ||
                (s.structureType === STRUCTURE_RAMPART && !(s as StructureRampart).my && !(s as StructureRampart).isPublic));
            if (!blocked) spots.push(new RoomPosition(x, y, room.name));
        }
    }
    return spots;
}

// Our declaimers standing beside `controller`, whatever mission laid them.
export function declaimersNear(controller: StructureController): Declaimer[] {
    const out: Declaimer[] = [];
    for (const c of controller.pos.findInRange(FIND_MY_CREEPS, 1)) {
        if (c.spawning) continue;
        const t = getMyCreep(c.name);
        if (t instanceof Declaimer) out.push(t);
    }
    return out;
}

// The controller attacker of the Declaim mission ("Declaim <room> [home]",
// ms.declaim.ts), 18 Nov 2026. It replaces the 2017 flag-team role
// (role.declaimer.ts: one MOVE and every CLAIM the room afforded, attack on
// arrival, suicide on a controller of ours), which took what it learned
// with it: an attack takes 300 ticks off the downgrade timer per CLAIM part
// and then blocks every further attack (and the owner's upgrades) for 1000
// ticks, longer than a CLAIM creep's 600-tick life, so one creep has one
// shot and several must land theirs on the same tick to add up.
//
// Body: memory.size MOVE then as many CLAIM (the mission sizes it; MOVE in
// front so the CLAIM parts are the last to be shot off), from the mission's
// spawn room when it names one, else its home room, else the spawns nearest
// the target; a pool that cannot afford the size builds the most its
// largest room can.
//
// It walks to a tile beside the mission room's controller and waits there.
// It fires (attackController) when, with the controller not blocked or
// safe-moded and the creep beside it:
//   - its own CLAIM parts take the downgrade timer to zero, or
//   - those of all the declaimers beside the controller together do, or
//   - it has fewer than kLastTicks ticks to live, or
//   - the armed hostiles in reach (melee at 1, ranged at 3, active towers)
//     can deal more this tick than its MOVE parts have hits left, or
//   - it has no MOVE part left alive, or
//   - every spot beside the controller holds a declaimer (nobody else can
//     come).
// A declaimer that fires fires every other declaimer beside the controller
// in the same tick: fire() marks the creep's claim intent (Intents.claim)
// before it passes the order on and does nothing on a creep already marked,
// so the first one to decide sets off the whole squad once.
//
// Once it can never fire again (the block outlasts its life), or the
// controller has no owner or is ours, it suicides, which frees the spot for
// the next volley.
@register
export class Declaimer extends JobCreep {
    static body(size: number): BodyPartConstant[] {
        const n = Math.max(1, Math.min(kMaxPairs, Math.floor(size)));
        return [..._.times(n, () => MOVE as BodyPartConstant), ..._.times(n, () => CLAIM as BodyPartConstant)];
    }

    // The spawns a declaimer of `mission`'s is built at: its spawn room's,
    // else its home room's, else the nearest to the target.
    static pool(spawns: StructureSpawn[], pinned: StructureSpawn[] | null, home: string | null, target: string): StructureSpawn[] {
        if (pinned) return pinned;
        if (home) return spawns.filter(s => s.room.name === home);
        return closeSpawns(spawns, target) as StructureSpawn[];
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const size = this.memory.size || 1;
        const mission = this.mission;
        const pool = Declaimer.pool(spawns, this.spawnRoomSpawns(spawns), mission.getRoomName("home"), mission.roomName);
        const able = pool.filter(s => s.room.energyCapacityAvailable >= size * kPairCost);
        if (able.length) return [_.find(able, s => !s.spawning) || able[0], Declaimer.body(size)];
        const best = _.max(pool, s => s.room.energyCapacityAvailable);
        if (!(best instanceof StructureSpawn)) return [null, []];
        const fit = Math.floor(best.room.energyCapacityAvailable / kPairCost);
        if (fit < 1) return [null, []];
        return [best, Declaimer.body(fit)];
    }

    get roomName(): string {
        return this.mission.roomName;
    }

    // Ticks our live CLAIM parts take off a downgrade timer.
    get power(): number {
        return declaimPower(this.c.getActiveBodyparts(CLAIM));
    }

    // Hits left in the MOVE parts, the ones in front of the CLAIM parts.
    get moveHits(): number {
        return _.sum(this.c.body, p => p.type === MOVE ? p.hits : 0);
    }

    // What the armed hostiles in reach can deal us this tick: melee beside
    // us, ranged within 3, and every active tower with a shot in it.
    threat(): number {
        const c = this.c;
        const rewalker = defaultRewalker();
        let dmg = 0;
        for (const h of c.room.find(FIND_HOSTILE_CREEPS)) {
            if (rewalker.isAllied(h)) continue;
            dmg += damageAt(h, c.pos);
        }
        for (const s of c.room.find(FIND_HOSTILE_STRUCTURES)) {
            if (s.structureType !== STRUCTURE_TOWER) continue;
            const tower = s as StructureTower;
            if (tower.store.energy < TOWER_ENERGY_COST || rewalker.isAllied(tower) || !tower.isActive()) continue;
            dmg += Math.max(0, towerAttackPower(tower, c));
        }
        return dmg;
    }

    // Why this creep, beside `controller`, fires now; null to hold.
    fireReason(controller: StructureController): string | null {
        if (controller.upgradeBlocked || controller.safeMode) return null;
        const own = this.power;
        if (!own) return null;
        const need = controller.ticksToDowngrade;
        if (own >= need) return `one-shot alone ${own}/${need}`;
        const squad = declaimersNear(controller);
        const total = _.sum(squad, d => d.power);
        if (total >= need) return `one-shot with ${squad.length} declaimers ${total}/${need}`;
        const ttl = this.c.ticksToLive || 0;
        if (ttl < kLastTicks) return `${ttl} ticks to live`;
        const moveHits = this.moveHits;
        if (moveHits <= 0) return "no MOVE part left";
        const threat = this.threat();
        if (threat > moveHits) return `hostiles deal ${threat}, MOVE parts hold ${moveHits}`;
        const spots = ctrlSpots(controller);
        if (_.all(spots, p => _.any(squad, d => d.pos.isEqualTo(p)))) return `all ${spots.length} spots hold declaimers`;
        return null;
    }

    // Attack `controller` and have every other declaimer beside it do the
    // same this tick. A creep whose claim intent is set has been through
    // here already (it is set whether or not the attack was taken), which
    // is what ends the chain.
    fire(controller: StructureController, why: string) {
        const intents = this.intents;
        if (!intents.canClaim()) return;
        intents.setClaim(controller);
        const power = this.power;
        const err = this.c.attackController(controller);
        this.log("fired at", controller.pos.roomName, "controller:", why, "power", power, "of", controller.ticksToDowngrade, "err", err);
        for (const other of declaimersNear(controller)) {
            if (other !== this) other.fire(controller, `${this.name} fired (${why})`);
        }
    }

    start(): Task2Ret {
        const c = this.c;
        const roomName = this.roomName;
        const room = Game.rooms[roomName];
        const controller = room?.controller;
        if (c.pos.roomName !== roomName || !controller) {
            if (c.pos.roomName === roomName) {
                this.log("no controller in", roomName);
                return "wait";
            }
            return this.moveRoom(roomName);
        }
        // Nothing to declaim, or nothing this creep can do about it before
        // it dies: the spot is worth more than the creep.
        const ttl = c.ticksToLive || 0;
        if (controller.my || !controller.owner || (controller.upgradeBlocked || 0) > ttl) {
            this.log("done in", roomName, controller.owner ? `blocked ${controller.upgradeBlocked} > ttl ${ttl}` : "no owner");
            this.suicide();
            return "wait";
        }
        if (c.pos.isNearTo(controller)) {
            const why = this.fireReason(controller);
            if (why) this.fire(controller, why);
            return "wait";
        }
        // Every spot taken: hold here rather than have the walk shove a
        // waiting declaimer off its tile.
        const free = _.any(ctrlSpots(controller), p => !p.lookFor(LOOK_CREEPS).length);
        if (!free) return "wait";
        return this.moveTarget(controller, 1);
    }
}
