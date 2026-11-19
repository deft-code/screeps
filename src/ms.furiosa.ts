import { register, Priority, Service } from "process";
import * as debug from "debug";
import { getPowerCreep, MyPowerCreep } from "powercreep";
import { FlagExtra } from "flag";

// Name of the power creep this service manages, and of the flag that picks its home.
export const kFuriosaName = "Furiosa";
// Ticks between spawn-cooldown log lines.
const kLogPace = 100;
// With no child flag to act on, Furiosa waits this close to the Furiosa flag.
const kIdleRange = 5;
// Below this many ticks to live she drops everything and goes home to renew.
const kRenewBelow = 300;
// While in the home room, below this many ticks to live she renews before
// anything else: a swipe round trip to a room three or four hops out is
// 300-400 ticks, and she died on one on 7 Nov 2026 after leaving W3N4 with
// too little life to come back and renew (8 hours of spawn cooldown).
const kHomeRenewBelow = 1200;
// The quests runChildren knows.
const kQuests = ["swipe", "newroom", "operate"];

interface FuriosaMemory {
    // Room whose power spawn the creep is homed on.
    home?: string
}

declare global {
    interface Memory {
        furiosa?: FuriosaMemory
        // The other power creep services' memory, by creep name (Lilith).
        pcservice?: { [name: string]: FuriosaMemory }
    }
}

// The quest a child flag names: its name before the "_", digits dropped
// ("swipe2_Furiosa" -> "swipe").
function questOf(child: FlagExtra): string {
    return child.self.replace(/\d+$/, "").toLowerCase();
}

// The flag name a mission uses for a power creep's quest in a room it runs
// (Startup's operator: "newroom_Lilith", "newroom1_Lilith", ...).
export function questFlagName(quest: string, creep: string, n: number): string {
    return `${quest}${n || ""}_${creep}`;
}

// The quest flag of `creep` for `quest` in `roomName`, or undefined.
export function questFlag(quest: string, creep: string, roomName: string): FlagExtra | undefined {
    return _.find(Game.flags, f => f.pos.roomName === roomName && (f as FlagExtra).parentName === creep
        && questOf(f as FlagExtra) === quest) as FlagExtra | undefined;
}

// The Startup mission of a room, as far as the newroom quest needs it: its
// home room and its route watch (hold, gated). Looked up by name so this
// module does not import ms.startup.
interface RoomBoss {
    homeName: string | null
    hold: string | null
    gated(pos: RoomPosition, dest: string): string | null
}

function startupOf(roomName: string): RoomBoss | null {
    const cmd = _.find(Memory.scheduler?.services || [], s => s.split(" ")[0] === "Startup" && s.split(" ")[1] === roomName);
    return cmd ? Service.getType(cmd) as unknown as RoomBoss | null : null;
}

// Run the power creep Furiosa. Plain Service (no eggs), scheduled by
// command or a purple flag named "Furiosa":
//
//   scheduleService('Furiosa')
//
// Each tick: keep a home room. A flag named Furiosa pins the home to its room;
// otherwise memory.home stands while that room is ours and has a power spawn,
// and failing that one of our power spawns is picked at random (none: the
// tick ends). If the power creep exists but is not spawned, spawn it at the
// home power spawn once its spawn cooldown (a wall-clock timestamp) has
// passed; MyPowerCreep.spawn records the room in the creep's memory.home.
// Once spawned, the Furiosa flag's child flags (named "<prefix><n>_Furiosa")
// choose her behaviour: sorted by name, the first whose prefix (digits
// stripped) is known runs; unknown prefixes are logged and skipped.
//   swipe   MyPowerCreep.questSwipe(child room, Furiosa flag room); the child flag
//           is removed once questSwipe reports the room empty (false)
//   newroom MyPowerCreep.questNewroom(child room): the operator of a room
//           being started (newroomquest.ts: enable power, regen, operate
//           spawn and extensions, haul, generate ops, its own renew trips).
//           Runs while the flag stands. The room's Startup mission, when
//           there is one, places the flag (its `operator`), removes it when
//           it winds down, and lends its home room and route watch (hold,
//           gate); without one the home is this service's. Since 16 Nov
//           2026: until then Startup stamped and drove the creep itself.
//   operate MyPowerCreep.questOperate(child room, the flag's tile): the
//           operator of a mature room (operatequest.ts: enable power,
//           PWR_OPERATE_FACTORY for the room's FactoryPlan, PWR_OPERATE_LAB
//           on the reacting labs, ops). Runs while the flag stands; the
//           renew trips are this service's (under kHomeRenewBelow at home).
// With no usable child flag she walks to within kIdleRange of the Furiosa flag
// (no such flag: of the home power spawn).
//
// PowerCreepService is the service for any power creep: the creep is the
// one named by the service (the class name), the parent flag is the flag of
// that name, the children are every flag named "<quest><n>_<name>" (flag.ts
// removes a child flag whose parent flag is missing, so the parent must
// stand). Furiosa, Lilith (ms.lilith.ts) and McDuck (ms.mcduck.ts) are it.
// While a mission's recruit stamp on her is fresh (MyPowerCreep.recruit:
// Startup's `recruit = 'Furiosa'`, the fedex quest, or its `operator`, the
// startup quest) this service stands back; the mission drives her and renews
// her. The fedex recruit stamps her only once spawned, so this service
// spawns her for it; the operator stamps her first and spawns her itself.
// Below kRenewBelow ticks to live she instead goes to the home power spawn to
// renew (MyPowerCreep.runRenew); questSwipe also renews in passing (idleRenew).
export class PowerCreepService extends Service {
    // The power creep, and the parent flag, are named as the service.
    get creepName(): string {
        return this.name.split(" ")[0];
    }

    get memory(): FuriosaMemory {
        if (this.creepName === kFuriosaName) return Memory.furiosa = Memory.furiosa || {};
        const all = Memory.pcservice = Memory.pcservice || {};
        return all[this.creepName] = all[this.creepName] || {};
    }

    get homeName(): string | undefined {
        return this.memory.home;
    }

    get home(): Room | undefined {
        return this.homeName ? Game.rooms[this.homeName] : undefined;
    }

    // The wrapper exists whether or not the power creep does; `exists` says.
    get creep(): MyPowerCreep {
        return getPowerCreep(this.creepName) as MyPowerCreep;
    }

    get flag(): Flag | undefined {
        return Game.flags[this.creepName];
    }

    run(): Priority {
        if (!this.ensureHome()) return "low";
        const pc = this.creep;
        if (!pc.exists) return "low";
        // A mission has taken her for a quest (MyPowerCreep.recruit; Startup's
        // fedex quest or operator): it drives her, renewing included, until
        // its stamp goes stale. Startup's operator stamps her before she is
        // spawned and spawns her itself, at its own home.
        const boss = pc.recruitedBy;
        if (boss) {
            this.lastStatus = `recruited by ${boss}`;
            return "low";
        }
        if (!pc.spawned) {
            this.spawnCreep(pc);
            return "low";
        }
        // The newroom quest renews by itself (its own trip, ops topped up
        // at home, the route watch's gate).
        if (this.firstQuest() === "newroom") {
            this.lastStatus = this.runChildren(pc);
            return "low";
        }
        const home = this.homeName || pc.homeName;
        const atHome = !!pc.room && pc.room.name === home;
        // renewDue: under kRenewBelow, or earlier for a power bank nearer
        // than home (renewbank.ts).
        if ((!!home && pc.renewDue(home, kRenewBelow)) || (atHome && pc.ticksToLive < kHomeRenewBelow)) {
            this.lastStatus = pc.runRenew(home);
            return "low";
        }
        this.lastStatus = this.runChildren(pc);
        return "low";
    }

    lastStatus = "";

    // Behaviour from the Furiosa flag's child flags; see the header. Returns a
    // status string for status().
    // The child flags, in name order.
    children(): FlagExtra[] {
        const name = this.creepName;
        return _.sortBy(_.filter(Game.flags, f => (f as FlagExtra).parentName === name) as FlagExtra[], f => f.name);
    }

    // The quest runChildren would run, or null.
    firstQuest(): string | null {
        const known = _.find(this.children(), c => _.contains(kQuests, questOf(c)));
        return known ? questOf(known) : null;
    }

    runChildren(pc: MyPowerCreep): string {
        const flag = this.flag;
        const children = this.children();
        for (const child of children) {
            const prefix = questOf(child);
            switch (prefix) {
                case "swipe": {
                    const swipeHome = flag?.pos.roomName || this.homeName;
                    if (!swipeHome) continue;
                    const ret = pc.questSwipe(child.pos.roomName, swipeHome);
                    if (ret === false) {
                        // Nothing left there: drop the flag so the next child takes over.
                        debug.log(this.name, child.pos.roomName, "swiped clean, removing", child.name);
                        child.remove();
                        return `swipe ${child.pos.roomName}: done`;
                    }
                    return `swipe ${child.pos.roomName}: ${ret}`;
                }
                case "newroom": {
                    const room = child.pos.roomName;
                    const boss = startupOf(room);
                    const home = boss?.homeName || this.homeName;
                    if (!home) return `newroom ${room}: no home room`;
                    if (!Game.rooms[room]?.controller?.my) return `newroom ${room}: waiting for the room`;
                    return `newroom ${room}: ` + pc.questNewroom(room, {
                        home, hold: boss ? boss.hold : null, gate: boss ? (pos, dest) => boss.gated(pos, dest) : undefined,
                    });
                }
                case "operate": {
                    const room = child.pos.roomName;
                    return `operate ${room}: ` + pc.questOperate(room, child.pos);
                }
                default:
                    debug.log(this.name, "unknown child flag", child.name, "prefix", prefix);
                    continue;
            }
        }
        // Nothing to do: wait within kIdleRange of the parent flag, else of
        // the home power spawn.
        const spot = flag?.pos || (this.home && this.powerSpawn(this.home)?.pos);
        if (!spot) return "no flag and no home power spawn";
        const ret = pc.walkTo(spot, kIdleRange);
        const where = ret === OK ? "idle" : `to ${spot.roomName}`;
        return (children.length ? "no known child flag, " : "no child flags, ") + where;
    }

    // Spawn an unspawned power creep at the home power spawn
    // (MyPowerCreep.spawnIn). Logs a spawn and a failure at once, the
    // cooldown every kLogPace ticks.
    spawnCreep(pc: MyPowerCreep): boolean {
        const home = this.homeName;
        if (!home) return false;
        const ret = pc.spawnIn(home);
        if (ret.spawned || pc.spawnCooldown <= 0 || Game.time % kLogPace === 0) debug.log(this.name, pc.name, ret.status);
        return ret.spawned;
    }

    // True when a home with a power spawn of ours is set (possibly just now).
    ensureHome(): boolean {
        const flag = this.flag;
        if (flag) {
            // The flag decides; it may point at a room without a power spawn,
            // in which case we wait rather than wander off to a random one.
            if (this.memory.home !== flag.pos.roomName) {
                debug.log(this.name, "home", this.homeName || "(none)", "->", flag.pos.roomName, "(flag)");
                this.memory.home = flag.pos.roomName;
            }
            const room = this.home;
            if (room && this.powerSpawn(room)) return true;
            if (Game.time % kLogPace === 0) debug.log(this.name, "flag room", flag.pos.roomName, "has no power spawn of ours");
            return false;
        }

        if (this.home && this.powerSpawn(this.home)) return true;

        const spawns = _.filter(Game.structures, s => s.structureType === STRUCTURE_POWER_SPAWN && s.my) as StructurePowerSpawn[];
        const pick = _.sample(spawns);
        if (!pick) {
            debug.log(this.name, "no power spawn anywhere, no home");
            delete this.memory.home;
            return false;
        }
        debug.log(this.name, "home", this.homeName || "(none)", "->", pick.room.name);
        this.memory.home = pick.room.name;
        return true;
    }

    powerSpawn(room: Room): StructurePowerSpawn | undefined {
        return _.first(room.findStructs(STRUCTURE_POWER_SPAWN) as StructurePowerSpawn[]);
    }

    status(): string {
        const pc = this.creep;
        const creep = pc.exists ? ` creep:${pc.spawned ? pc.room!.name : "unspawned"}` : " creep:none";
        const flag = this.flag ? ` flag:${this.flag.pos.roomName}` : "";
        const doing = this.lastStatus ? ` doing:${this.lastStatus}` : "";
        return super.status() + ` home:${this.homeName || "-"}` + flag + creep + doing;
    }
}

@register
export class Furiosa extends PowerCreepService { }
