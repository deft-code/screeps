import { Mission, MissionMemory } from "mission";
import { register, Priority } from "process";
import { Skhunter } from "job.skhunter";
import { Skvulture } from "job.skvulture";
import { Skharvester } from "job.skharvester";
import { Sktrucker } from "job.sktrucker";
import { Prospector, ProspectMission, wantProspector } from "job.prospector";
import { Scout } from "job.scout";
import { Wolf } from "job.wolf";
import { Guard } from "job.guard";
import { HarvestMission } from "job.harvester";
import { getMetaManager, MetaStructure } from "metastruct";
import { Meta_rsrc } from "metaremote";
import * as debug from "debug";
import { theRadar } from "radar";
import { sectorCore } from "reactor";
import { roomToCoord, roomFromCoord, roomKind, Kind, RoomIntel } from "intel";

// Source Keeper farm: "SkFarm <room> <home>". One Skhunter (job.skhunter.ts)
// spawned in the home room walks to the keeper room and kills its Source
// Keepers one at a time; one Skvulture (job.skvulture.ts) follows it and
// hauls the piles and tombstones home; kHarvesters Skharvesters
// (job.skharvester.ts) mine the sources from the rsrc metas below, and
// Sktruckers (job.sktrucker.ts) carry their containers home, as many as
// there are containers holding kTruckEnergy or more, none laid while an
// armed non-keeper enemy is in the room, and the eggs already laid dropped
// (threatened: the ones alive carry their load home and wait there, and a
// new one would only join them; since 12 Nov 2026). Each is
// paced (paceNJobs(x, n, kPace): n at a time, one egg per kPace / (n+1)
// ticks while under that), so a death is replaced at the next rate tick
// rather than keeping the spawn busy; kPace is a lifetime less the spawn and
// walk, so the next one lands as the last dies. Harvesting the
// freed sources comes in a later step. Without vision of the keeper room
// one Scout (job.scout.ts, from the home room) parks there, as Farm does,
// so status() and the next steps can read the room.
//
// Core hold: while an invader core in the farm room itself is deployed or
// deploys within kCoreHold ticks (coreWithin: by sight, else intel), no
// creep of any role is laid but a scout, at most one per kHeldScoutPace
// ticks and only without vision; every other unhatched egg is dropped and
// the living creeps work on. status() shows it as held:<room>.
//
// With vision it works out a standing spot for each source and mineral:
// the walkable tile beside it with the greatest Manhattan distance from
// the nearest keeper lair (spots). They live on the mission instance only
// (computed once per global reset, never in Memory); status() lists them.
//
// Each source spot becomes an rsrc meta (Meta_rsrc, metaremote.ts: the
// container on the spot, targetid() the source) in the room's MetaManager
// (ensureMetas, whenever a source has none or its spot moved), which is
// what Skharvesters (job.skharvester.ts) claim through sourceMetas().
// windDown() deletes them again and drops their container sites.
//
//   scheduleService('SkFarm W25S6 W25S7')   // args[1]=keeper room, args[2]=home room (spawns)
//
// The mineral: one Prospector (job.prospector.ts) per kPace, on the mineral
// spot, while the room is visible with no armed non-keeper enemy, a Source
// Keeper tombstone lies within kTombRange of the mineral (its keeper is
// dead, so the spot is clear for a while; a room without lairs needs none)
// and the home room's storage and terminal hold under 50k of it
// (job.prospector.ts wantProspector, shared with Reactor).
// One hunter and one vulture egg each, and kHarvesters harvester eggs, per
// this many ticks.
const kPace = 1450;
const kHarvesters = 3;
// A container holding this much energy earns a trucker in the pace count.
const kTruckEnergy = 500;
// Wolves kept alive (nJobs) while a healer invader is in the room.
const kHealerWolves = 2;

interface SkFarmMemory extends MissionMemory {
    // Set by `harvesting = false`: no skharvester or sktrucker eggs.
    noharvest?: boolean
    // Set by `invaderless = true`: watch the sector's keeper rooms for an
    // invader core and lay no skharvesters while one is deploying soon or
    // deployed (see coreThreat).
    invaderless?: boolean
}

// An invader core deploying within this many ticks (or already deployed)
// stops the skharvesters while `invaderless` is set.
const kCoreDeploy = 3000;
// ...and within this many in the farm room itself, every role but the
// scout, `invaderless` or not.
const kCoreHold = 1500;
// One scout egg per this many ticks while the core hold is on.
const kHeldScoutPace = 3000;

interface SkSpot {
    // What is mined there and where it is.
    kind: "source" | "mineral"
    id: Id<Source> | Id<Mineral>
    pos: RoomPosition
    // The lair the spot keeps away from, and how far (Manhattan).
    lair: RoomPosition
    dist: number
}

// Walkable tiles beside `pos` (terrain only: structures come and go).
function neighbours(pos: RoomPosition): RoomPosition[] {
    const terrain = Game.map.getRoomTerrain(pos.roomName);
    const out: RoomPosition[] = [];
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (!dx && !dy) continue;
            const x = pos.x + dx;
            const y = pos.y + dy;
            if (x < 1 || x > 48 || y < 1 || y > 48) continue;
            if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
            out.push(new RoomPosition(x, y, pos.roomName));
        }
    }
    return out;
}

function manhattan(a: RoomPosition, b: RoomPosition): number {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

@register
export class SkFarm extends Mission implements HarvestMission, ProspectMission {
    get roomName() {
        return this.args[1];
    }

    get mem(): SkFarmMemory {
        return this.memory as SkFarmMemory;
    }

    // Console toggle: lay skharvesters and sktruckers (the default) or not.
    // Persisted in mission memory (noharvest); the living ones work on.
    //   getService('SkFarm W25S6 W25S7').harvesting = false
    get harvesting(): boolean {
        return !this.mem.noharvest;
    }

    set harvesting(on: boolean) {
        if (on) {
            delete this.mem.noharvest;
        } else {
            this.mem.noharvest = true;
            // Drop the harvester and trucker eggs already laid; every other role's stay.
            const others = _.uniq(this.eggs.map(e => e.role)).filter(r => r !== "skharvester" && r !== "sktrucker");
            this.purgeEggs(others);
        }
        debug.log(this.name, "harvesting", on ? "on" : "off");
    }

    // Console toggle, persisted: with it on, the sector's keeper rooms (not
    // the core room) are asked of the radar as background every tick, and
    // skharvesters are not laid while coreThreat holds. Sktruckers keep
    // their own gate (a container holding kTruckEnergy), so they stop by
    // themselves once the containers are emptied.
    //   getService('SkFarm W25S6 W25S7').invaderless = true
    get invaderless(): boolean {
        return !!this.mem.invaderless;
    }

    set invaderless(on: boolean) {
        if (on) this.mem.invaderless = true;
        else delete this.mem.invaderless;
        debug.log(this.name, "invaderless", on ? "on" : "off");
    }

    // The eight Source Keeper rooms around the farm's sector core.
    get skRooms(): string[] {
        const core = sectorCore(this.roomName);
        if (!core) return [];
        const [cx, cy] = roomToCoord(core);
        const rooms: string[] = [];
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (!dx && !dy) continue;
                const name = roomFromCoord(cx + dx, cy + dy);
                if (roomKind(name) === Kind.SourceKeeper) rooms.push(name);
            }
        }
        return rooms;
    }

    // An invader core in one of `rooms` that is deployed or deploys within
    // `ticks`: by sight where there is vision, else by intel, which only
    // records deployed cores. The room it is in, or null.
    coreWithin(rooms: string[], ticks: number): string | null {
        for (const name of rooms) {
            const room = Game.rooms[name];
            if (room) {
                const core = _.first(room.findStructs(STRUCTURE_INVADER_CORE)) as StructureInvaderCore | undefined;
                if (core && (core.ticksToDeploy === undefined || core.ticksToDeploy < ticks)) return name;
            } else if ((RoomIntel.get(name)?.coreLvl || 0) > 0) {
                return name;
            }
        }
        return null;
    }

    // The core anywhere in the sector's keeper rooms that stops the
    // skharvesters (with `invaderless`).
    get coreThreat(): string | null {
        return this.coreWithin(this.skRooms, kCoreDeploy);
    }

    // The core in the farm room itself that stops the hunters and vultures.
    get coreHold(): string | null {
        return this.coreWithin([this.roomName], kCoreHold);
    }

    getRoomName(alias = "") {
        if (alias === "home") return this.args[2] || null;
        return super.getRoomName(alias);
    }

    // The standing spots, computed on first use with vision (heap only).
    private _spots: SkSpot[] | null = null;

    get spots(): SkSpot[] {
        if (this._spots) return this._spots;
        const room = this.room;
        if (!room) return [];
        const lairs = room.findStructs(STRUCTURE_KEEPER_LAIR) as StructureKeeperLair[];
        if (!lairs.length) return [];
        const spots: SkSpot[] = [];
        const targets: (Source | Mineral)[] = [...room.find(FIND_SOURCES), ...room.find(FIND_MINERALS)];
        for (const t of targets) {
            const lair = _.min(lairs, l => l.pos.getRangeTo(t)) as StructureKeeperLair;
            const tiles = neighbours(t.pos);
            if (!tiles.length) continue;
            const pos = _.max(tiles, p => manhattan(p, lair.pos)) as RoomPosition;
            spots.push({
                kind: t instanceof Source ? "source" : "mineral",
                id: t.id,
                pos,
                lair: lair.pos,
                dist: manhattan(pos, lair.pos),
            });
        }
        this._spots = spots;
        return spots;
    }

    // The rsrc metas for the source spots, made or moved as needed.
    ensureMetas() {
        const room = this.room;
        if (!room) return;
        const man = getMetaManager(this.roomName);
        let dirty = false;
        for (const s of this.spots) {
            if (s.kind !== "source") continue;
            const src = Game.getObjectById(s.id as Id<Source>);
            if (!src) continue;
            const name = `rsrc_${src.pos.xy}`;
            const have = man.getMeta(name);
            if (have && have.myspot === s.pos.xy) continue;
            man.setMeta(Meta_rsrc.make(man, src, s.pos));
            debug.log(this.name, have ? "moved" : "made", name, "at", s.pos);
            dirty = true;
        }
        if (dirty) man.save();
    }

    // The Prospector's standing tile (ProspectMission): the mineral spot.
    mineralSpot(): RoomPosition | null {
        return _.find(this.spots, s => s.kind === "mineral")?.pos || null;
    }

    // One prospector per kPace while the mineral is worth sending for
    // (job.prospector.ts wantProspector: no armed non-keeper enemy, a keeper
    // tombstone within 5 of the mineral, home under 50k of it).
    prospect() {
        const room = this.room;
        if (room && wantProspector(room, this.getRoom("home"))) this.paceNJobs(Prospector, 1, kPace);
    }

    // An armed enemy other than a Source Keeper in the room (invaders, other
    // players): no harvester is laid while one is there, since a fresh one
    // would walk into the fight to flee it again.
    get threatened(): boolean {
        return _.any(this.room?.hostiles || [], h => !h.keeper);
    }

    // Invader creeps (the NPC) in the room with a HEAL part.
    healerInvaders(): Creep[] {
        return (this.room?.enemies || []).filter(e =>
            !e.keeper && e.owner.username === "Invader" && e.getActiveBodyparts(HEAL) > 0);
    }

    // A wave with healers outlasts the hunter's one-at-a-time fight: keep
    // kHealerWolves Wolves (job.wolf.ts, melee, keepers left alone) alive
    // while a healer invader is in the room (until 12 Oct 2026 only an
    // XLHO2-boosted one counted). nJobs, so a wolf that dies is replaced at
    // once; nothing is laid once the wave is gone.
    wolves() {
        if (this.healerInvaders().length) this.nJobs(Wolf, kHealerWolves);
    }

    // One Guard (job.guard.ts, ranged skirmisher; it leaves keepers alone)
    // from home while an armed non-keeper enemy is in the room.
    guard() {
        if (this.threatened) this.nJobs(Guard, 1);
    }

    // The metas the Skharvesters claim (HarvestMission).
    sourceMetas(): MetaStructure[] {
        const man = getMetaManager(this.roomName);
        return _.compact(this.spots.filter(s => s.kind === "source")
            .map(s => man.getMeta(`rsrc_${Game.getObjectById(s.id as Id<Source>)?.pos.xy}`))) as MetaStructure[];
    }

    // The containers standing on the source spots (the harvesters' drops).
    containers(): StructureContainer[] {
        const room = this.room;
        if (!room) return [];
        return _.compact(this.sourceMetas().map(m => _.find(room.unpackPos(m.myspot).lookFor(LOOK_STRUCTURES),
            s => s.structureType === STRUCTURE_CONTAINER))) as StructureContainer[];
    }

    // Drop the metas and their container sites on the way out.
    removeMetas() {
        const man = getMetaManager(this.roomName);
        const room = this.room;
        for (const meta of man.metas.filter(m => /^rsrc_/.test(m.name))) {
            if (room) {
                for (const xy of meta.getSites(STRUCTURE_CONTAINER)) {
                    for (const site of room.unpackPos(xy).lookFor(LOOK_CONSTRUCTION_SITES)) {
                        if (site.my && site.structureType === STRUCTURE_CONTAINER) site.remove();
                    }
                }
            }
            man.deleteMeta(meta.name);
        }
        man.save();
    }

    windDown() {
        this.removeMetas();
        super.windDown();
    }

    run(): Priority {
        if (this.windingDown) return super.run();
        const held = this.coreHold;
        if (!this.room) {
            if (held) this.paceJobs(Scout, kHeldScoutPace);
            else this.nJobs(Scout, 1);
        }
        this.ensureMetas();
        let coreThreat: string | null = null;
        if (this.invaderless) {
            theRadar.observeBackground(...this.skRooms);
            coreThreat = this.coreThreat;
        }
        if (held) {
            // Drop every egg already laid but the scout's.
            if (_.any(this.eggs, e => e.role !== "scout")) this.purgeEggs(["scout"]);
            super.run();
            return "normal";
        }
        this.paceNJobs(Skhunter, 1, kPace);
        this.paceNJobs(Skvulture, 1, kPace);
        if (this.harvesting) {
            if (!this.threatened && !coreThreat) this.paceNJobs(Skharvester, kHarvesters, kPace);
            if (!this.threatened) {
                this.paceNJobs(Sktrucker, this.containers().filter(k => k.store.energy >= kTruckEnergy).length, kPace);
            } else if (_.any(this.eggs, e => e.role === "sktrucker")) {
                // The trucker eggs already laid go; every other role's stay.
                this.purgeEggs(_.uniq(this.eggs.map(e => e.role)).filter(r => r !== "sktrucker"));
            }
        }
        this.prospect();
        this.wolves();
        this.guard();
        super.run();
        return "normal";
    }

    // Keepers alive in the farm room and the hits of the hunter's target,
    // or no vision.
    status(): string {
        const room = this.room;
        const hold = this.coreHold;
        const harvest = (this.harvesting ? "" : " harvesting:off") +
            (this.invaderless ? ` invaderless core:${this.coreThreat || "none"}` : "") +
            (hold ? ` held:${hold}` : "");
        if (!room) return super.status() + harvest + " no vision";
        const keepers = (room.enemies || []).filter(e => e.keeper);
        const spots = this.spots.map(s => `${s.kind[0]}@${s.pos.x},${s.pos.y}:${s.dist}`).join(" ");
        return super.status() + harvest + ` keepers:${keepers.length}` + (keepers.length ? ` top:${_.max(keepers.map(k => k.hits))}` : "") + ` spots:${spots || "-"}`;
    }
}
