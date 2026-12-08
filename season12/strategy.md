# Season 12 strategy (brainstorm, 30 Nov 2026)

Written before the first tick. The rules it rests on are in rules.md; the
numbers about our corner in world.md. Where a number here depends on
something not yet known it says so.

The plan the user set: **rush for boosts, so that we can take invader
cores for their commodities, while getting ready to harvest power banks.**
This file works that out and says what the code can and cannot do today.

## Where score comes from

Score is commodities sold to NPC traders, weighted by level. A commodity
reaches our terminal three ways:

| way | needs | yields |
|---|---|---|
| **Stronghold loot** | boosted assault creeps (labs: RCL6 for three boosts, RCL7 for four) | leveled commodities with no factory level and no power creep: a level 5 core holds about 95 level-5 units (rules.md, "Strongholds") |
| **Level-0 factory goods** (wire, cell, alloy, condensate) | a factory (RCL7), deposits from the highways, bars | steady, low weight |
| **Leveled factory goods** | a factory of that level, so a power creep with `PWR_OPERATE_FACTORY`, so power: banks, a power spawn (RCL8), GPL | the long game: level 1 at GPL 1 (1,000 power), level 2 at GPL 2 (4,000), level 3 at GPL 7 (49,000), level 4 at GPL 14, level 5 at GPL 22 |

Composite, crystal and liquid (levels 1-3) need only bars and energy, no
deposit: the first thing a leveled factory can make.

So the user's order is the right one. Strongholds pay leveled commodities
weeks before our own factories can, and power banks are the slow fuse
under everything after.

Two things to check on day one, because they change the weights: what the
traders pay by level (if a level-0 unit scores 1 and a level-5 unit 3,000,
as the stronghold budgets suggest, only strongholds and high factory
levels matter; if the curve is flat, bulk level-0 from deposits matters
early), and whether the traders also buy the compressed bars.

## Timeline and gates

Ticks, not days: the tick length is not known yet (3 s a tick is 28,800 a
day).

| gate | what opens | energy into the controller |
|---|---|---|
| RCL4 | storage | 180k |
| RCL5 | 2 links, second tower | 585k |
| GCL 2 | **second room** | 1M (falls during RCL5 to 6) |
| RCL6 | terminal, 3 labs, extractor (H) | 1.8M |
| RCL7 | factory, 6 labs, second spawn | 5.4M |
| RCL8 | power spawn, 10 labs, observer, third spawn | 16.4M |

- **The first strongholds deploy at tick 5,001 and, with the stock decay,
  collapse near tick 80,000.** We will not have boosts by then: RCL6 is
  the earliest lab, and one drill's boosts are 17,000 lab-ticks on three
  labs (lab-plan.md). The first generation is for scouting, not taking.
  Whether and when the next generation appears is unknown (rules.md).
- Ours is a level 1 (E4N5): a thousand points, not worth a boosted creep
  except as the rehearsal. The ones worth the walk are level 3 and up, and
  they are 8 to 14 rooms away in other sectors until our sector rolls a
  better one.
- A boosted creep lives 1,500 ticks and is never renewed (a renew strips
  boosts). Ten rooms is 500 ticks of walking: a far stronghold gets a
  drill with 1,000 ticks of work in it. A forward room nearer the target,
  or a target in our own sector, changes that sum.

## Phases

### 0. Launch (tick 1 to RCL4)

Spawn in E6N7. `GlobalRespawn` (scheduled by itself now, main.ts
`autoBootstrap`), the hub layout (`layoutHome`), sources, controller.
Remotes as soon as the spawn keeps up: E5N7 (two sources, next door west),
E6N8 (one, north). Scout the sector with `survey` from outside the game.
launch-checklist.md is this phase step by step.

### 1. Economy (RCL4 to 6)

- `SkFarm E6N6 E6N7`: three sources next door south, and the Z we need.
  It is the room's biggest energy income once the hunter holds the keepers
  (RCL5-6 bodies).
- GCL 2 arrives here. **Second room: E5N7**, for the L (lab-plan.md: L is
  in no keeper room, and heal and tough boosts both need it). It shares a
  side with E6N7, so the two terminals always reach each other. Start it
  with `Startup E5N7 E6N7` and push it to RCL6 for the extractor.
- Watch the raiders and the nodes before spending anything on them.

### 2. Labs (RCL6)

Terminal, three labs, `LabPlan E6N7` with the console plan of lab-plan.md.
Prospectors bring Z, K, U, X and O from the keeper rooms and the core
(`SkFarm` with its prospector, `CoreMiner E5N5 E6N7`). First products are
the ones that need no L: XZHO2 and XKHO2. `NpcSell` scheduled as soon as
there is a terminal, so loot and anything else sellable goes out.

### 3. Strongholds (RCL6-7)

- Level 1: `InvaderCore <room> E6N7` evolves into `InvaderCoreOne`; one
  coredrillone on three boosts (XGHO2, XLHO2, XKHO2).
- Level 3: `InvaderCoreThree`, the coredrillthree on four boosts (RCL7:
  four boost labs), the corecleaner and the coresweeper.
- Level 2: `InvaderCore` evolves into `InvaderCoreThree` for it too (30
  Nov 2026, untried): two towers and one weak defender against the three
  and two the mission is built for.
- **Levels 4 and 5 have no mission.** They are a different fight (four
  and six towers that repair their ramparts and pick the target they hurt
  most, boosted melee and ranged defenders that coordinate) and the big
  prize; design them after watching a level 3 fall.
- The loot walks home (coresweeper), then sells from our terminal. The
  sale needs the trade route alive, not the stronghold's room.

### 4. Factory (RCL7)

`FactoryPlan E6N7`: level-0 goods from deposits once there are deposits to
mine and a deposit job to mine them (the 2017 `role.depositfarmer.ts` is
loaded but nothing spawns it). Until then the factory compresses and
decompresses: stronghold containers pay in bars, and 100 lemergium bars
are 500 L.

### 5. Power (RCL8)

Power banks in the highways, a power spawn, an operator
(`PWR_OPERATE_FACTORY`; the `operate` quest and the `McDuck` service do
this on shard2 already). **There is no power bank mission.** Design
below.

## The terminal network, for us

- **Keep our rooms touching.** Rooms that share a side reach each other
  with no node at all. E6N7 + E5N7 is such a pair; a third room should
  touch one of them (E6N8 for K, E5N8 for O and two sources).
- **Our own node does not matter, our neighbours' do.** The chain to a
  trader starts at any of the four rooms beside one of our terminal rooms.
  E6N7 has only three neighbours that exist as far as walking goes, but
  all four count for the network (E7N7 too: connectivity is by map side,
  not by exits). Two terminal rooms side by side have six outside
  neighbours between them: harder to cut off than one.
- **Detecting a cut is free.** `Game.map.hasTerminalConnection(home,
  traderRoom)` costs no CPU and needs no vision. `NpcSell.status()` says
  `NO PATH` when the buyers of what we hold are out of reach; `season12()`
  lists which terminals are cut off from which.
- **Finding the dead node** needs eyes: `npx gulp survey` reads every
  node's `active` and hits from outside the game; in game, an observer or
  a scout.
- **Raiders.** Unknown until they walk (rules.md). What the engine says:
  killing a node is 2M hits against 400 a tick of repair, so a lone
  unboosted creep cannot do it in its lifetime, and a dead node heals
  itself in 5,500 ticks. So: (1) do nothing until a cut costs us a sale;
  (2) then guard the two or three nodes whose loss cuts our route, not the
  network; the existing `guard`/`wolf` jobs fight whatever is `hostile`,
  and towers in our own rooms shoot raiders as they shoot Invaders;
  (3) selling can wait out a cut, so stockpile and sell when the path is
  back. A standing node guard is a mission to write only if the raiders
  prove they can actually close a route.
- **Other players can cut us off too**, and we them: nodes are attackable
  by anyone. A wick never shoots one (job.wicktwo.ts); doing it on purpose
  would be a new job, and it is the kind of thing that starts a war.
- **Contested orders go to the nearest terminal.** If the traders' orders
  are small, a terminal room close to a trader room wins the tick. Know
  where the traders are before choosing the third room.
- **What NPC orders look like on shard2 today** (30 Nov 2026), as a guess
  at the season's: buy orders sit in the crossing rooms (E10N10, E10N0,
  ...), several rooms bidding for each commodity at prices up to 2x apart,
  and the lots shrink fast with level: wire 1,500 a lot, switch 68,
  transistor 11, microchip 3, circuit 1, device 5. They buy the compressed
  bars too (3,000 a lot). If the season's traders are like that, the sale
  of high-level goods is throttled by lot size and by the terminal's
  cooldown (one deal a terminal per 10 ticks), every trader in the world
  is a customer as long as the network reaches it (the transfer energy of
  a handful of units is nothing), and a second and third terminal are
  worth having for the deal rate alone. Our nearest crossings are E10N10
  (4 rooms east, 3 north) and E10N0.
- **The season's traders, read 7 Dec 2026 (t181897, `season12()`):** one
  NPC buy order in each of 64 highway-crossing rooms, one commodity each,
  no sell orders. Our sector's corners want top-tier goods: E10N10
  organoid, E0N10 organism, E0N0 machine, E10N0 spirit. Base-level
  commodities sit further out (wire E0S0 and W0N30, cell E0S10 and W10N30,
  condensate E10S10 and W10S0, alloy E20N20; composite E0N30, crystal
  E20N0 and E10N30, liquid W20S10). Every one was `NO PATH` from Port's
  terminal that tick, so the node chain to any trader still has to be
  built or found. Credits 0.
- **The orders rotate.** Read again at t187606, 5,700 ticks later, most
  crossings wanted something else: E10N10 extract (was organoid), E0N10
  composite (organism), E0N0 crystal (machine), E10N0 alloy (spirit), E0S0
  concentrate (wire), E0S10 liquid (cell), E10S10 machine (condensate).
  Still one buy order a crossing. So the factory cannot be planned once
  around the nearest traders: what sells is what some reachable trader
  wants that day, and a stock of several products waiting for its buyer
  beats one product made to order. Each trader swaps on its own timer,
  not at one global time: hourly reads on 8 Dec 2026 saw 2, 6, then 12 of
  40 traders change per hour (E0N10 composite to emanation between t189005
  and t190052, E10N10 and E0N0 unchanged since t187617), which fits
  defaul.to's 3,000-6,000 ticks an order; `NpcSell` already picks the best order the
  network reaches each tick, so it copes as long as the stock is varied.
- **Terms per commodity, fixed (t187700, 7 Dec).** Read from the book:
  `price` is per unit as everywhere in the market API, and one commodity
  carries the same price and lot at every trader (microchip 230,485 x 3 at
  both W20S30 and E0S30). Samples: alloy 419 x 1,500 (629k a lot),
  composite 284 x 1,500 (426k), concentrate 6,905 x 68 (470k), microchip
  230,485 x 3 (691k), spirit 225,878 x 3 (678k). So a filled order is worth
  roughly half a million credits whatever its level: the cheap products
  (alloy, level 0 from metal; composite, level 1 from bars) earn as many
  credits a lot as a level-4 one. Score is not credits, though (rules.md:
  points per unit, more for higher levels, the table unknown until the
  first sales), so whether the short chains also score as well is open. From defaul.to's log in #seasons
  (16:40, 7 Dec, unverified by us beyond the samples above): an order
  lasts 3,000-6,000 ticks before its trader switches to another commodity
  at random, a trader has asked for 18 of the 27 commodities since 2 Dec,
  E0N0 is a trader (phlegm, device, machine in turn), and none of 1,869
  orders had been filled by anyone.

## CPU: a flat 100

No bucket farming and no unlocks. Measured on shard2 on 30 Nov 2026 (three
console samples of `Game.cpu.getUsed()`): 47 to 59 CPU a tick for 50
creeps, an RCL8 room, an RCL7 room, three claimed remotes, a keeper farm,
a core miner and three power creep services. About one CPU a creep, all
in. So 100 CPU is some 90 creeps: three rooms, one or two keeper farms, the
lab and factory planners, and one war mission at a time. Every remote and
every hauler is paid for twice, in spawn time and in CPU; prefer big
bodies and links over head count.

What needs the bucket: the road planner starts only at 9,000
(`kTrafficBucket` + headroom); the process rows (process.ts `canRun`)
throttle a process by lottery while the bucket sits between half and all
of its threshold (9,000 for a mission, 8,000 for `FlagService`). An
assault's Rewalker searches are the expensive ticks: watch the bucket
during the first one.

## What the code does today, and what is missing

Done for Season 12 (30 Nov 2026):

- `src/season12.ts`: the types and helpers of api.md.
- Factories are built on the seasonal shard again (`kNoFactoryShards` was
  `["shardSeason"]`).
- `NpcSell` (ms.npcsell.ts): sells finished factory goods to the best
  connected NPC bid, optionally buys minerals from NPC asks. Not yet run
  against a real NPC order book: start it with `dry = true`.
- `Balance` skips terminal pairs with no path instead of failing the same
  send every tick.
- Razer, chaos, wicks and the breach matrices leave the terminal node
  alone.
- NPC owners are a list (`isNpcUser`), with the raiders' name to be added
  from the console.
- A fresh world schedules `GlobalRespawn` by itself; the planner never
  destroys a room's only spawn; `layoutHome('<genesis>')` places the hub
  flags around the spawn that stands.
- Loot is ranked by the engine's own reward weights where there is no
  price tracking (swipeworth.ts `staticValue`), so a coresweeper takes the
  device before the wire.

Still off on the seasonal shard, on purpose: `Trader`, `Selloff`,
`MarketTracker`, `MarketWatch`, the energy and boost buying of `Startup`
(`markethack.ts` `kNoMarketShards`). They price against a deep player
market; an NPC-only book is `NpcSell`'s.

Missing, in the order the season will ask for it:

1. **The raiders' name and the nest's type** (minutes after the start).
2. **A level 2 stronghold's own drill**: `InvaderCoreThree` takes one with
   the level 3 body, which is more boost than it needs; a lighter body is
   a small change once one has been watched.
3. **A power bank mission.** Designed in powerbank-design.md: scan the
   highways, take a bank only when its decay leaves time and nobody else
   is on it, attacker and healer pairs (the bank returns half of every
   hit), haulers timed to the bank's fall. Unboosted it is three RCL8
   pairs in turn; with UH and LO two; a tier-3 solo creep does it in one
   life.
4. **A deposit job** for the level-0 chain, on the combat-carrier pattern
   (deposits cool down as they are mined: several short visits beat one
   long one).
5. **InvaderCoreFour / Five**, after a level 3 has been taken and watched.
6. **A node guard**, only if (see "Raiders").
7. Deleting the Season 11 code (../season11/README.md).
