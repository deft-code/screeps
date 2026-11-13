import { register } from "process";
import { AssaultTwo } from "ms.assaulttwo";
import { Wicktwo } from "job.wicktwo";
import { Wickone } from "job.wickone";

// AssaultOne <room> <home>: AssaultTwo (ms.assaulttwo.ts: every mode, flag,
// staging and breach rule) against a one-tower room, with the Wickone
// (job.wickone.ts) as its wick. Scheduled by hand, or by an Assault <room>
// <home> mission once it has seen one tower.
//
//   scheduleService('AssaultOne W6N4 W3N4')
//   getService('AssaultOne W6N4 W3N4').status()
//   getService('AssaultOne W6N4 W3N4').boostRanged = true   // XKHO2 on the ranged parts too (persisted)
//
// A one-tower room is also what a level 1 stronghold is (one tower under a
// 100k rampart, the core under another, no defenders), so the invader core
// is a target here too: listed after the towers and spawns, and the mission
// is not finished while one stands. The wick shoots it like any listed
// target (its rampart first). Once the core is down the loot is the Loot
// mission's (scheduleService('Loot <room> <home>')).
@register
export class AssaultOne extends AssaultTwo {
    get wickClass(): typeof Wicktwo {
        return Wickone;
    }

    // The towers and spawns (AssaultTwo), then the invader cores (vision).
    baseTargets(): Structure[] {
        const room = this.room;
        if (!room) return [];
        return [...super.baseTargets(), ...room.findStructs(STRUCTURE_INVADER_CORE)];
    }

    // AssaultTwo's rule, and no invader core left standing.
    finished(): boolean {
        if (!super.finished()) return false;
        return !this.room!.findStructs(STRUCTURE_INVADER_CORE).length;
    }
}
