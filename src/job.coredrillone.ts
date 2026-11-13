import { register, Task2Ret } from "mycreep";
import { Coredrillthree } from "job.coredrillthree";
import { Boost, Wicktwo } from "job.wicktwo";

// Coredrillone: the InvaderCoreOne mission's fighter (ms.invadercoreone.ts)
// against a level 1 invader core: the Coredrillthree (job.coredrillthree.ts:
// the spot, the firing ladder and the heals are used as they are) on a
// body of its own, 4 TOUGH, 25 MOVE, 15 RANGED_ATTACK, 6 HEAL (5040
// energy, full speed off swamp with no MOVE boost), with every boost on:
// XGHO2 on the TOUGH, XLHO2 on the HEAL, XKHO2 on the RANGED_ATTACK. 600 a
// shot; the stronghold's one tower deals 600 raw, 180 through the TOUGH,
// under the 288 the six heals restore. No MOVE boost, so no spawn beside
// the labs either.
//
// The body is sized for a missed heal. The first two drills had the
// Wickone's (2 TOUGH, 18 RANGED_ATTACK, 5 HEAL: 180 in, 240 out) and both
// died on the spot at full hits a tick before (13 Nov 2026). The tower ran
// dry, the pre-heal stopped with it (it went by the tower's energy then),
// the core refilled the tower and it fired in the same tick: 180 hits lost
// with no heal behind them. Damage breaks the front parts and healing
// never mends them before the next shot, so with one TOUGH gone and the
// other at 20 the next 600 landed as 554 against 240 healed, and so on
// down. Two TOUGH hold exactly one shot. Four hold two: after one shot
// unhealed the 220 left still take the next whole (733 raw), 180 lost
// against 288 healed, and the drill is back at full two ticks later.
//
// A level 1 stronghold has no defenders, and its loot is one container
// under a rampart beside the core. So the drill does the Corecleaner's work
// too. Once the core is gone it wrecks (Coredrillthree.wreck: beside the
// first of the mission's listed targets, mass attacking, which hits owned
// structures only and so never the container) for as long as the mission
// lists a target, then goes home to the spawn that hatched it to be
// recycled. That is decided every tick, not once: the mission lists its
// targets a tick or more after the core falls.
const kTough = 4;
const kMoves = 25;
const kRanged = 15;
const kHeals = 6;

@register
export class Coredrillone extends Coredrillthree {
    static readonly body: BodyPartConstant[] = [
        ..._.times(kTough, () => TOUGH),
        ..._.times(kMoves, () => MOVE),
        ..._.times(kRanged, () => RANGED_ATTACK),
        ..._.times(kHeals, () => HEAL),
    ] as BodyPartConstant[];

    static readonly spawnNearLabs: boolean = false;

    // The wick's list, no MOVE boost.
    static boosts(ranged: boolean): Boost[] {
        return Wicktwo.boosts(ranged);
    }

    afterCore(): Task2Ret {
        const wrecking = this.coreMission.targets().length > 0;
        // memory.retire false is what the firing ladder reads as wrecking.
        this.memory.retire = !wrecking;
        if (wrecking) return this.wreck();
        return this.recycleAt(this.originSpawn());
    }
}
