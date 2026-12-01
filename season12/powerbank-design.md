# Power banks: a design, not yet code

Why: a leveled factory needs an operator, an operator needs GPL, GPL needs
power, and power comes out of the banks in the highway rooms
(strategy.md). No mission in `src/` takes a bank today; `intel.ts` only
notes a bank's hits when it sees one, and `renewbank.ts` uses banks to
renew power creeps.

Written 30 Nov 2026 from the game constants. No bank stood in our
sector's highways before the first tick, so their frequency here is
unknown.

## The numbers

| | |
|---|---|
| bank hits | 2,000,000 |
| power in it | 500 to 5,000, and 30% of banks hold 5,000 more |
| decay | 5,000 ticks after it appears |
| hit back | half of every hit's damage returns to the attacker |
| ATTACK | 30 a part; UH x2, UH2O x3, XUH2O x4 |
| HEAL | 12 a part; LO x2, LHO2 x3, XLHO2 x4 |
| TOUGH | GO x0.7, GHO2 x0.5, XGHO2 x0.3 damage taken |
| processing | 1 power and 50 energy a tick in a power spawn (RCL8) |
| GPL | level n at 1,000 x n squared power: 1,000 / 4,000 / 9,000 / ... / 49,000 for level 7 |
| `PWR_OPERATE_FACTORY` | level 1 on a fresh power creep; level 2 at creep level 2, 3 at 7, 4 at 14, 5 at 22; 100 ops a cast, 1,000 ticks of effect, 800 cooldown |

Nearest highway to E6N7: N10, three rooms north through E6N8 and E6N9.
The east highway (E10) is four rooms away but E6N7 has no east exit.

## Three ways to break one

Damage a tick `D` returns `D / 2` to the attacker; the healing must cover
that after TOUGH. A bank takes `2,000,000 / D` ticks, and whoever does it
has 1,500 ticks of life less the walk.

| team | attacker | healer | damage a tick | ticks | boosts a bank |
|---|---|---|---|---|---|
| **plain pair** (RCL8 energy) | 20 ATTACK 20 MOVE (2,600) | 25 HEAL 25 MOVE (7,500) | 600 | 3,334: three pairs in turn, or two tiles at once twice | none |
| **tier 1 pair** (RCL8 energy) | 20 ATTACK (UH) 20 MOVE | 25 HEAL (LO) 25 MOVE | 1,200 | 1,667: two pairs in turn | 600 UH, 750 LO: about 2 lab-ticks a unit |
| **tier 1 pair at RCL7** | 14 ATTACK (UH) 14 MOVE | 18 HEAL (LO) 18 MOVE (5,400) | 840 | 2,381: two pairs in turn | 420 UH, 540 LO |
| **tier 3 solo** | 5 TOUGH (XGHO2) 20 ATTACK (XUH2O) 8 HEAL (XLHO2) 17 MOVE, one creep | (itself) | 2,400 | 834: one creep, one life | 150 XGHO2, 600 XUH2O, 240 XLHO2: 22,700 lab-ticks |

The solo's arithmetic: 2,400 dealt, 1,200 returned, 360 through the TOUGH,
384 healed by 8 boosted HEAL. Its 17 MOVE carry 33 parts: full speed on
roads only, so it wants XZHO2 on the MOVEs or a road to the highway.

The plain pair cannot be built at RCL7 (5,600 energy: a 16 HEAL healer
holds a 12 ATTACK attacker, 384 a tick, 5,200 ticks, longer than the bank
lasts). So before RCL8 a bank needs boosts or two pairs side by side.

The tier 1 pair is the sweet spot until lab time is plentiful: UH and LO
are single reactions (10 ticks a batch), no catalyst, no G. Its healing
has no TOUGH to help it (432 from 18 boosted HEAL holds an 840 attacker
and no more), which is what sizes the RCL7 pair.

## The mission

`PowerBank <room> <home>` for one bank, laid by a `PowerScan <home>`
service or by hand.

1. **Find.** Radar over the sector's highway rooms (an observer at RCL8;
   before that, a scout walking N10). Record power, hits, decay and the
   free tiles beside the bank.
2. **Decide.** Take a bank only if: its decay leaves time for the team's
   ticks plus the walk plus a margin; it holds enough power (set a floor,
   say 2,000); no other player's creeps are on it; the boosts for the
   chosen team are in stock. Otherwise leave it.
3. **Break.** Attackers and healers as a pair (the healer follows, heals
   the attacker every tick, stands off the bank). One pair a free tile, up
   to the number the timing needs. The attacker stops hitting when its
   hits fall under what one more return blow costs and the healer is not
   beside it.
4. **Haul.** CARRY/MOVE haulers (50 a CARRY: 3,500 power is 70 CARRY, three
   creeps of 25/25) laid so they arrive as the bank falls: lay them when
   `hits / D` equals their spawn time plus walk. The power drops as a pile
   and decays slowly; haulers on site first is what matters.
5. **Abort** when another player shows up armed, when the team's deaths
   make the timing impossible, or when the decay beats the remaining hits.
   Recycle what is left.

Reuse: `Capture`'s neighbour watch for armed players, `routewatch.ts` for
the walk, the wick's boost-taking (`job.wicktwo.ts`: no boost until every
one is ready), `swipe.ts` for the haul home, `heal.ts` for the healer.

## What to decide before writing it

- Which team first. My lean: the tier 1 pair, because it needs RCL6 labs
  and two cheap minerals (U from the keeper room E4N6 or the core, L from
  E5N7) and no catalyst.
- Whether to bank power before RCL8. Power in the storage is worth nothing
  until a power spawn stands, but a stock of 4,000 on the day it does is
  GPL 2 at once, and the first season weeks are when banks are least
  contested.
- How far to go. A bank in N10 is three rooms; one ten rooms away costs a
  third of every creep's life in walking.
- Who else is hunting. If the highways north of us are busy, the answer
  may be to take only banks nobody is on, or to escort.
