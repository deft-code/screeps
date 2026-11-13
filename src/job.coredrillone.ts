import { register, Task2Ret } from "mycreep";
import { Coredrillthree } from "job.coredrillthree";
import { Boost, Wicktwo } from "job.wicktwo";
import { Wickone } from "job.wickone";

// Coredrillone: the InvaderCoreOne mission's fighter (ms.invadercoreone.ts)
// against a level 1 invader core: the Coredrillthree (job.coredrillthree.ts:
// the spot, the firing ladder and the heals are used as they are) on the
// Wickone's body (job.wickone.ts: 2 TOUGH, 25 MOVE, 18 RANGED_ATTACK, 5
// HEAL, 5220 energy, full speed off swamp with no MOVE boost) with every
// boost on: XGHO2 on the TOUGH, XLHO2 on the HEAL, XKHO2 on the
// RANGED_ATTACK. 720 a shot; the stronghold's one tower deals 600 raw, 180
// through the two TOUGH, under the 240 the five heals restore. No MOVE
// boost, so no spawn beside the labs either.
//
// A level 1 stronghold has no defenders, and its loot is one container
// under a rampart beside the core. So the drill does the Corecleaner's work
// too. Once the core is gone it wrecks (Coredrillthree.wreck: beside the
// first of the mission's listed targets, mass attacking, which hits owned
// structures only and so never the container) for as long as the mission
// lists a target, then goes home to the spawn that hatched it to be
// recycled. That is decided every tick, not once: the mission lists its
// targets a tick or more after the core falls.
@register
export class Coredrillone extends Coredrillthree {
    static readonly body: BodyPartConstant[] = Wickone.body;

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
