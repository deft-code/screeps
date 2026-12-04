import type { Mission } from "mission";
import { Toxic } from "job.toxic";
import { baitAssigned, baiters } from "baitquest";
import { getMyCreep } from "mycreep";
import { theRadar } from "radar";
import { defaultRewalker } from "Rewalker";
import { isNpcUser } from "season12";
import * as debug from "debug";

// Route watching for a mission that walks civilians through rooms other
// players hold (first Swipe, Nov 2026, against psy372's W5N3 ranger; then
// Startup, whose fedexes and pioneers died in the same room). The Rewalker
// prices rooms by ownership, towers and keepers, never by the creeps in
// them, so the mission watches its route itself:
//
//   watchRoute(m, rooms)  every tick: each room in sight is checked for an
//       armed creep (ATTACK/RANGED_ATTACK) of another player (not keepers,
//       invaders or allies) and the radar is asked for the rooms not in
//       sight (keeper rooms are skipped: armed creeps there hunt keepers).
//       A sighting is kept in Memory.missions[m].guard[room] =
//       [player, tick], cleared when the room is seen clear, and lapses
//       after kGuardTTL ticks unseen.
//   guardedRooms(m), guardedBy(m)  the rooms held, and "<room> by <player>".
//   toxic(m, rooms)  one Toxic (job.toxic.ts, a bait mini; the egg's
//       memory.troom = its room) per guarded room, one egg at a time,
//       re-aimed when a guard moves.
//       A room a power creep is assigned to bait (the Bait mission,
//       baitquest.baitAssigned) gets none: she is its decoy, and a toxic
//       beside her only splits the guard's attention.
//   baited(m)  a decoy stands in every guarded room: a toxic of the
//       mission, or a power creep at work as bait there (baitquest.baiters;
//       on a trip home she is not, and the hold is back until she returns).
//   hold(m)  guardedBy until baited (and never while winding down): what
//       keeps the mission's civilians at home. The decoy does not beat a
//       healing guard, it only draws it while the others run past.
//   gated(m, pos, dest)  for a civilian already on the road to room `dest`:
//       the next room on its way when an armed player creep was seen there
//       within kGateFresh ticks, unless a decoy (toxic or baiting power
//       creep) has every guard there well
//       away from the crossing (decoyed); null otherwise, and in a room the
//       guard's player owns or reserves: there it keeps running. The job
//       waits where it stands (JobCreep.gateWait) and the radar is asked
//       for that room ahead of the background rooms, so the gate opens soon
//       after the guard has gone. hold() only keeps creeps from setting out: the ones
//       on the road walked on into W5N3 and its ranger, which killed a
//       fedex and crippled two pioneers there in one afternoon (Nov 2026),
//       one of them while a toxic stood at the room's other end.

// A guard sighting stands this long (ticks) with the room out of sight.
const kGuardTTL = CREEP_LIFE_TIME;
// A sighting older than this no longer gates a creep on the road: nothing
// of ours and no observer has seen the room since, and waiting on it would
// be waiting for good.
const kGateFresh = 100;
// The gate opens for a decoyed guard (decoyed) this far from the crossing,
// and this much nearer the toxic than the crossing.
const kGateClear = 10;
const kDecoyMargin = 3;

export function watchRoute(m: Mission, rooms: string[]) {
    const guard = m.memory.guard || {};
    const blind: string[] = [];
    const rewalker = defaultRewalker();
    for (const name of rooms) {
        // A keeper room is nobody's to guard: the armed player creeps in it
        // hunt keepers. mocnyFull's attacker and healer pair in W4N4 held
        // the whole mission at home until this (Nov 2026).
        if (rewalker.isKeeperRoom(name)) {
            delete guard[name];
            continue;
        }
        const room = Game.rooms[name];
        if (!room) {
            blind.push(name);
            continue;
        }
        const armed = _.find(room.find(FIND_HOSTILE_CREEPS), isGuard);
        if (armed) {
            if (!guard[name]) debug.log(m.name, name, "held by", armed.owner.username, armed.body.map(b => b.type[0]).join(""), "at", armed.pos);
            guard[name] = [armed.owner.username, Game.time];
        } else if (guard[name]) {
            debug.log(m.name, name, "clear of", guard[name][0]);
            delete guard[name];
        }
    }
    for (const name of Object.keys(guard)) {
        if (!_.contains(rooms, name) || guard[name][1] + kGuardTTL < Game.time) delete guard[name];
    }
    if (blind.length) theRadar.observeBackground(...blind);
    if (_.isEmpty(guard)) delete m.memory.guard;
    else m.memory.guard = guard;
}

export function guardedRooms(m: Mission): string[] {
    return Object.keys(m.memory.guard || {});
}

export function guardedBy(m: Mission): string | null {
    const guard = m.memory.guard;
    const rooms = guardedRooms(m);
    return rooms.length ? rooms.map(n => `${n} by ${guard![n][0]}`).join(", ") : null;
}

// The mission's toxics, the ones spawning and the eggs (until Nov 2026 a
// spawning one was not counted, and a second egg was laid behind it).
export function toxics(m: Mission) {
    const role = Toxic.name.toLowerCase();
    return [...m.roleCreeps(role), ...m.roleHatches(role), ...m.roleEggs(role)];
}

export function baited(m: Mission): boolean {
    const rooms = guardedRooms(m);
    if (!rooms.length) return false;
    const standing = toxics(m).map(t => t.c?.pos.roomName);
    return rooms.every(r => _.contains(standing, r) || baiters(r).length > 0);
}

export function hold(m: Mission): string | null {
    if (m.windingDown || baited(m)) return null;
    return guardedBy(m);
}

// A creep that counts as a guard: armed, a player's, not an ally's. The
// game's own creeps (keepers, Invaders, Season 12's raiders) are not.
function isGuard(c: Creep): boolean {
    return c.hostile && !c.keeper && !isNpcUser(c.owner.username) && !defaultRewalker().isAllied(c);
}

// The tiles in `next` a creep walking from `pos` through it toward `after`
// (or, with no room after, into its middle) is expected to cross, as packed
// x * 50 + y; from a terrain search, kept per (room, next, after) for the
// global's life. [] when the search fails.
const crossings = new Map<string, number[]>();
export function crossing(pos: RoomPosition, next: string, after: string | undefined): number[] {
    const key = `${pos.roomName}>${next}>${after || ""}`;
    let tiles = crossings.get(key);
    if (tiles) return tiles;
    const rooms = [pos.roomName, next, after];
    const goal = after ? { pos: new RoomPosition(25, 25, after), range: 24 } : { pos: new RoomPosition(25, 25, next), range: 10 };
    const found = PathFinder.search(pos, goal, {
        maxRooms: 3,
        maxOps: 8000,
        roomCallback: name => _.contains(rooms, name) ? new PathFinder.CostMatrix() : false,
    });
    tiles = found.path.filter(p => p.roomName === next).map(p => p.x * 50 + p.y);
    if (tiles.length) crossings.set(key, tiles);
    return tiles;
}

// The decoy has the guards of `next`: a toxic of the mission or a power
// creep at work as bait (baitquest.baiters) stands in the
// room, and every guard there is at least kGateClear from the crossing and
// nearer the decoy than the crossing by kDecoyMargin. That is the one case
// seen to work: fedex1, pioneer2 and fedex10 crossed W5N3's east side alive
// while its ranger chased a toxic twenty-five tiles west of them, and
// pioneer5 was shot down with the toxic at the far end of the room and the
// ranger on the crossing (Nov 2026).
function decoyed(m: Mission, next: string, tiles: number[]): boolean {
    const room = Game.rooms[next];
    if (!room || !tiles.length) return false;
    const decoys: RoomPosition[] = baiters(next).map(pc => pc.pos);
    for (const t of toxics(m)) {
        const c = t.c;
        if (c && !c.spawning && c.pos.roomName === next) decoys.push(c.pos);
    }
    if (!decoys.length) return false;
    const guards = room.find(FIND_HOSTILE_CREEPS).filter(isGuard);
    return guards.every(g => {
        const toDecoy = Math.min(...decoys.map(d => g.pos.getRangeTo(d)));
        const toPath = Math.min(...tiles.map(xy => g.pos.getRangeTo(Math.floor(xy / 50), xy % 50)));
        return toPath >= kGateClear && toDecoy + kDecoyMargin <= toPath;
    });
}

// Any armed creep that is no keeper, NPC Invaders included, seen in `room`
// (strat.init writes Memory.rooms[x].armedAt while the room is in sight):
// within kArmedSeen ticks with the room in sight, kArmedBlind without.
const kArmedSeen = 5;
const kArmedBlind = 200;
function armedNow(room: string): boolean {
    const at = Memory.rooms[room]?.armedAt;
    if (at === undefined) return false;
    return Game.time - at <= (Game.rooms[room] ? kArmedSeen : kArmedBlind);
}

export function gated(m: Mission, pos: RoomPosition, dest: string): string | null {
    const guard = m.memory.guard;
    const here = pos.roomName;
    if (here === dest) return null;
    const route = defaultRewalker().getRoute(here, dest);
    const next = route[1];
    // The watch below follows armed player creeps only. An NPC Invader in
    // our own remote E6N8, the first room of the road to E8N8, killed a
    // fedex that walked in during the raid (tick 106516, 4 Dec 2026): no
    // decoy for those, the creep waits where it is until the room is clear.
    if (next && armedNow(next) && !armedNow(here)) return next;
    const seen = next && guard ? guard[next] : undefined;
    if (!seen) return null;
    // Never wait on the guard's own ground: in a room its player owns or
    // reserves the creep keeps running, whatever is ahead.
    const ctrl = Game.rooms[here]?.controller;
    if (ctrl && (ctrl.owner?.username === seen[0] || ctrl.reservation?.username === seen[0])) return null;
    if (!Game.rooms[next]) theRadar.observe(next);
    if (seen[1] + kGateFresh < Game.time) return null;
    return decoyed(m, next, crossing(pos, next, route[2])) ? null : next;
}

// Decoys switched off: drop the mission's toxic eggs and have the living
// toxics die where they stand (a toxic walking home brings the guard that
// chases it along).
export function recall(m: Mission) {
    const role = Toxic.name.toLowerCase();
    if (m.hasEgg(role)) m.purgeEggs(_.uniq(m.memory.eggs.map(n => getMyCreep(n).role)).filter(r => r !== role));
    for (const t of m.roleCreeps(role)) {
        if (t.c && !t.c.spawning) t.c.suicide();
    }
}

export function toxic(m: Mission, rooms: string[]) {
    rooms = rooms.filter(r => !baitAssigned(r));
    const role = Toxic.name.toLowerCase();
    const all = toxics(m);
    if (all.length < rooms.length && !m.hasEgg(role)) all.push(m.layEgg(role));
    const taken = new Set<string>();
    const loose = [];
    for (const t of all) {
        const r = t.memory.troom;
        if (r && _.contains(rooms, r) && !taken.has(r)) taken.add(r);
        else loose.push(t);
    }
    for (const r of rooms) {
        if (taken.has(r)) continue;
        const t = loose.shift();
        if (!t) break;
        t.memory.troom = r;
        taken.add(r);
    }
}
