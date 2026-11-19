import type { MyPowerCreep } from "powercreep";
import { defaultRewalker, WalkOptions, WalkReturnCode } from "Rewalker";
import { walkTo } from "mybasecreep";
import { roomCenterPos } from "intel";
import { effectLeft, kRenewedTTL, powerSpawnIn, renewBelow } from "newroomquest";

// The bait quest: a power creep with PWR_SHIELD stands just outside the
// reach of a room's armed hostiles, shields itself when they close in, and
// works its way toward them one shield at a time
// (MyPowerCreep.questBait; the Bait mission, ms.bait.ts). One tick of it,
// questBait(me, roomName, opts), answers a status string.
//
// Targets: the room's hostile creeps with an active ATTACK or RANGED_ATTACK
// part, not Source Keepers (they never follow) and not allies. Unarmed ones
// (miners, haulers) are not bait targets, and only the target room's
// creeps count: one on the far side of an exit is out of the game until it
// comes back. Reach: 3 for a creep with RANGED_ATTACK, 1 for melee only.
//
// In the target room, every tick, the first that applies:
//   enable  the controller has no power enabled: walk beside it and
//           enableRoom (a neutral, reserved or foreign controller will do,
//           not one under a foreign safe mode). Until then she has no
//           shield, and a ranged creep keeps pace with her: with a target
//           in the room she walks back out (unless she already stands
//           beside the controller), and from the room next door she does
//           not go in while a target is seen there (entryHold).
//   guard   a target reaches the tile she stands on:
//             no shield here: PWR_SHIELD when it can go up (off cooldown,
//               no rampart on the tile, and the energy, see Supplies), else
//               a step to the neighbouring tile the targets hurt least;
//             shielded, the shield power cooled down and the hop
//               affordable (see Survival): a step to a neighbouring tile
//               just out of every target's reach (the hop), where she is
//               bait again and casts when they close in. With no such tile
//               beside her (a target has come nearer than its reach) she
//               stays in the shield. Until 12 Nov 2026 the hop went one
//               tile toward the nearest target instead, which walked a
//               ranger that kept its range back to the room's edge.
//             shielded with no hop open from her tile at all (pinned: a
//               target at its full reach on one side, the room's edge or
//               terrain on the other) and the shield on its last tick: a
//               step to a neighbouring tile that has a hop open, no worse
//               under fire than hers (the sidestep). The shield there
//               stands a tick after she arrives, the same one shot a
//               shield renewed in place costs, and from there the hops,
//               which cost none, go on. At W5N3's 23,2 with the ranger at
//               25,5 she stood for 250 ticks losing 170 hits per shield.
//             shielded and the shield's rampart under its full hits:
//               PWR_FORTIFY on it (5 ops, invulnerable 2 ticks at level 2).
//   bait    targets in the room, none in reach: within kEarlyRange of the
//           nearest target's reach, and shields known to cost nothing
//           (memory.baitq.free), PWR_SHIELD at once (the early shield), and
//           in a standing shield of hers she waits; else walk to the bait spot, the
//           tile nearest her at the bait range (reach + 1) of the nearest
//           target and out of the reach of every target (one ring further
//           out at a time, up to kBaitRings, when the ring has no such
//           tile). This is also how she leaves a shield to follow targets
//           that moved off. A spot the Rewalker finds no walk to puts that
//           target aside for kNoPathTicks.
//   wait    no target: stand on the wait spot (memory.baitq.spot): the free
//           tile nearest the room's centre that holds no structure (no
//           road) or site, is kSpotEdge or more from the edges and is not
//           beside the controller, a source or the mineral.
// GENERATE_OPS on any tick no other power was used, wherever powers work
// and the store has room for the ops. One power a tick: the shield, then a
// hop (which casts nothing), then fortify, then GENERATE_OPS.
//
// Supplies. The engine (processor/intents/power-creeps/usePower.js, Nov
// 2026) charges PWR_SHIELD nothing but its cooldown, although POWER_INFO
// lists energy: 100. The quest assumes the listed cost until its first
// shield shows otherwise: the tick after a cast it compares the energy
// aboard with what was there (memory.baitq.shot), and a shield that went up
// with the energy untouched sets memory.baitq.free for good. Loads, taken in
// the home room before setting out: kEnergyLoad energy and kOpsLoad ops
// (three shields, sixty fortifies, kSpareRoom left for GENERATE_OPS), or
// with free shields no energy and kOpsLoadFree ops. A reload trip is
// latched (memory.baitq.trip) when she is under one shield's energy with
// shields not free and nothing reaches her: to the home room when she is
// out of ops as well, else to the nearest room of ours (route from the
// target) whose storage, terminal or a container holds kEnergyLoad. Without
// a store that can refill her she carries on short; a trip that ends still
// short (memory.baitq.loaded) is not latched again for kReloadRetry ticks.
// Ops alone send her nowhere (since 12 Nov 2026; before, under one
// fortify's ops was a trip home): the shield holds without the fortify, so
// she baits on with what GENERATE_OPS gives her, a fortify per 5 ops, and
// takes the ops load whenever a renew or heal trip has her home.
// GENERATE_OPS leaves the room the energy load needs.
//
// Survival. A power creep heals only in a room whose towers heal it
// (struct.tower.ts heals our power creeps, a hurt one before anything but
// creeps) and a dead one sits out eight hours. Below the floor, the larger
// of kFloorFrac of her hits and every target's damage for kExposeTicks
// ticks plus kLeapCost of a tick for each tile to the exit toward home
// (she leaves under fire, a shield a tile, and must get out alive),
// and under kHealedFrac of them, she latches a heal trip home and waits beside the home storage until she
// has kHealedFrac of her hits back (with no tower of ours in the home room
// she waits there hurt). A hop leaves the shield for a tile out of reach;
// the targets that follow get one tick at her before the next shield
// stands (the rampart stands from the tick after the cast), so it is only
// taken while kHopTicks ticks of the damage she is under now leave her over
// the floor: one such tick is 170 hits against a 17 RANGED_ATTACK creep.
// Renew: under the walk home (route rooms x 50 + 300, newroomquest's
// renewBelow) she latches a renew trip to opts.home's power spawn, until
// kRenewedTTL. Leaving (renew, heal, reload or a pause) with a target close
// she leapfrogs out (leaveUnderFire: a shield, a hop toward the exit when
// the shield power is ready, the next shield), the renew trip only while
// its ticks allow; with nothing close she walks.
// No shield stands one step from the room's edge (shieldable): she does not
// bait, hop or cast there, and caught there she steps inward first.
// Away from the target room she does not raise shields: walks go through
// the Rewalker, which keeps clear of hostile reach by cost. Walks inside
// the target room are searched in that room alone (walkIn).

// Loads (see the header).
const kEnergyLoad = 300;
const kOpsLoad = 300;
const kOpsLoadFree = 500;
// Room a load leaves for GENERATE_OPS.
const kSpareRoom = 100;
// Hits floor: this share of her hits...
const kFloorFrac = 0.5;
// ...or this many ticks of the targets' damage, whichever is larger.
const kExposeTicks = 10;
// Holding next door (entryHold): within this range of that room's centre,
// and backing off from a target there this far outside its reach.
const kHoldRange = 15;
const kHoldMargin = 3;
// The walk out counted when no exit is found.
const kNoExitRange = 25;
// What a tile of the leapfrog out costs, in ticks of the targets' damage.
// Measured 13 Nov 2026 in W5N3: 2040 hits over 24 tiles with a 170-a-tick
// ranger three tiles behind all the way (0.5 a tile).
const kLeapCost = 0.6;
// A heal trip ends with this share of her hits back.
const kHealedFrac = 0.95;
// Ticks of exposure a hop is budgeted (one, and one for a late cast).
const kHopTicks = 2;
// A target whose bait spot has no walk is set aside this many ticks.
const kNoPathTicks = 20;
// A reload trip that left her still short is not latched again for this many ticks.
const kReloadRetry = 100;
// Rings past the bait range tried for a bait spot.
const kBaitRings = 3;
// Bait spots this close are walked by single steps, the rest by the Rewalker.
const kStepRange = 3;
// The early shield goes up this far outside the nearest target's reach.
const kEarlyRange = 2;
// The sidestep is taken with this many ticks of the shield left, or fewer.
const kSideTicks = 1;
// The wait spot: searched this far from the room's centre, this far off the edges.
const kSpotRange = 15;
const kSpotEdge = 3;

export interface BaitQuestMemory {
    // The room the wait spot belongs to.
    room?: string
    // Wait spot, x * 50 + y.
    spot?: number
    // Trip latched: home to renew, home to heal, a store to reload.
    renew?: boolean
    // The renew trip was set out on for a power bank (renewbank.ts).
    rb?: boolean
    trip?: "heal" | "reload"
    // Room the reload trip loads in.
    load?: string
    // Tick a reload trip ended with her still short (no relatch for kReloadRetry).
    loaded?: number
    // Shields raised in a row while leaving.
    turtle?: number
    // Last shield cast: tick and energy aboard, checked the next tick.
    shot?: { at: number, e: number }
    // Shields cost no energy (learned from the first one).
    free?: boolean
    // Hits last tick, for the damage tally.
    hits?: number
    // Tick a target was last seen in the room.
    seen?: number
    // Target id -> tick until which its bait spot is not walked to.
    nopath?: { [id: string]: number }
    // Running totals: shield, fortify, hop, ops, dmg, baited (ticks), enable,
    // miss (a shield that did not go up), trips.
    n?: { [what: string]: number }
    // Stamps for the route watch (baitAssigned, baiters): the last tick the
    // quest ran for the room, and the last tick she was at work in it (in
    // the room, powers working, no trip or pause).
    at?: number
    on?: number
}

// A stamp counts this many ticks (a tick or two lost to the CPU gate).
const kStampTicks = 5;

function stamped(roomName: string, field: "at" | "on"): PowerCreep[] {
    const out: PowerCreep[] = [];
    for (const name in Game.powerCreeps) {
        const q = Memory.powerCreeps?.[name]?.baitq as BaitQuestMemory | undefined;
        if (!q || q.room !== roomName || (q[field] || 0) + kStampTicks < Game.time) continue;
        out.push(Game.powerCreeps[name]);
    }
    return out;
}

// A bait quest is running for the room, wherever its power creep is: the
// room's decoy is hers to be (routewatch.toxic lays no toxic for it).
export function baitAssigned(roomName: string): boolean {
    return stamped(roomName, "at").length > 0;
}

// The power creeps at work as bait in the room: what routewatch counts as
// its decoys beside a mission's toxics.
export function baiters(roomName: string): PowerCreep[] {
    return stamped(roomName, "on").filter(pc => pc.ticksToLive !== undefined && pc.pos.roomName === roomName);
}

declare global {
    interface PowerCreepMemory {
        baitq?: BaitQuestMemory
    }
}

export interface BaitQuestOpts {
    // The room with the power spawn: renew, reload, heal.
    home: string
    // Go home and wait there (loaded, healing, renewing).
    paused?: boolean
}

export function baitMemory(me: MyPowerCreep): BaitQuestMemory {
    const mem = me.memory;
    return mem.baitq = mem.baitq || {};
}

function count(mem: BaitQuestMemory, what: string, n = 1) {
    const tally = mem.n = mem.n || {};
    tally[what] = (tally[what] || 0) + n;
}

function opsOf(me: MyPowerCreep): number {
    return me.store?.[RESOURCE_OPS] || 0;
}

function energyOf(me: MyPowerCreep): number {
    return me.store?.energy || 0;
}

// Powers work here: a controller needs power enabled and no foreign safe mode.
function powersWork(room: Room | null): boolean {
    if (!room) return false;
    const ctrl = room.controller;
    if (!ctrl) return true;
    return ctrl.isPowerEnabled && (ctrl.my || !ctrl.safeMode);
}

function isExit(x: number, y: number): boolean {
    return x <= 0 || y <= 0 || x >= 49 || y >= 49;
}

// --- targets and their damage ---------------------------------------------------

function isTarget(c: Creep): boolean {
    if (c.owner.username === "Source Keeper" || defaultRewalker().isAllied(c)) return false;
    return c.getActiveBodyparts(RANGED_ATTACK) > 0 || c.getActiveBodyparts(ATTACK) > 0;
}

export function baitTargets(room: Room): Creep[] {
    return room.find(FIND_HOSTILE_CREEPS).filter(isTarget);
}

function reachOf(h: Creep): number {
    return h.getActiveBodyparts(RANGED_ATTACK) ? 3 : 1;
}

function reaches(h: Creep, pos: RoomPosition): boolean {
    return h.pos.getRangeTo(pos) <= reachOf(h);
}

// Damage a part of `type` deals, boosts included.
function partPower(h: Creep, type: BodyPartConstant, base: number, key: string): number {
    let sum = 0;
    for (const part of h.body) {
        if (part.type !== type || part.hits <= 0) continue;
        const boost = part.boost && (BOOSTS as any)[type]?.[part.boost]?.[key];
        sum += base * (boost || 1);
    }
    return sum;
}

// What `h` can deal to a creep on pos in one tick (boosts included; also
// Declaimer.threat).
export function damageAt(h: Creep, pos: RoomPosition): number {
    const range = h.pos.getRangeTo(pos);
    let dmg = 0;
    if (range <= 3) dmg += partPower(h, RANGED_ATTACK, RANGED_ATTACK_POWER, "rangedAttack");
    if (range <= 1) dmg += partPower(h, ATTACK, ATTACK_POWER, "attack");
    return dmg;
}

function damageAll(hs: Creep[], pos: RoomPosition): number {
    return _.sum(hs, h => damageAt(h, pos));
}

// The hits she breaks off under (see the header): what the leapfrog out
// costs with every target following, and kExposeTicks of their fire more.
// The way out is to the exit toward `dest` (home), the one she takes, not
// the nearest: counted to the nearest exit, a heal trip latched at 3940
// hits at W5N3's 15,15 (15 tiles from the west edge) had 34 tiles to go
// east and was down to 1900 with ten still ahead (13 Nov 2026).
function floorOf(me: MyPowerCreep, hs: Creep[], dest: string): number {
    const dps = _.sum(hs, h => partPower(h, RANGED_ATTACK, RANGED_ATTACK_POWER, "rangedAttack") + partPower(h, ATTACK, ATTACK_POWER, "attack"));
    if (!dps) return me.hitsMax * kFloorFrac;
    const toward = exitsToward(me.room!, dest);
    const exit = toward.length ? me.pos!.findClosestByRange(toward) : me.pos!.findClosestByRange(FIND_EXIT);
    const out = exit ? me.pos!.getRangeTo(exit) : kNoExitRange;
    return Math.max(me.hitsMax * kFloorFrac, dps * (kExposeTicks + kLeapCost * out));
}

// --- tiles --------------------------------------------------------------------------

// A tile she can step onto and stand on: no wall, obstacle, foreign
// rampart, construction site or creep, off the exits.
function standable(room: Room, x: number, y: number, me: MyPowerCreep): boolean {
    if (isExit(x, y)) return false;
    if (room.getTerrain().get(x, y) === TERRAIN_MASK_WALL) return false;
    const pos = new RoomPosition(x, y, room.name);
    for (const s of pos.lookFor(LOOK_STRUCTURES)) {
        if (s.structureType === STRUCTURE_RAMPART) {
            const r = s as StructureRampart;
            if (!r.my && !r.isPublic) return false;
        } else if (_.contains(OBSTACLE_OBJECT_TYPES, s.structureType)) {
            return false;
        }
    }
    if (pos.lookFor(LOOK_CONSTRUCTION_SITES).length) return false;
    const here = me.pos!;
    if (here.x === x && here.y === y) return true;
    return !pos.lookFor(LOOK_CREEPS).length && !pos.lookFor(LOOK_POWER_CREEPS).length;
}

function neighbours(room: Room, me: MyPowerCreep): RoomPosition[] {
    const pos = me.pos!;
    const out: RoomPosition[] = [];
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (!dx && !dy) continue;
            const x = pos.x + dx;
            const y = pos.y + dy;
            if (standable(room, x, y, me)) out.push(new RoomPosition(x, y, room.name));
        }
    }
    return out;
}

// A walk inside the target room is searched in that room alone
// (WalkOptions.stayInRoom). The Rewalker prices a room another player holds
// well over an empty one, and from W5N3's east entrance it planned the walk
// to the controller, 32 tiles away, as 109 steps out through W4N3 and two
// keeper rooms and back in from the north; the quest, finding her outside,
// sent her back in by the nearest exit, and she crossed that border every
// tick (12 Nov 2026).
const kRoomWalk: Readonly<WalkOptions> = Object.freeze({ stayInRoom: true });

function walkIn(me: MyPowerCreep, pos: RoomPosition, range: number): WalkReturnCode {
    return walkTo(me, pos, range, kRoomWalk);
}

// Can a shield stand on the tile? The game builds no rampart one step from
// a room's edge (utils.checkConstructionSite: only with terrain wall on the
// edge beside it), and PWR_SHIELD answers OK there and raises nothing, with
// no cooldown either. At W5N3's 1,21 she cast one a tick for 23 ticks and
// lost 3400 hits to the ranger she had pushed to the border (12 Nov 2026).
function shieldable(pos: RoomPosition): boolean {
    return pos.x > 1 && pos.x < 48 && pos.y > 1 && pos.y < 48;
}

function rampartAt(pos: RoomPosition): StructureRampart | undefined {
    return _.find(pos.lookFor(LOOK_STRUCTURES), s => s.structureType === STRUCTURE_RAMPART) as StructureRampart | undefined;
}

function step(me: MyPowerCreep, to: RoomPosition): boolean {
    if (!me.intents.canMove()) return false;
    return me.moveDir(me.pos!.getDirectionTo(to)) === OK;
}

// --- powers ---------------------------------------------------------------------------

function shieldEnergy(mem: BaitQuestMemory): number {
    if (mem.free) return 0;
    return (POWER_INFO[PWR_SHIELD] as { energy?: number }).energy || 0;
}

// The shield can go up on her tile this tick.
function canShield(me: MyPowerCreep, mem: BaitQuestMemory): boolean {
    if (me.intents.has("power") || !me.powerReady(PWR_SHIELD)) return false;
    if (energyOf(me) < shieldEnergy(mem)) return false;
    if (!powersWork(me.room)) return false;
    return shieldable(me.pos!) && !rampartAt(me.pos!);
}

function castShield(me: MyPowerCreep, mem: BaitQuestMemory): boolean {
    const e = energyOf(me);
    const err = me.shield();
    if (err !== OK) {
        me.log("bait quest: shield failed", err);
        return false;
    }
    mem.shot = { at: Game.time, e };
    count(mem, "shield");
    return true;
}

// The tick after a cast: did the shield go up, and did it cost energy?
function checkShot(me: MyPowerCreep, mem: BaitQuestMemory) {
    const shot = mem.shot;
    if (!shot || shot.at >= Game.time) return;
    delete mem.shot;
    if (shot.at !== Game.time - 1) return;
    const r = rampartAt(me.pos!);
    if (!r?.my || !effectLeft(r, PWR_SHIELD)) {
        count(mem, "miss");
        me.log("bait quest: the shield cast last tick did not go up");
        return;
    }
    if (mem.free === undefined || (mem.free && energyOf(me) < shot.e)) {
        mem.free = energyOf(me) >= shot.e;
        me.log("bait quest: shields cost", mem.free ? "no energy" : `${shot.e - energyOf(me)} energy`);
    }
}

// The shield's full hits: its level's effect.
function shieldMax(r: StructureRampart): number {
    // The shield's effect has `power`, not `effect` (see effectLeft).
    const e = _.find(r.effects || [], x => (x.effect ?? (x as { power?: number }).power) === PWR_SHIELD) as PowerEffect | undefined;
    const effect = (POWER_INFO[PWR_SHIELD] as { effect: number[] }).effect;
    return e ? effect[e.level - 1] || 0 : r.hitsMax;
}

function fortifyDue(me: MyPowerCreep, r: StructureRampart): boolean {
    if (me.intents.has("power") || !me.powerReady(PWR_FORTIFY)) return false;
    if (effectLeft(r, PWR_FORTIFY)) return false;
    return r.hits < shieldMax(r);
}

function idleOps(me: MyPowerCreep, mem: BaitQuestMemory) {
    if (me.intents.has("power") || !me.powerReady(PWR_GENERATE_OPS)) return;
    if (!powersWork(me.room)) return;
    const gain = (POWER_INFO[PWR_GENERATE_OPS] as { effect: number[] }).effect[me.powerLevel(PWR_GENERATE_OPS) - 1] || 0;
    // Keep the room the energy load needs: ops filling it would leave a
    // reload trip nothing to take the energy into.
    const energyRoom = Math.max(0, loadOf(mem).energy - energyOf(me));
    if (me.free - gain < energyRoom) return;
    if (me.generateOps() === OK) count(mem, "ops", gain);
}

// --- moves under fire -------------------------------------------------------------------

// Step to the neighbouring tile (or stay) the targets hurt least, nearer
// the furthest from the nearest of them on a tie.
function flee(me: MyPowerCreep, room: Room, hs: Creep[], s: string): string {
    const here = me.pos!;
    const score = (p: RoomPosition) => damageAll(hs, p) * 100 - Math.min(...hs.map(h => h.pos.getRangeTo(p))) + (shieldable(p) ? 0 : 50);
    let best = here;
    let bestScore = score(here);
    for (const p of neighbours(room, me)) {
        const sc = score(p);
        if (sc < bestScore) {
            best = p;
            bestScore = sc;
        }
    }
    if (best !== here) step(me, best);
    return s;
}

function nearest(me: MyPowerCreep, hs: Creep[]): Creep {
    return _.min(hs, h => me.pos!.getRangeTo(h)) as Creep;
}

// The hop (see the header): a neighbouring tile out of every target's
// reach (one step from a tile in reach, so just out of it) that a shield
// can stand on, with no rampart of anyone's; the one nearest the nearest
// target first, then the one nearest the room's middle (off the edges).
// null when there is none or it is not affordable.
function hopTile(me: MyPowerCreep, room: Room, hs: Creep[], floor: number): RoomPosition | null {
    if (me.hits - kHopTicks * damageAll(hs, me.pos!) < floor) return null;
    const n = nearest(me, hs);
    const tiles = neighbours(room, me).filter(p => shieldable(p) && !rampartAt(p) && !_.any(hs, h => reaches(h, p)));
    const best = _.min(tiles, p => p.getRangeTo(n) * 100 + p.getRangeTo(25, 25)) as RoomPosition | number;
    return typeof best === "number" ? null : best;
}

// Under fire (something reaches her tile): see "guard" in the header.
function guard(me: MyPowerCreep, mem: BaitQuestMemory, room: Room, hs: Creep[], floor: number): string {
    const shield = rampartAt(me.pos!);
    if (!shield?.my) {
        if (canShield(me, mem) && castShield(me, mem)) return "guard: shield up";
        if (!shieldable(me.pos!)) {
            const to = _.min(neighbours(room, me).filter(p => shieldable(p) && !rampartAt(p)), p => damageAll(hs, p)) as RoomPosition | number;
            if (typeof to !== "number" && step(me, to)) return `guard: no shield stands here, to ${to.x},${to.y}`;
        }
        return flee(me, room, hs, `guard: exposed (${me.powerCooldown(PWR_SHIELD) ? `shield cooldown ${me.powerCooldown(PWR_SHIELD)}` : "no shield"}), stepping out`);
    }
    if (me.powerReady(PWR_SHIELD) && energyOf(me) >= shieldEnergy(mem)) {
        const hop = hopTile(me, room, hs, floor);
        if (hop && step(me, hop)) {
            count(mem, "hop");
            return `guard: hop to ${hop.x},${hop.y}`;
        }
        if (!hop && effectLeft(shield, PWR_SHIELD) <= kSideTicks) {
            const side = sideTile(me, room, hs);
            if (side && step(me, side)) {
                count(mem, "side");
                return `guard: sidestep to ${side.x},${side.y}`;
            }
        }
    }
    if (fortifyDue(me, shield)) {
        if (me.fortify(shield) === OK) {
            count(mem, "fortify");
            return `guard: fortify ${shield.hits}`;
        }
    }
    return `guard: shielded ${shield.hits} (${effectLeft(shield, PWR_SHIELD)}t)`;
}

// The hops open from `pos`: the tiles beside it out of every target's reach
// that a shield can stand on (by terrain; what stands on them is the hop's
// to check).
function hopsFrom(room: Room, pos: RoomPosition, hs: Creep[]): number {
    const terrain = room.getTerrain();
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (!dx && !dy) continue;
            const x = pos.x + dx;
            const y = pos.y + dy;
            if (x < 0 || y < 0 || x > 49 || y > 49 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
            const p = new RoomPosition(x, y, room.name);
            if (shieldable(p) && !_.any(hs, h => reaches(h, p))) n++;
        }
    }
    return n;
}

// The sidestep (see the header): pinned, the neighbouring tile with the
// most hops open, nearer the room's middle on a tie, where the targets
// deal no more than on hers. null when a hop is open from her own tile
// (hopTile's business, taken or not) or no neighbour has one.
function sideTile(me: MyPowerCreep, room: Room, hs: Creep[]): RoomPosition | null {
    const here = me.pos!;
    if (hopsFrom(room, here, hs)) return null;
    const dmg = damageAll(hs, here);
    const tiles = neighbours(room, me).filter(p => shieldable(p) && !rampartAt(p) && damageAll(hs, p) <= dmg && hopsFrom(room, p, hs) > 0);
    const best = _.max(tiles, p => hopsFrom(room, p, hs) * 100 - p.getRangeTo(25, 25)) as RoomPosition | number;
    return typeof best === "number" ? null : best;
}

// --- spots --------------------------------------------------------------------------------

// The bait spot (see "bait" in the header), or null.
function baitSpot(me: MyPowerCreep, room: Room, hs: Creep[], n: Creep): RoomPosition | null {
    const base = reachOf(n) + 1;
    const here = me.pos!;
    for (let r = base; r <= base + kBaitRings; r++) {
        let best: RoomPosition | null = null;
        let bestRange = Infinity;
        for (let dx = -r; dx <= r; dx++) {
            for (let dy = -r; dy <= r; dy++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                const x = n.pos.x + dx;
                const y = n.pos.y + dy;
                if (isExit(x, y)) continue;
                const d = Math.max(Math.abs(here.x - x), Math.abs(here.y - y));
                if (d >= bestRange) continue;
                const p = new RoomPosition(x, y, room.name);
                if (!shieldable(p) || _.any(hs, h => reaches(h, p))) continue;
                if (!standable(room, x, y, me)) continue;
                best = p;
                bestRange = d;
            }
        }
        if (best) return best;
    }
    return null;
}

function spotOk(room: Room, x: number, y: number, me: MyPowerCreep): boolean {
    if (x < kSpotEdge || y < kSpotEdge || x > 49 - kSpotEdge || y > 49 - kSpotEdge) return false;
    if (!standable(room, x, y, me)) return false;
    const pos = new RoomPosition(x, y, room.name);
    // Her own shield on the spot is no reason to give it up.
    if (_.any(pos.lookFor(LOOK_STRUCTURES), s => !(s.structureType === STRUCTURE_RAMPART && (s as StructureRampart).my && effectLeft(s, PWR_SHIELD)))) return false;
    if (room.controller && pos.inRangeTo(room.controller, 2)) return false;
    return !pos.findInRange(FIND_SOURCES, 1).length && !pos.findInRange(FIND_MINERALS, 1).length;
}

const kNoSpotTicks = 100;
const noSpot = new Map<string, number>();

function waitSpot(me: MyPowerCreep, mem: BaitQuestMemory, room: Room): RoomPosition | null {
    if (mem.spot !== undefined) {
        const x = Math.floor(mem.spot / 50);
        const y = mem.spot % 50;
        if (spotOk(room, x, y, me)) return new RoomPosition(x, y, room.name);
        delete mem.spot;
    }
    // A room with no such tile is searched again only every kNoSpotTicks.
    const none = noSpot.get(room.name);
    if (none !== undefined && Game.time - none < kNoSpotTicks) return null;
    const c = roomCenterPos(room.name);
    for (let r = 0; r <= kSpotRange; r++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dy = -r; dy <= r; dy++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                const x = c.x + dx;
                const y = c.y + dy;
                if (!spotOk(room, x, y, me)) continue;
                mem.spot = x * 50 + y;
                return new RoomPosition(x, y, room.name);
            }
        }
    }
    noSpot.set(room.name, Game.time);
    return null;
}

// Single steps near the spot, keeping out of reach unless a shield can go
// up; the Rewalker further out. A status, or null when there is no walk.
function goTo(me: MyPowerCreep, mem: BaitQuestMemory, room: Room, hs: Creep[], to: RoomPosition): "here" | "moving" | null {
    const here = me.pos!;
    const d = here.getRangeTo(to);
    if (!d) return "here";
    if (d <= kStepRange) {
        const shieldable = canShield(me, mem);
        const closer = neighbours(room, me).filter(p => p.getRangeTo(to) < d);
        const tiles = closer.filter(p => shieldable || !_.any(hs, h => reaches(h, p)));
        const best = _.min(tiles, p => p.getRangeTo(to) * 100 + damageAll(hs, p)) as RoomPosition | number;
        if (typeof best !== "number") {
            step(me, best);
            return "moving";
        }
        // Every step nearer is in reach and no shield could go up there:
        // hold rather than let the Rewalker (which only prices reach) take it.
        if (closer.length) return "moving";
    }
    return walkIn(me, to, 0) === ERR_NO_PATH ? null : "moving";
}

// --- leaving under fire ---------------------------------------------------------------------

// The tiles of this room the walk to room `dest` leaves by: the exit on the
// side the route takes. None in `dest` itself, or with no route.
function exitsToward(room: Room, dest: string): RoomPosition[] {
    if (room.name === dest) return [];
    const next = defaultRewalker().getRoute(room.name, dest)[1];
    const dir = next ? room.findExitTo(next) : ERR_NO_PATH;
    if (dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS) return [];
    return room.find(dir as ExitConstant);
}

// A tile in a target's reach costs this much when the way out is planned.
const kReachCost = 10;
// A way out whose next step is in reach is planned afresh once it is this old.
const kOutReplan = 50;

// The way out she is on, per power creep (heap: a global reset plans again).
const outPlans = new Map<string, { room: string, dest: string, at: number, tiles: number[] }>();

// Plan the way out: a path from her tile to `exits`, searched in this room
// with obstacle structures closed and the tiles in the targets' reach at
// kReachCost, so it bends round where they stand now. Packed x * 50 + y,
// her own tile first.
function planOut(me: MyPowerCreep, room: Room, hs: Creep[], exits: RoomPosition[]): number[] {
    const here = me.pos!;
    const terrain = room.getTerrain();
    const mat = new PathFinder.CostMatrix();
    for (const h of hs) {
        const r = reachOf(h);
        for (let x = Math.max(0, h.pos.x - r); x <= Math.min(49, h.pos.x + r); x++) {
            for (let y = Math.max(0, h.pos.y - r); y <= Math.min(49, h.pos.y + r); y++) {
                // A wall keeps its terrain cost: a matrix value would open it.
                if (terrain.get(x, y) !== TERRAIN_MASK_WALL) mat.set(x, y, kReachCost);
            }
        }
    }
    for (const s of room.find(FIND_STRUCTURES)) {
        const shut = s.structureType === STRUCTURE_RAMPART
            ? !(s as StructureRampart).my && !(s as StructureRampart).isPublic
            : _.contains(OBSTACLE_OBJECT_TYPES, s.structureType);
        if (shut) mat.set(s.pos.x, s.pos.y, 0xff);
    }
    const ret = PathFinder.search(here, exits.map(pos => ({ pos, range: 0 })), {
        maxRooms: 1,
        plainCost: 1,
        swampCost: 1,
        roomCallback: name => name === room.name ? mat : false,
    });
    return [here.x * 50 + here.y, ...ret.path.map(q => q.x * 50 + q.y)];
}

// The leapfrog's next tile: the next step of the way out she is on
// (outPlans), planned when she has none for this room and destination or
// has left it. Out of reach, that step is taken; in reach only on the
// shield's last tick (`last`) and where the targets deal no more than
// here, the one shot a shield renewed in place costs too. null: stay.
// The plan is kept, not searched each time: with the reach priced in, a
// fresh search changed sides of the wall east of W5N3's 24,18 each time
// the ranger followed her and she hopped between 24,18 and 25,19; by the
// range to the exit she stood against that wall; and over terrain alone
// the way led through the ranger's reach, a shot a tile (13 Nov 2026). A
// plan whose next step is in reach is redone, but only once it is
// kOutReplan old.
function leaveTile(me: MyPowerCreep, room: Room, hs: Creep[], exits: RoomPosition[], dest: string, last: boolean): RoomPosition | null {
    if (!exits.length) return null;
    const here = me.pos!;
    const xy = here.x * 50 + here.y;
    const reached = (n: number) => _.any(hs, h => h.pos.getRangeTo(Math.floor(n / 50), n % 50) <= reachOf(h));
    let plan = outPlans.get(me.name);
    let i = plan && plan.room === room.name && plan.dest === dest ? plan.tiles.indexOf(xy) : -1;
    const stale = !!plan && i >= 0 && Game.time - plan.at >= kOutReplan && plan.tiles[i + 1] !== undefined && reached(plan.tiles[i + 1]);
    if (!plan || i < 0 || stale) {
        plan = { room: room.name, dest, at: Game.time, tiles: planOut(me, room, hs, exits) };
        outPlans.set(me.name, plan);
        i = 0;
    }
    const n = plan.tiles[i + 1];
    if (n === undefined) return null;
    const next = new RoomPosition(Math.floor(n / 50), n % 50, room.name);
    if (!standable(room, next.x, next.y, me)) {
        outPlans.delete(me.name);
        return null;
    }
    if (!reached(n)) return next;
    return last && damageAll(hs, next) <= damageAll(hs, here) ? next : null;
}

// Leaving (a renew, heal or reload trip, or a pause) with a target close
// (within kEarlyRange of its reach): the leapfrog. In a shield of hers she
// stays until the shield power is ready, then hops a tile toward the exit
// (leaveTile) and raises the next one there; the target that follows gets
// at most the one tick at her, and usually none (the early shield). So the
// way out costs a shield a tile, not a shot a tick. Until 13 Nov 2026 she
// raised shield after shield where she stood while under twice her floor,
// which in the middle of a room she always is (the floor counts the walk
// to the exit): a heal trip latched at W5N3's 22,22 held her there for
// 470 ticks, a shot each time a shield ran out, 5640 hits down to 3940.
// A status while it holds her, null to walk on (nothing close, no shield
// to be had on this tile, or the shield power cooling down in the open).
function leaveUnderFire(me: MyPowerCreep, mem: BaitQuestMemory, room: Room, hs: Creep[], reaching: Creep[], dest: string): string | null {
    const pos = me.pos!;
    if (!_.any(hs, h => h.pos.getRangeTo(pos) <= reachOf(h) + kEarlyRange)) return null;
    const shield = rampartAt(pos);
    if (shield?.my) {
        if (fortifyDue(me, shield) && me.fortify(shield) === OK) count(mem, "fortify");
        if (me.powerReady(PWR_SHIELD) && energyOf(me) >= shieldEnergy(mem)) {
            const tile = leaveTile(me, room, hs, exitsToward(room, dest), dest, effectLeft(shield, PWR_SHIELD) <= kSideTicks);
            if (tile && step(me, tile)) {
                count(mem, "hop");
                return `leaving: hop to ${tile.x},${tile.y}`;
            }
        }
        return `leaving: in shield ${shield.hits}`;
    }
    // Reached, or (shields free) about to be: the next shield, here.
    if ((reaching.length || mem.free) && canShield(me, mem) && castShield(me, mem)) return "leaving: shield";
    return null;
}

// --- supplies and trips ---------------------------------------------------------------------

interface Load { energy: number, ops: number }

function loadOf(mem: BaitQuestMemory): Load {
    return mem.free ? { energy: 0, ops: kOpsLoadFree } : { energy: kEnergyLoad, ops: kOpsLoad };
}

function energyShort(me: MyPowerCreep, mem: BaitQuestMemory): boolean {
    return me.hasPower(PWR_SHIELD) && energyOf(me) < shieldEnergy(mem);
}

function opsShort(me: MyPowerCreep): boolean {
    return me.hasPower(PWR_FORTIFY) && opsOf(me) < me.opsCost(PWR_FORTIFY);
}

type Store = StructureStorage | StructureTerminal | StructureContainer;

function storesIn(room: Room): Store[] {
    const out: Store[] = [];
    for (const s of [room.storage, room.terminal]) if (s?.my) out.push(s);
    return out.concat(room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[]);
}

function opsAt(room: Room | undefined): number {
    if (!room) return 0;
    return _.sum([room.storage, room.terminal], s => s?.my ? s.store[RESOURCE_OPS] || 0 : 0);
}

// The nearest room of ours (by route from `from`) with a store holding `want` energy.
function energyRoomNear(from: string, want: number): string | null {
    let best: string | null = null;
    let bestDist = Infinity;
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller?.my) continue;
        if (!_.any(storesIn(room), s => s.store.energy >= want)) continue;
        const d = name === from ? 0 : defaultRewalker().getRouteDist(from, name);
        if (d < bestDist) {
            best = name;
            bestDist = d;
        }
    }
    return best;
}

// Where a reload trip goes, or null when no store of ours can refill her.
function reloadRoom(me: MyPowerCreep, mem: BaitQuestMemory, roomName: string, home: string): string | null {
    const load = loadOf(mem);
    if (opsShort(me) && opsAt(Game.rooms[home]) >= load.ops) return home;
    if (energyShort(me, mem)) return energyRoomNear(roomName, load.energy);
    return null;
}

// Load up in `room` toward `load`: surplus energy out, ops out when the
// energy needs their room, then energy and ops in. One transfer or
// withdraw a tick. A status while busy, else null.
function loadUp(me: MyPowerCreep, room: Room, load: Load): string | null {
    const energy = energyOf(me);
    const ops = opsOf(me);
    const storage = room.storage?.my ? room.storage : undefined;
    const opsStore = _.find([room.storage, room.terminal], s => !!s?.my && s.store.getFreeCapacity() > 0);
    const into = (s: Structure, res: ResourceConstant, amount: number, what: string): string => {
        if (!me.isNearTo(s)) {
            me.walkTo(s.pos, 1);
            return `load: to ${s.structureType} (${what})`;
        }
        if (!me.intents.canTransfer()) return "load: busy";
        me.transfer(s, res, amount);
        return `load: ${what}`;
    };
    const from = (s: Store, res: ResourceConstant, amount: number, what: string): string => {
        if (!me.isNearTo(s)) {
            me.walkTo(s.pos, 1);
            return `load: to ${s.structureType} (${what})`;
        }
        if (!me.intents.canWithdraw()) return "load: busy";
        me.withdraw(s, res, amount);
        return `load: ${what}`;
    };
    if (energy > load.energy && storage && storage.store.getFreeCapacity() > 0) {
        return into(storage, RESOURCE_ENERGY, Math.min(energy - load.energy, storage.store.getFreeCapacity()), "unloading energy");
    }
    const wantEnergy = Math.max(0, load.energy - energy);
    if (wantEnergy && me.free < wantEnergy && ops > load.ops && opsStore) {
        return into(opsStore, RESOURCE_OPS, Math.min(ops - load.ops, wantEnergy - me.free, opsStore.store.getFreeCapacity()), "unloading ops");
    }
    const room4ops = Math.max(0, me.free - kSpareRoom);
    if (wantEnergy && me.free > 0) {
        const src = me.pos!.findClosestByRange(storesIn(room).filter(s => s.store.energy > 0));
        if (src) return from(src, RESOURCE_ENERGY, Math.min(wantEnergy, me.free, src.store.energy), `taking energy`);
    }
    const wantOps = Math.min(Math.max(0, load.ops - ops), room4ops);
    if (wantOps > 0) {
        const src = _.find([room.storage, room.terminal], s => !!s?.my && (s.store[RESOURCE_OPS] || 0) > 0) as Store | undefined;
        if (src) return from(src, RESOURCE_OPS, Math.min(wantOps, src.store[RESOURCE_OPS] || 0), "taking ops");
    }
    return null;
}

// Waiting at home: beside the storage (else the power spawn) where the
// towers can reach her.
export function homeAnchor(home: Room): RoomPosition | null {
    const anchor = home.storage || powerSpawnIn(home.name);
    return anchor ? anchor.pos : null;
}

function homeWait(me: MyPowerCreep, home: Room, s: string): string {
    const anchor = homeAnchor(home);
    if (anchor) me.walkTo(anchor, 3);
    return s;
}

// Walks between rooms go to the tile she is after there, from wherever she
// is, and to the room itself (walkRoom) only when that tile is not known:
// a walk to a room ends in the corner she comes in by, which can be a
// pocket the target is reached from only by leaving again (see walkRoom in
// mybasecreep.ts).
function walkHome(me: MyPowerCreep, home: string) {
    const room = Game.rooms[home];
    const anchor = room && homeAnchor(room);
    if (anchor) me.walkTo(anchor, 3);
    else me.walkRoom(home);
}

// The target room's tile: the controller while power is not enabled there
// (seen), else the wait spot of the last visit.
function walkTarget(me: MyPowerCreep, mem: BaitQuestMemory, roomName: string) {
    const ctrl = Game.rooms[roomName]?.controller;
    if (ctrl && !ctrl.isPowerEnabled) me.walkTo(ctrl.pos, 1);
    else if (mem.spot !== undefined) me.walkTo(new RoomPosition(Math.floor(mem.spot / 50), mem.spot % 50, roomName), 0);
    else me.walkRoom(roomName);
}

function towersHeal(room: Room): boolean {
    return _.any(room.findStructs(STRUCTURE_TOWER) as StructureTower[], t => t.my && t.store.energy >= TOWER_ENERGY_COST);
}

// --- one tick ---------------------------------------------------------------------------------

export function questBait(me: MyPowerCreep, roomName: string, opts: BaitQuestOpts): string {
    const pos = me.pos;
    const mem = baitMemory(me);
    if (!pos) {
        delete mem.hits;
        delete mem.shot;
        return "not spawned";
    }
    if (mem.room !== roomName) {
        delete mem.spot;
        delete mem.nopath;
        mem.room = roomName;
    }
    mem.at = Game.time;
    if (mem.hits !== undefined && me.hits < mem.hits) count(mem, "dmg", mem.hits - me.hits);
    mem.hits = me.hits;
    checkShot(me, mem);
    const ret = tick(me, mem, pos, roomName, opts);
    idleOps(me, mem);
    return ret;
}

function tick(me: MyPowerCreep, mem: BaitQuestMemory, pos: RoomPosition, roomName: string, opts: BaitQuestOpts): string {
    const room = me.room!;
    const here = pos.roomName;
    const hs = baitTargets(room);
    const reaching = hs.filter(h => reaches(h, pos));
    const floor = floorOf(me, here === roomName ? hs : [], opts.home);

    // Latches.
    const ttl = me.ticksToLive;
    const renewAt = powerSpawnIn(opts.home) ? opts.home : null;
    if (mem.renew && (ttl >= kRenewedTTL || !renewAt)) delete mem.renew;
    // Due under the walk home, or earlier for a power bank nearer than
    // home (MyPowerCreep.renewDue, renewbank.ts); with a trip home on
    // anyway the renew is taken there.
    const due = !!renewAt && me.renewDue(renewAt, renewBelow(here, renewAt), !mem.trip && !opts.paused);
    if (due) mem.renew = true;
    // A trip set out on for a bank that is gone is over, unless the walk
    // home is due by now.
    const banked = !!me.memory.rbank;
    if (mem.renew && mem.rb && !banked && !due) delete mem.renew;
    if (banked && mem.renew) mem.rb = true;
    else delete mem.rb;
    if (mem.trip === "heal" && me.hits >= me.hitsMax * kHealedFrac) delete mem.trip;
    // Hurt as well as under the floor: a floor over the healed mark (ten
    // ticks of the room's damage above her hits) would otherwise send her
    // home again the tick she arrives, healed.
    if (mem.trip !== "heal" && me.hits < floor && me.hits < me.hitsMax * kHealedFrac) {
        mem.trip = "heal";
        delete mem.load;
        count(mem, "trips");
    }
    if (mem.loaded !== undefined && Game.time - mem.loaded >= kReloadRetry) delete mem.loaded;
    // Out of ops is no reason to leave (see Supplies): only the shield's energy.
    if (!mem.trip && mem.loaded === undefined && !reaching.length && energyShort(me, mem)) {
        const at = reloadRoom(me, mem, roomName, opts.home);
        if (at) {
            mem.trip = "reload";
            mem.load = at;
            count(mem, "trips");
        }
    }

    const leaving = mem.renew || mem.trip || opts.paused;
    if (leaving) {
        const tight = !!(mem.renew && renewAt && ttl < renewBelow(here, renewAt) - 150);
        const dest = mem.renew && renewAt ? me.renewRoom(renewAt) : mem.trip === "reload" && mem.load ? mem.load : opts.home;
        const held = tight ? null : leaveUnderFire(me, mem, room, hs, reaching, dest);
        if (held) return held;
        if (mem.renew && renewAt) return me.runRenew(renewAt);
        if (mem.trip === "reload" && mem.load) {
            if (here !== mem.load) {
                const store = Game.rooms[mem.load]?.storage;
                if (store?.my) me.walkTo(store.pos, 1);
                else me.walkRoom(mem.load);
                return `reload: to ${mem.load}`;
            }
            const busy = loadUp(me, room, loadOf(mem));
            if (busy) return `reload: ${busy}`;
            delete mem.trip;
            delete mem.load;
            // Nothing more to take here (no room aboard, the stores ran
            // dry) and still short: no relatch every tick.
            if (energyShort(me, mem)) {
                mem.loaded = Game.time;
                return "reload: loaded short";
            }
            return "reload: loaded";
        }
        if (here !== opts.home) {
            walkHome(me, opts.home);
            return `${mem.trip === "heal" ? "heal" : "paused"}: to ${opts.home}`;
        }
        if (mem.trip === "heal") {
            if (!towersHeal(room)) return homeWait(me, room, `heal: ${me.hits}/${me.hitsMax}, no tower of ours to heal`);
            return homeWait(me, room, `heal: ${me.hits}/${me.hitsMax}`);
        }
        const busy = loadUp(me, room, loadOf(mem));
        return busy ? `paused: ${busy}` : homeWait(me, room, "paused");
    }

    if (here !== roomName) {
        if (here === opts.home) {
            const busy = loadUp(me, room, loadOf(mem));
            if (busy) return `home: ${busy}`;
        }
        const hold = entryHold(here, roomName);
        if (hold) {
            // She has no shield here either (powers may not work in this
            // room): with a target of this room near its reach, on toward
            // home; else wait well off the border the targets would come
            // in by, so one that does is seen with room to spare.
            if (_.any(hs, h => h.pos.getRangeTo(pos) <= reachOf(h) + kHoldMargin)) {
                walkHome(me, opts.home);
                return `${hold}; armed here too, backing off`;
            }
            me.walkTo(new RoomPosition(25, 25, here), kHoldRange);
            return hold;
        }
        walkTarget(me, mem, roomName);
        return `to ${roomName}`;
    }
    return inRoom(me, mem, room, hs, reaching, floor, opts.home);
}

// In the room next to the target room: do not go in while a target is seen
// there and her powers do not work there yet (see "enable" in the header).
// With the room out of sight she goes in, and backs out if need be.
function entryHold(here: string, roomName: string): string | null {
    const target = Game.rooms[roomName];
    if (!target || powersWork(target)) return null;
    if (defaultRewalker().getRoute(here, roomName)[1] !== roomName) return null;
    const n = baitTargets(target).length;
    return n ? `hold: ${n} armed in ${roomName} and no power there yet` : null;
}

function inRoom(me: MyPowerCreep, mem: BaitQuestMemory, room: Room, hs: Creep[], reaching: Creep[], floor: number, home: string): string {
    if (hs.length) {
        mem.seen = Game.time;
        count(mem, "baited");
    }
    const ctrl = room.controller;
    // A foreign safe mode blocks every power of hers, enabled or not: no
    // shield, so no baiting.
    if (ctrl && ctrl.safeMode && !ctrl.my) return waitOrFlee(me, mem, room, hs, reaching, "safe mode");
    if (ctrl && !ctrl.isPowerEnabled) {
        if (hs.length && !me.isNearTo(ctrl)) {
            walkHome(me, home);
            return `enable: ${hs.length} armed here and no power yet, backing out`;
        }
        if (!me.isNearTo(ctrl)) {
            if (walkIn(me, ctrl.pos, 1) === ERR_NO_PATH) return waitOrFlee(me, mem, room, hs, reaching, "enable: no path to controller");
            return "enable: to controller";
        }
        const err = me.enableRoom(ctrl);
        if (err !== OK) return `enable: failed ${err}`;
        count(mem, "enable");
        return "enable: done";
    }
    mem.on = Game.time;
    if (reaching.length) return guard(me, mem, room, hs, floor);
    const nopath = mem.nopath || {};
    for (const id in nopath) if (nopath[id] <= Game.time) delete nopath[id];
    const live = hs.filter(h => !nopath[h.id]);
    if (live.length) {
        const n = nearest(me, live);
        // The early shield: within kEarlyRange of the nearest target's
        // reach she is bait already, and where shields cost nothing she
        // raises one before it closes in, so its first shot lands on the
        // rampart, not on her (cast only once reached, the rampart stands a
        // tick late and that shot is hers: 170 hits a time against the
        // W5N3 ranger). In a shield of hers she waits there.
        const range = me.getRangeTo(n);
        if (range <= reachOf(n) + kEarlyRange) {
            const own = rampartAt(me.pos!);
            if (own?.my) return `bait: shielded ${own.hits} at ${range} from ${n.owner.username} ${n.name}`;
            if (mem.free && canShield(me, mem) && castShield(me, mem)) return `bait: early shield at ${range} from ${n.owner.username} ${n.name}`;
        }
        const spot = baitSpot(me, room, hs, n);
        if (spot) {
            const went = goTo(me, mem, room, hs, spot);
            if (went === "here") return `bait: at ${me.getRangeTo(n)} from ${n.owner.username} ${n.name}`;
            if (went === "moving") return `bait: to ${spot.x},${spot.y} (${n.owner.username} ${n.name} at ${n.pos.x},${n.pos.y})`;
        }
        nopath[n.id] = Game.time + kNoPathTicks;
        mem.nopath = nopath;
        return `bait: no walk to ${n.name}, set aside`;
    }
    if (_.isEmpty(nopath)) delete mem.nopath;
    return waitOrFlee(me, mem, room, hs, reaching, hs.length ? "wait: targets out of reach" : `wait: quiet ${mem.seen ? Game.time - mem.seen : "?"}t`);
}

function waitOrFlee(me: MyPowerCreep, mem: BaitQuestMemory, room: Room, hs: Creep[], reaching: Creep[], s: string): string {
    if (reaching.length) return flee(me, room, hs, `${s}, stepping out`);
    const spot = waitSpot(me, mem, room);
    if (spot) goTo(me, mem, room, hs, spot);
    return s;
}
