import { Mission, MissionMemory } from "mission";
import { register, Priority, Service } from "process";
import { Paver } from "job.paver";
import { Guard } from "job.guard";
import { toXY } from "Rewalker";
import * as debug from "debug";

// One paver (job.paver.ts) every kPaverPace ticks while we have construction
// sites in the room, two while the room's traffic plan still has kBusyTiles
// or more road tiles unbuilt (counted with vision; the long remote roads of
// Oct 2026 ran 50-70 tiles a room at one paver per life); once the last
// site is gone the mission winds down, so the living pavers finish their
// lives and the mission deschedules itself.
const kPaverPace = 1400;
const kBusyTiles = 20;
const kMaxPavers = 2;
// Armed hostiles seen in the room for this many consecutive ticks
// (Memory.rooms[x].thostiles, ratcheted by strat.init for every visible
// room) draw a guard at the cadence Farm used until Dec 2026 (now defense.ts), one per
// max(kGuardPace - thostiles, kGuardMinPace) ticks; a road room is only
// ever an unowned room on the way to a remote, where the Remote guards the
// farm but nobody guarded the pavers (27 Oct 2026). No paver eggs while
// armed hostiles are in the room: a fresh paver would only walk in to die.
const kGuardHostileTicks = 100;
const kGuardPace = 1500;
const kGuardMinPace = 350;
// Ticks without a site before the mission winds down. Sites come and go
// between the MetaManager's 10-tick placement passes (three at a time) once
// two pavers outbuild them, and windDown purges the eggs: PaveAll W27S12
// flapped windDown/revive every 20 ticks with 63 road tiles still unbuilt
// (27 Oct 2026). With vision and unbuilt road tiles in the plan the wait is
// kNoSitesLong instead, for a plan whose tiles can never be placed.
const kNoSitesGrace = 60;
const kNoSitesLong = 1500;
// A mission that has been without sites this long gives its pavers with
// more than kDonateTTL ticks to live to an adjacent PaveAll (describeExits)
// that still has sites, the one with the most. Younger idle missions keep
// theirs: sites often come back within a few ticks of a replan.
const kDonateIdle = 50;
const kDonateTTL = 100;

interface PaveAllMemory extends MissionMemory {
    // Tick the room ran out of our construction sites (windDown time).
    idleSince?: number
    // Tick the room last had no site of ours, while not winding down.
    noSites?: number
}

// Remote and Startup call PaveAll.request(room) for every unowned room on
// their roads with our sites in it. From the console:
//   scheduleService('PaveAll W27S9')   // args[1]=room to pave
@register
export class PaveAll extends Mission {
    get roomName() {
        return this.args[1];
    }

    // Schedule "PaveAll <room>" unless it is already running (winding down
    // included: its pavers still work, and the next request after it is gone
    // starts a fresh one). Returns the command when it was scheduled.
    static request(roomName: string, by: string): string | null {
        const cmd = `PaveAll ${roomName}`;
        if (Service.getType(cmd)) return null;
        debug.log(by, "scheduling", cmd);
        Service.schedule(cmd);
        return cmd;
    }

    get pmem(): PaveAllMemory {
        return this.memory as PaveAllMemory;
    }

    // Our construction sites in the room. Game.constructionSites holds sites
    // in rooms we cannot see too, so this works without vision.
    nSites(): number {
        return _.sum(Game.constructionSites, s => s.pos.roomName === this.roomName ? 1 : 0);
    }

    // Still laying pavers: scheduled, not winding down, sites to build.
    get active(): boolean {
        return !this.windingDown && this.nSites() > 0;
    }

    // Road tiles the room's traffic plan (Memory.rooms[x].meta.traffic,
    // every level) still has no road on; 0 without vision or a plan.
    unbuiltRoads(): number {
        const room = Game.rooms[this.roomName];
        const plan = Memory.rooms[this.roomName]?.meta?.traffic?.structs?.[STRUCTURE_ROAD];
        if (!room || !plan) return 0;
        const built = new Set(room.findStructs(STRUCTURE_ROAD).map(r => toXY(r.pos)));
        let n = 0;
        for (const xys of _.values(plan) as number[][]) {
            for (const xy of xys) if (!built.has(xy)) n++;
        }
        return n;
    }

    // Pavers to keep on the room's pace: one, two with kBusyTiles unbuilt.
    wantPavers(): number {
        return Math.min(kMaxPavers, 1 + Math.floor(this.unbuiltRoads() / kBusyTiles));
    }

    run(): Priority {
        if (this.windingDown) {
            if (this.nSites()) {
                this.revive();
            } else {
                this.donatePavers();
                return super.run();
            }
        }

        const mem = this.pmem;
        if (!this.nSites()) {
            if (mem.noSites === undefined) mem.noSites = Game.time;
            const wait = this.unbuiltRoads() > 0 ? kNoSitesLong : kNoSitesGrace;
            if (Game.time - mem.noSites >= wait) {
                debug.log(this.name, "no construction sites left for", wait, "ticks");
                delete mem.noSites;
                mem.idleSince = Game.time;
                this.windDown();
            }
        } else {
            delete mem.noSites;
            this.guard();
            if (!Game.rooms[this.roomName]?.hostiles.length) this.paceNJobs(Paver, this.wantPavers(), kPaverPace);
        }
        super.run();
        return "normal";
    }

    // Farm's old suppressGuard for a road room: a guard once armed hostiles have
    // stayed kGuardHostileTicks, sooner the longer they stay.
    guard() {
        const t = Game.rooms[this.roomName]?.memory.thostiles || 0;
        if (t < kGuardHostileTicks) return null;
        return this.paceJobs(Guard, Math.max(kGuardPace - t, kGuardMinPace));
    }

    // Sites are back (a replan, a new road leg): stop winding down and lay
    // pavers again. Only the bookkeeping of the base windDown is undone; the
    // paver pace timer is kept, so the next egg comes on the old cadence.
    revive() {
        debug.log(this.name, "sites again, reviving");
        delete this.memory.windDown;
        delete this.memory.tombs;
        delete this.pmem.idleSince;
    }

    // The active PaveAll missions of the rooms next to this one, most sites
    // first.
    adjacentActive(): PaveAll[] {
        const rooms = _.values<string>(Game.map.describeExits(this.roomName) || {});
        const missions = rooms.map(r => Service.getType(`PaveAll ${r}`) as PaveAll | null);
        return _.sortBy(missions.filter(m => m instanceof PaveAll && m.active) as PaveAll[], m => -m.nSites());
    }

    // Idle for kDonateIdle ticks: every paver with more than kDonateTTL to
    // live goes to the busiest adjacent PaveAll, if there is one.
    donatePavers() {
        const since = this.pmem.idleSince;
        if (since === undefined || Game.time - since < kDonateIdle) return;
        if (!this.memory.creeps.length) return;
        const target = _.first(this.adjacentActive());
        if (!target) return;
        for (const paver of this.roleCreeps("paver")) {
            if (!paver.c || paver.ticksToLive <= kDonateTTL) continue;
            this.donateCreep(paver.name, target);
        }
    }

    status(): string {
        const since = this.pmem.idleSince;
        const idle = since === undefined ? "" : ` idle:${Game.time - since}`;
        const gap = this.pmem.noSites === undefined ? "" : ` nosites:${Game.time - this.pmem.noSites}`;
        const room = Game.rooms[this.roomName];
        const hostile = room?.hostiles.length ? ` hostiles:${room.hostiles.length}/${room.memory.thostiles || 0}t` : "";
        return super.status() + ` sites:${this.nSites()} unbuilt:${this.unbuiltRoads()} pavers:${this.wantPavers()}${hostile}${gap}${idle}`;
    }
}
