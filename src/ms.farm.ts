import { Mission } from "mission";
import { register, Priority, Service } from "process";
import { Farmer } from "job.farmer";
import { Scout } from "job.scout";
import { Wolf } from "job.wolf";
import { suppressMicro, suppressPup } from "suppress";
import { defend, defenseStatus, standDown } from "defense";
// No mini is laid here since Dec 2026; the job stays loaded for the living
// ones and for Once/Always Mini.
import "job.mini";
import { kVulturePace, kVulturePairCost, lootEstimate, LootEstimate, vultureTrip } from "job.vulture";
import { Reserver } from "job.reserver";
import { whoami } from "Rewalker";
import { getSpots } from "spots";
import * as debug from "debug";

// A CLAIM creep lives 600 ticks; leave 50 for the walk to the controller.
const kReserverLife = CREEP_CLAIM_LIFE_TIME - 50;

// Ticks between "waiting" log lines while the home room is not ready.
const kLogPace = 100;

// Schedule from the console:
//   scheduleService('Farm W5N8 W6N8')        // args[1]=farm room, args[2]=home room
//   scheduleService('Farm W5N8 W6N8 W7N8')   // optional args[3]=the only room its creeps spawn from
@register
export class Farm extends Mission {
    get roomName() {
        return this.args[1];
    }

    // "spawn" is read by JobRole.stratSpawn and Scout.spawn: when set, the
    // mission's creeps come from that room's spawns and nowhere else, waiting
    // while they are busy. null leaves each job its usual spawn strategy.
    getRoomName(alias = "") {
        if (alias === "home") return this.args[2];
        if (alias === "spawn") return this.args[3] || null;
        return super.getRoomName(alias);
    }

    run(): Priority {
        if (this.windingDown) return super.run();

        // The farmers unload in the home (drop) room and need something there
        // to spend the energy on: idle, laying nothing, until it has a spawn
        // or a spawn site. Living creeps still run.
        if (!this.homeReady()) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: home room has no spawn or spawn site");
            super.run();
            return "normal";
        }

        // Eggs for a designated spawn room with no spawn would never hatch.
        if (!this.spawnReady()) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: spawn room has no spawn");
            super.run();
            return "normal";
        }

        // Armed hostiles: guards and wolves sized to them (defense.ts), in
        // sight of the room or not.
        this.defend();
        if (!this.room) {
            // No visibility: a scout keeps intel flowing until a farmer arrives.
            this.nJobs(Scout, 1);
        } else {
            // All may lay an egg in the same tick: a micro and pups for
            // unarmed enemies, a wolf for the core, a vulture, and a reserver
            // to contest a foreign reservation.
            this.suppressMicro();
            this.suppressPup();
            this.suppressInvaderCore();
            this.scavenge();
            this.reserve();
        }
        if (!this.foreignReserved()) {
            // nFarmers is a count per tfarmer lifetime; paceJobs wants ticks per egg.
            const n = this.nFarmers();
            this.paceNJobs(Farmer, n);
        }
        super.run();
        return "normal";
    }

    // The home room is ours and has a spawn or a spawn construction site. An
    // invisible home room is not ready.
    homeReady(): boolean {
        const home = Game.rooms[this.getRoomName("home") || ""] as Room | undefined;
        if (!home?.controller?.my) return false;
        if (home.findStructs(STRUCTURE_SPAWN).length) return true;
        return _.any(home.find(FIND_MY_CONSTRUCTION_SITES), s => s.structureType === STRUCTURE_SPAWN);
    }

    // No designated spawn room, or one that has a spawn of ours.
    spawnReady(): boolean {
        const name = this.getRoomName("spawn");
        if (!name) return true;
        return _.any(Game.spawns, s => s.room.name === name);
    }

    status(): string {
        if (this.windingDown) return super.status();
        const loot = this.lootEstimate();
        return super.status() +
            (this.homeReady() ? "" : " home-not-ready") +
            (this.spawnReady() ? "" : " spawn-not-ready") +
            (this.policed() ? " def:police" : defenseStatus(this)) +
            (loot && loot.energy > 0 ? ` loot:${loot.energy}/${loot.size}` : "");
    }

    // What a vulture would find in the room now (job.vulture.ts
    // lootEstimate), or null without vision or a home room.
    lootEstimate(): LootEstimate | null {
        const room = this.room;
        const home = this.getRoomName("home");
        if (!room || !home) return null;
        return lootEstimate(room, vultureTrip(home, room.name));
    }

    // Leftovers of a fight (15 Nov 2026): one vulture (job.vulture.ts) to
    // carry the dropped energy and the tombstones home, sized from
    // lootEstimate (memory.size CARRY + MOVE pairs, capped by the largest
    // spawn room's capacity) and laid only when that is one part or more.
    // Needs vision, lays nothing while an armed hostile is in the room (the
    // vulture already out keeps working round it), none while the mission
    // has a vulture (egg, hatch or creep), one egg per kVulturePace ticks.
    // Shared by Farm, Remote and ClaimedRemote (Remote.run calls it too).
    scavenge() {
        const room = this.room;
        if (!room || room.hostiles.length) return null;
        const have = [...this.roleCreeps("vulture"), ...this.roleHatches("vulture"), ...this.roleEggs("vulture")];
        if (have.length) {
            // An egg still waiting when the loot has decayed away is
            // dropped: on a busy spawn one waited 400 ticks for a 6-pair
            // body with 5 energy left to fetch (E8N9, 5 Dec 2026).
            const eggs = this.roleEggs("vulture");
            if (eggs.length && (this.lootEstimate()?.size ?? 1) < 1) {
                this.purgeEggs(_.uniq(this.eggs.map(e => e.role)).filter(r => r !== "vulture"));
            }
            return null;
        }
        const loot = this.lootEstimate();
        if (!loot || loot.size < 1) return null;
        const cap = Math.max(0, ..._.map(Game.spawns, s => s.room.energyCapacityAvailable));
        const size = Math.min(loot.size, Math.floor(cap / kVulturePairCost));
        if (size < 1) return null;
        const egg = this.paceCreeps("vulture", kVulturePace);
        if (!egg) return null;
        Memory.creeps[egg.name].size = size;
        debug.log(this.name, "vulture", egg.name, "size", size, "for", loot.energy, "energy in",
            loot.piles, "piles and", loot.tombs, "tombs in", room.name);
        return egg;
    }

    // Enough farmers to carry away everything the sources regenerate.
    nFarmers(): number {
        const room = this.room;
        // Without visibility we only know we need someone there, so ask for one.
        if (!room) return 1;

        const sources = room.find(FIND_SOURCES);
        if (!sources.length) return 0;

        // Two farmers per harvest spot is the most that can usefully be there.
        const nspots = _.sum(sources, src => getSpots(src.pos).length);
        const max = nspots * 2;

        const farmers = this.roleCreeps("farmer");
        if (!farmers.length) return max;

        // A farmer is assumed to make two full trips per source refresh cycle
        // (ENERGY_REGEN_TIME ticks), so each one drains twice its capacity.
        const avgCapacity = _.sum(farmers, c => c.c?.store.getCapacity() || 0) / farmers.length;
        const farmerRate = avgCapacity * 2;
        if (!farmerRate) return max;

        const sourceCapacity = _.sum(sources, src => src.energyCapacity);
        return Math.min(max, sourceCapacity / farmerRate);
    }

    // Unarmed enemies: a micro after 50 ticks of them, then pups until they are
    // all down within 500 ticks (suppress.ts, shared with Hub).
    suppressMicro() {
        return suppressMicro(this);
    }

    suppressPup() {
        return suppressPup(this);
    }

    // Armed hostiles in the room (defense.ts): batches of guards and
    // wolves sized to the threat, escalating when one fails, recruits from
    // missions nearby; nothing while outmatched. Every tick, with sight of
    // the room or without. Replaced the mini/guard/wolf paces and
    // outhealed() (Dec 2026).
    // Armed hostiles: defense.ts, unless a RaidPolice of the home room
    // runs (ms.raidpolice.ts): its guards answer here instead, and a defence
    // event under way stands down (its unhatched eggs go).
    defend() {
        if (this.policed()) {
            standDown(this);
            return;
        }
        defend(this);
    }

    // A live RaidPolice of this mission's home room covers it.
    policed(): boolean {
        const home = this.getRoomName("home");
        if (!home || home === this.roomName) return false;
        const police = Service.getType<Mission>(`RaidPolice ${home}`);
        return !!police && !police.dead && !police.windingDown;
    }

    // team.ts suppressInvaderCore: while an invader core stands in the farm
    // room, lay one wolf at most every 1500 ticks.
    suppressInvaderCore() {
        if (!this.room!.findStructs(STRUCTURE_INVADER_CORE).length) return null;
        return this.paceJobs(Wolf, 1500);
    }

    // Someone else's reservation on the farm controller, or null.
    foreignReservation(): ReservationDefinition | null {
        const controller = this.room?.controller;
        if (!controller || controller.owner) return null;
        const res = controller.reservation;
        if (!res || res.username === whoami()) return null;
        return res;
    }

    // Farmers cannot harvest a room someone else holds; hold them back until
    // the foreign reservation is nearly gone. An invisible room is assumed free.
    foreignReserved(): boolean {
        const res = this.foreignReservation();
        return !!res && res.ticksToEnd > 100;
    }

    // Only contest a controller someone else has reserved, and only while no
    // armed hostiles are in the room. The reserver job itself attacks the
    // foreign reservation, then reserves once it drops.
    reserve() {
        const room = this.room!;
        if (room.hostiles.length) return null;
        const res = this.foreignReservation();
        if (!res) return null;
        // attackController strips 1 reservation tick per CLAIM part per tick,
        // so the reservers already alive may be enough to clear it.
        if (this.reservePower() >= res.ticksToEnd) return null;
        return this.paceJobs(Reserver, this.reserverRate());
    }

    // Remaining attack power of the mission's reservers (spawning ones
    // included): ticks to live times CLAIM parts, summed.
    reservePower(): number {
        const reservers = [...this.roleCreeps("reserver"), ...this.roleHatches("reserver")];
        return _.sum(reservers, r => {
            const c = r.c;
            if (!c) return 0;
            const ttl = c.ticksToLive ?? CREEP_CLAIM_LIFE_TIME;
            return ttl * c.getActiveBodyparts(CLAIM);
        });
    }

    // One reserver per controller spot per reserver lifetime, so every spot
    // stays filled. paceCreeps clamps this to its minimum cadence.
    reserverRate(): number {
        const nspots = getSpots(this.room!.controller!.pos).length || 1;
        return Math.floor(kReserverLife / nspots);
    }
}
