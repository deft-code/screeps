import { Startup } from "job.startup";
import { register, Task2Ret } from "mycreep";
import { findSpawns } from "spawnold";
import { kBoostTTL, optBoostTake, optBoostWaits, optUnboost } from "optboost";

// A startup creep for a room other than the one that spawns it. Laid by the
// Startup mission (ms.startup.ts); behaviour is role.bootstrap.js via
// rolePioneer/afterPioneer, exactly like `startup`, but:
// - spawned in the mission's home room when it names one, else with the
//   "remote" strategy (spawnold remoteSpawns: the nearest spawns *outside*
//   the mission room), so the assisted room's spawn is left for its own
//   creeps; the body is the largest that room's capacity builds (16 WORK,
//   17 CARRY, 17 MOVE at 3300 energy; until Nov 2026 it was capped at six
//   WORK/CARRY pairs, 1300 energy: fed by fedexes the room has more energy
//   than a small pioneer can spend);
// - hops swamp tiles (MyCreep.idleSwampHop) ahead of the role's after(),
//   which noms;
// - runs that after() (nom, recharge, harvest) only in the mission room or
//   a room beside it, so it walks out empty and unfatigued: fedexes carry
//   energy in far cheaper than a pioneer's TTL (Nov 2026);
// - on the way to the mission room waits in the room before a route room
//   where the mission's route watch has just seen an armed player creep
//   (JobCreep.gate), and walks on once that room is seen clear;
// - homed on the mission room every tick, since the SpawnDaemon sets
//   memory.home to the spawning room and roleBootstrap works in `home`;
// - renews at the mission room's spawn (renewing(), 13 Nov 2026): once on
//   arrival (it gets there with some 1250 ticks to live; the 21 renews
//   back to 1500 cost 570 energy) and again whenever its ticks to live
//   fall under kRenewBelow, so one body works on for good and no
//   replacement makes the walk. What it carries goes into the spawn first
//   and pays for the renew. One pioneer at the spawn at a time (its free
//   tiles are the spawn's way out); the spawn spawning comes first, so on
//   arrival a pioneer that finds it busy for over kBusyWait ticks goes to
//   work and tries again kRetry ticks later, while one near its end waits
//   beside it. A boosted pioneer keeps its boosts until it is near its
//   end: renewCreep strips them. Off with the mission's `renewPioneers =
//   false`, and while it winds down;
// - in a room whose optboost config lists `pioneer` (Startup's `boost`,
//   Nov 2026), runs the boost pad's cycle around the renew: once its ticks
//   to live are down to kRenewBelow plus the walk to the unboost spot, it
//   is unboosted there if the pad's lab is off cooldown in time (one creep at
//   the spot at a time); then the renew as above (a boosted pioneer never
//   takes the arrival renew, and one that could not be unboosted loses its
//   boost to the renew); then, back over 1400 ticks to live, it takes the
//   boost again when the boost lab holds enough (optboost.ts). A renew the
//   spawn's own work cut short leaves it under those 1400 and unboosted:
//   while the boost waits for it (optBoostWaits) it goes back to the spawn
//   kRetry ticks later, as for an arrival renew (13 Nov 2026: pioneer2,
//   cut off at some 1240, worked a whole life of 16 WORK without the
//   boost beside two boosted ones).
const kRenewBelow = 250;
const kBusyWait = 30;
const kRetry = 100;
// SPAWN_RENEW_RATIO of the engine (not in the typings).
const kRenewRatio = 1.2;

declare global {
    interface CreepMemory {
        // Pioneer's renew session: `on` while it has the creep, `done`
        // once it was renewed in the mission room, `retry` the tick an
        // arrival renew is tried again, `wait` ticks beside the spawn
        // without a renew.
        pren?: { on?: boolean, done?: boolean, retry?: number, wait?: number }
    }
}

@register
export class Pioneer extends Startup {
    // Behind the home room's own eggs (see Fedex.priority).
    priority = -1;

    // Takes hand-outs only in the room it was sent to build.
    donatable(): number {
        if (this.pos.roomName !== this.mission.roomName) return 0;
        return super.donatable();
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const home = this.mission.getRoomName("home");
        const named = home ? spawns.filter(s => s.room.name === home) : [];
        const pool = named.length ? named : findSpawns(spawns, this.mission.roomName, { spawn: "remote" }) as StructureSpawn[];
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Startup.body(spawn.room.energyCapacityAvailable)];
    }

    // As MyCreep.start (the role's run and after), with the swamp hop
    // between them: a tick that drops the load to hop skips the after(),
    // whose idleNom would pick something up into the hop. Short of the
    // rooms beside the mission room the after() is skipped too: its
    // idleNom/idleRecharge/idleHarvest filled the pioneer on the walk out
    // (the home storage, piles and sources beside the road), and a loaded
    // pioneer walks fatigued, spending TTL to carry what a fedex carries
    // for a fraction of the body. It fills up in the last room of the walk
    // or the mission room.
    start(): Task2Ret {
        if (!this.c.getActiveBodyparts(WORK)) return this.crippled();
        // On the way out: stop short of a route room an armed player creep
        // was just seen in (JobCreep.gate).
        const gate = this.gate(this.mission.roomName);
        if (gate) return this.gateWait(gate);
        // The boost pad's cycle (optboost.ts): near the end the unboost (a
        // trip started only kRenewBelow plus the walk before the end, never
        // from inside a renew session), then the renew, then the boost again
        // once over kBoostTTL.
        if (optUnboost(this, this.role, { lead: kRenewBelow, start: !this.memory.pren?.on })) return "wait";
        if (this.renewing()) return "wait";
        if (optBoostTake(this, this.role)) return "wait";
        this.c.run();
        if (!this.idleSwampHop() && this.nearMission()) this.c.after();
        return "wait";
    }

    // The renew session at the mission room's spawn (see the header). True
    // while it has the creep this tick.
    renewing(): boolean {
        const c = this.c;
        const m = this.mission as unknown as { roomName: string, windingDown?: boolean, renewPioneers?: boolean };
        const st = this.memory.pren = this.memory.pren || {};
        const room = c.room;
        if (c.pos.roomName !== m.roomName || m.windingDown || m.renewPioneers === false || !room.controller?.my) {
            delete st.on;
            return false;
        }
        const ttl = c.ticksToLive ?? CREEP_LIFE_TIME;
        const parts = c.body.length;
        // One renew adds floor(600 / parts) ticks and is refused over the cap.
        const gain = Math.floor(kRenewRatio * CREEP_LIFE_TIME / CREEP_SPAWN_TIME / parts);
        if (ttl > CREEP_LIFE_TIME - gain) {
            delete st.on;
            delete st.wait;
            st.done = true;
            return false;
        }
        const low = ttl < kRenewBelow;
        if (!st.on) {
            const boosted = _.any(c.body, p => !!p.boost);
            // Renewed once, it comes back only near its end, or to get over
            // the pad's boost TTL while the boost waits for it.
            const done = st.done && !(ttl <= kBoostTTL && optBoostWaits(this, this.role));
            if (!low && (done || boosted || (st.retry || 0) > Game.time)) return false;
            if (_.any(room.find(FIND_MY_CREEPS), o => o.name !== c.name && o.memory.pren?.on)) return false;
            st.on = true;
            st.wait = 0;
        }
        const spawn = c.pos.findClosestByRange(room.find(FIND_MY_SPAWNS));
        const giveUp = () => {
            delete st.on;
            st.retry = Game.time + kRetry;
            return false;
        };
        if (!spawn) return giveUp();
        // Not near its end: the spawn's own work and the room's energy
        // come first, and it has work to do meanwhile.
        if (!low && ((spawn.spawning && spawn.spawning.remainingTime > kBusyWait) || (st.wait || 0) > 2 * kBusyWait)) return giveUp();
        if (!c.pos.isNearTo(spawn)) {
            this.moveTarget(spawn, 1);
            return true;
        }
        const free = spawn.store.getFreeCapacity(RESOURCE_ENERGY);
        if (c.store.energy && free > 0) this.transfer(spawn, RESOURCE_ENERGY, Math.min(c.store.energy, free));
        const cost = Math.ceil(kRenewRatio * _.sum(c.body, p => BODYPART_COST[p.type]) / CREEP_SPAWN_TIME / parts);
        if (spawn.spawning || room.energyAvailable < cost || spawn.renewCreep(c) !== OK) st.wait = (st.wait || 0) + 1;
        return true;
    }

    // In the mission room or a room with an exit into it.
    nearMission(): boolean {
        const here = this.pos.roomName;
        const target = this.mission.roomName;
        if (here === target) return true;
        return _.contains(_.values(Game.map.describeExits(target) || {}), here);
    }

    // Shot down to no WORK part (the body leads with them; pioneer0 reached
    // W5N1 with 12 MOVE of 50 parts, Nov 2026): nothing it can do, and it
    // holds one of the mission's pioneer slots for the rest of its life.
    // With a tower of ours in the mission room it waits near it to be
    // healed, else beside a creep of ours there with a HEAL part (the
    // room's guard heals whoever is hurt beside it); with only a spawn
    // there it hands the body back (the refund of a big body with life
    // left is worth the walk); with none of them it dies and the slot goes
    // to a whole pioneer.
    crippled(): Task2Ret {
        const room = Game.rooms[this.mission.roomName];
        const mine = room?.controller?.my ? room : null;
        if (!mine) return this.recycleAt(null);
        const tower = _.find(mine.findStructs(STRUCTURE_TOWER) as StructureTower[], t => t.my && t.store.energy >= TOWER_ENERGY_COST);
        if (tower) {
            if (!this.pos.inRangeTo(tower, 3)) return this.moveTarget(tower, 3);
            return "wait";
        }
        const healers = mine.find(FIND_MY_CREEPS).filter(o => o.name !== this.c.name && o.getActiveBodyparts(HEAL) > 0);
        const healer = this.pos.roomName === mine.name ? this.pos.findClosestByRange(healers) : _.first(healers);
        if (healer) {
            if (!this.pos.isNearTo(healer)) return this.moveTarget(healer, 1);
            return "wait";
        }
        return this.recycleAt(_.first(mine.find(FIND_MY_SPAWNS)) || null);
    }

    init(): boolean {
        this.memory.home = this.mission.roomName;
        return true;
    }
}
