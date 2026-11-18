import { Priority, register } from "process";
import * as debug from "debug";
import { Mission, MissionMemory } from "mission";
import { getPowerCreep, MyPowerCreep } from "powercreep";
import { homeAnchor } from "baitquest";

interface BaitMemory extends MissionMemory {
    // Set by pause(): the power creep goes home and waits there.
    paused?: boolean
}

// A power creep with PWR_SHIELD baits a room's armed hostiles (the bait
// quest, baitquest.ts: MyPowerCreep.questBait):
//
//   scheduleService('Bait <room> <home> <power creep>')
//
// <home> is the room with the power spawn: the creep is spawned there while
// unspawned and off its spawn cooldown (MyPowerCreep.spawnIn), renews,
// heals under its towers and loads energy and ops there. No eggs: the
// mission stamps the creep every tick (MyPowerCreep.recruit), so its own
// service, if any (ms.furiosa.ts), stands back, and runs the quest.
// pause() sends it home to wait (loaded, healed and renewed), resume()
// sends it back. windDown() walks it home, then drops the stamp and kills
// the mission; nothing drives the creep after that.
@register
export class Bait extends Mission {
    get roomName(): string {
        return this.args[1];
    }

    getRoomName(alias = ""): string | null {
        if (alias === "home" || alias === "spawn") return this.args[2] || null;
        return super.getRoomName(alias);
    }

    get pcName(): string | undefined {
        return this.args[3];
    }

    get mem(): BaitMemory {
        return this.memory as BaitMemory;
    }

    lastStatus = "";

    //   getService('Bait W1N1 W2N2 Name').pause()
    pause() {
        if (this.mem.paused) return;
        this.mem.paused = true;
        debug.log(this.name, "paused; resume() to send it back");
    }

    // Lifts a pause, and cancels a wind-down (Mission.resume) when one is on.
    resume() {
        if (this.windingDown) super.resume();
        if (!this.mem.paused) return;
        delete this.mem.paused;
        debug.log(this.name, "resumed");
    }

    run(): Priority {
        if (this.dead || !this.memory) return "kill";
        this.watchParent();
        const name = this.pcName;
        const home = this.args[2];
        if (!name || !home) {
            this.lastStatus = "usage: Bait <room> <home> <power creep>";
            return "low";
        }
        const pc = getPowerCreep(name);
        if (this.windingDown) return this.runRelease(pc, home);
        if (!pc.exists) this.lastStatus = "no such power creep";
        // Stamped before it is spawned, so its own service does not bring it
        // out at another power spawn the same tick.
        else if (!pc.recruit(this.name)) this.lastStatus = `taken by ${pc.recruitedBy}`;
        else if (!pc.spawned) this.lastStatus = this.mem.paused ? "paused, not spawned" : pc.spawnIn(home).status;
        else this.lastStatus = pc.questBait(this.roomName, { home, paused: this.mem.paused });
        return "low";
    }

    // Wind-down: home first, then release and kill.
    runRelease(pc: MyPowerCreep, home: string): Priority {
        const mine = pc.exists && pc.recruitedBy === this.name;
        // At the quest's home wait spot (within 3 of the storage, else the
        // power spawn; one more for a crowded spot), not merely in the room:
        // released one step inside the exit, nothing drives her on, and
        // Magellan stood on the one tile W3N4's west pocket is left by and
        // held Furiosa on the border for 900 ticks (18 Nov 2026). With
        // neither structure: off the border tile, which would carry her
        // back across.
        const p = pc.pos;
        const room = Game.rooms[home];
        const anchor = room && homeAnchor(room);
        const atHome = !!p && p.roomName === home &&
            (anchor ? p.inRangeTo(anchor, 4) : p.x > 0 && p.y > 0 && p.x < 49 && p.y < 49);
        if (mine && pc.spawned && !atHome) {
            pc.recruit(this.name);
            this.lastStatus = `winding down: ${pc.questBait(this.roomName, { home, paused: true })}`;
            return "low";
        }
        if (mine) delete pc.memory.recruit;
        debug.log(this.name, "wound down,", pc.name, "released");
        this.kill();
        return "kill";
    }

    status(): string {
        const name = this.pcName;
        const pc = name ? getPowerCreep(name) : null;
        let out = super.status();
        if (this.mem?.paused) out += " PAUSED";
        if (!pc) return out + ` ${this.lastStatus}`;
        const q = Memory.powerCreeps[pc.name]?.baitq;
        const n = q?.n || {};
        const hits = pc.spawned ? ` hits:${pc.hits}/${pc.hitsMax} ttl:${pc.ticksToLive}` : "";
        const tally = ` shields:${n.shield || 0} fortifies:${n.fortify || 0} hops:${n.hop || 0} ops:${n.ops || 0} dmg:${n.dmg || 0} baited:${n.baited || 0}t trips:${n.trips || 0}`;
        const misses = (n.side ? ` sidesteps:${n.side}` : "") + (n.miss ? ` misses:${n.miss}` : "");
        const cost = q?.free === undefined ? "" : ` shieldcost:${q.free ? "free" : "energy"}`;
        return out + ` pc:${pc.name}${hits} doing:[${this.lastStatus}]${tally}${misses}${cost}`;
    }
}
