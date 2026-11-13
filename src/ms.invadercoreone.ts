import { register } from "process";
import { InvaderCoreThree } from "ms.invadercorethree";
import { Coredrillthree } from "job.coredrillthree";
import { Coredrillone } from "job.coredrillone";

// InvaderCoreOne <room> <home>: kill the level 1 invader core of a
// stronghold and carry its loot home. InvaderCoreThree
// (ms.invadercorethree.ts: the spot, the flag, coreDist, the siege, the
// targets and the sweeper are used as they are) with the Coredrillone
// (job.coredrillone.ts) as its drill. Scheduled by hand, or by an
// InvaderCore <room> [home] mission once it has seen a level 1 core.
//
//   scheduleService('InvaderCoreOne W6N4 W3N4')
//   getService('InvaderCoreOne W6N4 W3N4').status()
//
// A level 1 stronghold is the core, one tower and a loot container, each
// under a 100k rampart, with no defenders. One drill is enough for all of
// it, so drillCleans: no Corecleaner is laid while the core stands, and
// once it is down the drill opens the loot itself (it wrecks the listed
// targets). A Corecleaner is laid only when a target still stands and no
// drill is left alive to take it. The Coresweeper comes as in the base
// mission, once something other than energy can be reached.
@register
export class InvaderCoreOne extends InvaderCoreThree {
    get drillClass(): typeof Coredrillthree {
        return Coredrillone;
    }

    get drillCleans(): boolean {
        return true;
    }
}
