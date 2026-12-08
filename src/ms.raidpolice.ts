import { Mission, MissionMemory } from "mission";
import { register, Priority, Service } from "process";
import { Scout } from "job.scout";
import { Farm } from "ms.farm";
import { creepDps, measureThreat, needAt } from "defense";
import { kGuardDef, levelBody, maxLevel, spawnPool } from "spawnold";
import { kBlindHold } from "job.creep";
import { invaderHarvested } from "objecthack";
import { invaderGoal } from "roomhack";
import * as routes from "routes";
import * as debug from "debug";
import "job.guard";
import { ravenBody, ravenMax } from "job.raven";

// RaidPolice <home>: one mobile guard force for every remote of a home room
// (every live Farm, GrowFarm, Remote or ClaimedRemote whose home is <home>),
// in place of each mission's own defence (Farm.defend stands down while a
// RaidPolice of its home runs; the micro, the pup and the invader core's
// wolf stay with the remote missions).
//
//   scheduleService('RaidPolice E6N7')
//   getService('RaidPolice E6N7').status()
//
// Raids are predicted. The backend (screeps/backend-local cronjobs.js
// genInvaders, a cron every 5 minutes of wall time) raids a room once its
// sources' invaderHarvested sum reaches the room's invaderGoal (100k x
// 0.7-1.3, drawn again after each raid) and no Invader is already in it.
// Neither value is in the game API: objecthack.ts and roomhack.ts read them
// from the engine's raw tables. Every kSample ticks each covered room in
// sight is read and its harvest rate measured (memory.watch); the ETA is
// what is left of the goal over the rate, run on from the last reading
// while the room is out of sight. Small raids (all of ours: the
// rooms are unowned) are one Invader 90% of the time, the smallMelee body
// (2 TOUGH, 5 MOVE, RANGED_ATTACK, WORK, ATTACK; 1,000 hits; half of them
// boosted, 80 damage a tick at worst), else 2 to 5 of smallMelee,
// smallRanged (2 TOUGH, 5 MOVE, 3 RANGED_ATTACK) and smallHealer (5 MOVE,
// 5 HEAL), each boosted half the time.
//
// The target (the mission's roomName, which its creeps work) is, in order:
//   the current target while an armed creep that is no keeper is there
//   (in sight, or seen within kBlindHold ticks blind: Memory.rooms.armedAt);
//   else the covered room with one, nearest the current target (NPC
//   Invaders and players' harassers alike);
//   else, once the current target has had none for kSecure ticks (at once
//   when another room's raid is due within the walk there and kSpare), the
//   covered room raided next by the prediction (rooms overdue by more than
//   kOverdue come last: a room past its goal and not raided is held back by
//   something we do not see, as an exit rule), the current room kept while
//   its own raid is due within kSwitchMargin ticks of that one;
//   else where it was.
// A room whose values cannot be read (the hack throws: out of sight, or the
// server changed) has no prediction; with no prediction anywhere the target
// is only ever a room with an armed creep in it.
//
// Creeps are laid only for a need: an armed creep in the target, or the
// target's raid due within the lead time (a guard's spawn time, the walk
// from home and kSpare ticks; none once it is kOverdue past due). For a
// predicted raid one scout is laid first (kScoutAhead ticks earlier: vision,
// and a decoy, Scout.shadow), then the guards; for a raid in progress the
// guards at once, and a scout when it has none. The guards' damage is sized to the need
// (defense.needAt of the threat in sight; kInvaderNeed, one boosted
// Invader, for a predicted raid), kMaxGuards at most, each the level the
// remainder asks capped at what the home room builds. The first is a guard
// (it heals); what one guard leaves short is answered by ravens (job.raven.ts:
// the guard without the HEAL, 200 energy per 10 damage), so a home whose
// largest guard is small still answers an Invader: at 800 capacity a level
// 1 guard (10) and a level 4 raven (40), where four level 1 guards could
// not and nothing was laid (E5N8, Dec 2026). When the raid in sight
// asks for more than the guards there deal, the missing guards are laid and
// the ones there leave the room and wait at its border (memory.gather,
// JobCreep.gatherHold) until the batch is whole; when kMaxGuards of the
// largest level (one guard and ravens) could not answer it, nothing is laid and they wait outside
// for 1,500 ticks (NPC Invaders die of age by then) or until the room is
// clear. With no need,
// unhatched guard eggs are dropped; living guards walk to the next target
// and wait there.

const kSample = 5;
// The harvest rate is a moving average over about this many ticks.
const kRateWindow = 600;
// A measured rate under this share of the sources' regen rate is taken as
// that share (a raid's evacuation stops harvest; the next raid still comes).
const kRateFloor = 0.25;
// Ticks a guard should stand in the room before the raid is due.
const kSpare = 100;
// The scout is laid this many ticks ahead of the guards.
const kScoutAhead = 100;
// Walking ticks per room of route, and a margin.
const kTicksPerRoom = 50;
const kWalkMargin = 25;
// Damage a tick that answers one Invader (defense.needAt of a boosted
// smallMelee: 80 x 0.75).
const kInvaderNeed = 60;
const kMaxGuards = 4;
// No guard smaller than this is laid (a guard of 1 or 2 dies to one Invader)
// where the home builds it, and no raven.
const kMinGuard = 3;
// The fighters: the guard and its backup.
const kFighters = ["guard", "raven"];
// A remainder under this share of the need is left alone (defense.ts kSlack).
const kSlack = 0.2;
// Ticks a target must be clear before the police move on.
const kSecure = 20;
// A room this many ticks past its predicted raid ranks after the others.
const kOverdue = 600;
// The current room stays the target while its raid is due within this many
// ticks of the next room's.
const kSwitchMargin = 300;

interface RoomWatch {
    // invaderHarvested summed over the room's sources, and the tick read.
    h?: number
    t?: number
    // Measured harvest a tick (moving average).
    rate?: number
    goal?: number
    // Tick the harvested sum was last seen to drop: the counters reset at a raid.
    reset?: number
    // Why the last read failed (the hack's message), cleared by a good read.
    err?: string
}

interface PoliceMemory extends MissionMemory {
    target?: string
    // Why the target was picked.
    why?: string
    watch?: { [room: string]: RoomWatch }
    // The last threat in sight at the target, for while it is blind.
    tneed?: number
    // Nothing is laid before this tick: kMaxGuards could not answer the need.
    hold?: number
}

@register
export class RaidPolice extends Mission {
    get memory(): PoliceMemory {
        return super.memory as PoliceMemory;
    }

    get home(): string {
        return this.args[1];
    }

    // The room the police work now; the home room until a target is picked.
    get roomName(): string {
        return this.memory?.target || this.args[1];
    }

    getRoomName(alias = "") {
        if (alias === "home" || alias === "spawn") return this.args[1];
        return super.getRoomName(alias);
    }

    // The rooms of the live Farm-family missions homed here, home excluded.
    private coveredTick = -1;
    private coveredList: string[] = [];
    covered(): string[] {
        if (this.coveredTick === Game.time) return this.coveredList;
        this.coveredTick = Game.time;
        const out: string[] = [];
        for (const s of Service.all()) {
            if (!(s instanceof Farm) || s.dead || s.windingDown) continue;
            if (s.getRoomName("home") !== this.home || s.roomName === this.home) continue;
            if (!_.contains(out, s.roomName)) out.push(s.roomName);
        }
        this.coveredList = out;
        return out;
    }

    run(): Priority {
        if (this.windingDown || !this.memory) return super.run();
        if (Game.time % kSample === 0) this.sample();
        this.pickTarget();
        this.staff();
        super.run();
        return "normal";
    }

    // ---- prediction ------------------------------------------------------

    // Read each covered room's goal and harvested sum; measure the rate.
    sample() {
        const watch = this.memory.watch = this.memory.watch || {};
        for (const name in watch) {
            if (!_.contains(this.covered(), name)) delete watch[name];
        }
        for (const name of this.covered()) {
            const w = watch[name] = watch[name] || {};
            const room = Game.rooms[name];
            // Out of sight: the last reading stands and eta() runs it on
            // from its tick (a remote between two harvesters is blind for a
            // while; its raid still comes). status() marks it blind.
            if (!room) continue;
            let goal: number;
            let h = 0;
            try {
                goal = invaderGoal(name);
                for (const s of room.find(FIND_SOURCES)) h += invaderHarvested(s.id);
            } catch (err) {
                const msg = String((err as Error)?.message || err);
                if (w.err !== msg) debug.log(this.name, "raid prediction off for", name, ":", msg);
                w.err = msg;
                continue;
            }
            const now = Game.time;
            if (w.h !== undefined && w.t !== undefined && now > w.t) {
                if (h < w.h) {
                    w.reset = now;
                    debug.log(this.name, "raid counters reset in", name, "goal now", goal);
                } else {
                    // Seeded with the regen rate, not the first reading: a
                    // 5-tick window sees a harvester's burst (12 a tick on
                    // a 6 WORK body) or its idle wait, never the average.
                    const inst = (h - w.h) / (now - w.t);
                    const a = Math.min(1, (now - w.t) / kRateWindow);
                    const was = w.rate ?? this.regenRate(name);
                    w.rate = was + (inst - was) * a;
                }
            }
            w.h = h;
            w.t = now;
            w.goal = goal;
            delete w.err;
        }
    }

    // The sources' full regen rate in `name` (10 a tick each when reserved).
    regenRate(name: string): number {
        const room = Game.rooms[name];
        if (!room) return 0;
        return _.sum(room.find(FIND_SOURCES), s => s.energyCapacity) / ENERGY_REGEN_TIME;
    }

    // Ticks until the room's raid is due, null without a prediction.
    eta(name: string): number | null {
        const w = this.memory.watch?.[name];
        if (!w || w.err || w.h === undefined || w.t === undefined || w.goal === undefined) return null;
        // Never under kRateFloor of the regen, never over the regen itself:
        // over a regen cycle nothing harvests more than the sources hold.
        const regen = this.regenRate(name);
        const rate = Math.min(Math.max(w.rate || 0, regen * kRateFloor), regen || Infinity);
        if (rate <= 0) return null;
        return (w.goal - w.h) / rate - (Game.time - w.t);
    }

    // ---- targets ---------------------------------------------------------

    // An armed creep that is no keeper is in `name` (in sight), or was seen
    // there within kBlindHold ticks (out of sight).
    hot(name: string): boolean {
        const room = Game.rooms[name];
        if (room) return room.find(FIND_HOSTILE_CREEPS).some(c => !c.keeper && c.hostile);
        const at = Memory.rooms[name]?.armedAt;
        return at !== undefined && Game.time - at <= kBlindHold;
    }

    // The covered room raided next by the prediction, and its ETA.
    nextRaid(): [string, number] | null {
        let best: [string, number] | null = null;
        let bestKey = Infinity;
        for (const name of this.covered()) {
            const eta = this.eta(name);
            if (eta === null) continue;
            const key = eta < -kOverdue ? 1e9 - eta : eta;
            if (key < bestKey) {
                bestKey = key;
                best = [name, eta];
            }
        }
        return best;
    }

    pickTarget() {
        const mem = this.memory;
        const covered = this.covered();
        const cur = mem.target && _.contains(covered, mem.target) ? mem.target : undefined;
        if (cur && this.hot(cur)) return;
        const hot = covered.filter(r => this.hot(r));
        if (hot.length) {
            const from = cur || this.home;
            this.setTarget(_.min(hot, r => routes.dist(from, r)), "armed creeps");
            return;
        }
        const next = this.nextRaid();
        if (cur) {
            // The wait is skipped when another room's raid is due before
            // the guards could walk there (E9N8's came 30 ticks after
            // E9N9's Invader died: the wait made the guard late, a
            // reserver died).
            const at = Memory.rooms[cur]?.armedAt;
            const urgent = next && next[0] !== cur && next[1] >= -kOverdue &&
                next[1] <= routes.dist(cur, next[0]) * kTicksPerRoom + kWalkMargin + kSpare;
            if (!urgent && at !== undefined && Game.time - at < kSecure) return;
        }
        if (next) {
            // The current room keeps the police while its own raid is not
            // much later than the next one: no walking back and forth
            // between two rooms whose predictions are close.
            const curEta = cur ? this.eta(cur) : null;
            if (cur && curEta !== null && curEta >= -kOverdue && curEta <= next[1] + kSwitchMargin) {
                mem.why = `raid due in ${Math.round(curEta)}`;
                return;
            }
            this.setTarget(next[0], `raid due in ${Math.round(next[1])}`);
            return;
        }
        if (!cur && mem.target) this.setTarget(undefined, "nothing to watch");
    }

    setTarget(name: string | undefined, why: string) {
        const mem = this.memory;
        mem.why = why;
        if (mem.target === name) return;
        debug.log(this.name, "target", mem.target || "-", "->", name || "-", ":", why);
        if (name) mem.target = name;
        else delete mem.target;
        delete mem.tneed;
        delete mem.hold;
    }

    // ---- creeps ----------------------------------------------------------

    // The largest guard level the home room's spawns build.
    guardMax(): number {
        const pool = spawnPool(_.values<StructureSpawn>(Game.spawns), this.home, { spawn: this.home });
        return maxLevel(kGuardDef, _.max(pool.map(s => s.room.energyCapacityAvailable).concat(0)));
    }

    // Ticks from laying a guard of `level` to it standing in the target
    // with kSpare to spare; where that guard does not answer an Invader, the
    // raven that follows it out of the same spawn is counted too.
    lead(level: number): number {
        let parts = levelBody(kGuardDef, level).length;
        const short = kInvaderNeed * (1 - kSlack) / RANGED_ATTACK_POWER - level;
        if (short > 0) parts += ravenBody(Math.min(this.ravenMax(), Math.max(kMinGuard, Math.ceil(short))), 0).length;
        const walk = routes.dist(this.home, this.roomName) * kTicksPerRoom + kWalkMargin;
        return parts * CREEP_SPAWN_TIME + walk + kSpare;
    }

    // The largest raven level they build.
    ravenMax(): number {
        const pool = spawnPool(_.values<StructureSpawn>(Game.spawns), this.home, { spawn: this.home });
        return ravenMax(_.max(pool.map(s => s.room.energyCapacityAvailable).concat(0)));
    }

    // The guards and ravens: alive (spawned) with their damage a tick, and
    // the unspawned ones (eggs, and hatches still in the spawn) at their
    // size. `healers`: the guards among them, unspawned ones included.
    guards(): { ready: Creep[], readyDps: number, pendingDps: number, count: number, healers: number } {
        const ready: Creep[] = [];
        let pendingDps = 0;
        let count = 0;
        let healers = 0;
        for (const g of [...this.creeps, ...this.hatches, ...this.eggs]) {
            if (!_.contains(kFighters, g.role)) continue;
            count++;
            if (g.role === "guard") healers++;
            const c = g.c;
            if (c && !c.spawning) ready.push(c);
            else pendingDps += (g.memory?.size || 1) * RANGED_ATTACK_POWER;
        }
        return { ready, readyDps: _.sum(ready, creepDps), pendingDps, count, healers };
    }

    hasScout(): boolean {
        return this.roleCreeps("scout").length + this.roleHatches("scout").length + this.roleEggs("scout").length > 0;
    }

    // Lay what the need asks; set the gather when the guards there fall short.
    staff() {
        const mem = this.memory;
        const target = mem.target;
        if (!target) return this.noNeed();
        const room = Game.rooms[target];
        let need = 0;
        let raid = false;
        if (this.hot(target)) {
            const threat = room ? measureThreat(room) : null;
            if (threat) mem.tneed = needAt(threat, 1);
            need = mem.tneed ?? kInvaderNeed;
            raid = true;
        } else {
            // The armed creeps are gone: an outmatched hold ends with them.
            delete mem.hold;
            const eta = this.eta(target);
            // A room long past its goal and not raided gets no guards: what
            // holds its raid back is something the prediction cannot see.
            if (eta !== null && eta >= -kOverdue) {
                const level = Math.min(this.guardMax(), Math.ceil(kInvaderNeed / RANGED_ATTACK_POWER));
                const lead = this.lead(Math.max(level, 1));
                if (eta <= lead + kScoutAhead && !this.hasScout()) {
                    debug.log(this.name, "raid due in", target, "in", Math.round(eta), ": scout");
                    this.layEgg("scout");
                    return;
                }
                if (eta <= lead) need = kInvaderNeed;
            }
        }
        if (!need) return this.noNeed();
        if (mem.hold !== undefined) {
            if (Game.time < mem.hold) {
                mem.gather = Game.time;
                return;
            }
            delete mem.hold;
        }
        // A raid in progress gets a scout too, in sight or not: vision when
        // blind, and the decoy (Scout.shadow) that draws the raider off the
        // civilians, which Remote no longer lays while policed.
        if (raid && !this.hasScout()) this.layEgg("scout");
        const g = this.guards();
        const short = need * (1 - kSlack) - g.readyDps - g.pendingDps;
        const gMax = this.guardMax();
        const rMax = this.ravenMax();
        // The first fighter is a guard, for its heal; the rest are ravens.
        const raven = g.healers > 0;
        if (short > 0) {
            const slots = kMaxGuards - g.count;
            const best = raven ? slots * rMax : slots > 0 ? gMax + (slots - 1) * rMax : 0;
            if (gMax < 1 || best * RANGED_ATTACK_POWER < short) {
                // Outmatched: nothing laid, the guards wait outside.
                mem.hold = Game.time + CREEP_LIFE_TIME;
                mem.gather = Game.time;
                debug.log(this.name, "outmatched in", target, ": need", Math.round(need), "have",
                    Math.round(g.readyDps + g.pendingDps), "until", mem.hold);
                return;
            }
            if (slots > 0 && (raid || this.hasScout())) {
                const role = raven ? "raven" : "guard";
                const size = Math.min(raven ? rMax : gMax, Math.max(kMinGuard, Math.ceil(short / RANGED_ATTACK_POWER)));
                const egg = this.layEgg(role);
                Memory.creeps[egg.name].size = size;
                debug.log(this.name, role, egg.name, "size", size, "for", target, "need", Math.round(need),
                    "have", Math.round(g.readyDps + g.pendingDps), raid ? "(raid)" : "(predicted)");
            }
        }
        // In sight with the raid there and the ready guards short of the
        // need while more are coming: out and wait for them.
        if (raid && room && g.readyDps < need * (1 - kSlack) && g.pendingDps > 0) mem.gather = Game.time;
    }

    // No need: drop the unhatched guard and raven eggs (a predicted raid
    // that moved away). The scout egg stays; it is cheap.
    noNeed() {
        const mem = this.memory;
        const drop = mem.eggs.filter(n => /^(guard|raven)\d+$/.test(n) && !Game.creeps[n]);
        if (!drop.length) return;
        debug.log(this.name, "no need: dropping", drop.join(","));
        this.purgeEggs(_.uniq(mem.eggs.map(n => /^([a-z]+)\d+$/.exec(n)?.[1] || "")).filter(r => !_.contains(kFighters, r)));
    }

    status(): string {
        const mem = this.memory;
        if (!mem) return super.status();
        const parts = [super.status(), `target:${mem.target || "-"}${mem.why ? ` (${mem.why})` : ""}`];
        const g = this.guards();
        parts.push(`guards:${g.count} dps:${Math.round(g.readyDps)}+${Math.round(g.pendingDps)}`);
        if (mem.hold !== undefined && Game.time < mem.hold) parts.push(`hold:${mem.hold}`);
        if (mem.gather !== undefined && Game.time - mem.gather <= 1) parts.push("gathering");
        for (const name of this.covered()) {
            const w = mem.watch?.[name];
            const eta = this.eta(name);
            const hot = this.hot(name) ? " ARMED" : "";
            const blind = Game.rooms[name] ? "" : " blind";
            if (!w || w.err || w.goal === undefined) {
                parts.push(`${name}:${w?.err || "unread"}${blind}${hot}`);
                continue;
            }
            const k = (n: number) => `${Math.round(n / 1000)}k`;
            parts.push(`${name}:${k(w.h!)}/${k(w.goal)} rate:${(w.rate ?? 0).toFixed(1)} eta:${eta === null ? "?" : Math.round(eta)}${blind}${hot}`);
        }
        return parts.join(" ");
    }
}
