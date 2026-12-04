import { Mission, MissionMemory } from "mission";
import { register, Priority, Service } from "process";
import { Pioneer } from "job.pioneer";
import { Scout } from "job.scout";
import { Claimer } from "job.claimer";
import { Guard } from "job.guard";
import { Wolf } from "job.wolf";
import { Reserver, reserveHoldPace } from "job.reserver";
import { Harvester, HarvestMission } from "job.harvester";
import { Fedex } from "job.fedex";
import { kHomeFloor, kDefaultCount } from "ms.xfer";
import { whoami, defaultRewalker } from "Rewalker";
import * as routewatch from "routewatch";
import { getPowerCreep } from "powercreep";
import { getSpots } from "spots";
import { getMetaManager, MetaStructure, kSourceRoles } from "metastruct";
import type { Meta_spawnsrc } from "metaboot";
import { buyEnergy, buyPlanStock, dropPlanBids, energyBuyStatus, planBuyStatus, roomEnergy } from "energybuy";
import { isBoost, kBoostRoles, kKnownRoles, padStatus, padStock, runPad, setBoostConfig } from "optboost";
import { kStandardPlan, planOf, ruleForRoom, setPlan } from "stockrules";
import { shareDecl, shareOptIn, shareOptOut } from "ms.balance";
import { labDemand } from "labplan";
import { askUpgrader } from "job.upgrader";
import { Meta_rroad } from "metaremote";
import { pathTraffic, FarTarget, kTrafficLevel } from "metatraffic";
import { RoadPlanner } from "roadplan";
import { remoteSpawns } from "spawnold";
import { PaveAll } from "ms.paveall";
import { MemPath, Path, fromXY } from "Rewalker";
import * as debug from "debug";
import { questFlag, questFlagName } from "ms.furiosa";
import { createFlagAt } from "flag";

// The quest an operator runs for the room (the flag prefix PowerCreepService knows).
const kNewroomQuest = "newroom";

// RCL at which the assisted room is on its own and the mission winds down.
const kDoneRCL = 4;
// A container holding less energy than this draws a fedex (feedRoom).
const kHungryCont = 500;
// While ours below this RCL, one Harvester per source (the genesis asrc/bsrc
// metas) drop-mines beside the pioneers; from here the Hub's own srcers take
// the sources and no more harvesters are laid (the living ones work on).
const kHarvesterRCL = 3;
// While GCL is full and the room is free (nobody owns or reserves it), the
// room's MetaManager places its planned road sites up to this level ahead of
// the claim (ManagerMem.prebuild): every road the genesis metas' traffic
// plans (kTrafficLevel), so the pioneers and pavers build the base's roads
// while the controller waits for GCL.
const kPrebuildLevel = kTrafficLevel;
// Pioneers per creep lifetime below kDoneRCL, before and after the claim.
const kPioneers = 2;
// Ticks between "not ours" log lines while waiting for the room.
const kLogPace = 100;
// Ticks between road replans while GCL is full.
const kRoadPace = 500;
// PathFinder budget for the road plan.
const kRoadMaxOps = 20000;

// Leg name of the road metas: rroad_<mission room>_startup.
const kRoadLeg = "startup";
// Only the path tiles within this range of the controller become road: the
// approach the upgraders stand on. The rest of the room (sources, the way
// home) is the genesis metas' business once the room is planned.
const kRoadRange = 3;
// One wolf per this many ticks while an invader core stands in the room
// (Farm.suppressInvaderCore).
const kCorePace = 1500;
// Reservers against a foreign reservation are paced per controller spot over
// a CLAIM lifetime (Farm.reserverRate).
const kReserverLife = CREEP_CLAIM_LIFE_TIME;

// A recruited power creep (recruit = name) goes to renew below this many
// ticks to live while in the home room, or anywhere below kRecruitLast: a
// round trip is some 600 ticks and it dies for good at zero.
const kRecruitRenew = 1500;
const kRecruitLast = 300;
// The home room's storage and terminal are kept at this much energy by
// buying (energybuy.ts) while the mission draws on it.
const kHomeEnergyFloor = 200000;
// Ticks between sweeps for another player's leftover structures.
const kLeftoverPace = 20;
// Leftovers destroyed per sweep.
const kLeftoverBatch = 10;
// The startup room's own buying (energybuy.ts buyPlanStock) stops while the
// credits are under this (creditFloor = n changes it).
const kCreditFloor = 1e9;
// The market plan the mission puts its room on once it has a terminal of
// ours (stockrules.ts kPlans), and the share preset its home gets.
const kStartupPlan = "startup";
// The home's labs are asked for the pad's boost this often (labDemand; the
// demand lapses after 1000 ticks unasked).
const kDemandPace = 100;

const kRoadStyle: PolyStyle = { stroke: "yellow", lineStyle: "dashed", strokeWidth: 0.15, opacity: 0.5 };

export interface StartupMemory extends MissionMemory {
    // Planned road, mission-room controller to the home spawn (Rewalker Path).
    road?: MemPath
    roadAt?: number
    roadRooms?: string[]
    roadIncomplete?: boolean
    // room -> names of the road metas planned there.
    roadMetas?: { [room: string]: string[] }
    // Name of a power creep recruited as a fedex (recruit = 'Furiosa').
    recruit?: string
    // Name of a power creep recruited as the room's operator, the startup
    // quest (operator = 'Lilith').
    operator?: string
    // Pioneers per lifetime in place of kPioneers (pioneers = n).
    pioneers?: number
    // false: no toxic decoys for guarded route rooms (decoys = false).
    decoys?: boolean
    // Pioneers are laid below this RCL in place of kDoneRCL (pioneerRCL = n).
    pioneerRCL?: number
    // false: the pioneers do not renew at the room's spawn (renewPioneers = false).
    renewPioneers?: boolean
    // Fedex head count per lifetime in place of feedRoom's own (fedexes = n).
    fedexes?: number
    // Home energy floor kept by buying (homeFloor = n; 0 = never buy).
    homeFloor?: number
    // Leftover structures destroyed since the claim.
    razed?: number
    // The boost pad (boost = 'XGH2O'; runBoostPad): the boost, the roles
    // that take it (boostRoles; kBoostRoles when unset), and the credits
    // floor of the startup room's own buying (creditFloor; kCreditFloor
    // when unset).
    boost?: MineralBoostConstant
    boostRoles?: string[]
    creditFloor?: number
    // true: no automatic wind-down at RCL4 with a terminal (keep = true).
    keep?: boolean
    // true: the lean crew (lean = true).
    lean?: boolean
}


// Boost a freshly claimed room with startup creeps spawned elsewhere.
//
//   scheduleService('Startup W5N8')        // args[1]=room to assist
//   scheduleService('Startup W5N8 W3N4')   // optional args[2]=home room the road leads to
//
// Without vision of the room one Scout (job.scout.ts) parks there. While the
// room's controller is not ours and GCL allows another room, one Claimer
// (job.claimer.ts) claims it. Meanwhile, if the room is free (no owner, no
// reservation) and has saved metas, the Pioneers go early: ActiveStrat
// (strat.ts) places the planned road and container sites in an unowned room
// and the pioneers harvest and build them. While it is ours and below RCL4,
// paces Pioneers (job.pioneer.ts) at kPioneers (2) per lifetime (paceNJobs),
// spawned by the nearest spawns outside the room ("remote" strategy) and
// homed on the room, plus nJobs(Guard, 1) until the room has a tower.
// Whenever pioneers are laid (early or owned), Fedexes (job.fedex.ts) are
// paced from the home room while its storage holds Xfer's kHomeFloor energy
// or more (feedRoom): while the room has no container but the sources' one
// per pioneer standing in the room, each carrying a load over and handing it
// to the pioneers (Fedex.donate), so they build instead of mining; once it
// has containers one per container holding under kHungryCont energy (the
// source containers never count: the haulers drain those, and a fedex never
// fills one), which the fedexes fill (JobCreep.unloadStore) for the room's
// haulers, upgraders and pioneers; once it has a storage of ours, Xfer's
// default count (kDefaultCount, 2) per lifetime while the home storage holds
// more energy than it (XferStartup's rule, ms.xferstartup.ts; the 50k home
// floor no longer applies then), the fedexes unloading into the storage.
// At RCL4 the pioneers and harvesters stop, but the fedexes go on until the
// room has a terminal of ours (shipments carry from then on); then the
// mission winds down: no more eggs, the living creeps work until they die,
// then the mission kills and deschedules itself. A mission that runs on
// past the terminal (a boost pad, `boost`) lays no fedex from then on
// either (feedRoom): the room's own buying, Balance's share pass and a
// recruited power creep feed it without spawn time.
//
// While the controller is not ours and GCL has no room for another (owned
// rooms >= Game.gcl.level) no claimer is laid; instead the mission plans a
// road from the controller back to the home room: a RoadPlanner search
// (roadplan.ts) from the controller to the home spawn, so it runs at the
// shared road weights, keeps off harvest spots and keeper lairs, rides the
// metas' planned roads and stays out of rooms other players own. The plan
// is kept in memory (memory.road), redone every kRoadPace ticks, and drawn
// while the mission room has at least two of our construction sites,
// whatever the mission is otherwise doing. The home
// room is args[2], else the room of the nearest spawn outside the mission
// room (spawnold remoteSpawns, the pioneers' pool).
//
// Only the head of the path, the tiles within kRoadRange of the controller,
// becomes road: one traffic entry from the far end of that stub to the
// controller in a Meta_rroad (metaremote.ts) named rroad_<room>_startup,
// saved into the mission room's meta memory (all roads from level 0:
// pioneers upgrade it from the claim on); the room's MetaManager plans it
// (so it coalesces with the genesis metas' roads once they exist) and
// ActiveStrat places the sites while the room is unowned. The way to the
// sources and home is left to the genesis plan. A replan that changes the
// path replaces it in place; winding down removes it (removeRoad() does the same by hand),
// and the room's replan removes our sites on the tiles no longer planned.
// The mission room gets a "PaveAll <room>" (ms.paveall.ts) while it is
// unowned with our sites in view, as Remote does.
//
// While GCL is full and the room is free (nobody owns it, nobody but us
// reserves it), the mission also sets the room's prebuild level
// (MetaManager.setPrebuild, kPrebuildLevel): ActiveStrat then places every
// planned road up to that level, not just the level-0 stub, so the genesis
// base's roads go in ahead of the claim. Cleared (back to level 0) once GCL
// has room, someone else holds the controller, the room is ours or the
// mission winds down. While prebuilding it holds the room's reservation
// with Reservers paced as Remote paces its own (job.reserver
// reserveHoldPace), so the sources yield 3000 for the pioneers and pavers
// and nobody else can reserve the room from under the roads.
//
// An invader core in the mission room draws one Wolf (job.wolf.ts) per
// kCorePace ticks until it is gone (Farm.suppressInvaderCore), and an enemy
// creep in the unowned room (room.enemies, armed or not) keeps one Guard
// there while it stays. While GCL is
// full and someone else's reservation stands on the controller (the one an
// invader core leaves behind blocks our construction sites, so the road
// never starts), Reservers (job.reserver.ts) are paced against it the Farm
// way: one per controller spot per CLAIM lifetime, skipped while the
// reservers alive can already strip it and while armed hostiles are in the
// room. With GCL free the claimer handles it instead.
//
// While the room is ours (below RCL8) the mission asks the room's Hub for
// at least one Upgrader whatever the storage holds (job.upgrader.ts
// askUpgrader, renewed every tick, lapsing 50 ticks after the last ask), on
// top of the Hub's own ctrl and worker. `keep = true` (14 Nov 2026) stops
// the wind-down at RCL4 with a terminal, as `boost` does; the pioneers still
// stop at pioneerRCL. windDown() by hand works either way.
//
//   getService('Startup W5N1 W3N4').keep = true                      // null = off
//
// The boost pad (Nov 2026; `boost` below): with `boost = 'XGH2O'` the
// mission keeps running past RCL4 with a terminal (it then winds down only
// by hand) and runs the room's boost pad: the optboost config (the boost,
// boostRoles) that the room's Upgrader/Ctrl/Pioneer jobs read (a Ctrl only
// while its Hub asks too: Hub.ctrlBoost, RCL7 and under),
// the pad lab's boost claim, and once the room has a terminal of ours the
// startup market plan, Balance's share declarations (room and home) and
// the room's own buying of energy and the boost (creditFloor).
//
//   getService('Startup W5N1 W3N4').boost = 'XGH2O'                 // null = off
//   getService('Startup W5N1 W3N4').boostRoles = ['upgrader', 'pioneer']   // null = default (those and ctrl)
//   getService('Startup W5N1 W3N4').creditFloor = 1.5e9
@register
export class Startup extends Mission implements HarvestMission {
    get roomName(): string {
        return this.args[1];
    }

    // The genesis source metas (asrc/bsrc/spawnsrc) of the mission room:
    // what the Harvesters claim (job.harvester). None until the room's
    // genesis flag has planned. A spawnsrc leaves the list once its spawn
    // stands: from then on its spot belongs to the Spawnminer (the
    // harvester already there mines on until the miner hatches and the
    // spawn recycles it, Spawnminer.clearSpot).
    sourceMetas(): MetaStructure[] {
        return getMetaManager(this.roomName).metas.filter(m => _.contains(kSourceRoles, m.role)
            && !(m.role === "spawnsrc" && (m as Meta_spawnsrc).spawn));
    }

    get smem(): StartupMemory {
        return this.memory as StartupMemory;
    }

    getRoomName(alias = ""): string | null {
        if (alias === "home") return this.homeName;
        return super.getRoomName(alias);
    }

    // args[2], else the room of the nearest spawn outside the mission room.
    get homeName(): string | null {
        if (this.args[2]) return this.args[2];
        const spawn = _.first(remoteSpawns(_.values<StructureSpawn>(Game.spawns), this.roomName));
        return spawn ? spawn.room.name : null;
    }

    // The rooms the mission's creeps walk between home and the mission
    // room, both ends left out (ours, or about to be).
    routeRooms(): string[] {
        const home = this.homeName;
        if (!home) return [];
        return defaultRewalker().getRoute(home, this.roomName).slice(1, -1);
    }

    // What keeps the civilians (pioneers, harvesters, fedexes) at home: an
    // armed player creep in a route room with no toxic of ours baiting it
    // yet (routewatch.ts, as Swipe). null = go.
    get hold(): string | null {
        return routewatch.hold(this);
    }

    // The civilians already on the road stop short of a route room an armed
    // player creep was just seen in (Mission.gated, routewatch.gated).
    gated(pos: RoomPosition, dest: string): string | null {
        return routewatch.gated(this, pos, dest);
    }

    run(): Priority {
        if (this.windingDown) return super.run();

        // The route home runs through rooms other players hold: watch it,
        // keep a decoy in every guarded room, and lay no civilian while a
        // guard stands unbaited (Fedex waits at the home storage too).
        routewatch.watchRoute(this, this.routeRooms());
        const guarded = routewatch.guardedRooms(this);
        if (this.decoys) {
            if (guarded.length) routewatch.toxic(this, guarded);
        } else {
            routewatch.recall(this);
        }
        const held = !!this.hold;

        const room = this.room;
        const controller = room?.controller;
        if (!room) {
            this.nJobs(Scout, 1);
        } else if (!controller) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "waiting: room has no controller");
        } else if (!controller.my) {
            this.suppressInvaderCore(room);
            // One guard while an enemy creep is in the room (room.enemies:
            // armed or not), so a squatter cannot keep the claimer out.
            if (room.enemies.length) this.nJobs(Guard, 1);
            if (this.gclFull) {
                this.reserve(room, controller);
                this.planRoad(controller);
                this.schedulePavers();
            } else {
                this.claim();
            }
            this.setPrebuild(this.gclFull && this.isFree(controller));
            if (this.prebuilding) this.holdReservation(room);
            if (!held && this.canPioneerEarly(controller)) {
                this.paceNJobs(Pioneer, this.pioneers);
                this.feedRoom();
            }
        } else if (controller.level >= kDoneRCL && room.terminal?.my && !this.boost && !this.keep) {
            // With a boost pad (boost set) or `keep` the mission runs on,
            // and it winds down only by hand.
            debug.log(this.name, "reached RCL", controller.level, "with a terminal");
            this.windDown();
        } else {
            this.setPrebuild(false);
            this.clearLeftovers(room);
            if (!held && controller.level < this.pioneerRCL) this.paceNJobs(Pioneer, this.pioneers);
            if (!held && controller.level < kHarvesterRCL && !this.lean) this.nJobs(Harvester, this.sourceMetas().length);
            if (!held) this.feedRoom();
            if (!room.findStructs(STRUCTURE_TOWER).length && (!this.lean || room.enemies.length)) this.nJobs(Guard, 1);
            // One upgrader from the room's Hub whatever its storage holds.
            if (controller.level < 8) askUpgrader(room.name, this.name);
            this.runBoostPad(room);
        }
        if (this.building()) this.drawRoad();
        this.keepHomeEnergy();
        this.runRecruit(controller);
        this.runOperator(controller);

        super.run();
        return "normal";
    }

    // The claim made the room ours, and whatever its last owner left
    // standing is in the way: their extensions, towers, links and extractor
    // cannot be used and sit on tiles our metas plan (and on the mineral).
    // Every kLeftoverPace ticks destroy up to kLeftoverBatch structures
    // owned by someone else; what they held stays in the ruins for our
    // creeps. Unowned structures (roads, containers, walls) stay, and so
    // does an invader core (it cannot be destroyed, only killed).
    clearLeftovers(room: Room) {
        if (Game.time % kLeftoverPace !== 0) return;
        const left = room.find(FIND_HOSTILE_STRUCTURES, {
            filter: s => s.structureType !== STRUCTURE_INVADER_CORE && s.structureType !== STRUCTURE_KEEPER_LAIR
                && s.structureType !== STRUCTURE_CONTROLLER && !this.loadedStore(s),
        });
        for (const s of left.slice(0, kLeftoverBatch)) {
            const err = s.destroy();
            debug.log(this.name, "destroying leftover", s.structureType, "of", s.owner?.username, "at", s.pos.x, s.pos.y, err);
            if (err === OK) this.smem.razed = (this.smem.razed || 0) + 1;
        }
    }

    // `recruit = 'Furiosa'` (persisted; null releases): a named power creep
    // of ours carries energy from the home storage to the mission room with
    // the fedex quest (MyPowerCreep.questFedex, fedexquest.ts) while the
    // room is ours and the home storage holds Xfer's kHomeFloor or more.
    // The mission drives it every tick and stamps it (MyPowerCreep.recruit),
    // so the service that otherwise runs it (ms.furiosa.ts) stands back;
    // when the mission stops stamping (released, winding down, the room
    // lost) the stamp lapses and the service has it again. It goes to its
    // power spawn to renew under kRecruitRenew ticks to live while in its
    // own home room or the mission's, under kRecruitLast anywhere. With the route held (hold) it waits loaded at
    // the home storage. An unspawned creep is left to its own service.
    get recruit(): string | null {
        return this.smem.recruit ?? null;
    }

    set recruit(name: string | null) {
        if (name) this.smem.recruit = name;
        else delete this.smem.recruit;
    }

    recruitStatus = "";

    runRecruit(controller: StructureController | undefined | null) {
        const name = this.smem.recruit;
        if (!name) {
            this.recruitStatus = "";
            return;
        }
        const pc = getPowerCreep(name);
        const home = this.homeName;
        const storage = home ? Game.rooms[home]?.storage : undefined;
        if (!pc.exists) this.recruitStatus = "no such power creep";
        else if (!pc.spawned) this.recruitStatus = "not spawned";
        else if (!home || !controller?.my) this.recruitStatus = "waiting for the room";
        else if (!storage || (storage.store.energy < kHomeFloor && !pc.store?.energy)) this.recruitStatus = "home storage low";
        else if (!pc.recruit(this.name)) this.recruitStatus = `taken by ${pc.recruitedBy}`;
        else {
            // Its power spawn is in its own home room (pcHome), which need
            // not be the mission's: the early renew is taken from either end
            // of the loop that is on our side, its home or the source room.
            const pcHome = pc.homeName || home;
            const here = pc.room?.name;
            const atHome = here === pcHome || here === home;
            if (pc.renewDue(pcHome, kRecruitLast) || (atHome && pc.ticksToLive < kRecruitRenew)) {
                this.recruitStatus = pc.runRenew(pcHome);
            } else {
                this.recruitStatus = pc.questFedex(this.roomName, home, { hold: this.hold });
            }
        }
    }

    // `operator = '<power creep>'` (persisted; null releases): a power creep
    // of ours boosts the room with the newroom quest
    // (MyPowerCreep.questNewroom, newroomquest.ts: enable power, regen the
    // mined sources, operate a busy spawn and the extensions, haul, generate
    // ops; renew trips to the home room's power spawn, ops topped up from
    // the home stores) while the room is ours. The mission only keeps the
    // quest flag "newroom<n>_<creep>" in the room (on the controller); the
    // creep's own service (PowerCreepService, ms.furiosa.ts: `Lilith`,
    // `Furiosa`) must be scheduled: it spawns the creep and runs the quest
    // from the flag, taking this mission's home room and route watch (with
    // the route held it waits at home, on the road it stops in the room
    // before a guarded one). A flag named as the creep must stand (it pins the
    // service's home; a quest flag without that parent is removed). Setting null, a wind-down, or another operator
    // removes the flag. Until 16 Nov 2026 the mission stamped, spawned and
    // drove the creep itself.
    get operator(): string | null {
        return this.smem.operator ?? null;
    }

    set operator(name: string | null) {
        if (name !== this.smem.operator) this.dropOperatorFlag(this.smem.operator);
        if (name) this.smem.operator = name;
        else delete this.smem.operator;
    }

    operatorStatus = "";

    // Keep the operator's quest flag in the room (see `operator`): the
    // creep's own service runs the quest from it.
    runOperator(controller: StructureController | undefined | null) {
        const name = this.smem.operator;
        if (!name) {
            this.operatorStatus = "";
            return;
        }
        // A child flag without its parent is removed (flag.ts runChildFlag).
        if (!Game.flags[name]) {
            this.operatorStatus = `no flag named ${name} (the quest flag's parent)`;
            return;
        }
        if (!questFlag(kNewroomQuest, name, this.roomName)) {
            const at = controller?.pos || new RoomPosition(25, 25, this.roomName);
            const n = _.find(_.range(0, 50), i => !Game.flags[questFlagName(kNewroomQuest, name, i)]) || 0;
            const flagName = questFlagName(kNewroomQuest, name, n);
            const err = createFlagAt(this.roomName, at.x, at.y, flagName, COLOR_GREY, COLOR_GREY);
            debug.log(this.name, "quest flag", flagName, "for operator", name, "at", at, err);
        }
        const service = Service.getType(name) as (Service & { lastStatus?: string }) | null;
        this.operatorStatus = service ? service.lastStatus || "" : `no ${name} service scheduled`;
    }

    // Remove the operator's quest flag from the room.
    dropOperatorFlag(name: string | null | undefined) {
        const flag = name ? questFlag(kNewroomQuest, name, this.roomName) : undefined;
        if (!flag) return;
        debug.log(this.name, "removing quest flag", flag.name);
        flag.remove();
    }

    // A leftover storage, terminal or factory that still holds something:
    // it can be emptied where it stands (no rampart of its owner's covers a
    // structure in a room we own), while a ruin would put what it holds on
    // a 500-tick clock. clearLeftovers leaves it until it is empty.
    loadedStore(s: AnyOwnedStructure): boolean {
        if (s.structureType !== STRUCTURE_STORAGE && s.structureType !== STRUCTURE_TERMINAL
            && s.structureType !== STRUCTURE_FACTORY) return false;
        return s.store.getUsedCapacity() > 0;
    }

    // While the mission draws on the home room (fedexes), keep that room's
    // energy over the floor by buying (energybuy.ts buyEnergy: a standing
    // bid, and deals with cheap sell orders). `homeFloor = n` changes the
    // floor (persisted; 0 never buys).
    keepHomeEnergy() {
        const floor = this.homeFloor;
        if (floor <= 0) return null;
        const home = this.getRoom("home");
        if (!home?.controller?.my) return null;
        // With a boost pad the mission runs on for good, and the home's
        // energy goes to the room through Balance's share pass as well as
        // the fedexes: the home's buying then answers to the same credit
        // floor as the room's own (Nov 2026).
        if (this.boost && Game.market.credits < this.creditFloor) return null;
        return buyEnergy(home, floor);
    }

    get homeFloor(): number {
        return this.smem.homeFloor ?? kHomeEnergyFloor;
    }

    set homeFloor(n: number) {
        this.smem.homeFloor = n;
    }

    // Pioneers per lifetime below kDoneRCL: kPioneers, or `pioneers = n`
    // (persisted).
    get pioneers(): number {
        return this.smem.pioneers ?? (this.lean ? 1 : kPioneers);
    }

    // `lean = true` (persisted; null or false = off): the crew for a home
    // room with one busy spawn. One pioneer and one fedex (`pioneers = n`
    // and `fedexes = n` still override), no harvesters, and a guard only
    // while an enemy creep is in the room, not until its first tower.
    // E6N7's lone spawn ran at 93% before the mission for E8N8 was
    // scheduled (4 Dec 2026); two pioneers, two harvesters, a guard and
    // the fedexes were more than a lifetime of it.
    get lean(): boolean {
        return !!this.smem.lean;
    }

    set lean(on: boolean) {
        if (on) this.smem.lean = true;
        else delete this.smem.lean;
    }

    set pioneers(n: number) {
        this.smem.pioneers = n;
    }

    // Toxic decoys for guarded route rooms (routewatch.toxic): on unless
    // `decoys = false` (persisted). Off, the living toxics and their eggs
    // are removed (routewatch.recall) and the civilians cross only while no
    // guard is seen. A guard that follows the decoys home is the reason to
    // switch them off: psy372's ranger chased two of them out of W5N3 into
    // our remote W5N2 and shot the truckers there (Nov 2026).
    get decoys(): boolean {
        return this.smem.decoys !== false;
    }

    set decoys(on: boolean) {
        if (on) delete this.smem.decoys;
        else this.smem.decoys = false;
    }

    // The RCL the pioneers stop at: kDoneRCL (4, where the room's own
    // creeps are big enough to take over), or `pioneerRCL = n` (persisted;
    // 0 clears) for a room that is to be pushed further by the home
    // room's 16-WORK pioneers: its own spawn builds nothing near that below
    // RCL6, and the mission runs on until the room has a terminal anyway.
    get pioneerRCL(): number {
        return this.smem.pioneerRCL ?? kDoneRCL;
    }

    set pioneerRCL(n: number) {
        if (!n) delete this.smem.pioneerRCL;
        else this.smem.pioneerRCL = n;
    }

    // The pioneers renew at the room's spawn, on arrival and near their end
    // (Pioneer.renewing), unless `renewPioneers = false` (persisted).
    get renewPioneers(): boolean {
        return this.smem.renewPioneers !== false;
    }

    set renewPioneers(on: boolean) {
        if (on) delete this.smem.renewPioneers;
        else this.smem.renewPioneers = false;
    }

    // Fedex head count per lifetime in place of feedRoom's own; null clears.
    get fedexes(): number | null {
        return this.smem.fedexes ?? null;
    }

    set fedexes(n: number | null) {
        if (n === null || n === undefined) delete this.smem.fedexes;
        else this.smem.fedexes = n;
    }

    // The mission room's prebuild level: kPrebuildLevel while `on`, else
    // cleared (MetaManager.setPrebuild is a no-op when unchanged).
    setPrebuild(on: boolean) {
        getMetaManager(this.roomName).setPrebuild(on ? kPrebuildLevel : null);
    }

    get prebuilding(): boolean {
        return getMetaManager(this.roomName).unownedLevel > 0;
    }

    // Nobody owns the room and nobody but us reserves it.
    isFree(controller: StructureController): boolean {
        return !controller.owner && !this.foreignReservation(controller);
    }

    // Keep the free room reserved for us while prebuilding, paced as Remote
    // paces its reservers.
    holdReservation(room: Room) {
        const pace = reserveHoldPace(room);
        if (pace === null) return null;
        return this.paceJobs(Reserver, pace);
    }

    // Pioneers ahead of the claim need sources they may harvest (nobody owns
    // the room, nobody but us reserves it) and something to build: only
    // saved metas get sites in an unowned room, and only roads and
    // containers. Our own road metas do not count: the road is the pavers'
    // job.
    canPioneerEarly(controller: StructureController): boolean {
        if (!this.isFree(controller)) return false;
        const ours = this.smem.roadMetas?.[this.roomName] || [];
        return _.any(getMetaManager(this.roomName).metas, m => !_.contains(ours, m.name));
    }

    // Pioneers of this mission standing in the mission room.
    pioneersHere(): number {
        return this.roleCreeps("pioneer").filter(p => p.c && p.c.pos.roomName === this.roomName).length;
    }

    // The mission room's containers a fedex may fill: every one but the
    // source containers (mode "src", struct.container.js). [] without vision.
    fillConts(): StructureContainer[] {
        const room = this.room;
        if (!room) return [];
        return (room.findStructs(STRUCTURE_CONTAINER) as StructureContainer[]).filter(k => k.mode !== "src");
    }

    // Those holding under kHungryCont energy.
    hungryConts(): StructureContainer[] {
        return this.fillConts().filter(k => k.store.energy < kHungryCont);
    }

    // Fedexes from the home room (Fedex loads from its storage and spawns
    // there). With a storage of ours in the room: kDefaultCount per lifetime
    // while the home storage holds more energy than it (as XferStartup).
    // Without one, while the home storage holds Xfer's kHomeFloor or more:
    // one per hungry container (hungryConts) once the room has a container
    // to fill, else one per pioneer in the room (the fedex hands its load to
    // them by hand; with a container it unloads there instead, so the
    // pioneer count means nothing then). Nothing without a home storage in
    // view, and nothing while an armed hostile is in the room (a fedex
    // cannot fight, and would only flee there with its load until killed).
    // And none once the room has a terminal of ours (fedTerminal), with
    // `fedexes = n` or without: the fedex eggs not yet spawned are dropped,
    // the fedexes alive haul on to their end. (13 Nov 2026: seven fedexes
    // of 25 CARRY 25 MOVE were most of what the home's spawns did; a
    // recruited power creep hauls on, it costs no spawn time and survives
    // the road better. An `Xfer` mission sends fedexes by hand.)
    feedRoom() {
        const room = this.room;
        if (room && this.fedTerminal(room)) {
            if (this.hasEgg("fedex")) this.purgeEggs(_.uniq(this.eggs.map(e => e.role)).filter(r => r !== "fedex"));
            return null;
        }
        if (!room || room.hostiles.length) return null;
        const storage = this.getRoom("home")?.storage;
        if (!storage) return null;
        const dest = room.storage;
        const fixed = this.smem.fedexes;
        const most = this.lean ? 1 : Infinity;
        if (dest?.my) {
            if (storage.store.energy <= dest.store.energy) return null;
            return this.paceNJobs(Fedex, fixed ?? Math.min(most, kDefaultCount));
        }
        if (storage.store.energy < kHomeFloor) return null;
        const n = this.fillConts().length ? this.hungryConts().length : this.pioneersHere();
        return this.paceNJobs(Fedex, fixed ?? Math.min(most, n));
    }

    // The room has a working terminal of ours: shipments feed it.
    fedTerminal(room: Room): boolean {
        const term = room.terminal;
        return !!term?.my && term.isActive();
    }

    get ownedRooms(): number {
        return _.filter(Game.rooms, r => r.controller?.my).length;
    }

    // No GCL left for another controller.
    get gclFull(): boolean {
        return this.ownedRooms >= Game.gcl.level;
    }

    // One claimer alive at a time (nJobs with the CLAIM lifetime). A
    // controller someone else owns is attacked by the claimer, as
    // role.claimer.js did.
    claim() {
        return this.nJobs(Claimer, 1, CREEP_CLAIM_LIFE_TIME);
    }

    // Someone else's reservation on the controller, or null.
    foreignReservation(controller: StructureController): ReservationDefinition | null {
        if (controller.owner) return null;
        const res = controller.reservation;
        if (!res || res.username === whoami()) return null;
        return res;
    }

    // Farm.reserve: strip a foreign reservation with reservers, unless the
    // ones alive suffice or armed hostiles hold the room.
    reserve(room: Room, controller: StructureController) {
        if (room.hostiles.length) return null;
        const res = this.foreignReservation(controller);
        if (!res) return null;
        // attackController strips 1 reservation tick per CLAIM part per tick.
        if (this.reservePower() >= res.ticksToEnd) return null;
        const nspots = getSpots(controller.pos).length || 1;
        return this.paceJobs(Reserver, Math.floor(kReserverLife / nspots));
    }

    // Remaining attack power of the mission's reservers (spawning ones
    // included): ticks to live times CLAIM parts, summed.
    reservePower(): number {
        const reservers = [...this.roleCreeps("reserver"), ...this.roleHatches("reserver")];
        return _.sum(reservers, r => {
            const c = r.c;
            if (!c) return 0;
            const ttl = c.ticksToLive ?? CREEP_CLAIM_LIFE_TIME;
            return ttl * c.getActiveBodyparts(CLAIM);
        });
    }

    // One wolf per kCorePace ticks while an invader core stands in the room.
    suppressInvaderCore(room: Room) {
        if (!room.findStructs(STRUCTURE_INVADER_CORE).length) return null;
        return this.paceJobs(Wolf, kCorePace);
    }

    // Plan (every kRoadPace ticks) the road from the controller to the home
    // spawn with the Rewalker's route and matrices. A changed path replaces
    // the road metas; an unchanged one keeps them.
    planRoad(controller: StructureController) {
        const mem = this.smem;
        // A fresh plan waits out kRoadPace, unless it has no metas yet (a plan
        // made before the metas existed, or after removeRoad()).
        if (mem.road && mem.roadMetas && Game.time - (mem.roadAt || 0) < kRoadPace) return;
        const homeName = this.homeName;
        const home = homeName ? Game.rooms[homeName] : null;
        const spawn = home && _.first(home.findStructs(STRUCTURE_SPAWN) as StructureSpawn[]);
        if (!spawn) {
            if (Game.time % kLogPace === 0) debug.log(this.name, "GCL full; no home spawn to road to", homeName);
            return;
        }
        mem.roadAt = Game.time;
        const goal = { pos: spawn.pos, range: 1 };
        const planner = new RoadPlanner();
        if (!planner.route(controller.pos.roomName, spawn.pos.roomName)) {
            debug.log(this.name, "road plan: no room route", controller.pos.roomName, "->", spawn.pos.roomName);
            return;
        }
        const ret = planner.search(controller.pos, [goal], { maxOps: kRoadMaxOps });
        if (!ret.path.length) {
            debug.log(this.name, "road plan found nothing", controller.pos, "->", spawn.pos, "ops", ret.ops);
            return;
        }
        // Keep the stub beside the controller; the path runs outward from it.
        const stub = _.takeWhile(ret.path, p => p.roomName === controller.pos.roomName
            && p.inRangeTo(controller.pos, kRoadRange));
        const path = new Path([controller.pos, ...stub]);
        const road = path.serialize();
        if (mem.road && _.isEqual(mem.road, road) && mem.roadMetas) return;
        mem.road = road;
        mem.roadRooms = _.uniq(stub.map(p => p.roomName));
        mem.roadIncomplete = ret.incomplete;
        debug.log(this.name, "road plan", stub.length, "of", ret.path.length, "tiles via",
            _.uniq(ret.path.map(p => p.roomName)).join(">"),
            "cost", ret.cost, "ops", ret.ops, ret.incomplete ? "INCOMPLETE" : "");
        this.saveRoadMetas(stub, controller, spawn.room.name);
    }

    // One Meta_rroad per room holding the path's traffic entries (pathTraffic;
    // with the path cut at kRoadRange that is the mission room alone: from
    // the stub's far end to the controller), saved into the room's meta
    // memory and tracked in memory.roadMetas. A room still on the road gets
    // its meta replaced in place, so its traffic plan is never empty in
    // between (MetaManager would drop it with its sites); a room the road
    // left (any room but the mission room, since the cut) loses its meta.
    // The room's planner searches the entries at the same weights the road
    // itself was found with (roadplan.ts and metatraffic.ts share them).
    saveRoadMetas(path: RoomPosition[], controller: StructureController, home: string) {
        // Paved all the way: pioneers upgrade this controller from the claim
        // on (a remote's controller leg is swamp-only because nobody does).
        const far: FarTarget[] = [{ dest: controller.pos, range: 1, rcl: 0, swamp: 0 }];
        const old = this.smem.roadMetas || {};
        const tracked: { [room: string]: string[] } = {};
        for (const [roomName, entries] of pathTraffic(path, far, home, 0, 0)) {
            const man = getMetaManager(roomName);
            const meta = Meta_rroad.make(man, this.roomName, kRoadLeg, entries);
            man.setMeta(meta);
            man.save();
            tracked[roomName] = [meta.name];
        }
        for (const roomName in old) {
            if (tracked[roomName]) continue;
            const man = getMetaManager(roomName);
            for (const name of old[roomName]) man.deleteMeta(name);
            man.save();
        }
        this.smem.roadMetas = tracked;
        debug.log(this.name, "road metas saved", JSON.stringify(tracked));
    }

    // Delete the tracked road metas. Each room's MetaManager then replans its
    // traffic, or drops it a tick later when nothing else is left, and removes
    // our road sites on the tiles no longer planned.
    removeRoadMetas() {
        const tracked = this.smem.roadMetas;
        if (!tracked) return;
        for (const roomName in tracked) {
            const man = getMetaManager(roomName);
            for (const name of tracked[roomName]) man.deleteMeta(name);
            man.save();
        }
        debug.log(this.name, "removed road metas", JSON.stringify(tracked));
        delete this.smem.roadMetas;
    }

    // Any unowned room on the road with our construction sites in view gets a
    // "PaveAll <room>" (ms.paveall.ts; Remote.schedulePavers).
    schedulePavers() {
        const tracked = this.smem.roadMetas;
        if (!tracked) return;
        for (const roomName in tracked) {
            if (roomName === this.homeName) continue;
            const room = Game.rooms[roomName];
            if (!room || room.controller?.owner) continue;
            if (!room.find(FIND_MY_CONSTRUCTION_SITES).length) continue;
            PaveAll.request(roomName, this.name);
        }
    }

    // Console: drop the road plan and its metas; the next tick with GCL full
    // plans afresh.
    removeRoad() {
        this.removeRoadMetas();
        this.replanRoad();
    }

    windDown() {
        super.windDown();
        askUpgrader(this.roomName, this.name, false);
        this.removeRoadMetas();
        this.setPrebuild(false);
        this.dropBoostPad();
        this.dropOperatorFlag(this.smem.operator);
    }

    // `keep = true` (persisted; null or false = off): the mission does not
    // wind itself down at RCL4 with a terminal (run), whatever `boost`
    // says; windDown() by hand still ends it.
    get keep(): boolean {
        return !!this.smem.keep;
    }

    set keep(on: boolean) {
        if (on) this.smem.keep = true;
        else delete this.smem.keep;
    }

    // ---- the boost pad (Nov 2026)

    // `boost = 'XGH2O'` (persisted; null = off): the room's boost pad
    // (Meta_boost, metaboot.ts placeBoost) boosts the room's creeps of
    // `boostRoles` with it (optboost.ts) and the mission runs on past RCL4
    // with a terminal (run). While it is set and the room is ours, every
    // tick (runBoostPad): the room's optboost config is written from these
    // fields and the pad's lab claimed (runPad); once the room has a
    // terminal of ours it is put on the startup market plan (energy and the
    // boost only; the trader leaves it alone), opted in to Balance's share
    // pass with the startup preset (and the home with the standard preset
    // when it has no declaration yet), and keeps energy and the boost at
    // their standard amount by buying (energybuy.ts buyPlanStock, over
    // `creditFloor` credits). Off (null) clears the config; with a
    // terminal the mission then winds down as before. windDown() (and an
    // evolve into anything but a Startup of the same room) clears the
    // config, the plan and the room's share declaration.
    get boost(): MineralBoostConstant | null {
        return this.smem.boost ?? null;
    }

    set boost(res: MineralBoostConstant | null) {
        if (res && !isBoost(res)) {
            debug.log(this.name, "boost:", res, "is not a boost; unchanged");
            return;
        }
        if (res) this.smem.boost = res;
        else delete this.smem.boost;
        this.syncBoost();
    }

    // The roles boosted (optboost.ts kKnownRoles: upgrader, pioneer, ctrl);
    // null restores kBoostRoles (all three).
    get boostRoles(): string[] {
        return this.smem.boostRoles ?? kBoostRoles;
    }

    set boostRoles(roles: string[]) {
        const bad = (roles || []).filter(r => !_.contains(kKnownRoles, r));
        if (bad.length) {
            debug.log(this.name, "boostRoles: unknown", bad.join(","), "; known", kKnownRoles.join(","));
            return;
        }
        if (roles) this.smem.boostRoles = roles.slice();
        else delete this.smem.boostRoles;
        this.syncBoost();
    }

    get creditFloor(): number {
        return this.smem.creditFloor ?? kCreditFloor;
    }

    // null (from the console) restores kCreditFloor.
    set creditFloor(n: number) {
        if (n === null || n === undefined) delete this.smem.creditFloor;
        else this.smem.creditFloor = n;
    }

    // The room's optboost config from the fields above.
    syncBoost() {
        setBoostConfig(this.roomName, this.boost, this.boostRoles);
    }

    // Every tick while ours and running (see `boost`).
    runBoostPad(room: Room) {
        if (!this.boost) return;
        this.syncBoost();
        runPad(room);
        const term = room.terminal;
        if (!term?.my || !term.isActive()) return;
        if (planOf(room.name) !== kStartupPlan) {
            debug.log(this.name, "putting", room.name, "on the", kStartupPlan, "market plan");
            setPlan(room.name, kStartupPlan);
        }
        if (!shareDecl(room.name)) shareOptIn(room.name, kStartupPlan);
        const home = this.homeName;
        if (home && home !== room.name && !shareDecl(home) && Game.rooms[home]?.terminal?.my) shareOptIn(home, kStandardPlan);
        // The home's labs make the boost too, where a LabPlan runs them
        // (labplan.ts labDemand): up to this room's own `stock` of it, which
        // the share pass then carries over.
        if (home && home !== room.name && Game.time % kDemandPace === 0) {
            labDemand(home, this.boost, ruleForRoom(this.boost, room.name).stock || null, this.name);
        }
        buyPlanStock(room, this.creditFloor, padStock);
    }

    // The pad's config, the room's market plan and share declaration go.
    dropBoostPad() {
        const home = this.homeName;
        if (home && this.boost) labDemand(home, this.boost, null, this.name);
        setBoostConfig(this.roomName, null, []);
        if (planOf(this.roomName) === kStartupPlan) {
            debug.log(this.name, "taking", this.roomName, "off the", kStartupPlan, "market plan");
            setPlan(this.roomName, null);
        }
        if (shareDecl(this.roomName)) shareOptOut(this.roomName);
        // Its standing bids would go on filling with nobody answering for them.
        dropPlanBids(this.roomName);
    }

    // Mission.evolve, with the pad handed over to a Startup of the same
    // room (its fields carried) and dropped for anything else.
    evolve(cmd: string): Mission | null {
        const [kind, room] = cmd.split(" ");
        const same = kind === "Startup" && room === this.roomName;
        const mem = this.smem;
        const carry = { boost: mem.boost, boostRoles: mem.boostRoles, creditFloor: mem.creditFloor, keep: mem.keep };
        const other = super.evolve(cmd);
        if (other && !same) {
            this.dropBoostPad();
            this.dropOperatorFlag(mem.operator);
            askUpgrader(this.roomName, this.name, false);
        }
        if (other && same && other !== this) {
            const om = other.memory as StartupMemory;
            for (const key in carry) {
                const v = (carry as any)[key];
                if (v !== undefined) (om as any)[key] = v;
            }
        }
        return other;
    }

    get road(): Path | null {
        const mem = this.smem.road;
        return mem ? Path.deserialize(mem) : null;
    }

    // At least two of our construction sites in the mission room: the road
    // is going in, so draw it. False while the room is invisible.
    building(): boolean {
        return (this.room?.find(FIND_MY_CONSTRUCTION_SITES).length || 0) >= 2;
    }

    drawRoad() {
        const road = this.road;
        if (road) road.draw(kRoadStyle);
    }

    // Drop the plan (the metas stay until the replan replaces them) and plan
    // afresh at once while the controller is in view; otherwise the next
    // tick with GCL full does. Works in an owned room too, where run() no
    // longer plans, so a road laid before the claim can be redone around
    // the base plan.
    replanRoad() {
        const mem = this.smem;
        delete mem.road;
        delete mem.roadAt;
        delete mem.roadRooms;
        delete mem.roadIncomplete;
        const controller = this.room?.controller;
        if (controller) this.planRoad(controller);
    }

    status(): string {
        const ctrl = this.room?.controller;
        const lvl = ctrl?.level;
        const early = ctrl && !ctrl.my && this.canPioneerEarly(ctrl) ? " early" : "";
        const gcl = ctrl && !ctrl.my ? ` gcl:${this.ownedRooms}/${Game.gcl.level}` : "";
        const mem = this.smem;
        const road = mem.road
            ? ` road:${mem.road[2].length}${mem.roadIncomplete ? "!" : ""} via:${(mem.roadRooms || []).join(">")} home:${this.homeName}`
            : "";
        const metas = mem.roadMetas ? ` metas:${_.keys(mem.roadMetas).length}` : "";
        const prebuild = this.prebuilding ? ` prebuild:${kPrebuildLevel}` : "";
        const core = ctrl && !ctrl.my && this.room!.findStructs(STRUCTURE_INVADER_CORE).length ? " core!" : "";
        const res = ctrl && !ctrl.my ? this.foreignReservation(ctrl) : null;
        const reserved = res ? ` reserved:${res.username}/${res.ticksToEnd}` : "";
        const dest = this.room?.storage;
        const store = dest?.my ? ` storage:${dest.store.energy}/${this.getRoom("home")?.storage?.store.energy ?? "-"}` : "";
        const fixed = this.room && this.fedTerminal(this.room) ? "/0(terminal)" : mem.fedexes === undefined ? "" : `/${mem.fedexes}`;
        const renews = this.renewPioneers ? "" : " renew:off";
        const keep = (mem.keep ? " keep" : "") + (mem.lean ? " lean" : "");
        const feed = ` pioneers:${this.pioneersHere()}/${this.pioneers}${renews} hungry:${this.hungryConts().length}/${this.fillConts().length}${store} fedexes:${this.roleCreeps("fedex").length}${fixed}`;
        const home = this.getRoom("home");
        const buy = home ? ` home:${roomEnergy(home)}/${this.homeFloor}${energyBuyStatus(home.name)}` : "";
        const razed = mem.razed ? ` razed:${mem.razed}` : "";
        const plan = planOf(this.roomName);
        const pad = mem.boost ? `${padStatus(this.roomName)} plan:${plan}${planBuyStatus(this.roomName)}${mem.creditFloor !== undefined ? ` creditFloor:${mem.creditFloor}` : ""}`
            : plan !== kStandardPlan ? ` plan:${plan}` : "";
        const pcq = mem.recruit ? Memory.powerCreeps[mem.recruit]?.fedexq : undefined;
        const recruit = mem.recruit ? ` recruit:${mem.recruit}[${this.recruitStatus}${pcq ? `; trips:${pcq.trips || 0} hauled:${pcq.hauled || 0}` : ""}]` : "";
        const opn = mem.operator ? Memory.powerCreeps[mem.operator]?.startq?.n : undefined;
        const tally = opn ? `; ${_.map(opn, (v, k) => `${k}:${v}`).join(" ")}` : "";
        const operator = mem.operator ? ` operator:${mem.operator}[${this.operatorStatus}${tally}]` : "";
        const guardedBy = routewatch.guardedBy(this);
        const route = ` route:${this.routeRooms().join(">")}${guardedBy ? ` GUARDED:${guardedBy}${routewatch.baited(this) ? " baited" : " holding"}` : ""}`;
        return super.status() + ` rcl:${lvl === undefined ? "?" : lvl}/${kDoneRCL}${this.pioneerRCL !== kDoneRCL ? ` pioneerRCL:${this.pioneerRCL}` : ""}${keep}${this.decoys ? "" : " decoys:off"}${early}${gcl}${road}${metas}${prebuild}${core}${reserved}${feed}${razed}${recruit}${operator}${route}${buy}${pad}`;
    }
}
