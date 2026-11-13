import type { MyPowerCreep } from "powercreep";
import { Kind, RoomIntel, roomFromCoord, roomKind, roomToCoord } from "intel";
import { theRadar } from "radar";
import { defaultRewalker, fromXY } from "Rewalker";

// Renewing at a power bank. PowerCreep.renew takes a power bank as well as
// a power spawn, and banks stand in highway rooms, which are often nearer
// the room a power creep works in than its power spawn is. So ahead of a
// renew trip to the power spawn she looks for a bank within the route
// distance of that trip and renews there instead: a shorter trip, more
// ticks in the room she works in, and one walk less through whatever
// stands between that room and home (psy372's ranger in W5N3 for the
// W5N1 operator, Nov 2026).
//
// The whole of it is two calls on MyPowerCreep, used by everything that
// sends a power creep to renew (the startup and bait quests, the Furiosa
// service, Startup's recruit):
//
//   renewDue(spawnRoom, below)   is a renew trip due? `below` is the
//       caller's own threshold for the trip to the power spawn in
//       `spawnRoom` (ticks to live). True under it as before; true earlier
//       once a bank is committed to.
//   runRenew(spawnRoom)          walks to the committed bank and renews
//       there, else to the power spawn as before.
//
// The search (search(), every tick of the window):
//   - The window opens kScanLead ticks before the latest tick a bank could
//     be set out for: `below` plus 2 x the route x kTicksPerRoom (see the
//     budget below; a bank can be that much dearer than the trip home).
//   - Candidates: the highway rooms within the trip's route distance of
//     the room she is in, by linear distance (hwyRooms), the room she is
//     in included, the power spawn's own room never.
//   - Intel first: a candidate whose intel holds a bank (RoomIntel power:
//     tile, expiry, hits; written whenever the room is seen) counts when
//     its route distance from her is under the trip's, it is not under
//     attack (full hits: a bank being cracked is gone soon and its
//     crackers are armed), it outlasts her arrival by kBankSpare, and she
//     can still afford it. The nearest wins, the longer lived on a tie. A
//     winner seen over kBankStale ticks ago is first looked at again
//     (theRadar.observeNow) and nothing is committed to until it has been.
//   - No bank in the intel: the radar. One candidate a tick, the one seen
//     longest ago and over kBankStale ticks ago, is asked for
//     (theRadar.observe); what the observer sees lands in the intel and
//     the next tick's search reads it there.
//
// The budget. A bank can be gone when she gets there (cracked meanwhile),
// and then the power spawn must still be within reach. So a bank is set
// out for while ticks to live cover the walk to it and from it on to the
// power spawn: (rooms to the bank + rooms from the bank to the spawn) x
// kTicksPerRoom + kRenewMargin (bankBelow). Under that she goes
// (memory.rbank, the commitment); a bank she can no longer afford that way
// is no candidate. The price is a renew some hundred ticks earlier than
// the trip home would have been.
//
// On the way (kept(), every tick): the bank's room is kept in sight
// through the radar (asked for every kBankWatch ticks while she is not in
// it). The bank gone from its tile, or from the intel, an armed creep in
// its room before she is in it, or its expiry passed: the commitment is
// dropped, and the caller's own threshold decides again, which the budget
// above has left room for.

// Ticks a route room costs on a renew trip, and the margin on top (a hold
// or a detour on the way). Shared with the startup quest's renewBelow.
export const kTicksPerRoom = 50;
export const kRenewMargin = 300;
// Rewalker.getRouteDist answers this (its kNoRouteDist) for a room findRoute
// cannot reach.
const kNoRouteDist = 100;
// The search starts this long before a bank could first be set out for:
// time for the radar to go round the candidates once.
const kScanLead = 150;
// Intel older than this is looked at again before a bank in it is trusted,
// and a candidate without a bank is looked at again after this long.
const kBankStale = 100;
// The committed bank's room is observed again once its intel is this old.
const kBankWatch = 10;
// A bank must outlast her arrival by this.
const kBankSpare = 100;
// Highway rooms further than this from her (linear) are not candidates,
// whatever the trip home is.
const kMaxScanRooms = 8;

export interface RenewBank {
    room: string
    // The bank's tile (Rewalker xy) and the tick it decays.
    xy: number
    exp: number
    // The power spawn room this was chosen against.
    home: string
}

declare global {
    interface PowerCreepMemory {
        rbank?: RenewBank
    }
}

// Rooms on the route between two rooms, both ends counted; a failed route
// is no distance at all.
function rooms(from: string, to: string): number {
    const dist = defaultRewalker().getRouteDist(from, to);
    return dist >= kNoRouteDist ? Infinity : dist;
}

// Ticks to live under which she sets out for a bank in `bankRoom` (see the
// budget in the header).
function bankBelow(here: string, bankRoom: string, spawnRoom: string): number {
    return (rooms(here, bankRoom) + rooms(bankRoom, spawnRoom)) * kTicksPerRoom + kRenewMargin;
}

// The highway rooms within `range` rooms (linear) of `center`, itself
// included. Heap cache: the answer never changes.
const hwyCache = new Map<string, string[]>();
function hwyRooms(center: string, range: number): string[] {
    const key = `${center}:${range}`;
    let ret = hwyCache.get(key);
    if (ret) return ret;
    ret = [];
    const [cx, cy] = roomToCoord(center);
    for (let dx = -range; dx <= range; dx++) {
        for (let dy = -range; dy <= range; dy++) {
            const name = roomFromCoord(cx + dx, cy + dy);
            if (roomKind(name) === Kind.Hwy) ret.push(name);
        }
    }
    hwyCache.set(key, ret);
    return ret;
}

function bankAt(room: Room, pos: RoomPosition): StructurePowerBank | undefined {
    return _.find(pos.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_POWER_BANK) as StructurePowerBank | undefined;
}

// The committed bank while it still stands as far as we know, else null
// (and the commitment dropped). Keeps its room in sight.
export function kept(me: MyPowerCreep, spawnRoom: string): RenewBank | null {
    const mem = me.memory;
    const b = mem.rbank;
    if (!b) return null;
    const drop = (why: string) => {
        me.log("renew bank", b.room, "dropped:", why);
        delete mem.rbank;
        return null;
    };
    if (b.home !== spawnRoom) return drop(`chosen for ${b.home}, asked for ${spawnRoom}`);
    if (b.exp <= Game.time) return drop("decayed");
    const here = me.pos?.roomName;
    const room = Game.rooms[b.room];
    if (room) {
        const pos = bankPos(b);
        if (!bankAt(room, pos)) return drop("gone");
        // In the room she is past turning back for a creep that walked in.
        if (here !== b.room && room.hostiles?.length) return drop(`armed creep of ${room.hostiles[0].owner.username} there`);
    } else {
        const intel = RoomIntel.get(b.room);
        if (!intel || !intel.powerTTL || intel.powerXY !== b.xy) return drop("gone from the intel");
    }
    if (here !== b.room && (RoomIntel.get(b.room)?.staleness ?? Infinity) > kBankWatch) theRadar.observeNow(b.room);
    return b;
}

export function bankPos(b: RenewBank): RoomPosition {
    return fromXY(b.xy, b.room);
}

// One tick of the search: the bank to set out for now, or null. Asks the
// radar for what the intel does not know.
function search(me: MyPowerCreep, here: string, spawnRoom: string, dist: number, ttl: number): RenewBank | null {
    const names = hwyRooms(here, Math.min(dist, kMaxScanRooms)).filter(name => name !== spawnRoom);
    let best: RenewBank | null = null;
    let bestRooms = Infinity;
    let bestStale = 0;
    let look: string | null = null;
    let lookStale = kBankStale;
    for (const name of names) {
        const intel = RoomIntel.get(name);
        const visible = !!Game.rooms[name];
        const stale = visible ? 0 : intel?.staleness ?? Infinity;
        const left = intel?.powerTTL || 0;
        if (!intel || !left) {
            // No bank known there: the radar's, the stalest first.
            if (stale > lookStale) {
                look = name;
                lookStale = stale;
            }
            continue;
        }
        if (intel.powerHurt) continue;
        // Nearer than the power spawn, or it is no shorter a trip (and
        // home has what a bank has not: towers, ops).
        const to = rooms(here, name);
        if (to >= dist) continue;
        const below = bankBelow(here, name, spawnRoom);
        // Cannot be afforded any more; or decays before she is there (she
        // sets out once ticks to live are under `below`).
        if (ttl < below - kTicksPerRoom) continue;
        if (left < Math.max(0, ttl - below) + to * kTicksPerRoom + kBankSpare) continue;
        if (to < bestRooms || (to === bestRooms && best && Game.time + left > best.exp)) {
            best = { room: name, xy: intel.powerXY!, exp: Game.time + left, home: spawnRoom };
            bestRooms = to;
            bestStale = stale;
        }
    }
    if (!best) {
        if (look) theRadar.observe(look);
        return null;
    }
    // Known, but from a while ago: looked at again before she goes.
    if (bestStale > kBankStale) {
        theRadar.observeNow(best.room);
        return null;
    }
    const room = Game.rooms[best.room];
    if (room?.hostiles?.length && here !== best.room) return null;
    return ttl < bankBelow(here, best.room, spawnRoom) ? best : null;
}

// Is a renew trip due? See the header. `bank` false: the power spawn only
// (a caller with business at home), and any commitment is dropped.
export function renewDue(me: MyPowerCreep, spawnRoom: string, below: number, bank = true): boolean {
    const pos = me.pos;
    if (!pos) return false;
    const mem = me.memory;
    const ttl = me.ticksToLive;
    const here = pos.roomName;
    if (!bank || here === spawnRoom) {
        delete mem.rbank;
        return ttl < below;
    }
    if (kept(me, spawnRoom)) return true;
    const dist = rooms(here, spawnRoom);
    if (dist === Infinity) return ttl < below;
    if (ttl >= below + 2 * dist * kTicksPerRoom + kScanLead) return false;
    // Searched on the walk home too: a bank on the way that she can still
    // afford (search) ends the trip there.
    const found = search(me, here, spawnRoom, dist, ttl);
    if (!found) return ttl < below;
    me.log("renew at the power bank in", found.room, "rather than", spawnRoom, "ttl", ttl);
    mem.rbank = found;
    return true;
}

// The room the renew trip is headed for: the committed bank's, else the
// power spawn's.
export function renewRoomOf(me: MyPowerCreep, spawnRoom: string): string {
    const b = me.memory.rbank;
    return b && b.home === spawnRoom ? b.room : spawnRoom;
}

// The trip to the committed bank: a status while there is one, else null
// (the power spawn's turn).
export function runBankRenew(me: MyPowerCreep, spawnRoom: string): string | null {
    const b = kept(me, spawnRoom);
    const pos = me.pos;
    if (!b || !pos) return null;
    const at = bankPos(b);
    if (!pos.isNearTo(at)) {
        me.walkTo(at, 1);
        return `renew: to the power bank in ${b.room}`;
    }
    const bank = bankAt(me.room!, at);
    if (!bank) return null;
    const err = me.renew(bank);
    if (err !== OK) return `renew at the power bank failed ${err}`;
    delete me.memory.rbank;
    return "renewed at a power bank";
}

// Console: what the search sees from `here` for a trip to the power spawn
// in `spawnRoom` (bankReport("W5N1", "W3N4") on this module, required by
// its bare name). Reads only; asks the radar for nothing. No require call
// is spelled out here: the cycle check reads comments too.
export function bankReport(here: string, spawnRoom: string): string {
    const dist = rooms(here, spawnRoom);
    if (dist === Infinity) return `no route ${here} > ${spawnRoom}`;
    const names = hwyRooms(here, Math.min(dist, kMaxScanRooms)).filter(name => name !== spawnRoom);
    const banks: string[] = [];
    let unseen = 0;
    let stale = 0;
    for (const name of names) {
        const intel = RoomIntel.get(name);
        if (!intel) {
            unseen++;
            continue;
        }
        if (!Game.rooms[name] && intel.staleness > kBankStale) stale++;
        const left = intel.powerTTL;
        if (!left) continue;
        const to = rooms(here, name);
        banks.push(`${name}[rooms:${to} go<${bankBelow(here, name, spawnRoom)} decays:${left} seen:${intel.staleness}t${intel.powerHurt ? " HURT" : ""}${to >= dist ? " FAR" : ""}]`);
    }
    return `${here} > ${spawnRoom} rooms:${dist} spawn<${dist * kTicksPerRoom + kRenewMargin} highway rooms:${names.length} never seen:${unseen} stale:${stale} banks:${banks.join(" ") || "-"}`;
}
