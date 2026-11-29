import { FlagExtra } from "flag";
import {
    MAXHITS, MetaStructure, MetaManager, MetaMem, PlanLevel, addMemStruct, cleanMem, registerMeta, roomLevel,
} from "metastruct";
import { coordsFromXY, toXY } from "Rewalker";

// "etc": the meta for everything else (18 Nov 2026). Its plan is a list of
// structures adopted by hand, so what was built outside the templates is
// rebuilt by the upkeep, repaired, and counted as planned (MetaManager.purge
// destroys a built structure no meta plans when the room runs out of that
// type). It has no template and its child flag's tile is no anchor: the
// flag (`etc_<genesis>`, or `etc2_<genesis>`...) is a pointer and its
// secondary colour a command, acted on by resume() on every genesis pass
// that walks the children (a CYAN genesis does every tick), after which the
// flag goes back to GREY and the meta is saved (setMeta + save; no genesis
// YELLOW or GREEN is needed):
//
//   YELLOW  adopt every construction site of ours in the room: its type on
//           its tile joins the plan.
//   BLUE    adopt whatever stands under the flag: every buildable structure
//           on the flag's tile that is not another player's, and a site of
//           ours there.
//   RED     forget every structure in the plan (the meta is deleted; the
//           structures stay standing, unplanned).
//
// A structure another meta (or the traffic plan) already plans on that
// tile is left to it. Adopted structures are planned at the room's RCL at
// the time (0 in a room that is not ours), so they are offered from then
// on. Ramparts and walls repair at the RCL table, the rest in full.
//
// draw(): the usual ghost of every planned structure that is not built,
// and a line from the flag to each planned tile (green built, orange not).
const kLineBuilt = "#66dd66";
const kLineGhost = "#ffaa00";

function buildable(stype: string): stype is BuildableStructureConstant {
    return stype in CONSTRUCTION_COST;
}

@registerMeta
export class Meta_etc extends MetaStructure {
    // A genesis YELLOW or BLUE pass: the plan is what the flag's commands
    // made it, so a saved meta is its own replan and a flag without one has
    // nothing to plan yet.
    static plan(f: FlagExtra, man: MetaManager): MetaStructure | null {
        const saved = man.getMeta(f.self);
        if (saved) return new Meta_etc(_.cloneDeep(saved.mem), man);
        f.log("etc: nothing adopted yet; recolour this flag YELLOW (every site of ours) or BLUE (what is under it)");
        return null;
    }

    // The saved meta's memory to add to, or a fresh one for this flag.
    static memFor(f: FlagExtra, man: MetaManager): MetaMem {
        const saved = man.getMeta(f.self);
        const mem = saved ? saved.mem : MetaStructure.makeMem(f);
        mem.color = COLOR_GREY;
        mem.xy = toXY(f.pos);
        return mem;
    }

    // Add `stype` at `xy` unless this plan or another already holds it.
    // Returns what happened, for the log.
    static adopt(mem: MetaMem, man: MetaManager, stype: string, xy: number, lvl: PlanLevel): "added" | "have" | "planned" | "skip" {
        if (!buildable(stype)) return "skip";
        // A road on a terrain wall (a tunnel): setMeta's pruneTerrain would
        // drop it, no meta class has wallRoads yet. Say so here instead.
        if (stype !== STRUCTURE_EXTRACTOR && !Meta_etc.wallRoads) {
            const [x, y] = coordsFromXY(xy);
            if (Game.map.getRoomTerrain(man.name).get(x, y) & TERRAIN_MASK_WALL) return "skip";
        }
        if (_.any(mem.structs[stype]!, xys => _.contains(xys!, xy))) return "have";
        if (_.any(man.planned(), m => m.name !== mem.name && m.hasAny(stype, xy))) return "planned";
        addMemStruct(mem, stype, lvl, xy);
        return "added";
    }

    static resume(f: FlagExtra, man: MetaManager) {
        const cmd = f.secondaryColor;
        if (cmd !== COLOR_YELLOW && cmd !== COLOR_BLUE && cmd !== COLOR_RED) return;
        const roomName = f.pos.roomName;
        const room = Game.rooms[roomName];
        // A copy parked by a genesis BLUE pass would be saved over the
        // result by a GREEN one.
        const newer = f.parent?.memory.newer;
        if (newer) delete newer[f.self];
        if (cmd === COLOR_RED) {
            const saved = man.getMeta(f.self);
            const n = saved ? _.sum(saved.mem.structs, lvls => _.sum(lvls!, xys => xys!.length)) : 0;
            if (saved) {
                man.deleteMeta(saved.name);
                man.save();
            }
            f.log(`etc: forgot ${n} structures`);
            f.setColor(f.color, COLOR_GREY);
            return;
        }
        const lvl = (room ? roomLevel(room) : 0) as PlanLevel;
        const mem = Meta_etc.memFor(f, man);
        const counts: Record<string, number> = {};
        const add = (stype: string, pos: RoomPosition) => {
            const what = Meta_etc.adopt(mem, man, stype, toXY(pos), lvl);
            counts[what] = (counts[what] || 0) + 1;
            if (what === "added") f.log(`etc: adopted ${stype} at ${pos.x},${pos.y} (level ${lvl})`);
        };
        if (cmd === COLOR_YELLOW) {
            // Game.constructionSites: ours, in sight or not.
            for (const site of _.values<ConstructionSite>(Game.constructionSites)) {
                if (site.pos.roomName === roomName) add(site.structureType, site.pos);
            }
        } else if (!room) {
            f.log("etc: BLUE needs vision of", roomName);
        } else {
            for (const s of f.pos.lookFor(LOOK_STRUCTURES)) {
                const owned = s as OwnedStructure;
                if (owned.owner && !owned.my) continue;
                add(s.structureType, s.pos);
            }
            for (const site of f.pos.lookFor(LOOK_CONSTRUCTION_SITES)) {
                if (site.my) add(site.structureType, site.pos);
            }
        }
        f.log(`etc: ${cmd === COLOR_YELLOW ? "sites" : "under the flag"}: added ${counts.added || 0},`,
            `already in the plan ${counts.have || 0}, planned by another meta ${counts.planned || 0}, not buildable ${counts.skip || 0}`);
        if (counts.added) {
            cleanMem(mem);
            man.setMeta(new Meta_etc(mem, man));
            man.save();
        }
        f.setColor(f.color, COLOR_GREY);
    }

    // The flag is a pointer: where it stands and its colour (a command)
    // never make the plan stale.
    check(f: Flag): boolean {
        return f.self === this.mem.name;
    }

    // The child flag of this meta, wherever it stands in the room.
    flag(): Flag | null {
        const genesis = this.manager.memory.name;
        const f = genesis ? Game.flags[`${this.name}_${genesis}`] : undefined;
        return f && f.pos.roomName === this.manager.name ? f : null;
    }

    draw(v: RoomVisual) {
        super.draw(v);
        const f = this.flag();
        if (!f) return;
        const room = Game.rooms[v.roomName];
        const seen = new Set<number>();
        _.forEach(this.mem.structs, (lvls, stype) => _.forEach(lvls!, xys => xys!.forEach(xy => {
            const [x, y] = coordsFromXY(xy);
            const built = !!room && _.any(room.lookForAt(LOOK_STRUCTURES, x, y), s => s.structureType === stype);
            // One line a tile; a tile with anything unbuilt on it draws as a ghost's.
            if (seen.has(xy) && built) return;
            seen.add(xy);
            v.line(f.pos.x, f.pos.y, x, y, {
                color: built ? kLineBuilt : kLineGhost, opacity: 0.4, width: 0.06, lineStyle: built ? undefined : "dashed",
            });
        })));
    }

    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        return this.calcRampWallHits(stype, xy, rcl) || this.calcStructHits(stype, xy, rcl);
    }
}
