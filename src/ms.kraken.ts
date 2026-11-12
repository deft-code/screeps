import { Mission, MissionMemory } from "mission";
import { register, Priority } from "process";
import { getMetaManager } from "metastruct";
import { Meta_kraken, kKrakenHits, kKrakenLevel } from "metakraken";
import { Graffiti } from "job.graffiti";
import { FlagExtra } from "flag";
import { coordsFromXY, toXY } from "Rewalker";
import { walkableFromExits } from "entrances";
import { buildRange } from "creep.build";
import * as debug from "debug";

// The mission's flag: Kraken, else Kraken1, Kraken2, ...
const kFlagName = "Kraken";
// Ticks between "waiting" log lines.
const kLogPace = 100;
// Ticks between counts of the walls still to build or repair.
const kCountPace = 20;
// Ticks between looks at which walls a builder can still get to, when no
// structure was built or lost in between.
const kSealPace = 500;
// Old walls destroyed (and old wall sites removed) per tick after a move.
const kRazePerTick = 10;

interface KrakenMemory extends MissionMemory {
    // Name of the mission's flag (pickFlagName).
    flag?: string
    // Old wall tiles still to clear after the flag moved.
    raze?: number[]
    // Walls of the plan not yet standing at full hits, and when counted.
    left?: number
    counted?: number
    // Walls of the plan missing or under their hits that no creep can get
    // within repair range of (seal): not counted in `left`.
    sealed?: number
    // The last plan's numbers, for status().
    plan?: { walls: number, terrain: number, edge: number, kept: number, claimed: number }
    // Draw the plan every tick (show = true).
    show?: boolean
}

// Wall graffiti (Nov 2026): the kraken of team.ts teamKraken, which only
// ever drew the figure, built for real out of constructed walls.
//
//   createFlagAt('W4N1', 14, 4, 'Kraken', COLOR_RED, COLOR_RED)   // the figure's top left corner
//   scheduleService('Kraken W4N1 W5N1')    // args[1] = the room, args[2] = optional room the graffiti spawns in
//
// The flag (named Kraken, or Kraken1... when that is another mission's; any
// colour but the genesis orange, service purple, team blue and child grey,
// which FlagService removes from a flag with no parent) marks the
// top left corner of the 19 x 22 mask. The mission plans a Meta_kraken
// there (metakraken.ts): a wall on every mask tile that is not terrain
// wall, not beside the room's edge, not within 1 of a source, mineral or
// the controller, and not planned on by another meta. The room's own
// upkeep (ClaimedStrat, MetaManager.run) places the wall sites, three at a
// time, and keeps the walls at 1000 hits (Meta_kraken.maxHits); walls need
// a room of ours at RCL2, which ClaimedRemote (ms.claimedremote.ts) keeps
// for a room with no base in it.
//
// One graffiti (job.graffiti.ts: a WORK, CARRY, MOVE, MOVE pioneer) is
// kept alive while the room is ours at RCL2 or more, holds no armed
// hostile, and a planned wall is missing or under its hits; counted every
// kCountPace ticks. A finished kraken costs nothing but that count.
//
// The figure's inside (the channels of the head) opens only through the
// gaps of its top row. Where terrain closes the tiles above those gaps, as
// the bay north of W4N1's 14,4 does, the inside is cut off once the shell
// stands, and the walls more than 3 tiles from any tile a creep can still
// walk to stay at the hits they had (1 for one never repaired). seal()
// finds them by a flood from the room's exits; they read `sealed:n` in
// status(), are not counted in `left`, keep no graffiti alive, and
// Meta_kraken.maxHits answers Skip for them so no repairer picks one.
//
// Move the flag and the figure moves: the meta is planned again from the
// flag's new tile, and the old walls (and wall sites) on tiles the new
// figure does not use are destroyed, kRazePerTick a tick; walls on tiles
// both figures use stay. A flag taken out of the room, or removed, changes
// nothing: the last plan stands.
//
// windDown() takes the meta (and its sites) away and leaves the walls
// standing. `show = true` draws the plan every tick.
@register
export class Kraken extends Mission {
    get roomName() {
        return this.args[1];
    }

    getRoomName(alias = "") {
        if (alias === "home") return this.args[2] || null;
        return super.getRoomName(alias);
    }

    get kmem(): KrakenMemory {
        return this.memory as KrakenMemory;
    }

    get metaName(): string {
        return `kraken_${this.roomName}`;
    }

    get meta(): Meta_kraken | null {
        return getMetaManager(this.roomName).getMeta(this.metaName) as Meta_kraken | null;
    }

    get flag(): FlagExtra | null {
        const name = this.kmem?.flag;
        return name && (Game.flags[name] as FlagExtra) || null;
    }

    get show(): boolean {
        return !!this.kmem.show;
    }

    set show(on: boolean) {
        if (on) this.kmem.show = true;
        else delete this.kmem.show;
    }

    run(): Priority {
        if (this.windingDown) return super.run();
        this.plan();
        this.raze();
        this.staff();
        if (this.show) this.meta?.draw(new RoomVisual(this.roomName));
        super.run();
        return "normal";
    }

    // Kraken, else Kraken1, Kraken2, ...: a name no other Kraken mission
    // claims (whether its flag exists yet or not), whose flag stands in this
    // room, is adopted; otherwise the first such name no flag has (the flag
    // is then made by hand under that name).
    pickFlagName(): string {
        const claimed = new Set<string>();
        for (const name in Memory.missions) {
            if (name !== this.name && name.startsWith("Kraken ")) {
                const f = (Memory.missions[name] as KrakenMemory).flag;
                if (f) claimed.add(f);
            }
        }
        for (let i = 0; ; i++) {
            const name = i ? kFlagName + i : kFlagName;
            if (claimed.has(name)) continue;
            const flag = Game.flags[name];
            if (!flag) return name;
            if (flag.pos.roomName === this.roomName) return name;
        }
    }

    // Plan the meta where the flag stands, the first time and whenever the
    // flag has moved. Needs the room in view (what to keep clear of).
    plan() {
        const mem = this.kmem;
        const man = getMetaManager(this.roomName);
        const cur = this.meta;
        // No flag under the remembered name, or (before the first plan) one
        // in another room, i.e. another mission's: look again, so a flag
        // made after the mission (or under another free name) is found.
        const had = this.flag;
        if (!had || (!cur && had.pos.roomName !== this.roomName)) mem.flag = this.pickFlagName();
        const flag = this.flag;
        if (!flag || flag.pos.roomName !== this.roomName) {
            if (!cur && Game.time % kLogPace === 0) {
                debug.log(this.name, "waiting for a flag named", mem.flag, "on the figure's top left corner in", this.roomName);
            }
            return;
        }
        if (cur && cur.mem.xy === toXY(flag.pos)) return;
        const room = this.room;
        if (!room) return;

        const keepClear: RoomPosition[] = [
            ...room.find(FIND_SOURCES).map(s => s.pos),
            ...room.find(FIND_MINERALS).map(m => m.pos),
        ];
        if (room.controller) keepClear.push(room.controller.pos);
        const next = Meta_kraken.make(man, this.metaName, flag.pos, keepClear);
        const walls = next.meta.getSites(STRUCTURE_WALL);
        const keep = new Set(walls);
        const old = cur ? cur.getSites(STRUCTURE_WALL) : [];
        mem.raze = _.uniq([...(mem.raze || []), ...old]).filter(xy => !keep.has(xy));
        if (!mem.raze.length) delete mem.raze;
        mem.plan = { walls: walls.length, terrain: next.terrain, edge: next.edge, kept: next.kept, claimed: next.claimed };
        delete mem.counted;
        man.setMeta(next.meta);
        man.save();
        debug.log(this.name, cur ? "moved to" : "planned at", flag.pos, "walls", walls.length, "of", next.tiles,
            "terrain", next.terrain, "edge", next.edge, "kept clear", next.kept, "claimed", next.claimed,
            "old walls to clear", mem.raze?.length || 0);
    }

    // Clear kRazePerTick old tiles a tick: our wall site there is removed,
    // a wall destroyed. A tile another meta plans a wall on is left alone.
    // Waits for the room to be ours and in view (destroy needs both) and
    // free of hostile creeps: destroy() answers ERR_BUSY while any stands
    // there, and a tile dropped from the list on that answer would keep its
    // old wall for good.
    raze() {
        const mem = this.kmem;
        const list = mem.raze;
        if (!list || !list.length) {
            delete mem.raze;
            return;
        }
        const room = this.room;
        if (!room?.controller?.my) return;
        if (room.find(FIND_HOSTILE_CREEPS).length) return;
        const man = getMetaManager(this.roomName);
        for (const xy of list.splice(0, kRazePerTick)) {
            if (_.any(man.planned(), m => m.hasAny(STRUCTURE_WALL, xy))) continue;
            const [x, y] = coordsFromXY(xy);
            for (const site of room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y)) {
                if (site.my && site.structureType === STRUCTURE_WALL) site.remove();
            }
            for (const s of room.lookForAt(LOOK_STRUCTURES, x, y)) {
                if (s.structureType !== STRUCTURE_WALL) continue;
                const err = s.destroy();
                // Hostile power creeps count too: try the tile again later.
                if (err === ERR_BUSY) list.push(xy);
                else if (err !== OK) debug.log(this.name, "destroy of the old wall at", x, y, "failed", err);
            }
        }
        if (!list.length) {
            delete mem.raze;
            debug.log(this.name, "old walls cleared");
        }
    }

    // When seal() last looked, and at how many structures in the room (on
    // the heap: looked at again after a global reset).
    private sealAt = 0;
    private sealStructs = -1;

    // Tell the meta which of its wall tiles no creep can get within build
    // and repair range of: none of the tiles in range is one a creep
    // walking in from an exit can stand on (walkableFromExits). Looked at
    // when the room's structure count has changed since the last look (a
    // wall went up or came down) and every kSealPace ticks. A changed
    // answer drops the room's maxHits cache, which holds the old one.
    seal(room: Room, meta: Meta_kraken) {
        const structs = room.find(FIND_STRUCTURES).length;
        if (this.sealAt && structs === this.sealStructs && Game.time - this.sealAt < kSealPace) return;
        this.sealAt = Game.time;
        this.sealStructs = structs;
        const open = walkableFromExits(room);
        const sealed = meta.getSites(STRUCTURE_WALL).filter(xy => {
            const [x, y] = coordsFromXY(xy);
            const range = buildRange(new RoomPosition(x, y, room.name));
            for (let nx = Math.max(0, x - range); nx <= Math.min(49, x + range); nx++) {
                for (let ny = Math.max(0, y - range); ny <= Math.min(49, y + range); ny++) {
                    if (open[nx * 50 + ny]) return false;
                }
            }
            return true;
        });
        if (!meta.setSealed(sealed)) return;
        getMetaManager(this.roomName).clearHitsCache();
        debug.log(this.name, "walls out of every builder's reach:", sealed.length);
    }

    // Planned walls not standing at kKrakenHits, counted every kCountPace
    // ticks with the room in view (the last count otherwise). A tile with
    // another structure on it (an unplanned road, a later meta's building)
    // never gets its wall (Meta_kraken.findSite), so it is not counted:
    // otherwise the graffiti would be laid for good. Nor is a wall nobody
    // can reach (seal); those are counted apart, in mem.sealed.
    left(): number {
        const mem = this.kmem;
        const room = this.room;
        const meta = this.meta;
        if (!meta) return 0;
        if (!room || (this.sealAt && mem.counted !== undefined && Game.time - mem.counted < kCountPace)) return mem.left || 0;
        this.seal(room, meta);
        const hits = new Map<number, number>();
        const blocked = new Set<number>();
        for (const s of room.find(FIND_STRUCTURES)) {
            if (s.structureType === STRUCTURE_WALL) hits.set(toXY(s.pos), s.hits);
            else if (s.structureType !== STRUCTURE_RAMPART) blocked.add(toXY(s.pos));
        }
        let left = 0;
        let sealed = 0;
        for (const xy of meta.getSites(STRUCTURE_WALL)) {
            if (!hits.has(xy) && blocked.has(xy)) continue;
            if ((hits.get(xy) || 0) >= kKrakenHits) continue;
            if (meta.isSealed(xy)) sealed++;
            else left++;
        }
        mem.left = left;
        if (sealed) mem.sealed = sealed;
        else delete mem.sealed;
        mem.counted = Game.time;
        return left;
    }

    // One graffiti while there is a wall to build or repair in a room that
    // can hold walls.
    staff() {
        const room = this.room;
        const ctrl = room?.controller;
        if (!room || !ctrl?.my || ctrl.level < kKrakenLevel) return null;
        if (room.hostiles.length) return null;
        if (!this.left()) return null;
        return this.nJobs(Graffiti, 1);
    }

    // The meta goes with the mission (nothing places or repairs the walls
    // any more); the walls already built stay.
    removeMeta() {
        const man = getMetaManager(this.roomName);
        const meta = this.meta;
        if (!meta) return;
        const room = this.room;
        if (room) {
            for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) {
                if (site.structureType === STRUCTURE_WALL && meta.hasAny(STRUCTURE_WALL, toXY(site.pos))) site.remove();
            }
        }
        man.deleteMeta(meta.name);
        man.save();
        debug.log(this.name, "removed meta", meta.name);
    }

    windDown() {
        super.windDown();
        this.removeMeta();
    }

    status(): string {
        const mem = this.kmem;
        if (!mem) return super.status();
        const flag = this.flag;
        const where = flag ? `${flag.name}@${flag.pos.roomName === this.roomName ? `${flag.pos.x},${flag.pos.y}` : flag.pos.roomName}` : `none(${mem.flag || kFlagName})`;
        const p = mem.plan;
        const plan = p
            ? ` walls:${p.walls}/${p.walls + p.terrain + p.edge + p.kept + p.claimed} terrain:${p.terrain} edge:${p.edge} kept:${p.kept} claimed:${p.claimed} left:${mem.left ?? "?"}`
            : " unplanned";
        const ctrl = this.room?.controller;
        const rcl = ctrl?.my ? (ctrl.level < kKrakenLevel ? ` rcl:${ctrl.level}<${kKrakenLevel}` : "") : " room-not-ours";
        const raze = mem.raze?.length ? ` raze:${mem.raze.length}` : "";
        const sealed = mem.sealed ? ` sealed:${mem.sealed}` : "";
        return super.status() + ` flag:${where}${plan}${sealed}${raze}${rcl}`;
    }
}
