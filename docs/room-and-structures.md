# Rooms, Strategy, and Structure Modules

## Room strategy (`src/strat.ts`)

`room.strat` returns a cached `IStrat` per room name (`GetStrat`). `makeStrat`
picks `ClaimedStrat` when `controller.my`, `ActiveStrat` when the room is
unclaimed but `hasMetas(name)` (metas in `Memory.rooms[name].meta`), else
`NullStrat`. All extend `Process` and enqueue themselves with
`exec(this, "low")` on construction, so they run inside `process.runAll()`
([runtime-tick.md](runtime-tick.md)).

`evolve()` is called on every `room.strat` access and the result replaces the
cached strat. `NullStrat` -> `ClaimedStrat` when the controller becomes ours,
-> `ActiveStrat` when metas appear; `ActiveStrat` -> `ClaimedStrat` on claim,
-> `NullStrat` when its metas are removed (a Remote mission's `windDown`).
A `NullStrat` whose room is out of sight kills itself and drops its cache
entry, so a room the observer scanned once does not keep a process until the
next global reset; the next sighting builds a fresh one.
The outgoing strat `kill()`s itself in `replace()` so only one process per
room survives. `ClaimedStrat.evolve()` swaps to whatever
`Memory.rooms[name].strat` names (see below), else returns `null`.

**Per-room override.** `registerStrat(name, ctor)` registers a `ClaimedStrat`
subclass; `setRoomStrat(room, name | null)` writes or deletes
`Memory.rooms[room].strat`. `makeStrat` and `ClaimedStrat.evolve()` both
consult it, so the swap happens on the next `room.strat` access and survives
resets. An unknown name warns and runs `ClaimedStrat`. The one registered
override is `thorclaimed` (`ThorStrat`, `src/strat.thor.ts`): `ClaimedStrat`
with ramparts capped at 100k `maxHits` (1M until 14 Oct 2026); set by the `Thorhub` mission while it
runs, cleared by its `windDown()`, and self-clearing once the room is no
longer ours. A strat-level cap also sidesteps the MetaManager's per-tile
rampart tier cache, which bakes in the RCL at first evaluation until the next
plan save.

| | `NullStrat` | `ActiveStrat` | `ClaimedStrat` |
|---|---|---|---|
| `init()` (from `main`) | `legacyInit` (hostile lists + ratchets), `updateIntel` | same | same, plus `theRadar.add(TObserver.make(observer))` at RCL8 |
| `run()` (process row) | no-op, `"low"` | every 10 ticks (random offset) `room.meta.runUnowned()`: container and road sites only; skipped without vision or in a room someone else owns; `"low"` | `runTowers`, `popSafeMode`, `runLabs`, `runLinks`, `room.meta.run()`, `drawMinerals`, `runFactory`; `"normal"` |
| `spawnEnergy()` | `undefined` | `undefined` | `room.meta.spawnEnergy()` |
| `maxHits(stype, xy)` | roads and containers `0` (left to decay); walls/ramparts fixed table by RCL | roads and containers from `room.meta.maxHits(..., 0)`: full when a meta claims the tile, else `0`; rest as `NullStrat` | `room.meta.maxHits(...)` with CPU accounting |

The `0` for unplanned roads and containers is what stops passing creeps' idle
repairs from spending energy on remote roads nobody planned.

`popSafeMode`: if `room.assaulters` exist and any tower or spawn is damaged,
`activateSafeMode()` and `Game.notify`.

`legacyInit` classifications (from `CreepExtra`): `hostile` = active ATTACK or
RANGED_ATTACK; `assault` = hostile or >1 WORK or >1 HEAL; `melee` = ATTACK.
`kAllies = ['no one']`.

## Room extras (`src/room.ts`, `src/path.ts`)

- `room.energyFreeAvailable`, `room.maxHits(struct)`, `room.role`
  (`memory.role` or `claimed`/`remote`), `toString()` as a room link.
- `room.findStructs(...types)` groups `FIND_STRUCTURES` by type once per room
  object (`room.structsByType`) and is the standard way to find structures.
- `room.lookForAtRange(look, pos, range, asArray)`.
- `room.addSpot/getSpot/drawSpots` with `Memory.rooms[x].spots` (falls back to
  metastruct points).
- `room.packPos(pos)` / `room.unpackPos(xy)` and `pos.xy` (`x*100+y`), `pos.exit`.

## Towers (`src/struct.tower.ts`, `runTowers`)

Priority order each tick, one tower per action where noted: emergency repair of
structures about to decay (all towers) -> heal a creep hurt more than
`TOWER_POWER_HEAL` -> if exactly one assaulter, all towers fire; if several,
each tower picks a random-ish nearest enemy -> top-off heals -> upkeep repairs
of roads/ramparts/containers near decay -> snipe weak enemies -> "overheal" wall
repair when storage > 800k, capped by `room.maxHits` (the metastruct maxHits).

## Links (`src/struct.link.ts`)

`Mode` (const enum, stored as one-character strings in `Memory.rooms[x].links[xy].mode`):
`dump ^`, `src +`, `sink -`, `hub =`, `pause x`. `link.mode` getter: memory
override -> per-room cache computed by `makeCache` (metastruct `getLinkMode`,
then proximity: source -> `src`, storage/terminal -> `hub`, controller -> `sink`,
edge -> `dump`, else `sink`). `runLinks`: dump links empty into any sink/hub;
`hub`/`src` links send to a non-same-mode sink in multiples of 33 (loss
compensation); full `src` links send anywhere. A hub link sends to the
ctrl link (`sink`) whenever it has 33 or more; the hub creep fills the hub
link from the storage while a sink has over 200 free (`hubNeed`), so a room
whose only links are the hub's and the ctrl's (RCL5, below) feeds
the controller from the storage. Haulers leave the ctrl link (a `sink`
within 4 of the controller) alone while anything else has energy (`taskRecharge({noSink})`, `idleRecharge({noSink})`,
Dec 2026); upgraders take from the nearest store, the ctrl link included,
and the ctrl creep from the stores beside its spot. `storageBalance(storage,
terminal)` and `hubNeed(room)` drive the hub creep. `balanceSplit` (called
from nowhere live) flips hub links to move energy between storage and
terminal. Visuals: mode glyph and a cooldown arc on each link.

Which link is built when is the metas' plan (docs/metastruct.md, Link order):
the ctrl link and the hub's at RCL5, asrc's at RCL6, bsrc's at RCL7, by meta
priority (ctrl 105, hub 104 over asrc/bsrc 103; Dec 2026). A link already
built is never torn down for the order. A send costs
the sender a cooldown of one tick per tile of range and loses 3%: 800 sent
over 21 tiles is 776 delivered per 21 ticks, about 37 energy a tick, the most
one hub link feeds a ctrl link that far away.

## Labs (`src/struct.lab.ts`, `src/labplan.ts`)

`runLabs(room)` (owned rooms): ensures `Memory.rooms[x].labs`, calls
`terminal.autoReactAll()` every 500 ticks unless the room is managed by a
`LabPlan` (below) (autoReactAll picks the first boost below quota in
`mineralPlan()`, resolves missing intermediates with `autoReact` without
checking that the base minerals exist, and
`setLabs(resource)`: `orderedLabs()[0..1]` get the two inputs, the rest the
product), draws plan/mineral glyphs, and runs up to two reactions per tick
(one for a reaction of 10+ ticks), skipping an output lab whose product the
terminal holds over 10k of unless the room is `LabPlan`-managed (the plan's
quotas rule there; the cap idled W25S7 at 10300 XLHO2 until 27 Oct 2026).

`LabPlan <room>` (`labplan.ts`, a scheduled Service, one per RCL8 room in
Season 11) is the stock-aware chooser: `Memory.labplan[room].plan` is an
ordered list of `{res, quota}` (default XLHO2 20000, XGHO2 20000 (3000 until 27 Oct 2026); console
`add(res, quota, before?)`, `remove`, `setQuota`, `reset`, `replan`).
Ahead of that list stand the demands (14 Nov 2026): `labDemand(room, res,
quota, by)` from another mission puts a product first for as long as it is
asked for again within 1000 ticks (`Memory.labplan[room].demand`; a product
in both stands once at the larger quota; `status()` shows `demand[...]`).
`Startup`'s boost pad asks its home room for the pad's boost every 100
ticks, at the startup room's own `stock` of it: the boost is no product of
the standard market plan, and W5N1's pad ran dry with the makings of 3000
XGH2O in W3N4. Every
100 ticks the first entry under quota (stock = terminal, storage, the labs
and the loads of our creeps in the room, since 14 Nov 2026; terminal +
storage alone read a running reaction's input as gone once the Chemist had
loaded it into its lab, and W3N4 hopped between GH2O and OH on that) is walked
down `Reactions` deepest first; a reaction is chosen only when both inputs
are stocked at 300 or more, an intermediate under its quota (own entry, else
2000) is made before the step above it, and an unmakeable one is skipped so
the step above runs on what there is. Nothing makeable: next entry; nothing
at all: the idle ladder (`idle()`, 27 Oct 2026, docs/balance-design.md: X +
the richest tier-2, OH + the richest tier-1, O + H to 2000 OH, ZK + UL to G;
no quota and no hold, marked `Memory.labplan[room].idle`), and with no rung
either every `planType` is cleared and the Chemist drains the labs. The
choice is applied through `terminal.setLabs()` at once when the labs are
idle, when the current product cannot run or has reached its quota, and
otherwise only after 500 ticks; an intermediate is refilled once it is
under 300 and then up to its quota, not whenever it is under the quota
(14 Nov 2026: W3N4 left XGH2O to make 30 OH); a choice from the current product's own
chain (an input of it under its quota) waits until the current product's
inputs are down to 300 (14 Nov 2026). It sets `Memory.rooms[x].labs.managed`
(cleared by `kill()`) to keep autoReactAll off. `status()` prints the
current product, the plan with stocks, and the stock of every mineral in
the plan's chains.
`runLabs` reacts in an output lab only when what the two input labs hold
makes that lab's plan (14 Nov 2026): after a switch they hold the last
reaction's minerals until the Chemist has been round, and an emptied output
lab kept making 5 of the old product for the Chemist to drain, one lab a
trip, until an input ran dry (1300 ticks in W3N4).
Reverse reactions (9 Dec 2026). `setLabs(res, true)` writes the same plan
(central labs: the two reagents; the rest: `res`) and sets
`Memory.rooms[x].labs.reverse`; `runLabs` then calls `reverseLabs` instead
of reacting: every outer lab holding `res`, off cooldown, calls
`reverseReaction(lab1, lab2)` on the two central labs while both have room,
two a tick at most (one for a compound of 10+ ticks). What the engine does
(game/structures.js, processor/intents/labs/reverse-reaction.js): the
calling lab loses `LAB_REACTION_AMOUNT` (5, more under PWR_OPERATE_LAB on
the calling lab) of its compound and takes a cooldown of
`REACTION_TIME[compound]`; lab1 and lab2 gain 5 each of the two reagents
and take no cooldown; all three within range 2, lab1 and lab2 empty or
holding the right reagent with room for 5; any compound in `REACTIONS` is
accepted, a base mineral is `ERR_INVALID_ARGS`. Which reagent lands in
which lab follows the first reaction variant the labs' contents allow
(`utils.getReactionVariants`, both orders of the pair in `REACTIONS`' key
order), so with both labs empty the argument order decides: `reverseOrder`
walks the same table and picks the order that puts each lab's `planType`
into it. `lab.isOutput` is the direction-aware "this lab collects": the
product labs going forward, the reagent labs in reverse (a boost claim is
neither). `mineralFill()`/`mineralDrain()` and the Chemist read it, so in
reverse the outer labs are filled with the compound to 800 and the central
ones drained at 500 (reaped at 50 by an idle Chemist), with no code of the
Chemist's own for it. `LabCentral` decides when (docs/balance-design.md),
or the console (`LabPlan.split`).

`lab.planType`, `lab.boost` (15-tick claim), `mineralFill()`/`mineralDrain()`
tell haulers/chemists what to move; an idle Chemist also empties the fullest
reaction lab holding 50 or more of the product (`mineralDrain()` waits for
500, which eight labs of a tier-3 product reach together after thousands of
ticks). `room.requestBoost(boost)` picks a lab
via `findBoostLab`. Boost requests come from `CreepRole.doBoosts` for creeps
with `memory.boosts`.

## Observer (`src/struct.observer.ts`)

`observer.observeMax(roomName)`: `observeRoom` for any room on the map. The
API's range check is the only one there is (the engine processor copies the
intent's room name onto the observer unchecked and the driver grants the
vision), and it is skipped while `this.effects` holds `PWR_OPERATE_OBSERVER`
with ticks remaining, so the method lends the observer such an entry for the
call and puts the original `effects` back. Ownership, room-name and RCL
checks and the return code are `observeRoom`'s. Confirmed live Oct 2026;
nothing calls it yet. The same method is ported onto the wrapper
`TObserver` (`src/tstruct.observer.ts`, `TObserver.make(observer).observeMax(room)`),
the first `TStruct` subclass of the wrapper migration; also unused so far.

## Terminal (`src/struct.terminal.ts`)

`energyBand()` is the terminal's `[fill under, drain over]` energy pair, the
hauler's thresholds (`energyFill`/`energyDrain`): 50k / 60k in a room on the
standard market plan, where the hub creep levels storage and terminal, and
10k / 15k in a room off it (a startup room with a boost pad, which has no
hub creep). There the terminal keeps only what its deals and sends cost:
the Chemist carries what is over 15k down to 10k into the storage (its
last rung, `job.chemist.ts`), which is how bought and shared energy reaches
the creeps, and a recharging creep draws from the terminal only over the
low mark (`energySpare()`, `taskRechargeLimit`).

Prototype helpers: `energyFill()` (< 50k), `energyDrain()` (> 60k), `sell`,
`buy`, `safeBuy`, `deal`, `buyOrder`, `sellOrder`, `order`, `autoBuy` (needs
`Game.market.credits >= 4,000,000`), `requestMineral(mineral)` (pulls from
another terminal via `Game.terminals`, which is never defined). `exports.run`
= cleanup -> mineralBalance -> energyBalance -> energySell -> sellAlloy ->
sellMetal -> sellOff, but nothing calls it on the live build. Constants:
`kEnergyLow 50k`, `kEnergyHi 60k`, `kMaxMineral 35k`, `kMaxEnergy 100k`.

## Factory (`src/factoryplan.ts`)

A factory does nothing by itself: the `FactoryPlan <room>` service (19 Nov
2026) drives it, as `LabPlan` drives the labs. Until then `runFactory`
(`struct.factory.ts`, removed) made alloy toward 1000 from the strat.

- **Plan**: an ordered list of products, no quotas (everything that can be
  turned into the higher commodity is). Default: the commodities of the
  factory's level, regional ones (a deposit resource in the chain) first,
  then the others (composite), then the level-0 regional commodities
  (alloy, cell, condensate, wire). `add`/`remove` make a console plan
  (`Memory.factoryplan[room].plan`), `reset()` drops it.
- **Step** (`choose`, every tick): the first target with a makeable step;
  the step is the target when the room holds a batch of every component,
  else the first short component that can be made, deepest first. A short
  component that cannot be made blocks the target. Stock = storage +
  terminal + factory + our creeps' loads; 10k of each base mineral
  (`mineralFloor`) and 20k energy are left out. Bars are compressed only
  for a regional target; the decompressions in `COMMODITIES` are no recipes.
- **Level**: leveled recipes need the factory at that level under
  PWR_OPERATE_FACTORY, and the first use of the power fixes the level. The
  plan aims at them only while a power creep reports itself on duty
  (`factoryOperator(room, level, by)`, every tick from the operate quest;
  lapses after 200 ticks) and the factory has no level or that one;
  `factoryWantsOperate(room)` is the factory when the target is leveled.
- **Produce** (`run`): off cooldown, with the step's components in the
  factory and, for a leveled step, the effect on it. `mem.err` says what it
  is waiting for.
- **Orders** (`orders()`, read by the shovel, `job.shovel.ts`): `load` =
  10 batches of each component of the step (fewer when the room has less),
  `low` = two batches (topped up under it even by a small load), `out` =
  what the factory holds outside the target's chain, and the finished
  target from 50 up. `outDest`: plan targets and leveled commodities go to
  the terminal, the rest to the storage.

- **Reserved inputs**: `factoryReserved(room, res)` is true for every
  commodity and deposit resource under one of the plan's targets (base
  minerals and energy aside). The Trader (`ms.trader.ts` `consider`) makes
  no sell candidate for those in that room (`sell: reserved for the factory
  plan` in its `status()`): on 19 Nov 2026 the live trader sold 800
  keanium_bar out of W3N4 just as the factory started on condensate.

The shovel stands on the hub meta's `shovel` spot (beside storage, terminal
and factory) and makes one withdraw or transfer a tick: what is in hand
goes into the factory when the factory is short of it, else to its bin;
empty-handed it takes the first component to load, else the first thing to
take out.

## Containers, controller, sources, tombstones

- `container.mode` (`struct.container.ts`): `src` if within 2 of a source or
  mineral, `sink` if within 4 of the controller, else `hub`; memoised in
  `Memory.rooms[x].containers[id]` with a version `v` that forces a recompute
  when `calcMode` changes. Haulers drain only `src`, fill `sink` and `hub`,
  and recharge from `sink` only when nothing else in the room has energy.
- `controller.resTicks`, `controller.reservable` (hardcoded username
  `deft-code`).
- `source.spots` / `source.bestSpot` (`source.ts`): walkable neighbours scored
  by open tiles; used by `taskHarvestSpots`. Also gives `Source`/`Mineral` a
  `note` and `regenTTL` (PWR_REGEN_SOURCE effect).
- `struct.ts`: `note` (`stype6` from `tstruct.ts` + xy), `toString()` link, `obstacle`, `hurts`,
  `repairs`. `constructionsite.ts`, `tombs.ts`: `note`/`toString`.

## Intel and radar (`src/intel.ts`, `src/radar.ts`)

`updateIntel(room)` runs for every visible room from `strat.init()` and writes
`Memory.rooms[x].intel = { last, owner: [userIdx, rcl], core?, power?, deposit?, src?: xy[], ctrl?: xy, min?: xy, thor?: [xy, amount] }`
(`owner` is dropped once the controller is neither owned nor reserved; `src`/`ctrl` are the packed source and controller positions, written once; `RoomIntel.srcPos`/`ctrlPos`/`srcXYs`/`ctrlXY` read them)
plus the shared `Memory.intel = { users, recs, recExpire }` (highway rooms with
deposits/power banks). `roomKind(name)` classifies Hwy / Portal / SourceKeeper /
Regular from coordinates. `RoomIntel.get(name)` is the read API (`owner`,
`rcl`, `staleness`, `coreLvl`, `powerTTL`, `powerXY`, `powerHurt` (below full hits when seen), `depositPos/Cooldown/TTL`).
`theRadar` collects observers per tick and would scan a 21x21 neighbourhood,
but `theRadar.run()` is only called after the dead `return` in `main.ts`.

## Market (`src/market.ts`)

Prices only (Sept 2026, no caller yet; the 2020 per-room store totals, the
`run()` mineral rotation and `HistoryMean` were removed, nothing read them): `getBuyOrderPrice(res, room?)` is what selling
into buy orders pays, `getSellOrderPrice(res, room?)` what buying from sell orders
costs, in credits per unit: the average over the best 10k units on that side,
our own orders left out, orders read through `markethack`. Computed once per
tick and folded into the `Memory.market` moving averages (milli-credits). Under
10k units on offer, or on `shardSeason`, they throw and record nothing;
`tryGetBuyOrderPrice` / `tryGetSellOrderPrice` answer `-Infinity` / `Infinity` instead.
Energy is ranked and priced by effective price for the asking room
(`energyPrice`): `price / (1 - rate)` to buy, `price / (1 + rate)` to sell,
since the dealer pays shipping in energy. `Memory.market` is also read by the
(dead) terminal `safeBuy`/`buyOrder`/`sellOrder` helpers.

## Pace (`src/pace.ts`)

`humanize(ticks)` renders mineral regen timers. The tick-rate sampler is not
wired (`module.__initGlobals` commented out), so it assumes 3000 ms per tick.
