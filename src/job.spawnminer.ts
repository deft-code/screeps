import { JobCreep } from "job.creep";
import { register, Task2Ret } from "mycreep";
import type { Mission } from "mission";
import type { Meta_spawnsrc } from "metaboot";
import { idleSite } from "metastruct";
import { sourceWork } from "regen";

// The miner of a Meta_spawnsrc (metaboot.ts): WORK and CARRY only, no MOVE.
// Its spawn hatches it straight onto the meta's spot (spawnDirections), a
// tile beside the source that is also beside the spawn, the tower and the
// meta's extensions, and it never leaves. Every tick, on the spot:
//
//   - renew at the spawn (renew()), so one body lasts for good;
//   - fill: the spawn first, then the extensions beside it, then the tower
//     (the tower first while armed hostiles are in the room), one transfer
//     a tick, topping itself up from the pile, tombstone or container under
//     it when what it holds will not do;
//   - mine: harvest the source; with the creep full the yield lands in the
//     container under it, for the haulers (drop mining, as a srcer);
//   - build and repair with what is left once nothing needs filling: the
//     container on its own tile first (it lays the site), then our sites
//     within build range (3), nearest first, then the container's upkeep;
//     full on a full container with no site in reach it asks the room's
//     manager for one (metastruct idleSite).
//
// Hub (ms.hub.ts) calls Spawnminer.keep(mission, room) every tick in a room
// with a spawnsrc meta: an egg whenever there is no miner, and one more
// whenever the room's energy capacity affords a bigger body than the miner
// has (body(): 2 WORK 2 CARRY at 300, 5 WORK 1 CARRY at 550, 6 WORK 4 CARRY
// from 800). A replacement egg waits for the room to hold the whole body; a
// first miner takes whatever the room holds now, but is not laid while a
// creep of ours (a Startup harvester) mines from the spot with more WORK
// than the room can yet give a miner (up to 5). On the last tick of the
// new miner's spawning whoever stands on the spot is recycled by the spawn
// (suicide if that fails): the smaller miner, or a Startup harvester still
// drop-mining there. The refund lies on the spot for the new miner.

const kMaxWork = 6;
const kMaxCarry = 4;
// The least a first miner is hatched with: 1 WORK 2 CARRY.
const kMinEnergy = 200;
// A miner with a replacement on the way renews only this near death.
const kLastRenew = 150;
// WORK parts that empty a source (10 energy a tick).
const kFullWork = 5;
// A harvester on the spot with this little life left is replaced whatever
// the miner's size.
const kSquatterLast = 50;
// A tower is filled once it has this much room.
const kTowerRoom = 100;
// Ticks between log lines about a misplaced miner.
const kLogPace = 100;
// SPAWN_RENEW_RATIO of the engine (not in the typings).
const kRenewRatio = 1.2;
export const kSpawnminerRole = "spawnminer";

function bodyCost(body: (BodyPartConstant | BodyPartDefinition)[]): number {
    return _.sum(body, part => BODYPART_COST[typeof part === "string" ? part : part.type]);
}

@register
export class Spawnminer extends JobCreep {
    // Energy sharing (MyCreep.sharePull): neighbours may pull from it.
    get shareable(): boolean { return this.canShare(); }
    priority = 9;

    // What it holds is for the spawn; a passing hauler keeps its load.
    donatable(): number {
        return 0;
    }

    // The body `energy` buys: WORK first, up to maxWork, then CARRY up to
    // kMaxCarry, at least one of each.
    static body(energy: number, maxWork = kMaxWork): BodyPartConstant[] {
        const work = Math.max(1, Math.min(maxWork, Math.floor((energy - BODYPART_COST[CARRY]) / BODYPART_COST[WORK])));
        const carry = Math.max(1, Math.min(kMaxCarry, Math.floor((energy - work * BODYPART_COST[WORK]) / BODYPART_COST[CARRY])));
        return [..._.times(work, () => WORK), ..._.times(carry, () => CARRY)] as BodyPartConstant[];
    }

    // WORK parts worth having: kMaxWork, or what takes all of a source
    // under PWR_REGEN_SOURCE (regen.ts: 9 at level 2). keep() compares
    // body costs, so the miner is replaced by the bigger one once a regen
    // has been seen on its source and the room affords it.
    static maxWork(room: Room | null | undefined): number {
        const id = Spawnminer.meta(room)?.targetid() as unknown as Id<Source> | undefined;
        const src = id ? Game.getObjectById(id) : null;
        return src ? Math.max(kMaxWork, sourceWork(src)) : kMaxWork;
    }

    static meta(room: Room | null | undefined): Meta_spawnsrc | null {
        return (room?.meta.getMeta("spawnsrc") as Meta_spawnsrc | null) || null;
    }

    // Hub's per-tick call: see the header.
    static keep(mission: Mission, room: Room) {
        const meta = Spawnminer.meta(room);
        const spawn = meta?.spawn;
        if (!meta || !spawn) return null;
        Spawnminer.clearSpot(meta, spawn);
        const coming = mission.roleHatches(kSpawnminerRole).length + mission.roleEggs(kSpawnminerRole).length;
        if (coming) return null;
        const miners = mission.roleCreeps(kSpawnminerRole).filter(m => m.c);
        const best = bodyCost(Spawnminer.body(room.energyCapacityAvailable, Spawnminer.maxWork(room)));
        if (!miners.length) {
            // Someone else of ours is mining from the spot (a Startup
            // harvester, there before the spawn stood): it stays until the
            // room affords a miner that mines as well (kFullWork WORK, or
            // as many as it has), or it is about to die.
            const squatter = _.find(meta.spot.lookFor(LOOK_CREEPS), c => c.my && !c.spawning);
            const work = Spawnminer.body(room.energyCapacityAvailable, Spawnminer.maxWork(room)).filter(part => part === WORK).length;
            if (squatter && (squatter.ticksToLive || 0) > kSquatterLast
                && work < Math.min(kFullWork, squatter.getActiveBodyparts(WORK))) return null;
            return mission.layEgg(kSpawnminerRole);
        }
        const have = _.max(miners.map(m => bodyCost(m.c.body)));
        if (best > have) return mission.layEgg(kSpawnminerRole);
        return null;
    }

    // A miner about to hatch needs the spot: recycle whoever of ours stands
    // on it (refund on the tile), suicide when the spawn refuses.
    static clearSpot(meta: Meta_spawnsrc, spawn: StructureSpawn) {
        const spawning = spawn.spawning;
        if (!spawning || spawning.remainingTime > 1) return;
        if (!_.startsWith(spawning.name, kSpawnminerRole)) return;
        for (const squatter of meta.spot.lookFor(LOOK_CREEPS)) {
            if (!squatter.my || squatter.spawning) continue;
            const err = spawn.recycleCreep(squatter);
            spawn.room.log(spawn, "clears the miner's spot of", squatter, "for", spawning.name, "recycle:", err);
            if (err !== OK) squatter.suicide();
        }
    }

    // Only the meta's own spawn can put it on the spot.
    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        const room = this.mission.room;
        const spawn = Spawnminer.meta(room)?.spawn;
        if (!room || !spawn || spawn.spawning) return [null, []];
        const alive = this.mission.roleCreeps(this.role).some(m => m.c);
        if (!alive) return [spawn, Spawnminer.body(Math.max(kMinEnergy, room.energyAvailable), Spawnminer.maxWork(room))];
        const body = Spawnminer.body(room.energyCapacityAvailable, Spawnminer.maxWork(room));
        if (bodyCost(body) > room.energyAvailable) return [null, []];
        return [spawn, body];
    }

    // SpawnDaemon: hatch onto the spot and nowhere else.
    spawnDirections(spawn: StructureSpawn): DirectionConstant[] | undefined {
        const meta = Spawnminer.meta(spawn.room);
        return meta ? [spawn.pos.getDirectionTo(meta.spot)] : undefined;
    }

    start(): Task2Ret {
        const c = this.c;
        const meta = Spawnminer.meta(c.room);
        if (!meta) {
            this.dlog("no spawnsrc meta in", c.room.name);
            return "wait";
        }
        const onSpot = c.pos.isEqualTo(meta.spot);
        if (!onSpot && Game.time % kLogPace === 0) this.log("off its spot", meta.spot, "and cannot move");
        const spawn = meta.spawn;
        this.renew(spawn);

        const here = c.pos.lookFor(LOOK_STRUCTURES);
        const cont = _.find(here, s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer | undefined;
        const sites = _.sortBy(c.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 3), st => c.pos.getRangeTo(st));
        const contSite = _.find(sites, s => s.structureType === STRUCTURE_CONTAINER && s.pos.isEqualTo(c.pos));
        if (onSpot && !cont && !contSite && spawn) {
            const err = c.pos.createConstructionSite(STRUCTURE_CONTAINER);
            if (err !== OK) this.dlog("container site failed", err);
        }

        const target = this.fillTarget();
        const energy = c.store.energy;
        if (target && energy > 0) {
            const free = (target.store as GenericStore).getFreeCapacity(RESOURCE_ENERGY) || 0;
            this.transfer(target, RESOURCE_ENERGY, Math.min(energy, free));
        }
        const site = contSite || _.first(sites);
        this.topUp(cont, !!target || !!site);

        const src = Game.getObjectById(meta.targetid() as unknown as Id<Source>);
        const work = c.getActiveBodyparts(WORK);
        const full = !c.store.getFreeCapacity(RESOURCE_ENERGY);
        const contFull = !!cont && !cont.store.getFreeCapacity(RESOURCE_ENERGY);
        const canMine = !!src && src.energy > 0 && c.pos.isNearTo(src);
        // Build once nothing waits to be filled: with a full load, or while
        // the source is dry.
        if (site && !target && energy >= work * BUILD_POWER && (full || !canMine)) {
            this.build(site);
        } else if (canMine && !(full && contFull)) {
            this.harvest(src!);
        } else if (cont && !target && energy >= work && cont.hits <= cont.hitsMax - work * REPAIR_POWER) {
            this.repair(cont);
        } else if (full && contFull && !site && !target) {
            // Nothing to fill, build or mine into: ask for a site in reach.
            idleSite(c);
        }
        return "wait";
    }

    // The structure beside the miner to fill next, or null: spawn,
    // extensions, tower; the tower first while armed hostiles are about.
    fillTarget(): AnyStoreStructure | null {
        const c = this.c;
        const near = c.room.lookForAtRange(LOOK_STRUCTURES, c.pos, 1, true).map(l => l[LOOK_STRUCTURES]);
        const free = (s: AnyStoreStructure) => (s.store as GenericStore).getFreeCapacity(RESOURCE_ENERGY) || 0;
        const owned = near.filter(s => (s as OwnedStructure).my) as AnyStoreStructure[];
        const tower = _.find(owned, s => s.structureType === STRUCTURE_TOWER && free(s) >= kTowerRoom);
        if (tower && c.room.hostiles.length) return tower;
        return _.find(owned, s => s.structureType === STRUCTURE_SPAWN && free(s) > 0)
            || _.find(owned, s => s.structureType === STRUCTURE_EXTENSION && free(s) > 0)
            || tower || null;
    }

    // One pickup or withdraw a tick into the room the creep has right now
    // (a transfer of the same tick does not count yet): the pile on its
    // tile always (it decays), a tombstone's energy, and the container
    // when there is something to spend it on (`wanted`).
    topUp(cont: StructureContainer | undefined, wanted: boolean) {
        const c = this.c;
        const room = c.store.getFreeCapacity(RESOURCE_ENERGY);
        if (room <= 0) return;
        const pile = _.find(c.pos.lookFor(LOOK_RESOURCES), r => r.resourceType === RESOURCE_ENERGY);
        if (pile) {
            this.pickup(pile);
            return;
        }
        const tomb = _.find(c.pos.lookFor(LOOK_TOMBSTONES), t => t.store.energy > 0);
        if (tomb) {
            this.withdraw(tomb, RESOURCE_ENERGY, Math.min(room, tomb.store.energy));
            return;
        }
        if (wanted && cont && cont.store.energy > 0) {
            this.withdraw(cont, RESOURCE_ENERGY, Math.min(room, cont.store.energy));
        }
    }

    // renewCreep adds floor(600 / parts) ticks for ceil(cost / 2.5 / parts)
    // energy: taken whenever the whole bonus fits under the 1500 cap, the
    // spawn is idle and the room holds the energy. With a replacement on
    // the way only near death.
    renew(spawn: StructureSpawn | null) {
        const c = this.c;
        if (!spawn || spawn.spawning || !c.pos.isNearTo(spawn)) return;
        const ttl = c.ticksToLive || CREEP_LIFE_TIME;
        const parts = c.body.length;
        if (ttl > CREEP_LIFE_TIME - Math.floor(kRenewRatio * CREEP_LIFE_TIME / CREEP_SPAWN_TIME / parts)) return;
        const mission = this.mission;
        const coming = mission.roleHatches(this.role).length + mission.roleEggs(this.role).length;
        if (coming && ttl > kLastRenew) return;
        const cost = Math.ceil(kRenewRatio * bodyCost(c.body) / CREEP_SPAWN_TIME / parts);
        if (spawn.room.energyAvailable < cost) return;
        const err = spawn.renewCreep(c);
        if (err !== OK) this.dlog("renew failed", err);
    }
}
