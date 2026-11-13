import { register } from "mycreep";
import { Wicktwo } from "job.wicktwo";

// Wickone: AssaultOne's fighter against one-tower rooms (ms.assaultone.ts):
// the wick (job.wicktwo.ts, every behaviour and boost shared) with the
// TOUGH and HEAL cut to what one tower needs, the rest ranged. 2 TOUGH, 25
// MOVE, 18 RANGED_ATTACK, 5 HEAL (5220 energy), unboosted MOVE at full
// speed off swamp. Boosts as the wick: XGHO2 on the TOUGH, XLHO2 on the
// HEAL, XKHO2 on the RANGED_ATTACK with the mission's boostRanged switch.
// One tower at close range deals 600 raw: the two boosted TOUGH hold 200
// hits, 666 raw at x0.3, so it lands as 180 on them, under the 240 the
// five boosted heals restore. Unboosted ranged it shoots 180 a tick, 720
// with XKHO2.
const kTough = 2;
const kMoves = 25;
const kRanged = 18;
const kHeals = 5;

@register
export class Wickone extends Wicktwo {
    static readonly body: BodyPartConstant[] = [
        ..._.times(kTough, () => TOUGH),
        ..._.times(kMoves, () => MOVE),
        ..._.times(kRanged, () => RANGED_ATTACK),
        ..._.times(kHeals, () => HEAL),
    ] as BodyPartConstant[];
}
