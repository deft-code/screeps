import type { Mission } from "mission";
import { Toxic } from "job.toxic";
import { theRadar } from "radar";
import { defaultRewalker, kInvaderUser } from "Rewalker";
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
//       sight. A sighting is kept in Memory.missions[m].guard[room] =
//       [player, tick], cleared when the room is seen clear, and lapses
//       after kGuardTTL ticks unseen.
//   guardedRooms(m), guardedBy(m)  the rooms held, and "<room> by <player>".
//   toxic(m, rooms)  one Toxic (job.toxic.ts, a bait mini; the egg's
//       memory.troom = its room) per guarded room, one egg at a time,
//       re-aimed when a guard moves.
//   baited(m)  a toxic of the mission stands in every guarded room.
//   hold(m)  guardedBy until baited (and never while winding down): what
//       keeps the mission's civilians at home. The decoy does not beat a
//       healing guard, it only draws it while the others run past.
//   gated(m, pos, dest)  for a civilian already on the road to room `dest`:
//       the next room on its way when an armed player creep was seen there
//       within kGateFresh ticks, baited or not (null otherwise, and in a
//       held room itself: there it keeps running). The job waits where it
//       stands (JobCreep.gateWait) and the radar is asked for that room
//       ahead of the background rooms, so the gate opens soon after the
//       guard has gone. hold() only keeps creeps from setting out: the ones
//       on the road walked on into W5N3 and its ranger, which killed a
//       fedex and crippled two pioneers there in one afternoon (Nov 2026),
//       one of them while a toxic stood at the room's other end.

// A guard sighting stands this long (ticks) with the room out of sight.
const kGuardTTL = CREEP_LIFE_TIME;
// A sighting older than this no longer gates a creep on the road: nothing
// of ours and no observer has seen the room since, and waiting on it would
// be waiting for good.
const kGateFresh = 100;

export function watchRoute(m: Mission, rooms: string[]) {
    const guard = m.memory.guard || {};
    const rewalker = defaultRewalker();
    const blind: string[] = [];
    for (const name of rooms) {
        const room = Game.rooms[name];
        if (!room) {
            blind.push(name);
            continue;
        }
        const armed = _.find(room.find(FIND_HOSTILE_CREEPS),
            c => c.hostile && !c.keeper && c.owner.username !== kInvaderUser && !rewalker.isAllied(c));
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
    return rooms.every(r => _.contains(standing, r));
}

export function hold(m: Mission): string | null {
    if (m.windingDown || baited(m)) return null;
    return guardedBy(m);
}

export function gated(m: Mission, pos: RoomPosition, dest: string): string | null {
    const guard = m.memory.guard;
    const here = pos.roomName;
    if (!guard || here === dest || guard[here]) return null;
    const next = defaultRewalker().getRoute(here, dest)[1];
    const seen = next ? guard[next] : undefined;
    if (!seen) return null;
    if (!Game.rooms[next]) theRadar.observe(next);
    return seen[1] + kGateFresh >= Game.time ? next : null;
}

export function toxic(m: Mission, rooms: string[]) {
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
