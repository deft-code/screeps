# Boost mechanics: how a boost ends, and why we do not unboost

Read from the public engine source (`screeps/engine` master:
`src/game/structures.js`, `src/processor/intents/labs/boost-creep.js`,
`labs/unboost-creep.js`, `spawns/renew-creep.js`, `spawns/recycle-creep.js`,
`creeps/_die.js`) and checked against W5N1's boost pad on shard2, 14 Nov
2026. This file is the record of why the unboost path was removed from the
boost pad (`optboost.ts`) on that date; nothing in `src/` unboosts.

## Boosting

- `lab.boostCreep(creep, bodyPartsCount?)` costs `LAB_BOOST_MINERAL` (30) of
  the compound and `LAB_BOOST_ENERGY` (20) energy per part.
- Neither the API nor the intent processor looks at the lab's cooldown: a
  cooling lab boosts. Seen live (two boosts on a lab with thousands of ticks
  of cooldown left).
- Partial boosts are possible (`bodyPartsCount`, or simply a lab that runs
  out part way). TOUGH parts are boosted front to back, every other type
  back to front.

## The four ways a boost ends

Per boosted part of a 30-mineral boost, `ttl` = ticks to live at the end
(a CLAIM creep divides by 600, not 1500):

| ending | compound back | boost energy back |
|---|---|---|
| `spawn.renewCreep` | 0 | 0 |
| `suicide()`, old age, killed (`CREEP_CORPSE_RATE` 0.2) | 30 x 0.2 x ttl/1500 | 20 x 0.2 x ttl/1500 |
| `spawn.recycleCreep` (rate 1.0) | 30 x ttl/1500 | 20 x ttl/1500 |
| `lab.unboostCreep` | 15, flat (`LAB_UNBOOST_MINERAL`) | 0 (`LAB_UNBOOST_ENERGY`) |

- **Renew** strips every boost on the first renew that goes through and
  creates nothing. A renew refused for energy or for being near full life
  leaves the boosts on. The API still returns OK on a boosted creep but logs
  a deprecation ("will throw an error soon": unboost first). What the creep
  carries beyond its unboosted capacity is dropped.
- **Death and recycle** go through one function; the totals are floored once
  per resource per creep, and land in a container on the creep's tile when
  one has room, else in the tombstone. Recycle beats unboost only above 750
  ticks to live.
- **Unboost** is all or nothing (every boosted part of the creep), has no
  TTL term, and drops the return on the creep's tile. Measured: a 17-part
  XGH2O creep near its end returned exactly 255.

## The unboost cooldown

- `unboostCreep` returns `ERR_TIRED` while `lab.cooldown > 0`, and the
  processor drops the intent again if `cooldownTime > gameTime`.
- It sets a cooldown of boosted parts x the compound's total reaction time
  x 15 / 5. XGH2O's chain is OH 20 + ZK 5 + UL 5 + G 5 + GH 10 + GH2O 15 +
  XGH2O 80 = 140, so 420 ticks a part. Measured: 7140 ticks for 17 parts.
- The cooldown is the unboosting lab's own; it also stops that lab reacting.

So one lab recovers at most 15 units per 420 ticks, **0.036 XGH2O a tick,
whatever the body size or the number of creeps**. A tier-3 compound with a
shorter chain cools faster; the cap scales with 1 / total reaction time.

## What it saved

- One creep, 10 boosted parts, one lab, 1500-tick lives: an unboost returns
  150 of 300 (50%), but the 4200-tick cooldown allows it only every third
  life: 16.7% of the mineral. With renews every ~1150 ticks, every fourth:
  12.5%.
- W5N1's pad (about three 16-part creeps on one lab): best case 3.7%,
  measured 3% (3 unboosts against 37 boosts, 555 XGH2O back).
- In credits at 3500 per XGH2O: about 125 a tick per lab.

## A second lab for unboosting

50,000 energy to build, saving 0.036 XGH2O a tick once it is saturated:

| energy price | XGH2O price | break-even |
|---|---|---|
| 90 (our bid) | 3553 (our last deal) | 35,500 ticks |
| 63 (bid side) | 3023 | 29,200 ticks |
| 160 (ask side) | 3828 | 58,500 ticks |

W5N1 at RCL6 was 13,000 to 24,500 ticks from RCL7 (95 progress a tick
measured, 180 the ceiling with every part boosted), so the lab did not pay
back inside the push it was for.

## Decision

The unboost path (the trip to the pad's spot, the spot claim, the pioneers'
unboost-renew-boost sequence, the unboost container) was removed: it
returned about 3% of the boost on a one-lab pad. It is worth another look
only where many otherwise idle labs stand beside one spot, or for a compound
far dearer per unit of reaction time than XGH2O.
