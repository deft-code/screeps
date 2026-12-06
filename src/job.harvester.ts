import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { CreepRepair } from "creep.repair";
import { getMetaManager, idleSite, MetaStructure } from "metastruct";
import type { Mission } from "mission";
import { findSpawns } from "spawnold";
import { fromXY } from "Rewalker";

declare global {
    interface CreepMemory {
        // Name of the rsrc meta this harvester works (job.harvester.ts).
        rsrc?: string
    }
}

// A mission that lays harvesters: one source meta per source it wants
// mined, each answering targetid() with the source and myspot with the
// container tile (Meta_rsrc for Remote, Meta_asrc/bsrc for Startup).
export interface HarvestMission extends Mission {
    sourceMetas(): MetaStructure[]
}

// Port of role.harvester.js (team.ts harvester/harvestaga) for the Remote
// mission (Startup lays them too, below RCL3). Spawns in the home room,
// walks to the mission room, claims a source meta (sourceMetas) and stands
// on its container tile drop-mining the source: harvest overflow lands in
// the container. Builds the container site first;
// once it stands, harvesting comes first and building/repairing around the
// spot (the container included) fills the ticks when creep and container
// are both full. Never carries energy away; that is the trucker's job, and
// it never takes energy off a passing one either (donatable 0): what it
// mines is for the container site and repairs. A bare spot (no container,
// no site) gets its container site from the harvester itself.
@register
export class Harvester extends JobRole {
    // Energy sharing (MyCreep.sharePull): neighbours may pull from it.
    get shareable(): boolean { return this.canShare(); }
    // Ahead of the truckers and reservers (priority 1) that share its spawn:
    // they only carry or hold what a harvester mines, and two 45-part
    // truckers ahead of one cost its source 250 ticks (Season 12, t131022).
    priority = 2;
    donatable(): number {
        return 0;
    }

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        // Harvesters are road-bound (3 MOVE for 10 parts) and the Remote's roads
        // run from the "home" room, so spawn there when it has spawns; fall back
        // to the nearest spawns ("local") otherwise. Every other job is offroad
        // and uses closeSpawn.
        // TODO: lift this into a JobRole.homeSpawn that takes a TS body builder
        // once another job needs home-preferring spawns with a custom body.
        // A mission's designated spawn room (Farm/Remote args[3]) overrides
        // both: those spawns and no others.
        const spawnName = this.mission.getRoomName("spawn");
        const homeName = this.mission.getRoomName("home");
        let pool: StructureSpawn[];
        if (spawnName) {
            pool = spawns.filter(s => s.room.name === spawnName);
        } else {
            pool = homeName ? spawns.filter(s => s.room.name === homeName) : [];
            if (!pool.length) pool = findSpawns(spawns, this.mission.roomName, { spawn: "local" }) as StructureSpawn[];
        }
        const spawn = _.find(pool, s => !s.spawning) || _.first(pool);
        if (!spawn) return [null, []];
        return [spawn, Harvester.body(spawn.room.energyCapacityAvailable)];
    }

    // A reserved source regenerates 10 energy/tick: 6 WORK with slack, 1 CARRY
    // so building and repairing work, 3 MOVE (half speed on roads), 800 energy,
    // which a full RCL3 room affords. Smaller homes get as many WORK as fit,
    // at least 2, keeping the 2 WORK per MOVE ratio.
    static body(ecap: number): BodyPartConstant[] {
        const cost = (w: number) => w * BODYPART_COST[WORK] + BODYPART_COST[CARRY] + Math.ceil(w / 2) * BODYPART_COST[MOVE];
        let works = 6;
        while (works > 2 && cost(works) > ecap) works--;
        // A home that affords it gives one MOVE per WORK (950 energy at 6
        // WORK): empty, the harvester then walks open ground a tile a tick,
        // an Invader's pace. On 3 MOVE E5N7's west-source harvester left
        // with the raider 13 tiles off, made half a tile a tick and was
        // run down 9 tiles short of the exit (tick 148440, 6 Dec 2026).
        const fast = cost(works) + Math.floor(works / 2) * BODYPART_COST[MOVE] <= ecap;
        return [
            ..._.fill(Array(works), WORK),
            CARRY,
            ..._.fill(Array(fast ? works : Math.ceil(works / 2)), MOVE),
        ] as BodyPartConstant[];
    }

    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    get harvestMission(): HarvestMission {
        return this.mission as HarvestMission;
    }

    // The source meta this creep works, if it still exists.
    get meta(): MetaStructure | null {
        const name = this.c.memory.rsrc;
        if (!name) return null;
        return getMetaManager(this.mission.roomName).getMeta(name);
    }

    // Danger check before anything else each tick; true when it moved the
    // creep (or holds it) and nothing else should happen. Skharvester
    // replaces it with keeper rules.
    flee(): boolean {
        const c = this.cc;
        return !!(this.evacuate(true) || c.idleRetreat(WORK) || c.fleeHostiles() || this.holdOutside());
    }

    // Every tick, before any task would resume: the whole per-tick logic
    // (decide, through MyCreep.perTick); start() only answers "wait". No
    // task locks here, and per-tick logic belongs in init() so a task added
    // later cannot skip it (the @task migration, Oct 2026). Behaviour is
    // unchanged by the move. Skharvester inherits it (its init() sets
    // rewalksk first, then calls this).
    init(): boolean {
        this.perTick(() => this.decide());
        return true;
    }

    start(): Task2Ret {
        return "wait";
    }

    // One pass of the per-tick logic: flee, claim, walk to the spot, work.
    decide(): Task2Ret {
        if (this.flee()) return "wait";

        // Claim from wherever the creep is (metas and claims live in memory)
        // and walk straight to the spot. Walking to the room centre first
        // fought the spot path: from the exit tile the cheapest route to the
        // spot can run through the home room, so the creep bounced between
        // the two targets on the border.
        let meta = this.meta;
        let shadow = false;
        if (!meta) {
            meta = this.claim();
            if (!meta) {
                if (this.pos.roomName !== this.mission.roomName) return this.moveRoom(this.mission.roomName);
                return "wait";
            }
            // Every source is taken: shadow the one whose harvester dies first.
            shadow = this.c.memory.rsrc !== meta.name;
        }
        const spot = this.spot(meta);
        if (shadow) {
            this.movePos(spot, 1);
            return "wait";
        }
        if (!this.pos.isEqualTo(spot)) return this.movePos(spot, 0);
        return this.work(meta, spot);
    }

    spot(meta: MetaStructure): RoomPosition {
        return fromXY(meta.myspot, this.mission.roomName);
    }

    // Claim a free source meta (recorded in memory). If all are claimed, return
    // the one whose current harvester has the fewest ticks to live, unclaimed.
    claim(): MetaStructure | null {
        const metas = this.harvestMission.sourceMetas();
        if (!metas.length) return null;
        const others = this.harvestMission.roleCreeps(this.role).filter(h => h.name !== this.name);
        const owner = new Map<string, Creep>();
        for (const h of others) {
            const name = Memory.creeps[h.name]?.rsrc;
            const creep = h.c;
            if (name && creep) owner.set(name, creep);
        }
        const free = metas.find(m => !owner.has(m.name));
        if (free) {
            this.c.memory.rsrc = free.name;
            this.log("claimed", free.name);
            return free;
        }
        return _.min(metas, m => owner.get(m.name)!.ticksToLive || 0);
    }

    work(meta: MetaStructure, spot: RoomPosition): Task2Ret {
        const c = this.cc;
        const src = Game.getObjectById(meta.targetid() as unknown as Id<Source>);
        if (!src) {
            this.log("no source for", meta.name);
            return "wait";
        }
        const site = _.first(spot.lookFor(LOOK_CONSTRUCTION_SITES).filter(s => s.my && s.structureType === STRUCTURE_CONTAINER));
        const cont = _.first(spot.lookFor(LOOK_STRUCTURES).filter(s => s.structureType === STRUCTURE_CONTAINER)) as StructureContainer | undefined;

        // Neither under the creep: lay the site (it is there next tick and
        // the build branch below takes over). The genesis asrc/bsrc meta
        // holds its container back until the room has a spawn
        // (Meta_asrc.findSite), and a harvester full on a bare spot sat
        // there doing nothing (harvester17 in W28S8, 15 Oct 2026); the
        // Skharvester laid its own already.
        if (!site && !cont) {
            const err = spot.createConstructionSite(STRUCTURE_CONTAINER);
            if (err !== OK) this.log("container site at", spot, "failed", err);
        }

        // No container yet: build it whenever a full swing of WORK is
        // affordable, otherwise harvest to earn the energy.
        if (site) {
            if (c.store.energy >= c.getActiveBodyparts(WORK) * BUILD_POWER) {
                c.goBuild(site, false);
            } else {
                c.goHarvest(src, false);
            }
            return "wait";
        }
        // Container built (or gone): harvest first. Overflow lands in the
        // container under the creep. Stop only when both the creep and the
        // container are full; after() then builds and repairs nearby with
        // the carried energy.
        const full = !c.store.getFreeCapacity(RESOURCE_ENERGY) && (!cont || !cont.store.getFreeCapacity(RESOURCE_ENERGY));
        if (src.energy && !full) {
            c.goHarvest(src, false);
        } else if (!src.energy && cont && cont.store.energy && c.store.energy <= c.getActiveBodyparts(WORK)) {
            // Source regenerating and the creep nearly empty: top up from the
            // container so idle build/repair has energy to spend.
            c.withdraw(cont, RESOURCE_ENERGY);
        }
        return "wait";
    }

    // Idle work only in the remote itself: on the way there the harvester
    // would otherwise build and repair whatever it passes in the home room.
    after() {
        if (this.pos.roomName !== this.mission.roomName) return;
        const c = this.cc;
        // With nothing to build or repair on a full container: ask the room's
        // manager for a site in reach (metastruct idleSite).
        c.idleNom() || c.idleBuild() || c.idleRepairAny() || idleSite(c);
    }
}
