import { Mission, MissionMemory } from "mission";
import { register, Priority } from "process";
import * as debug from "debug";
import { theRadar } from "radar";
import { dist } from "routes";
import { Scout } from "job.scout";
import { ctrlSpots, Declaimer, declaimPower, kMaxPairs, kPairCost } from "job.declaimer";

// Ticks of walk allowed per room of route distance (ClaimedRemote's rule).
const kWalkPerRoom = 50;
// Ticks the declaimers are sent ahead of the tick they can first fire.
const kLeadSlack = 50;
// Blind for this long with nothing of ours on the way: send a scout.
const kBlindTicks = 50;

interface DeclaimMemory extends MissionMemory {
    // Last tick the room was in sight.
    seen?: number
    // Volleys sent (eggs laid in a batch count once per first egg).
    volleys?: number
}

// What the mission sees and wants this tick.
export interface DeclaimPlan {
    owner: string
    level: number
    // ticksToDowngrade, upgradeBlocked and safeMode of the controller.
    down: number
    blocked: number
    safe: number
    // Tiles beside the controller a creep can stand on.
    spots: number
    // The largest MOVE + CLAIM pair count the spawn pool builds.
    maxPairs: number
    // CLAIM parts that take the timer to zero in one tick.
    need: number
    // CLAIM parts on the way or there (eggs, hatches, creeps that can
    // still fire), and how many creeps carry them.
    have: number
    heads: number
    // Ticks from laying an egg to the creep standing at the controller.
    lead: number
    // The next egg: pairs, and how many eggs of that size are wanted now
    // (0: nothing to lay).
    size: number
    count: number
    // Why nothing is laid, when nothing is.
    hold: string
}

// Take a room off its owner: "Declaim <room> [home]" (18 Nov 2026).
// Declaimers (job.declaimer.ts: MOVE x n, CLAIM x n) walk to the room's
// controller and attack it together, 300 ticks off the downgrade timer per
// CLAIM part; a timer at zero drops the controller a level, and an RCL1
// controller to nobody's. One attack blocks the next for 1000 ticks, so a
// volley is everything landing on one tick; the mission sends one volley
// per block until the controller has no owner, then winds down.
//
// Sizing, each tick with the room in sight (plan()):
//   need   = ceil(ticksToDowngrade / 300) CLAIM parts
//   pairs  = the largest MOVE + CLAIM count the spawn pool affords (25 at
//            most; the pool is the home room's spawns when the mission
//            names one, else the spawns nearest the room), MOVE and CLAIM
//            always equal
//   count  = ceil(need / pairs), capped by the standable tiles beside the
//            controller (ctrlSpots); size = ceil(need / count)
// What is already laid or alive counts against the need (a creep the block
// outlasts does not), so a timer the owner has topped up gets one more
// declaimer while a spot is free, and the eggs of a volley are laid on
// successive ticks to hatch side by side. Nothing is laid while the
// controller's block or safe mode outlasts the lead (spawn time + 50 ticks
// a room + kLeadSlack), with no spot to stand on, or with no spawn.
// A volley that cannot take the timer to zero (not enough spots) still
// goes: the declaimers fire when the spots are full, and the block they set
// keeps the owner from upgrading until the next volley.
//
// Vision: the radar while the room is out of sight, a scout after
// kBlindTicks without it and nothing of ours on the way.
//
//   scheduleService('Declaim W4N3 W3N4')
//   getService('Declaim W4N3 W3N4').status()
@register
export class Declaim extends Mission {
    get roomName() {
        return this.args[1];
    }

    getRoomName(alias = "") {
        if (alias === "home") return this.args[2] || null;
        return super.getRoomName(alias);
    }

    get memory(): DeclaimMemory {
        return super.memory as DeclaimMemory;
    }

    // The spawns the declaimers come from, as Declaimer.spawn picks them.
    pool(): StructureSpawn[] {
        const spawns = _.values(Game.spawns) as StructureSpawn[];
        const pinned = this.hasSpawnRoom ? spawns.filter(s => s.room.name === this.spawnRoomName) : null;
        return Declaimer.pool(spawns, pinned, this.getRoomName("home"), this.roomName);
    }

    // CLAIM parts and head count of what is laid, hatching or alive and can
    // still fire once a block of `blocked` ticks is over.
    committed(blocked: number): { parts: number, heads: number } {
        const role = Declaimer.name.toLowerCase();
        let parts = 0;
        let heads = 0;
        for (const egg of [...this.roleEggs(role), ...this.roleHatches(role)]) {
            parts += egg.memory.size || 1;
            heads++;
        }
        for (const creep of this.roleCreeps(role)) {
            const c = creep.c;
            if (!c) continue;
            if (!c.spawning && (c.ticksToLive || 0) <= blocked) continue;
            parts += c.getActiveBodyparts(CLAIM);
            heads++;
        }
        return { parts, heads };
    }

    // null without vision or without a controller of somebody else's.
    plan(): DeclaimPlan | null {
        const controller = this.room?.controller;
        if (!controller || controller.my || !controller.owner) return null;
        const pool = this.pool();
        const cap = Math.max(0, ..._.map(pool, s => s.room.energyCapacityAvailable));
        const maxPairs = Math.min(kMaxPairs, Math.floor(cap / kPairCost));
        const down = controller.ticksToDowngrade;
        const blocked = controller.upgradeBlocked || 0;
        const safe = controller.safeMode || 0;
        const spots = ctrlSpots(controller).length;
        const need = Math.ceil(down / CONTROLLER_CLAIM_DOWNGRADE);
        const { parts: have, heads } = this.committed(blocked);
        const from = pool.length ? _.min(_.map(pool, s => dist(s.room.name, this.roomName))) : 0;
        const left = Math.max(0, need - have);
        const slots = Math.max(0, spots - heads);
        let count = maxPairs > 0 ? Math.min(slots, Math.ceil(left / maxPairs)) : 0;
        let size = count > 0 ? Math.min(maxPairs, Math.ceil(left / count)) : 0;
        const lead = size * 2 * CREEP_SPAWN_TIME + kWalkPerRoom * from + kLeadSlack;
        let hold = "";
        if (!pool.length || maxPairs < 1) hold = "no spawn";
        else if (!spots) hold = "no spot";
        else if (!left) hold = "enough";
        else if (!slots) hold = "spots full";
        else if (safe > lead) hold = "safe mode";
        else if (blocked > lead) hold = "blocked";
        if (hold) count = size = 0;
        return { owner: controller.owner.username, level: controller.level, down, blocked, safe, spots, maxPairs, need, have, heads, lead, size, count, hold };
    }

    // Vision of the room: the radar at once, a scout when that has not
    // shown it for kBlindTicks and no declaimer is on the way to see it.
    look() {
        const mem = this.memory;
        if (this.room) {
            mem.seen = Game.time;
            return;
        }
        theRadar.observe(this.roomName);
        if (mem.seen === undefined) mem.seen = Game.time;
        const role = Declaimer.name.toLowerCase();
        const coming = this.roleCreeps(role).length + this.roleHatches(role).length + this.roleEggs(role).length;
        if (!coming && Game.time - mem.seen > kBlindTicks) this.nJobs(Scout, 1);
    }

    run(): Priority {
        if (this.windingDown) return super.run();
        this.look();
        const controller = this.room?.controller;
        if (this.room && (!controller || controller.my || !controller.owner)) {
            debug.log(this.name, this.roomName, controller ? (controller.my ? "is ours" : "has no owner") : "has no controller", "- winding down");
            this.windDown();
            return super.run();
        }
        const plan = this.plan();
        if (plan && plan.count > 0) {
            // One egg a tick: the next tick's plan counts it and sizes the
            // rest of the volley from what is still missing.
            const mem = this.memory;
            if (!plan.heads) mem.volleys = (mem.volleys || 0) + 1;
            const egg = this.layEgg(Declaimer.name.toLowerCase());
            Memory.creeps[egg.name].size = plan.size;
            debug.log(this.name, "declaimer", egg.name, "size", plan.size, `(${plan.count} wanted)`, "for", plan.need, "CLAIM against",
                plan.down, "ticks of", plan.owner, "rcl", plan.level, "have", plan.have, "spots", plan.spots);
        }
        super.run();
        return "normal";
    }

    status(): string {
        const out = super.status();
        const plan = this.plan();
        if (!plan) {
            const seen = this.memory?.seen;
            return out + (this.room ? " nothing to declaim" : ` no vision${seen ? " for " + (Game.time - seen) : ""}`);
        }
        return out + ` ${plan.owner} rcl:${plan.level} down:${plan.down} blocked:${plan.blocked}` +
            (plan.safe ? ` safe:${plan.safe}` : "") +
            ` spots:${plan.spots} need:${plan.need} have:${plan.have}/${plan.heads} max:${plan.maxPairs} lead:${plan.lead}` +
            (plan.count ? ` laying:${plan.count}x${plan.size} (${declaimPower(plan.size)} each)` : ` hold:${plan.hold}`) +
            ` volleys:${this.memory.volleys || 0}`;
    }
}
