import { Mission } from "mission";
import { MyCreep, taskbroken, Task2Ret } from "mycreep";
import { Service } from "process";
import { defaultRewalker, fromXY, Rewalker } from "Rewalker";
import { edgeTile, roomEntrances } from "entrances";
import { healPick, hurtFriendlies, isFighter } from "heal";
import { closeSpawns } from "spawnold";
import { averseHold, averseStep } from "averse";
import { walkRoom, walkTo } from "mybasecreep";
import type { AverseSpec } from "Rewalker";

// evacuate(): the armed creeps a civilian leaves a room for (not keepers).
const kEvacAverse: AverseSpec = Object.freeze({ keepers: false });
// evacExit: how near a step of the way out an armed creep may get before
// the way counts as lost, and the ticks an answer is kept.
const kEvacReach = 4;
const kEvacKeep = 3;
// A load this small is dropped by an evacuating harvester (evacuate).
const kShedLoad = 100;
// A cut-off civilian runs for home once an armed creep is this near.
const kCutRun = 20;
// An exit tile this near is walked onto before anything else (exitDash).
const kExitDash = 3;
// Ticks a creep that dashed out holds on the far side at most.
// An armed creep that is no keeper was seen in `room` lately (strat.init's
// Memory.rooms[x].armedAt: 5 ticks in sight, the blind hold without).
function armedRoom(room: string): boolean {
    const at = Memory.rooms[room]?.armedAt;
    return at !== undefined && Game.time - at <= (Game.rooms[room] ? 5 : kBlindHold);
}

// Holders move inward while this near a room edge (clearEdge).
const kEdgeClear = 3;
const kDashHold = 600;
// A civilian holds outside a mission room it cannot see for this long after
// an armed creep was last seen there (Memory.rooms[x].armedSeen).
export const kBlindHold = 200;

declare global {
    interface RoomMemory {
        // Tick an armed non-keeper creep was last seen in the room by a
        // civilian of a mission there (JobCreep.evacuate / holdOutside).
        armedSeen?: number
    }
}

interface HasPos {
    pos: RoomPosition
}

declare global {
    interface CreepMemory {
        // Unloading at home: set by unloadLatch, cleared once empty.
        unload?: boolean
        // Home container being carried to while home has no storage/terminal space.
        dropid?: Id<StructureContainer>
        // Hurt friendly being healed (pickHurt), cleared once healed or gone.
        healid?: Id<Creep>
    }
}

// pickHurt looks this far for a hurt friendly before searching the room:
// rangedHeal reach.
const kHealRange = 3;

type UnloadStore = StructureStorage | StructureTerminal | StructureContainer;

export class JobCreep extends MyCreep {
    get mission(): Mission {
        return Service.getType<Mission>(this.memory.mission)!; 
    }
    eggRun() {}

    // The room this creep calls home: the mission's "home" room, else its
    // "spawn" room, else the room of the spawn it came from (memory.nest,
    // "egg" until it hatches), else any spawn's room, picked at random (a
    // mission such as Once names neither; an egg then spawns anywhere and
    // the nest answers from then on). Never null: a job that needs to know
    // whether the mission names a home asks mission.getRoomName("home").
    get homeName(): string {
        const mission = this.mission;
        const named = mission?.getRoomName("home") || mission?.getRoomName("spawn");
        if (named) return named;
        const nest = Game.spawns[this.memory.nest];
        if (nest) return nest.room.name;
        return _.sample(Game.spawns).room.name;
    }

    moveRoom(roomName: string = "", xy = 2525, range = 20): Task2Ret {
        return this.movePos(fromXY(xy, roomName || this.mission.roomName), range);
    }

    moveTargetRoom(target: HasPos | null): Task2Ret {
        if (!target) return "start";
        const x = this.pos.x;
        const y = this.pos.y;
        if (target.pos.roomName === this.pos.roomName) {
            this.stepOffEdge();
            this.dlog('moveRoom done');
            return "start";
        }

        const ox = target.pos.x;
        const oy = target.pos.y;
        const range = Math.max(1, Math.min(ox, oy, 49 - ox, 49 - oy) - 1);
        return this.moveTarget(target, range);
    }

    // A civilian on its way to the mission room holds where it stands while
    // an armed creep that is no keeper is in sight there (2 Dec 2026: an
    // NPC Invader in E6N8 killed a harvester on its way in and shot up two
    // truckers that walked back in before the guard came). True while it
    // holds.
    holdOutside(): boolean {
        const dest = this.mission?.roomName;
        if (!dest || this.pos.roomName === dest) return false;
        // A room on the way that is not the mission room holds it too: a
        // reserver bound for E9N8 walked into E9N9 during that room's raid
        // and died there (tick 140000, 5 Dec 2026). Memory.rooms[x].armedAt
        // is strat.init's last sight of an armed creep that is no keeper
        // (as routewatch.gated reads it: 5 ticks in sight, 200 blind).
        const next = defaultRewalker().getRoute(this.pos.roomName, dest)[1];
        if (next && next !== dest && !_.any(this.c.room.hostiles, h => !h.keeper)) {
            const at = Memory.rooms[next]?.armedAt;
            if (at !== undefined && Game.time - at <= (Game.rooms[next] ? 5 : kBlindHold)) {
                this.dlog("holding short of", next, ": armed creep there");
                this.clearEdge();
                return true;
            }
        }
        const room = Game.rooms[dest];
        // Blind, it holds too for kBlindHold ticks after the last sight of
        // one: the room went out of sight the tick the last civilian left
        // it, and a harvester and two reservers walked back in, out and in
        // again on the border until the Invader reached them (E6N8, tick
        // 37241, 2 Dec 2026). The guard or the scout brings sight back.
        const mem = Memory.rooms[dest];
        if (room) {
            if (!_.any(room.hostiles, h => !h.keeper)) {
                if (mem?.armedSeen) delete mem.armedSeen;
                return false;
            }
            room.memory.armedSeen = Game.time;
        } else if (!mem?.armedSeen || Game.time - mem.armedSeen > kBlindHold) {
            return false;
        }
        this.dlog("holding outside", dest, ": armed creep there");
        this.clearEdge();
        return true;
    }

    // A civilian in the mission room, away from home, leaves it while an
    // armed creep that is no keeper is there (2 Dec 2026: the third Invader
    // killed two harvesters, a trucker and a reserver in E5N7 one by one
    // over 100 ticks; each fled three tiles, fleeHostiles, and stood). In
    // reach of one it takes a flee step (averse.ts), else it walks home
    // round them; outside, holdOutside keeps it there. True while it does.
    //
    // `anyExit` (a job that follows with holdOutside: Harvester, Reserver):
    // when the armed creeps would be at the way home before this creep, it
    // leaves by the nearest exit it reaches first instead and waits in that
    // room (evacExit). A harvester at E5N7's far source set out for the
    // home exit across the room, was cut off by an Invader that came in by
    // the south one and was run down (tick 51452, 2 Dec 2026); the north
    // exit was 13 tiles away.
    evacuate(anyExit = false): boolean {
        const dest = this.mission?.roomName;
        if (!dest) return false;
        const home = this.homeName;
        const here = this.pos.roomName;
        const armed = _.any(this.c.room.hostiles, h => !h.keeper);
        // Any room away from home is left the same way, not the mission
        // room alone: three civilians holding in E8N9 beyond E9N9's raid
        // stood there when a second Invader came into E8N9, and all three
        // died (tick 152651, 6 Dec 2026).
        if (here !== dest && (!armed || here === home)) return this.dashHold(dest);
        if (home === here || !armed) return false;
        if (here === dest) this.c.room.memory.armedSeen = Game.time;
        this.dlog("evacuating", here);
        // A harvester or reserver holds beyond whichever exit it leaves by
        // (dashHold), the home one too: one that walked out E9N9's home exit
        // stood on the border tile and was shot down to 356 from inside
        // (tick 126885, 5 Dec 2026). Truckers and farmers walk on home.
        if (anyExit) this.dashedAt = Game.time;
        // A harvester runs empty: its 50 energy is a seventh heavy part,
        // one tile every two ticks on a road in place of one a tick. One
        // ran E5N7's road with an Invader a tile behind for 55 ticks and
        // died a tile short of the exit (tick 142161, 5 Dec 2026).
        // Into the container beside it when there is one with room, else
        // on the ground.
        if (anyExit && this.c.store.getUsedCapacity() > 0 && this.c.store.getUsedCapacity() <= kShedLoad) {
            const cont = _.find(this.pos.findInRange(FIND_STRUCTURES, 1),
                s => s.structureType === STRUCTURE_CONTAINER && (s as StructureContainer).store.getFreeCapacity(RESOURCE_ENERGY) > 0) as StructureContainer | undefined;
            const amount = this.c.store.energy;
            if (cont && amount) {
                this.c.transfer(cont, RESOURCE_ENERGY, Math.min(amount, cont.store.getFreeCapacity(RESOURCE_ENERGY)));
            } else {
                for (const res of Object.keys(this.c.store) as ResourceConstant[]) {
                    if (this.c.drop(res) === OK) break;
                }
            }
        }
        if (this.exitDash()) return true;
        if (averseStep(this, kEvacAverse) === "flee") return true;
        const exit = anyExit ? this.evacExit(here, home) : "home";
        if (!exit) {
            // Cut off from every exit: stay away where it stands, not a
            // walk home past them. An Invader idle by E5N7's home exit
            // left a harvester ten tiles off alone for 50 ticks and killed
            // it in 8 when it made for that exit (tick 76504, 3 Dec 2026).
            // Holding ends when one comes for it: from kCutRun it runs
            // for home round them while it still has the lead, not from
            // the tile beside it (the same harvester stood until the
            // Invader was adjacent).
            const near = this.pos.findClosestByRange(_.filter(this.c.room.hostiles, h => !h.keeper));
            if (near && this.pos.getRangeTo(near) <= kCutRun) {
                // For the exit it has the most lead to, home's or not: a
                // harvester at E9N8's south source ran for the way home,
                // north, into the Invader coming down it, with the south
                // exit 18 tiles behind it (tick 166255, 6 Dec 2026).
                const tile = this.evacBest(here);
                this.dlog("cut off, running from", near, "to", tile);
                const run = tile
                    ? (this.pos.isEqualTo(tile) ? OK : walkTo(this, tile, 0, { ...this.walkOpts(), averse: kEvacAverse }))
                    : walkRoom(this, home, 20, { ...this.walkOpts(), averse: kEvacAverse });
                if (run < 0) averseHold(this, kEvacAverse);
                return true;
            }
            this.dlog("cut off, holding");
            averseHold(this, kEvacAverse);
            return true;
        }
        if (exit !== "home") {
            this.dlog("evacuating by", exit);
            if (this.pos.isEqualTo(exit)) return true;
            const err = walkTo(this, exit, 0, { ...this.walkOpts(), averse: kEvacAverse });
            if (err < 0) averseHold(this, kEvacAverse);
            return true;
        }
        const ret = walkRoom(this, home, 20, { ...this.walkOpts(), averse: kEvacAverse });
        if (ret < 0) averseHold(this, kEvacAverse);
        return true;
    }

    // Out by exitDash, in the room beyond: stay there, off the border, while
    // the mission room still has its armed creep (in sight: one is there;
    // blind: one was seen within kBlindHold). Without this the job's own
    // retreat walked the creep home, which from a side room is back through
    // the exit it left by: two harvesters went out E9N8's south exit and
    // died on that border (tick 125689, 5 Dec 2026).
    dashedAt?: number;
    dashHold(dest: string): boolean {
        if (this.dashedAt === undefined || Game.time - this.dashedAt > kDashHold) return false;
        // It followed over the border: the job's own flight takes over.
        if (_.any(this.c.room.hostiles, h => !h.keeper)) return false;
        const room = Game.rooms[dest];
        const seen = Memory.rooms[dest]?.armedSeen;
        const armed = room ? _.any(room.hostiles, h => !h.keeper)
            : seen !== undefined && Game.time - seen <= kBlindHold;
        if (!armed) {
            delete this.dashedAt;
            return false;
        }
        this.dlog("holding beyond the exit of", dest);
        this.clearEdge();
        return true;
    }

    // An exit tile within kExitDash is taken at once, ahead of any flee
    // step: the flee search stays inside the room (averse.ts), and two
    // harvesters in E9N8 ran along the south edge one tile from the exit
    // with an Invader beside them until it killed both (tick 120823, 5 Dec
    // 2026). Not into a keeper room or one somebody else holds. True
    // while it walks there or stands on the tile (it crosses next tick,
    // and holdOutside keeps it on the other side).
    exitDash(): boolean {
        const c = this.c;
        const exit = c.pos.findClosestByRange(FIND_EXIT);
        if (!exit || c.pos.getRangeTo(exit) > kExitDash) return false;
        const dir = exit.x === 0 ? LEFT : exit.x === 49 ? RIGHT : exit.y === 0 ? TOP : BOTTOM;
        const to = (Game.map.describeExits(c.pos.roomName) || {})[dir];
        if (!to || defaultRewalker()._getRoomCost(to) >= Rewalker.routeCost.hostileReserved) return false;
        if (armedRoom(to)) return false;
        this.dlog("evacuating by the exit beside it", exit);
        this.dashedAt = Game.time;
        if (c.pos.isEqualTo(exit)) return true;
        return walkTo(this, exit, 0, this.walkOpts()) >= 0;
    }

    // The exit tile to leave `dest` by when the way home is lost: "home"
    // while this creep reaches an exit toward home before any armed creep
    // does (the walk home stands), else the nearest tile of another
    // entrance it reaches first, or null when there is none. Reaching
    // first: the hostile's range to the tile over this creep's range times
    // its ticks per plain tile. Entrances into keeper rooms and rooms
    // someone else holds are left out.
    //
    // The range test is the cheap filter; an exit that passes it is then
    // walked (evacClear): the planned path, a tick count per step from the
    // tile under it, and no armed creep able to be within kEvacReach of a
    // step by the time this creep is on it. E5N7's far source is 32 from
    // the home edge by range, but its road runs south-west first, into
    // the Invader that came in by the south exit 38 away (harvester2,
    // tick 85798, 3 Dec 2026). The answer is kept kEvacKeep ticks.
    evacMemo?: { t: number, exit: RoomPosition | "home" | null };
    evacExit(dest: string, home: string): RoomPosition | "home" | null {
        const memo = this.evacMemo;
        if (memo && Game.time - memo.t < kEvacKeep) return memo.exit;
        const exit = this.evacExitNow(dest, home);
        this.evacMemo = { t: Game.time, exit };
        return exit;
    }

    // True when no armed creep can be within kEvacReach of a step of the
    // walk to `tile` by the time this creep stands on it.
    evacClear(tile: RoomPosition, foes: Creep[], heavy: number, moves: number): boolean {
        const c = this.c;
        const plan = defaultRewalker().planBetween(c.pos, tile, 0, "road");
        if (plan.incomplete || !plan.path.length) return false;
        const terrain = Game.map.getRoomTerrain(c.pos.roomName);
        let ticks = 0;
        for (const step of plan.path) {
            if (step.roomName !== c.pos.roomName) break;
            const road = _.any(step.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_ROAD);
            const k = road ? 1 : terrain.get(step.x, step.y) === TERRAIN_MASK_SWAMP ? 10 : 2;
            ticks += Math.max(1, Math.ceil(heavy * k / (2 * moves)));
            if (_.any(foes, f => f.pos.getRangeTo(step) <= ticks + kEvacReach)) return false;
        }
        return true;
    }

    // The exit tile of `room` this creep has the most lead to over the armed
    // creeps there (their range to the tile less its own, at its pace), or
    // null with no usable exit. Keeper rooms, rooms someone else holds and
    // rooms with a raid of their own are left out. No clearance test: this
    // is for a creep that has none (evacuate's cut-off run).
    evacBest(room: string): RoomPosition | null {
        const c = this.c;
        const foes = c.room.hostiles.filter(h => !h.keeper);
        const moves = c.getActiveBodyparts(MOVE) || 1;
        const heavy = _.sum(c.body, p => p.type === MOVE || p.type === CARRY ? 0 : 1);
        const pace = Math.max(1, Math.ceil(heavy / moves));
        const exits = Game.map.describeExits(room) || {};
        const kDir = { top: TOP, right: RIGHT, bottom: BOTTOM, left: LEFT };
        const rw = defaultRewalker();
        let best: RoomPosition | null = null;
        let bestLead = -Infinity;
        for (const e of roomEntrances(room)) {
            const to = exits[kDir[e.dir]];
            if (!to || armedRoom(to)) continue;
            if (rw._getRoomCost(to) >= Rewalker.routeCost.hostileReserved) continue;
            const along = e.dir === "top" || e.dir === "bottom" ? c.pos.x : c.pos.y;
            const tile = edgeTile(e.dir, Math.min(e.to, Math.max(e.from, along)), room);
            const lead = (_.min(foes.map(f => f.pos.getRangeTo(tile))) ?? 50) - c.pos.getRangeTo(tile) * pace;
            if (lead > bestLead) {
                best = tile;
                bestLead = lead;
            }
        }
        return best;
    }

    evacExitNow(dest: string, home: string): RoomPosition | "home" | null {
        const c = this.c;
        const foes = c.room.hostiles.filter(h => !h.keeper);
        const moves = c.getActiveBodyparts(MOVE);
        if (!moves) return "home";
        const loaded = c.store.getUsedCapacity() > kShedLoad;
        const heavy = _.sum(c.body, p => p.type === MOVE || (p.type === CARRY && !loaded) ? 0 : 1);
        const pace = Math.max(1, Math.ceil(heavy / (2 * moves)));
        const rw = defaultRewalker();
        const next = rw.getRoute(dest, home)[1];
        const exits = Game.map.describeExits(dest) || {};
        const kDir = { top: TOP, right: RIGHT, bottom: BOTTOM, left: LEFT };
        let best: RoomPosition | null = null;
        let bestRange = Infinity;
        for (const e of roomEntrances(dest)) {
            const to = exits[kDir[e.dir]];
            if (!to) continue;
            const along = e.dir === "top" || e.dir === "bottom" ? c.pos.x : c.pos.y;
            // Never out into another raid.
            if (armedRoom(to)) continue;
            const tile = edgeTile(e.dir, Math.min(e.to, Math.max(e.from, along)), dest);
            const mine = c.pos.getRangeTo(tile);
            const first = _.all(foes, f => f.pos.getRangeTo(tile) > mine * pace);
            if (to === next) {
                if (first && this.evacClear(tile, foes, heavy, moves)) return "home";
                continue;
            }
            if (!first || mine >= bestRange) continue;
            if (rw._getRoomCost(to) >= Rewalker.routeCost.hostileReserved) continue;
            if (!this.evacClear(tile, foes, heavy, moves)) continue;
            best = tile;
            bestRange = mine;
        }
        return best;
    }

    // A fighter of a defence batch that is still gathering (defense.ts
    // `gather`): out of the mission room, then to the border of the room
    // next to it, and there it waits. True while it does.
    gatherHold(): boolean {
        const mem = this.mission?.memory;
        const g = Math.max(mem?.def?.gather ?? -Infinity, mem?.gather ?? -Infinity);
        if (Game.time - g > 1) return false;
        const dest = this.mission.roomName;
        const here = this.pos.roomName;
        if (here === dest) {
            this.moveRoom(this.homeName);
            return true;
        }
        if (!_.contains(_.values(Game.map.describeExits(here) || {}), dest)) {
            this.moveRoom(dest);
            return true;
        }
        const dir = Game.map.findExit(here, dest);
        const exit = dir > 0 ? this.pos.findClosestByRange(dir as ExitConstant) : null;
        if (exit && this.pos.getRangeTo(exit) > 4) this.movePos(exit, 3);
        else this.stepOffEdge();
        return true;
    }

    // On an exit tile, step into the room: a creep left standing there is
    // carried across the border next tick. True when it stepped.
    stepOffEdge(): boolean {
        const { x, y } = this.pos;
        this.noHopTick = Game.time;
        const dirs: DirectionConstant[] | null =
            x === 0 ? [RIGHT, TOP_RIGHT, BOTTOM_RIGHT]
            : x === 49 ? [LEFT, TOP_LEFT, BOTTOM_LEFT]
            : y === 0 ? [BOTTOM, BOTTOM_LEFT, BOTTOM_RIGHT]
            : y === 49 ? [TOP, TOP_LEFT, TOP_RIGHT]
            : null;
        if (!dirs) return false;
        // Any of the three tiles inward that is free, plain before swamp: a
        // reserver holding on the tile straight in kept a harvester flipping
        // over E9N8's south border beside an Invader until it died (tick
        // 131496, 5 Dec 2026).
        const kDx = [0, 0, 1, 1, 1, 0, -1, -1, -1];
        const kDy = [0, -1, -1, 0, 1, 1, 1, 0, -1];
        const terrain = Game.map.getRoomTerrain(this.pos.roomName);
        const room = this.c.room;
        let best: DirectionConstant = dirs[0];
        let bestScore = Infinity;
        for (const d of dirs) {
            const tx = x + kDx[d], ty = y + kDy[d];
            const t = terrain.get(tx, ty);
            if (t === TERRAIN_MASK_WALL) continue;
            const taken = room.lookForAt(LOOK_CREEPS, tx, ty).length > 0
                || _.any(room.lookForAt(LOOK_STRUCTURES, tx, ty), s => _.contains(OBSTACLE_OBJECT_TYPES, s.structureType));
            const score = (taken ? 10 : 0) + (t === TERRAIN_MASK_SWAMP ? 1 : 0);
            if (score < bestScore) {
                best = d;
                bestScore = score;
            }
        }
        this.walkDir(best);
        return true;
    }

    // On the way to `dest`, the next room of the route has an armed creep
    // that is no keeper (Memory.rooms[x].armedAt: 5 ticks in sight, the
    // blind hold without) and this room has none: hold here, in from the
    // edge. True while it holds. A loaded trucker walked home from E9N8
    // into E9N9's raid and lost 1,890 hits and half its load (tick 152408,
    // 6 Dec 2026).
    transitHold(dest: string): boolean {
        const here = this.pos.roomName;
        if (here === dest) return false;
        if (_.any(this.c.room.hostiles, h => !h.keeper)) return false;
        const next = defaultRewalker().getRoute(here, dest)[1];
        if (!next) return false;
        const at = Memory.rooms[next]?.armedAt;
        if (at === undefined || Game.time - at > (Game.rooms[next] ? 5 : kBlindHold)) return false;
        this.dlog("holding short of", next, ": armed creep there");
        this.clearEdge();
        return true;
    }

    // Holding beside a border: off the exit tile, then on inward while
    // within kEdgeClear of the edge, so the creeps that cross after it find
    // a tile. Two reservers and a harvester filled the three tiles inward
    // of E9N7 32,0 and the second harvester flipped over that border until
    // an Invader killed it (tick 138100, 5 Dec 2026).
    clearEdge(): boolean {
        const { x, y } = this.pos;
        const d = Math.min(x, 49 - x, y, 49 - y);
        if (d === 0) return this.stepOffEdge();
        if (d > kEdgeClear) return false;
        const dirs: DirectionConstant[] =
            x === d ? [RIGHT, TOP_RIGHT, BOTTOM_RIGHT]
            : 49 - x === d ? [LEFT, TOP_LEFT, BOTTOM_LEFT]
            : y === d ? [BOTTOM, BOTTOM_LEFT, BOTTOM_RIGHT]
            : [TOP, TOP_LEFT, TOP_RIGHT];
        const kDx = [0, 0, 1, 1, 1, 0, -1, -1, -1];
        const kDy = [0, -1, -1, 0, 1, 1, 1, 0, -1];
        const terrain = Game.map.getRoomTerrain(this.pos.roomName);
        const room = this.c.room;
        let best: DirectionConstant | null = null;
        let bestScore = Infinity;
        for (const dir of dirs) {
            const tx = x + kDx[dir], ty = y + kDy[dir];
            if (tx < 1 || tx > 48 || ty < 1 || ty > 48) continue;
            const t = terrain.get(tx, ty);
            if (t === TERRAIN_MASK_WALL) continue;
            if (room.lookForAt(LOOK_CREEPS, tx, ty).length) continue;
            if (_.any(room.lookForAt(LOOK_STRUCTURES, tx, ty), s => _.contains(OBSTACLE_OBJECT_TYPES, s.structureType))) continue;
            const score = t === TERRAIN_MASK_SWAMP ? 1 : 0;
            if (score < bestScore) {
                best = dir;
                bestScore = score;
            }
        }
        if (best === null) return false;
        this.noHopTick = Game.time;
        this.walkDir(best);
        return true;
    }

    // The room a creep on its way to room `dest` must not enter yet, or
    // null: the mission's route watch (Mission.gated, routewatch.gated) saw
    // an armed player creep in the next room on the way. The job then waits
    // where it stands with gateWait(); a mission without a route watch
    // gates nothing.
    gate(dest: string): string | null {
        return this.mission ? this.mission.gated(this.pos, dest) : null;
    }

    // Wait out a gate: stand still, off the border tile.
    gateWait(room: string): Task2Ret {
        this.dlog("gated: armed creep seen in", room);
        this.stepOffEdge();
        return "wait";
    }

    // One step as a Task2 answer: "wait" while the step went through (or
    // the creep is tired or busy), "start" on any other error. The intent
    // is recorded by MyCreep.moveDir.
    walkDir(dir: DirectionConstant): Task2Ret {
        const ret = this.moveDir(dir);
        if (ret === OK || ret === ERR_BUSY || ret === ERR_TIRED) return "wait";
        return "start";
    }


    moveTarget(obj: HasPos, range: number): Task2Ret {
        return this.movePos(obj.pos, range);
    }

    // Chase a target onto its tile: a Rewalker walk to range 1, then a plain
    // step in the target's direction. The Rewalker never paths onto the
    // target's tile, so it never bumps the target: a walk to range 0 that
    // finds itself stuck pushes whichever of our creeps stands on the next
    // tile aside (Rewalker bump), and a stationary target of ours would be
    // shoved off its tile. The plain step also follows a target that moves
    // and takes the tile the tick it frees up. "wait" while standing on the
    // target's tile.
    //
    // Works on any target with a pos: creeps, structures and construction
    // sites alike. Do not special-case the target's type in a caller. A
    // walkable target (a road or container site: Paver.shield) is stepped
    // onto; a blocking one (an invader core: Wolf.attack) just keeps the
    // creep pressed against it, which is harmless.
    moveChase(target: HasPos): Task2Ret {
        if (!this.pos.isNearTo(target.pos)) return this.moveTarget(target, 1);
        if (this.pos.isEqualTo(target.pos)) return "wait";
        return this.walkDir(this.pos.getDirectionTo(target.pos));
    }

    // Both walks are MyCreep.walkTo: the job's walkOptions() with
    // memory.rewalksk folded in, the step recorded as the move intent.
    movePos(pos: RoomPosition, range: number): Task2Ret {
        const ret = this.walkTo(pos, range);
        if (ret === OK) return "start";
        return "wait";
    }

    walkRange(target: HasPos) {
        return this.walkTo(target.pos, 3);
    }

    // Latch for unloadHome: true from the tick `begin` holds until the creep
    // is empty, so a partial transfer does not send it back half loaded.
    unloadLatch(begin: boolean): boolean {
        const mem = this.c.memory;
        if (!this.c.store.getUsedCapacity()) {
            delete mem.unload;
            delete mem.dropid;
            return false;
        }
        if (begin) mem.unload = true;
        return !!mem.unload;
    }

    // Carry everything to the home room: the storage, else the terminal,
    // else (a young room: RCL3 has neither) the home container with the most
    // free space, then the next, until empty. Walks straight to the chosen
    // store from wherever the creep is; without vision of home it walks into
    // the room first. null when home has nowhere to put it: the caller's
    // fallback. transfer() without an amount is ERR_FULL unless the whole
    // load fits, so every transfer passes what fits.
    unloadHome(homeName: string): Task2Ret | null {
        const home = Game.rooms[homeName];
        if (!home) return this.moveRoom(homeName);
        const dest = this.unloadStore(home);
        if (!dest) return null;
        if (!this.pos.isNearTo(dest)) return this.moveTarget(dest, 1);
        const c = this.c;
        const res = _.find(Object.keys(c.store) as ResourceConstant[], r => c.store[r] > 0);
        if (!res) return "wait";
        const free = dest.store.getFreeCapacity(res) || 0;
        const amount = Math.min(c.store[res], free);
        const err = c.transfer(dest, res, amount);
        if (err !== OK) this.log("transfer to", dest, "failed", err);
        // A container this fills is done with: pick the next one.
        if (dest.structureType === STRUCTURE_CONTAINER && amount >= free) delete c.memory.dropid;
        return "wait";
    }

    // Nowhere to unload: walk to within 3 of `ctrl` and drop what we carry
    // there, one resource per tick, until empty. Shared by Swiper.deliver
    // and Trucker (the pile then feeds Hub's pile upgraders).
    @taskbroken
    dropAt(ctrl: StructureController): Task2Ret {
        const c = this.c;
        const res = _.find(Object.keys(c.store) as ResourceConstant[], r => c.store[r] > 0);
        if (!res) return "start";
        if (this.walkRange(ctrl) !== OK) return "wait";
        c.drop(res);
        return "wait";
    }

    // The friendly to heal, or null when none in the room is hurt. Sticks to
    // the one picked before while it is still here and still hurt, unless
    // it is a civilian and a fighter is now hurt; otherwise fighters before
    // civilians (heal.ts healPick), the most damaged within kHealRange, else
    // the most damaged in the room. Shared by Guard, Crow and Toxic.
    pickHurt(): Creep | null {
        const mem = this.c.memory;
        const hurt = hurtFriendlies(this.c.room.find(FIND_MY_CREEPS));
        if (!hurt.length) {
            delete mem.healid;
            return null;
        }
        const kept = mem.healid && Game.getObjectById(mem.healid);
        if (kept && kept.pos.roomName === this.pos.roomName && kept.hits < kept.hitsMax
            && (isFighter(kept) || !_.any(hurt, isFighter))) return kept;
        const near = hurt.filter(f => f.pos.inRangeTo(this.pos, kHealRange));
        const pick = healPick(near.length ? near : hurt)!;
        mem.healid = pick.id;
        return pick;
    }

    // Where unloadHome carries to in `home`, or null (see unloadHome).
    unloadStore(home: Room): UnloadStore | null {
        for (const s of [home.storage, home.terminal]) {
            if (s?.my && s.store.getFreeCapacity() > 0) return s;
        }
        const mem = this.c.memory;
        const kept = mem.dropid && Game.getObjectById(mem.dropid);
        if (kept && kept.pos.roomName === home.name && kept.store.getFreeCapacity() > 0) return kept;
        // Never a source container (mode "src", struct.container.js): the
        // haulers drain that, so filling it only walks the load in a circle.
        const conts = (home.findStructs(STRUCTURE_CONTAINER) as StructureContainer[])
            .filter(k => k.mode !== "src" && k.store.getFreeCapacity() > 0);
        if (!conts.length) {
            delete mem.dropid;
            return null;
        }
        const cont = _.max(conts, k => k.store.getFreeCapacity());
        mem.dropid = cont.id;
        return cont;
    }

    // The spawns of the mission's spawn room when it names one
    // (Mission.hasSpawnRoom), else null: a job that honours the pin picks
    // from these when given, and falls back to its own distance pick
    // (closeSpawns, remoteSpawns) otherwise.
    //
    //   const pinned = this.spawnRoomSpawns(spawns);
    //   return dozerSpawn(pinned || spawns, this.homeName, !!pinned);
    spawnRoomSpawns(spawns: StructureSpawn[]): StructureSpawn[] | null {
        const mission = this.mission;
        if (!mission?.hasSpawnRoom) return null;
        return spawns.filter(s => s.room.name === mission.spawnRoomName);
    }

    // A spawn for a fixed-cost body: in the mission's home room when it
    // names one, else the spawns nearest the mission room; one not busy with
    // `cost` energy on hand in its room, else null (wait). Shared by the
    // fixed-body jobs (Canopener; Sktrucker and Skvulture inline the same).
    readySpawn(spawns: StructureSpawn[], cost: number): StructureSpawn | null {
        const home = this.mission.getRoomName("home");
        const pool = home
            ? spawns.filter(s => s.room.name === home)
            : closeSpawns(spawns, this.mission.roomName) as StructureSpawn[];
        const ready = pool.filter(s => !s.spawning && s.room.energyAvailable >= cost);
        return ready.length ? _.sample(ready) : null;
    }

    // The spawn that hatched us (memory.nest), else one in the home room,
    // else null.
    originSpawn(): StructureSpawn | null {
        const nest = Game.spawns[this.memory.nest];
        if (nest) return nest;
        const home = Game.rooms[this.homeName];
        if (!home) return null;
        return _.first(home.find(FIND_MY_SPAWNS)) || null;
    }

    // Hand the body back at `spawn` (recycleCreep: the refund lands beside
    // it); with no spawn to go to, die. Shared by Razer.decomm and
    // Looter.retire.
    recycleAt(spawn: StructureSpawn | null): Task2Ret {
        if (!spawn) {
            this.log("no spawn to recycle at, suiciding");
            this.c.suicide();
            return "wait";
        }
        if (!this.pos.isNearTo(spawn)) return this.moveTarget(spawn, 1);
        const err = spawn.recycleCreep(this.c);
        if (err !== OK) this.log("recycle failed", err, spawn);
        return "wait";
    }

}
