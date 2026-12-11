# Screeps AI (deft-code/screeps)

Game AI for [Screeps](https://screeps.com), 2017-2026, ~30k lines of
TypeScript in `src/` (the last JavaScript was converted on 5 Nov 2026).
Compiled with gulp-typescript to `distjs/` and
pushed with gulp-screeps. The shard guard in `src/main.ts` accepts the seasonal
shard `shardSeason` and MMO `shard2` and refuses every other shard.

Detailed docs live in `docs/`. Read the one that matches your task before
grepping: most function names you find have two or three implementations from
different eras, and only one is live.

## Status: two targets (read this first)

The code runs on MMO `shard2` (since 1 Nov 2026, `npx gulp deploy`) and on
the seasonal server for Season 12 (`shardSeason`, 1 Dec 2026 to 1 Feb 2027,
`npx gulp season`). One code base, two pushes. What follows from that:

- **Season 12 is terminal nodes.** Every room holds a neutral
  `StructureTerminalNode`; a terminal send or market deal between rooms
  that do not share a side needs a chain of active nodes
  (`Game.map.hasTerminalConnection`, else `ERR_NO_PATH`); NPC raiders from
  nests in the highways attack the nodes; score is factory commodities sold
  to NPC traders; a flat 100 CPU. Rules, API, recon, strategy, the lab plan
  and the launch checklist are in `season12/` (start at
  [season12/README.md](season12/README.md)). `src/season12.ts` holds the
  types and the helpers (`terminalConnected`, `terminalNode`, `isNode`,
  `isNpcUser`); none of the node API exists on shard2, so everything
  answers "connected, no node" there.
- **Nothing in this file or in `docs/` describes a live game.** Room names,
  missions with rooms in their names (`Hub W25S7`, `Remote W27S9 W26S8`), RCLs,
  GCL, dates and battle results that appear in the docs are examples and
  history kept because they explain why code is the way it is. The only
  truth about what is scheduled is `Memory.scheduler.services` on the server
  the code runs on; the only truth about rooms is `Game.rooms`. What is
  known about the season's world goes in `season12/`, dated.
- **Console tasks default to the season world:** pass
  `SCREEPS_WORLD=mmo` to `gulp console`/`consoleTail`/`room`/`survey`/
  `worldMap` for shard2.
- **A fresh world starts itself.** With a spawn of ours standing in a room
  at RCL2 or under and nothing in `Memory.scheduler.services`, main.ts
  `autoBootstrap` schedules `GlobalRespawn` (the only mission that
  bootstraps a room from a lone spawn, in the room of the spawn named
  `Home`, else the first spawn). `layoutHome('<genesis>')` then places the
  hub's flags around that spawn (YELLOW, GREEN as usual; the cap as a
  WHITE child after that GREEN, the command is in its output), and
  `evolve('Hub <room>')` the mission once the room stands.
- **Before deploying to a new target:** pick the target and its gulp task
  (`npx gulp deploy` pushes to MMO `shard2`, `npx gulp season` to the seasonal
  server, `npx gulp ptr` to PTR), check `credentials.js`, widen the shard
  guard in `src/main.ts` if the target is a new shard, and set
  `SCREEPS_WORLD` for the console tasks. Expect an empty `Memory`.
- **Season 11 code is still compiled and loads** (`reactor.ts`, the
  `Reactor`, `ReactorDepot`, `Thormine`, `Thorhub`, `StealReactor` and
  `ThorSurvey` missions and their jobs, `Meta_reactor`, `Balance`'s
  thorium rule). `reactor.ts` defines `RESOURCE_THORIUM`, `FIND_REACTORS`
  and `LOOK_REACTORS` as `undefined` at load where the server lacks them
  (a bare undeclared global throws, `if (!X)` guards included), so the code
  is inert without that season's structures. Its mechanics and the open
  decision to delete it are in [season11/README.md](season11/README.md).
- **The market, per shard.** On shard2 the `MarketTracker` daemon keeps the
  `Memory.market` prices current and the `Trader` service keeps paper
  ledgers for its two band variants and deals for real only while
  `live(variant, floor)` is set (`docs/market-design.md`); `Selloff` is
  what it replaced (`docs/legacy-systems.md`). On `shardSeason` all of
  that stays off (`markethack.ts` `kNoMarketShards`: `Trader` and
  `Selloff` kill themselves, the daemons return at once, `Startup` buys
  nothing): Season 12's market holds only NPC orders, and `NpcSell` is
  the service for it. Factories are built on both shards (until 30 Nov
  2026 none was on the seasonal one).

## What is actually running

`src/main.ts`'s loop is short (until 5 Nov 2026 the file was `main.js` and
carried the 2017-2020 tick after an unconditional `return`; that dead code
is gone, [docs/legacy-systems.md](docs/legacy-systems.md) records it):

```
shard guard -> genPixels (shard2 only)
run(rooms, 500, r => r.strat.init())   # hostile lists, updateIntel, Rewalker.gatherIntel per visible room
process.runAll()                       # everything else happens here
theRadar.run()                         # observers serve observe requests, idle ones scan stale rooms
```

`process.runAll()` runs a priority table of processes
([docs/runtime-tick.md](docs/runtime-tick.md)). Missions exist only while
scheduled: `scheduleService('Hub W25S7')` writes the command string to
`Memory.scheduler.services`, and `Service.boot()` replays that list at every
global reset. **No mission is constructed in code.** Daemons (`@daemon`) and
per-room strats start themselves. What each process does:

| process | does |
|---|---|
| `GlobalRespawn` | the room bootstrap: in `Game.spawns.Home`'s room (else the first spawn's) lays `max(1, 6-rcl)` startups (none once a storage stands), asrc/bsrc from the first tick where their metas are planned (WORK WORK MOVE drop miners at 300 capacity; a bigger one replaces the living one as the capacity grows), haulers (`nCreeps` 4 until a storage stands, then 2; whole-capacity bodies under 800; with nowhere else to put a load they drop it beside the ctrl creep, `feedCtrl`) and a ctrl once a storage or a container with energy stands (a startup near the controller then upgrades from what the haulers bring, `ctrlFeed`), a worker from 550 capacity, and the Hub loop's hub, upgrader and ctrlhauler. Schedule by hand after a respawn; `evolve('Hub <room>')` once the room stands. Throws every tick with no spawns at all |
| `Hub <room>` | an owned room's economy from its own spawns: asrc/bsrc (each only where its meta is planned; under 550 capacity one small drop miner each, none while another creep holds its spot, `youngSrcer`, and a srcer smaller than the room can build is replaced from a full pool, `upsizeSrcer`), the spawnminer of a `spawnsrc` meta (`Spawnminer.keep`), hauler (1-3 by dropped energy, one more while a source container holds 1500+, `srcBacklog`), worker (one, and up to 2 through RCL6, 3 at RCL7, 4 at RCL8 while there is much to build or repair, `workerPlan`: load = construction progress left / the worker budget + hits to repair (`repairNeed`: owned structures to hitsMax, ramparts and walls to the room's maxHits, roads and containers worn to half; rescanned every 15 +- 5 ticks) / (budget x 100), the budget being the largest worker's WORK parts x 1500 (24k at 16 WORK); count = ceil(load), capped by the RCL and by one worker per budget of energy in the storage; at RCL7 and 8 with 3 or more wanted and XLH2O and a lab in the room the count is ceil(load / 2) under the same caps and the new workers are marked to take the boost in their first 200 ticks (`memory.wboost`), surplus and unboosted-where-boosted-are-wanted workers stop renewing, `memory.norenew`; `status()` shows `workers:n/cap gate build repair load`), ctrl (one; in a room whose `dumper` meta gives several ctrl spots one more per 15k energy in the stores beside the first spot, 1.5k before the storage, up to the spots; `ctrls = n` fixes it), hub, upgrader (`coast = n`: from RCL n one RCL2-sized ctrl, no upgraders and no ctrlhaulers, whatever the storage holds, and no new worker while the build and repair load is under a tenth of a worker's life; in a room of `Balance`'s energy concentration the concentration decides instead: the focus never coasts, a supporter coasts as `Balance` says, `status()` shows `focus`/`support`; `reserve = n`: full-size ctrls once the storage holds n and one upgrader per n in it (a head count, five at most), instead of the 150k / 100k a mature room banks, and the ctrlhauler is laid from n stored instead of 100k; at least one below RCL8 while a `Startup` of the room asks, `upgraderAsker`; in a room with no storage one, plus one per 1,500 energy in its containers and piles, three at most, `youngUpgraders`), ctrlhauler, chemist (spawn priority 3, the next laid 150 ticks before the last dies; only while it has work: a boost claim, a lab to drain or reap, a reaction the room's stock can run (it stays for the whole run, not only while a lab wants a load), ghodium for the nuker, 100+ stray minerals, a startup room's terminal energy; held 300 ticks after the last, `Chemist.work`; `status()` shows `chemist:0(idle)`), plus one hubminer while the `min` meta's extractor stands on a non-thorium mineral with minerals left and storage + terminal hold under 100k of it, and one hubminecart while that mineral container holds anything (two past half full), plus one shovel on the hub meta's `shovel` spot while the room's `FactoryPlan` has work (`Shovel.want`) | (an old `min` meta without an extractor entry: the mineral beside its spot)
| `Thorhub <room>` | `Hub` for a temporary thorium room (Season 11): full-size ctrl to RCL5, then an RCL2-sized ctrl and no upgraders or ctrlhaulers; puts the room on the `thorclaimed` strat (`strat.thor.ts`, ramparts capped at 100k). `getService('Thorhub X').evolve('Hub X')` then `require('strat').setRoomStrat('X', null)` makes it a full room (`evolve` kills without `windDown`, so the strat is not reset by itself) |
| `Remote <farm> <home> [spawn]` | remote sources (a harvester, trucker or reserver on its way waits outside the room while an armed non-keeper creep is in sight there, or was within 200 ticks with the room out of sight, `JobCreep.holdOutside`, and one inside walks home round it, `JobCreep.evacuate`, stepping out by any exit tile within 3 first, `exitDash`; a harvester or reserver the armed creep would beat to the way home leaves by the nearest other exit it reaches first, never into a keeper or foreign-held room, `evacExit`): harvester, trucker (once a container there holds over 500 energy; its CARRY sized to what one trucker a lifetime must haul from the planned sources over the leg, 1.2x over, `truckCarry`, at most the 32 the body allows), reserver (once a harvester of the mission stands in the room), scout (while the room is out of sight, and one during a raid, an armed creep seen within 200 ticks, as a decoy: it keeps itself the nearest creep to the raider just out of its reach, ranged 4, melee 2, and flees away from our civilians too, so an NPC Invader, which chases the nearest creep, follows it off them, `Scout.shadow`), plus Farm's defence against armed hostiles (`defense.ts`, see the `Farm` row; with the decoy scout, none while a `RaidPolice` of the home runs) and a wolf against an invader core, and Farm's vulture for a fight's leftovers (`scavenge`, see the `Farm` row); asks `PaveAll` for pavers in the road rooms |
| `ClaimedRemote <room> <home> [spawn]` | `Remote` with the room claimed instead of reserved (`ms.claimedremote.ts`): no reservers and no road leg to the controller; one claimer at a time while the controller is free and GCL has a slot (with GCL full it reserves as a `Remote`); one upkeep (WORK CARRY MOVE MOVE: harvest until full, upgrade until empty) whenever the claimed controller is below RCL2 or downgrades within 3000 ticks (what outlasts one hit of 38 CLAIM parts and its 1000-tick block; none while `upgradeBlocked` has more ticks left than 50 per room of route distance from home). The room runs `ClaimedStrat`, so the owned-room upkeep places the container, road and wall sites, and the mission asks `PaveAll` for pavers there too (not for wall sites alone). The controller is walled in (`Meta_ctrlwall`, `metactrlwall.ts`, planned as `ctrlwall_<room>`): a constructed wall kept at 8000 hits on every tile beside it, so no CLAIM creep gets within `attackController`'s range (the upkeep upgrades from range 3), one graffiti while a wall of the ring is missing or under its hits. One wall is the door (the ring tile on the walk in from home): the mission destroys it when the controller is at RCL1 within 10 ticks of going neutral, and before a wind-down (or an `evolve` into anything but a `ClaimedRemote` of the same room), so the controller stays within a claimer's reach; `status()` shows `wall:n/n door:x,y`. `windDown()` leaves the controller claimed. Farm's vulture too (`scavenge`) |
| `Kraken <room> [home]` | wall graffiti (`ms.kraken.ts`, `metakraken.ts`): plans a `Meta_kraken` (the `teamKraken` mask, 19 x 22, as constructed walls kept at 1000 hits, planned at level 2) with its top left corner on the flag named `Kraken` (`Kraken1`... when taken), leaving out terrain walls, tiles beside the room edge, tiles within 1 of a source, mineral or the controller, and tiles another meta plans on. The room's upkeep sites the walls (RCL2 of ours needed); one graffiti (a WORK CARRY MOVE MOVE pioneer) while a planned wall a creep can still reach is missing or under its hits (walls sealed in by terrain and the figure itself, over 3 tiles from any tile a walk from an exit reaches, read `sealed:n` in `status()`, are left at the hits they have and repaired by nobody). Moving the flag replans, and the old walls and sites the new figure does not use are destroyed, 10 a tick. `show = true` draws the plan; `windDown()` removes the meta and leaves the walls |
| `Farm <farm> <home>`, `GrowFarm` | the older remote-source missions, command or purple flag only; a farmer leaves the farm while an armed non-keeper creep is there, waits at home and turns back on the road (`evacuate`, `holdOutside`); `GrowFarm` evolves into `Remote` at 800 home energy capacity (1300 if the farm controller has a free tile). Defence (`defense.ts` `defend`, every tick, sight or not; all four missions; stands down, its unhatched eggs purged, while a `RaidPolice <home>` of the mission's home runs, `Farm.policed`): an event runs from the first sighting of an armed non-keeper creep until none for 50 ticks (200 blind); the threat (armed creeps plus their healers: dps 30/ATTACK 10/RANGED_ATTACK, heal 12/HEAL, boosts counted, hits) is kept 200 ticks blind; from 10 hostile ticks a batch is sent for need = max(heal x 1.5 + hits / 150, dps x 0.75) x 1.5^(level-1): the guards, wolves, coyotes and pups already on the room count, then guards and wolves of other missions within 3 rooms, idle in their own room (in sight, no enemy creep or invader core, none armed for 50 ticks; TTL over 150 + 50 a room, over half hits) are taken over (`donateCreep`, for good), then eggs: up to 2 guards (10 dps a level) and wolves (30 a level), 4 new at most, a remainder under 20% of the need left unanswered once something answers the rest, each sized to the need and the largest capacity of its spawn pool (`memory.size`, the egg waits for the full body); a batch waits outside the room until its members answer the need or stand together, and for its first 200 ticks until every member has hatched (`gather`, `JobCreep.gatherHold`); no wolf under level 4; a batch fails when all of it is dead with the threat there, when a member died and the rest fall short, or after 300 ticks in the room without the threat's hits going down: the next level (4 at most, never one that failed) less the power alive; past level 4, or when what is there, the recruits and the best eggs (guards then wolves, or wolves only) fall short, outmatched: nothing until 1500 ticks after the first sighting (replaced the mini/guard/wolf paces and `outhealed`); the event's end purges its eggs and resets the level; two missions on one room: the first to run leads; `status()` shows ` def:L2 need:110 have:80 [guard0 wolf1]`, ` def:outmatched until <tick>` or ` def:by <leader>`. `scavenge()` (also run by `Remote`, `ClaimedRemote`): with the room in sight, no armed hostile there and no vulture of the mission (egg, hatch or creep), one vulture per 1500 ticks of `memory.size` CARRY+MOVE pairs = `lootEstimate`'s floor(energy / 100) (25 at most, capped by the largest spawn room; none under 1): every dropped energy pile not beside a source decayed (ceil(amount/1000) a tick) over 7 one-way trips of 50 per room of route distance, and each tombstone's energy decayed only for the part of that window after it is gone; `status()` shows ` loot:<energy>/<size>` |
| `RaidPolice <home>` | one guard force for every live `Farm`/`GrowFarm`/`Remote`/`ClaimedRemote` homed at `<home>` (`ms.raidpolice.ts`), in place of their own defence (their micro, pup and core wolf stay). Predicts raids: every 5 ticks each covered room in sight is read for its sources' `invaderHarvested` (`objecthack.ts`) and its `invaderGoal` (`roomhack.ts`), the harvest rate measured (a 600-tick moving average seeded with the sources' regen, used between a quarter of that regen and all of it), and the ETA is what is left of the goal over the rate (the backend raids at its next 5-minute cron once the sum reaches the goal). Target (the mission's `roomName`, which its creeps work): the current one while an armed non-keeper creep is there (blind: `armedAt` within 200), else the covered room with one nearest it (Invaders or players), else, once the current one is clear for 20 ticks (at once when another room's raid is due within the walk there + 100), the room raided next (the current one kept while its ETA is within 300 of that; rooms 600+ overdue last); a room whose values throw has no prediction, so with none the police only answer armed creeps. Lays only for a need: a predicted raid due within a guard's spawn time + 50 a room of walk + 25 + 100 spare gets a scout 100 ticks earlier, then guards for 60 dps (one boosted Invader), none once it is 600 past due; an armed creep in the target gets guards for `defense.needAt` of the threat at once and a scout when it has none (vision, and the decoy Remote no longer lays). Guards are sized to the remainder (3 at least, the home's largest at most); only the first fighter is a guard, what it leaves short is answered by ravens (`job.raven.ts`: the guard with no HEAL, one RANGED_ATTACK and one MOVE a level, 200 energy, TOUGH from spare capacity, so an 800 home answers an Invader with a level 1 guard and a level 4 raven), 4 fighters at most; when the fighters in the room fall short with more coming they wait at its border (`memory.gather`, `JobCreep.gatherHold`); when a guard and three ravens of the largest could not answer, none is laid and they wait outside for 1500 ticks or until the room is clear (`hold`). A room out of sight keeps its last reading. With no need unhatched guard eggs are dropped. `status()` shows the target and why, guard dps ready+pending, and per room `harvested/goal rate eta` or why there is no prediction |
| `Startup <room> [home]` | claiming another room: scout, claimer, pioneers below RCL4, fedexes from the home storage (while it holds 50k+: one per pioneer standing in the room while it has only source containers, handing the load over; one per non-source container under 500 energy once it has one; two per lifetime while home holds more energy than the room's storage), one harvester per asrc/bsrc/spawnsrc meta while owned below RCL3 (a spawnsrc only until its spawn stands), guard until the room has a tower. Once ours it destroys the last owner's leftover structures (10 per 20 ticks; unowned roads, containers and walls stay), `fedexes = n` fixes the fedex head count, `lean = true` is the crew for a home room with one busy spawn (one pioneer, one fedex, no harvesters, a guard only while an enemy creep is in the room; `pioneers`/`fedexes` still override), no fedex is laid once the room has a terminal of ours (eggs dropped, the living ones haul on; a recruited power creep carries on), and it keeps the home room's storage + terminal at 200k energy by buying (`energybuy.ts`: a standing 50k bid one step over the best other bid, and deals within 25% of it, anything up to 150 a unit under half the floor; `homeFloor = n`, 0 = never); `decoys = false` stops the toxic decoys (and removes the living ones); `pioneers = n` sets the pioneer head count and `pioneerRCL = n` the RCL they stop at (default 4); the pioneers renew at the room's spawn, on arrival and again under 250 ticks to live, one at a time, never a boosted one (`Pioneer.renewing`; `renewPioneers = false` stops it); `recruit = 'Furiosa'` has a named power creep run the fedex quest for the room (`MyPowerCreep.questFedex`, `fedexquest.ts`: home storage to the room's stores, energy only; the mission stamps and drives it, renewing included, and its own service stands back while the stamp is fresh; `null` releases); `operator = 'Lilith'` (another power creep; `null` releases) has one boost the room once it is ours with the newroom quest (`MyPowerCreep.questNewroom`, `newroomquest.ts`): the mission only keeps the quest flag `newroom<n>_Lilith` on the room's controller (removed on `null`, a wind-down or another operator; a flag named `Lilith` must stand as its parent), the creep's own service (`Lilith`, below) runs the quest from the flag with this mission's home room and route watch, and it follows a committed task from the ladder enable power > regen the mined sources (timed by the walk) > operate a busy spawn (100 ops) > operate extensions from the nearest store > one haul cycle > idle, with GENERATE_OPS on any tick no other power is used, ops topped up from the home stores, renew trips home; it waits at home while the route is held and, on the road, in the room before a guarded one (the renew trip only while its ticks to live allow). It radar-watches the route rooms between home and the room as `Swipe` does (`routewatch.ts`): while an armed player creep stands in one it keeps a toxic decoy there and lays no pioneer, harvester or fedex until the decoy is in place (fedexes in the home room wait at the storage; a fedex or pioneer already on the road waits in the room before one where an armed player creep was just seen, unless a toxic has that guard well away from the crossing, `JobCreep.gate`; the gate also closes on any armed non-keeper creep, NPC Invaders included, seen in the next room, `armedAt`, with no decoy for those; `status()` shows `route:.. GUARDED:<room> by <player> holding|baited`). With GCL full it plans a road from the controller to the home spawn instead of laying a claimer (only the tiles within 3 of the controller become an `rroad_<room>_startup` traffic entry), sends pavers, prebuilds planned roads to level 3 and holds the reservation with reservers. Winds down at RCL4 once the room has a terminal, unless `boost` or `keep` is set (`keep = true`: runs on until `windDown()` by hand; the pioneers still stop at `pioneerRCL`). While the room is ours below RCL8 it asks the room's `Hub` for at least one upgrader whatever the storage holds (`askUpgrader`, `job.upgrader.ts`; lapses 50 ticks after the last ask). The boost pad (`optboost.ts`): `boost = 'XGH2O'` (null = off) keeps the mission running (wound down only by hand) and every tick writes the room's `optboost` config (`boostRoles`, default `['upgrader','pioneer','ctrl']`; a `ctrl` takes the boost only while its own mission asks too, `Hub.ctrlBoost`: RCL7 and under) and claims the pad's one lab (`Meta_boost`, `placeBoost`); a configured creep with no boost and over 1400 ticks to live takes it when the lab holds enough for all its parts (never waits) and keeps it until it dies (no unboosting: docs/boost-mechanics.md; a boosted creep is never renewed, so a pioneer boosted after its arrival renew lives that one boosted life and dies); an unboosted pioneer whose renew was cut short under 1400 goes back to finish it while the boost waits. Once the room has a terminal: the `startup` market plan, Balance share declarations (room `startup`, home `standard` if it has none), a demand for the boost on the home room's `LabPlan` (made there only where one is scheduled), and `buyPlanStock` keeps energy and the boost at their rule's `stock` (bid one 1% step over the best other bid, deals within 0.925 x fair buy, none under `creditFloor`, default 1e9). windDown clears all that |
| `XferStartup <to> <from> [n]`, `Xfer <to> <from> [n]` | fedex energy hauls storage to storage; `Xfer` ends at 50k left at home or the target storage 75% full, `XferStartup` lays fedexes only while the target has a storage holding less than home's and ends once it has a terminal |
| `SkFarm <room> <home>` | Source Keeper farm from `home`: scout while out of sight, then one skhunter, one skvulture (walks averse to every armed hostile, keepers included, and waits out of the rings for a target or hunter inside them), three skharvesters (none while an armed non-keeper enemy is there), one sktrucker per source container holding 500+ (with an armed non-keeper enemy in the room none is laid, the trucker eggs already laid are dropped, and the truckers alive carry what they have home and wait there), one prospector while a keeper tombstone lies within 5 of the mineral and home holds under 50k of it, all paced per 1450 ticks; two wolves against a healing Invader, one guard against any armed non-keeper. Picks a harvest spot per source and mineral (furthest tile from the nearest lair) and keeps an `rsrc` meta per spot. `harvesting = false` stops the harvester/trucker eggs; `invaderless = true` background-radars the sector's eight keeper rooms and lays no skharvesters while a core in any of them is deployed or deploys within 3000 ticks. A core in the farm room itself holds every role but the scout |
| `CoreMiner <room> <home>` | mines a sector centre room's mineral (`ms.coreminer.ts`): a scout for vision every 1400 ticks, one prospector per 1450 ticks from `home` while the mineral has amount, home holds under 50k of it, and the room holds no hostile creep of anyone's and no invader core |
| `Loot <room> [home]` | loots a beaten invader stronghold: scout for vision, one canopener (32 WORK 16 MOVE) per container under a foreign rampart, one looter while an uncovered container holds anything; winds down once every container is empty |
| `Declaim <room> [home]` | takes a room off its owner (`ms.declaim.ts`, `job.declaimer.ts`): declaimers (MOVE x n then CLAIM x n) walk to the controller and `attackController` it on one tick, 300 ticks off the downgrade timer per CLAIM part; a timer at zero drops a level, RCL1 to nobody's. Sizing each tick in sight: need = ceil(ticksToDowngrade / 300) CLAIM, pairs = what the spawn pool affords (25 at most; the home room's spawns, else the nearest), count = ceil(need / pairs) capped by the standable tiles beside the controller (`ctrlSpots`), size = ceil(need / count); what is laid or alive counts against the need, eggs are laid one a tick, and none while the controller's block (1000 ticks after an attack) or safe mode outlasts the lead (spawn time + 50 a room + 50). A declaimer beside the controller fires when its own CLAIM parts, or those of all the declaimers there, zero the timer, with under 5 ticks to live, when the hostiles in reach deal more than its MOVE parts hold, with no MOVE part left, or when every spot holds a declaimer; firing fires every declaimer there once (the `claim` intent slot). One volley per block until the controller has no owner, then it winds down; radar for vision, a scout after 50 blind ticks. `status()` shows `down blocked spots need have max lead` and what it lays or why not |
| `Raze <room> [home]` | one razer clears a room of foreign structures and sites and recycles when done |
| `Nidoran <room> [player]` | paired chaos dismantlers rotate through a player's reserved remote rooms within 2 hops of the seed room |
| `Bulldoze <room> <home>` | boosted dozers open a breach from an anchor flag (`aim(x, y)`, `dozers = n`); a listed tile holding a storage, terminal or factory with anything in it loses only its rampart (`lootStore`, `add(pos)` lists a tile by hand), so a `Swipe` can empty it |
| `Capture <room>` | takes a room with crows (25 MOVE 24 RANGED_ATTACK 1 HEAL) from the nearest owned RCL7+ room: `Capture` flag at the target centre, `staging_Capture` flag one room back on the route; one crow egg at a time while the crows' ranged power does not exceed the enemy's (neighbours within 2 exits and enemy spawn rooms within 4 by route are radar-watched and counted in); crows wait at staging until they outgun the enemy, then fight as guards and fall back under half the enemy's power. `pause()`/`resume()`. One scheduled by another mission is its child and winds down with it; by hand it runs until `windDown()` |
| `Assault <room> <home>`, `AssaultOne <room> <home>`, `AssaultTwo <room> <home>`, `AssaultThree <room> <home>` | tower assaults (`ms.assault.ts`, `ms.assaultone.ts`, `ms.assaulttwo.ts`, `ms.assaultthree.ts`, `staging.ts`): `Assault` gets vision and evolves into the sibling for the tower count (`AssaultOne` for one tower, `AssaultTwo` for two, `AssaultThree` for three; no other sibling exists). `AssaultOne` is `AssaultTwo` with a wickone (2 TOUGH 25 MOVE 18 RANGED_ATTACK 5 HEAL, the wick's boosts) and the invader core as a last target, so it takes a level 1 stronghold (one tower, no defenders) too; it is not finished while a core stands. `AssaultTwo` keeps one boosted wicktwo (4 TOUGH 25 MOVE 12 RANGED_ATTACK 9 HEAL) from home, laid only while home holds the boosts (hatched, it takes none until every one is ready in its lab and renews at a home spawn meanwhile: a renew strips boosts, so never after); `AssaultThree` is the same mission with a wickthree (6 TOUGH 10 MOVE 21 RANGED_ATTACK 13 HEAL, MOVEs boosted with XZHO2 first, spawned from a home spawn with a lab within 2 and stepped out toward the boost lab); a shielded room (no path from staging to the targets) gets a breach: the locator rerun over a hits-weighted matrix (`log10(hits) * 20` per blocked tile, as `Bulldoze`), its blocked tiles listed in walking order ahead of the towers and replanned every 200 ticks; a wick beside a structure target steps to the adjacent tile where a mass attack deals as much or more; staging room = the target's safest neighbour nearest home, staging spot from `findStaging`; modes plan/stage/attack/retreat (nuke)/pause (safe mode over 400 ticks, creeps donated to the nearest other `AssaultTwo`), flag secondary colour shows the mode and blue set by hand holds everything; towers nearest the entry first, spawns spared while a tower stands (a spawn hit pops safe mode); a ballerina (wick on the crow body) replaces the wick once the room is tower-free. Results in `docs/missions-and-jobs.md` |
| `InvaderCore <room> [home]`, `InvaderCoreOne <room> <home>`, `InvaderCoreThree <room> <home>` | stronghold missions (`ms.invadercore.ts`, `ms.invadercoreone.ts`, `ms.invadercorethree.ts`): `InvaderCore` gets vision and evolves into the sibling for the core's level (`InvaderCoreOne` for level 1, `InvaderCoreThree` for level 3 and, untried, for level 2: two towers and one weak defender; none for levels 4 and 5). `InvaderCoreThree` picks a spot 3 from the core (a PathFinder flee from the core's tile, at least 4 from the keeper lairs and 3 from the keeper tiles the Rewalker tracks, not beside a rampart when it can help it), flags it `InvaderCore`, and measures `coreDist`, the walk cost from the home centre to it. One fully boosted coredrillthree (the wickthree body, laid only while home holds every boost) stands there and shoots the core. `coreDist + 100` ticks before the core falls, a corecleaner (25 WORK 25 MOVE) is laid: it waits one tile inside the room while the drill draws the towers, then dismantles the ramparts between the loot and the outside (the mission's targets: the ramparts over the loot containers and the cheapest way in to the core's ruin), replaced only while such a target stands; left to itself it takes the other ramparts, then the towers, then suicides. `coreDist + 150` ticks before the first loot opens, a coresweeper (CARRY, MOVE x 25): most valuable resource first, energy last. Once the core is down: a scout, and `Capture <room>` scheduled the first time an armed player creep shows up, as this mission's child (`Mission.setParent`: it winds down when this mission winds down or is gone). Winds down when nothing but energy is left (the sweeper in the room takes that on its way out). `InvaderCoreOne` is the same mission for a level 1 stronghold (the core, one tower and a loot container under 100k ramparts, no defenders) with a coredrillone (4 TOUGH 25 MOVE 15 RANGED_ATTACK 6 HEAL, every boost; sized so one unhealed tower shot does not break its TOUGH) that also does the cleaner's work: no corecleaner while the core stands, and once it is down the drill mass-attacks the listed ramparts open, then recycles at home; a corecleaner only when a target stands and no drill is left |
| `Reactor <home>`, `ReactorDepot <home> [cap]` | Season 11 scoring: scout, thorium runners (warboys mining, or warrunners loading from the home terminal), immortan holding the reactor, guard, toxic bait, prospector on the core's mineral. The depot's persisted `active` switch follows the terminal's thorium; `pause()`/`resume()`; it no longer pauses the core's `Capture` (it did as it went cold, until 1 Nov 2026), only lifts a pause it set |
| `Thormine <room> [dest]` | thoreaters mine a room's thorium into its terminal, which ships to `dest` every cooldown; with `teardownEnabled = true` (persisted) it tears the room down when the thorium is gone: winds down every mission homed there, drains energy with cleanups, ships it, destroys everything but roads and ramparts, unclaims (`abortTeardown()` until destruction starts) |
| `StealReactor <core>` | radar-watches a sector's core and keeps one usurper (MOVE x5 CLAIM) on the way from the nearest spawning room no matter what (since 1 Nov 2026; before, only while the reactor was fueled, not ours and free of CLAIM creeps, and the route freshly seen) to claim the reactor, then die to a keeper next door |
| `ThorSurvey <room> [NW\|NE\|SW\|SE\|all]` | temporary (1 Nov 2026): radar-observes the non-highway rooms of that room's sector, or a quadrant of it, and records each one's thorium (structure stores, piles, tombstones, ruins, creeps, the mineral) in `Memory.thorsurvey`; `status()`/`table()` list them most thorium first. Not intel; delete with its memory once a raid target is picked |
| `LabPlan <room>` | stock-aware lab chooser (`labplan.ts`): walks the reaction chains of a priority list, the console-edited one (`Memory.labplan[room].plan`, `add`/`remove`/`setQuota`; `reset` drops it) or else the default derived from the room's market plan (every lab product with a `stock` boundary at that quota, XLHO2 XGHO2 XZHO2 XKHO2 first; none on the startup plan, and then the labs are left alone), and sets the labs to the deepest reaction whose inputs are stocked, else an idle ladder (`docs/balance-design.md`); `split('GO', 500)` runs a reverse reaction instead, ahead of everything, down to the keep (`reverseReaction`, `struct.lab.ts` `labs.reverse`: the outer labs take the compound apart into the two central ones, 5 a cooldown of its `REACTION_TIME`; the chemist fills and drains by `lab.isOutput`), `split(null)` cancels; it stands back from a room `LabCentral` holds a task for (`status()` says so); a product another mission asks for (`labDemand`: Startup's boost pad asks its home room for the pad's boost) stands ahead of either list while it is asked for, `status()` shows `demand[...]`; turns `struct.lab.ts`'s autoReactAll off in that room |
| `LabCentral` | one planner for every lab room (`labcentral.ts`, `docs/balance-design.md`): pools the stock of all our rooms and every 50 ticks gives each lab room (terminal, 3+ labs, no boost pad) one task toward one `goal` product (default GH2O): first splits (reverse reactions) of compounds outside the goal's chain that hold a chain reagent pooled under 5000 (GO and KO for O and G; `split(res, true/false/null)` overrides), then the goal when both inputs are pooled at 100, then the chain's other reactions, least-held product first. A room keeps its task while it is wanted or under 500 ticks old; no task twice; a room without one goes back to its `LabPlan`. A room handed a task whose inputs are not in the room yet keeps its labs on the old one while that can run (`pend`, `status()` shows `PENDING`), wanting both tasks' inputs meanwhile. It writes each lab room's Balance share declaration (`by: 'LabCentral'`): 2000 of each task input wanted, all of the goal wanted by the energy-concentration focus room, everything else in play given; what a room wants it is also fed (`feed`: the other terminals send it their remnants under 100 too, from 5 up). The focus room's ctrl takes the boost only where its Hub has `ctrlBoosts = 'GH2O'` (kept per Hub, used only while the room is the focus, RCL7 and under; `Ctrl.labBoost`: once a life over 1000 ticks to live, from 30 units up, one part if that is all; no upgrader). A list is a preference order with fallbacks (`['GH2O', 'GH']`): the ctrl takes the first boost the room holds its whole body's worth of, else the one covering the most parts, and a fallback is allowed only while the labs make nothing of it (`labplan.ts` `boostSpare`: no room's reaction or LabCentral task, running or pending, has it as an input, and the better boost it goes into has its other input neither pooled at 100 nor being made); while it is allowed the focus room wants 2000 of it. `hold = true`, `goal = null`, `replan()`, `status()` |
| `FactoryPlan <room>` | what the room's factory makes (`factoryplan.ts`), no quotas: the first plan target with a makeable step is worked until its chain runs dry, then the next. Default plan: the commodities of the factory's level (level 1: concentrate, phlegm, switch, tube, then composite), then the level-0 regional ones (alloy, cell, condensate, wire); `add(res)`/`remove(res)` make a console plan, `reset()` drops it. A step is the target when the room (storage, terminal, factory, creeps) holds a batch of every component, else the first short component that can be made; bars are compressed from minerals only for a target with a deposit resource in its chain, and 10k of each base mineral (`mineralFloor = n`) and 20k energy are never used. Leveled targets only while a power creep says it is on duty (`factoryOperator`, the operate quest) and the factory has no level or that one. The shovel carries `orders()`: `load` (10 batches of the step's components), `out` (the finished target from 50 up and leftovers; plan targets and leveled commodities to the terminal, the rest to the storage). The plan's inputs (every commodity and deposit resource under a target; `factoryReserved`) are not for sale: the `Trader` makes no sell candidate for them in that room. `status()` shows making/toward, load, out, what the factory holds, plan stock, totals made |
| `Balance` | terminal balancer, no creeps: levels energy, brings RCL8 rooms to 10k of each base mineral, feeds lower rooms' minerals to their nearest RCL8 room, sends all thorium to one room, levels catalyzed boosts among RCL8 rooms (`docs/balance-design.md`); rooms via `addRoom`/`removeRoom`. Energy concentration (`focus.ts`, Dec 2026; `concentrate = false` turns it off, `focus()` shows it): the focus is the listed RCL6 room with the least controller progress left, else the RCL7 one (its Hub's own `coast` is cleared for good when it is picked); every other listed terminal the network joins to it is a supporter and sends it its energy above its keep (its Hub's `reserve`, else 100k; at least Xfer's 50k home floor + 25k while a Startup, Xfer or XferStartup takes fedexes from it), 5k a send at least, its terminal keeping 10k, its hub creep staging the surplus in the terminal (`focusFill`); the focus is full once its storage holds its Hub's per-upgrader energy x 5 (the most upgraders it runs) and takes energy again one upgrader's worth under that; supporters below RCL8 coast (`Hub.coasting`, over their own `coast`) while the focus takes energy, and while it is full until their own surplus reaches 100k (then they upgrade themselves); with a focus the energy levelling does not run. Then the share pass for the rooms opted in by declaration (`share(room, preset|decl)`/`unshare`/`shares()`; presets from the market plans: `startup` wants its plan's resources at `stock` and gives everything else, `standard` wants every ruled resource's `stock` and gives what is above): one send per terminal to the opted-in terminal furthest under its want; a resource in the wanting room's `feed` list (LabCentral's task inputs and goal) also moves as a remnant under 100, from 5 up |
| `Once <Job> <room> [n] [spawn]`, `Always <Job> <room> [n] [spawn]` | one creep of a job class at a time, `n` in turn (`Once`) or one per lifetime for good (`Always`); the generic test harness for any job; the optional fourth argument is the only room the creep spawns from, for jobs that read the mission's spawn room (the `JobRole` bridge jobs, `Scout`, `Pup`) |
| `Furiosa`, `Lilith`, `McDuck` | a power creep's service, named as the creep (`PowerCreepService` in `ms.furiosa.ts`, `ms.lilith.ts`, `ms.mcduck.ts`; the Furiosa wording below holds for either). Quest flags are the flags named `<quest><n>_<creep>`, kept only while a flag named as the creep stands: `swipe` as below, and `newroom` (the room's operator, `newroomquest.ts`: enable power, regen, operate spawn and extensions, haul; its own renew trips; runs while the flag stands, with the home room and route watch of the room's `Startup` when there is one), and `operate` (a mature room's operator, `operatequest.ts`: enable power, PWR_OPERATE_FACTORY while the room's `FactoryPlan` aims at a leveled product (the first cast fixes the factory's level for good), PWR_OPERATE_LAB on the labs running the reaction, ops generated, fetched from and banked in the room's stores; it waits beside the target due next, on the quest flag's tile when that is in reach; the renew trips are the service's). The power creep of that name (on `MyPowerCreep`; stands back while a mission has recruited her, `Startup`'s `recruit`): keeps a home power-spawn room (a flag named `Furiosa` pins it), spawns her there off cooldown, renews under 300 TTL, and runs the Furiosa flag's child flags in name order: `swipe<n>_Furiosa` loots the child's room into the flag's room through the shared swipe quest (`swipe.ts`, targets by value); no child flag = wait within 5 of the flag |
| `Bait <room> <home> <power creep>` | a power creep with PWR_SHIELD baits the room's armed hostiles (`ms.bait.ts`, `baitquest.ts`, `MyPowerCreep.questBait`): the mission stamps it (`recruit`), spawns it at `<home>`'s power spawn and runs the quest. It enables power at the controller, waits on a free tile near the centre while no armed non-keeper hostile is in the room, else stands one tile outside the nearest one's reach (4 from a ranged creep, 2 from melee) and out of every one's; reached, it raises PWR_SHIELD (else steps out of reach), and where its first shield showed they cost nothing it raises one early, within 2 of the nearest hostile's reach, so the first shot lands on the rampart, fortifies a damaged shield (PWR_FORTIFY), and each time the shield power is ready hops to a neighbouring tile just out of the hostiles' reach (they get one tick at it when they close in again) while that keeps it over its floor (half its hits, or the hostiles' damage for ten ticks plus 0.6 of a tick per tile to the exit toward home), and pinned with no such tile (a hostile at its full reach, the room's edge behind) it sidesteps on the shield's last tick to a neighbouring tile that has one; GENERATE_OPS when no other power went out. At work in the room it is that room's decoy for the route watch (`routewatch.ts`): `Startup`'s and `Swipe`'s hold lifts (`baited`), their creeps on the road pass the gate while every guard is well off their crossing and nearer the bait, and no toxic is laid for the room. Leaving with a hostile close it leapfrogs toward the exit, a shield a tile (hop when the shield power is ready, shield again). Trips home to renew, to heal under the towers below the floor (back at 95%), to reload energy while shields cost energy (the first shield measures it, the engine charges none); out of ops it baits on without the fortify and takes ops only when a renew or heal trip has it home. `pause()`/`resume()`; `windDown()` walks it home and releases it |
| `Swipe <room> <home>` | loots a room: a scout for vision, then 2-8 swipers at a time (enough to carry the loot worth taking out within 20k ticks or half the ruins' decay; `swipers = n` fixes it; each the combat carrier the spawn room's energy on hand buys, at most a tenth of the loot worth taking in energy, `bodyBudget`) from ruins, uncovered foreign stores (in a room ours or reserved by us, the last owner's only: no unowned container there, our Remote's) and dropped piles of 100+, worth = sells for twice the trader's energy price (`market.energyValue`); `ignoreEnergy = true` (persisted) leaves energy alone so the mission winds down with the other loot instead of contesting the room's harvesters; `takeAll = true` (persisted) takes every resource whatever it sells for; radar-watches the route rooms and holds (swiper eggs purged, none laid, empty swipers wait by the home exit) while an armed player creep stands in one (`status()` shows `GUARDED:<room> by <player> holding`), keeping one toxic (bait mini, `memory.troom` = its room) per guarded room; once one stands in each (`baited`) the hold lifts and the swipers run past the decoyed guard; `windDown()` lifts the hold too, `resume()` cancels a wind-down; every ~1000 ticks a konmari drops the home stores' worthless unruled resources |
| `Experiment`, `Selloff <room>`, `PaveAll` | purple-flag or command services: the road-weight experiment, terminal selling (no market on a seasonal shard), pavers for unowned road rooms with our sites | `Selloff` buys and bids for no energy while the room's storage holds 100k+ energy.
| `ClaimedStrat` per owned room | `room.strat` constructor `exec`s itself: towers, safe mode, labs, links, metastruct construction and traffic replans |
| `FlagService` daemon | orange genesis flags -> metastruct planning; purple flags -> transient services named by the flag (`Swipe_W4N3_W3N4`) |
| `SpawnDaemon` | turns eggs into `spawnCreep` |
| `SpawnTelemetry` | per-spawn busy ticks and creeps started, 500-tick windows in `Memory.spawns`; `spawnLoads()` prints it |
| lab telemetry (no process: `labload.ts`, fed by `runLabs`) | per room, each reacting lab's tick as busy (reacted or cooling down) or the reason it idled (`noplan`, `nostock`, `haul`, `inwrong`, `drain`, `full`, `stagger`...), the units made, and the lab-ticks that waited on a chemist with none in the room; 500-tick windows in `Memory.labload`; `labLoads()` prints it |
| `NpcSell` | Season 12's sale (`ms.npcsell.ts`, a service scheduled by hand; idle off `shardSeason`): each tick every terminal of ours that is off cooldown sells one lot, the highest-level factory product it holds (the four regional chains and composite, crystal, liquid; never an input of the room's `FactoryPlan`, never bars or batteries unless `allow(res)`) into the best-priced NPC buy order the terminal network connects it to (`terminalConnected`), then the nearer; the lot is what the order takes and the terminal's energy pays the transfer of; ten deals a tick at most (the engine's cap). A sale is booked the tick after from what left the terminal (`Memory.npcsell`: `sold`, `earned`, `missed`). With nothing to sell, a room buys from NPC sell orders what `buy(res, stock, maxPrice)` tells it to keep. `dry = true` only reports; `hold(res)`, `keep(res, n)`, `floor = price`. `status()` shows per room what is sellable and why nothing went (`NO PATH to the buyers`, no bid, no energy). Not yet run against a real NPC book |
| `Trader` | the market trader (`ms.trader.ts`, `docs/market-design.md`). Paper ledgers for two variants, and `getService('Trader').live('vg15', 1.2e9)` deals one variant for real: its candidates on the room's real stock, one `Game.market.deal` per room per tick when the terminal is off cooldown and holds the goods or the room and the transfer energy, booked the next tick from the transaction log (`Memory.trader.live`; a missing transaction counts as failed), every deal with Taki or qnz recorded (`traderWatch()`), and the whole live side halted the tick credits fall under the floor until `resume()`; `live(null)` returns to paper. Each tick it examines five ruled resources (`stockrules.ts`: seven boundaries `need, stock, hold, goodbuy, arb, clear, glut` cut each resource's stock into eight bands, each with a buy cap and a sell floor as multipliers of the fair prices, `bandOf`; class defaults, `kRules` exceptions, `stockRule()` overrides) and, per variant and room with a terminal, books the trade the band allows into a paper ledger in `Memory.trader.sim` (virtual stock, cash, energy, per-order quantities so an order is not filled twice, last 150 fills), one fill per paper terminal per 10 ticks. Fair buy = the lower of the ask side's mid and slow, fair sell = the higher of the bid side's; variants `vg15` and `vg10` differ only in the "very good" margin (0.85/1.15, 0.90/1.10). Only rooms on the standard market plan: a room on another plan (`marketPlan()`, `stockrules.ts` `kPlans`; `startup` = energy and XGH2O only) is left alone entirely. The surcharge test applies in the goodbuy/arb/clear bands; need buys and liquidate sells go first; a suspect resource is never bought; no ask over twice the best real bid. While live, a room whose storage is over 90% full with over 100k energy keeps one own 10k energy sell order 10% under the lowest other ask (`Memory.trader.eorders`). `status()` lists per room and resource the stock, band, multipliers, cap/floor and candidate or why none (`docs/market-design.md` section 8). `traderReport([variant[, fills]])`, `getService('Trader').reset()` |
| `MarketTracker` | prices (`market.ts`): each resource is refreshed 100 +- 20 ticks after its last refresh, on demand when a price is asked or by this daemon when nobody asked (two overdue a tick); a refresh folds `now` into `mid` (ratio from the pacer, ~1:5) and, hourly, pushes `mid` into a round-robin history of 1/2/4/8-hour buckets whose weighted mean is `slow`. Depth per resource from the stock rules; blacklisted rooms' orders ignored; a suspect's averages frozen. `market()` / `market('H')` |
| `MarketWatch` | manipulation detector (`marketwatch.ts`), passive half: reads one resource's daily history a tick and flags a suspect when a recent day's average is over 1.5x the clean (lower-quartile) price with over 5x the clean transaction count (the wash signature); follows a suspect's outlier orders by id; resolves the blacklist (`Memory.marketcfg.blacklist[player][res]`, 8 days, by hand for now: `blacklist('Taki', 'XKH2O')`) to rooms through intel, asking the radar about unseen rooms. `suspects()`, `blacklist()` |

Not on this build even though the code loads: market automation, deposit
farming, flag "teams", power creeps. The only flags the code makes are
metastruct genesis/child flags, the `Capture`/`Assault` mission flags and
purple service flags ([docs/missions-and-jobs.md](docs/missions-and-jobs.md)).

## Architecture in one screen

```
main.ts
 ├─ process.ts      Process/Service, priority rows critical>normal>low>late(>extra), canRun CPU gate
 ├─ mission.ts      Mission = Service with eggs->hatch->creeps lists in Memory.missions
 │   └─ ms.*.ts     @register, scheduled by command string
 ├─ tanycreep.ts    TAnyCreep<G>: the base of every creep/power creep wrapper, mine or anyone's; `c` = the game object this tick or null, every reader null-safe
 │   ├─ tcreep.ts        TCreep (body stats) -> EnemyCreep (id-keyed, enemy.ts registry) and MyCreep
 │   │   └─ mycreep.ts   MyCreep wrapper per creep name (exists from the egg on); role registry (@register/@registerAs); Task2; intent-tracking action wrappers
 │   │       ├─ job.creep.ts -> job.*.ts            pure Task2 jobs (this.c is the Creep)
 │   │       └─ job.role.ts  -> job.worker/ctrl/hub/hauler/srcer/guard/immortan.ts   start() = creep.run()+after()  (bridge)
 │   └─ powercreep.ts    TPowerCreep (powers) -> EnemyPowerCreep and MyPowerCreep (every PowerCreep intent, one wrapper per power, spawnIn, renew, idleShield, recruit stamp, the swipe, fedex, startup and bait quests; getPowerCreep(name))
 │   mybasecreep.ts   MyBaseCreep: the contract MyCreep and MyPowerCreep share (intents, action wrappers, home/birth rooms, walkTo/walkRoom) and the shared helper bodies
 │   intents.ts       Intents: the per-tick record (a Creep's tick.intents) with the can*() checks and set*() records every layer uses
 │   enemy.ts         enemyOf(creep) / enemiesIn(room): EnemyCreep/EnemyPowerCreep by id in a tobj.ts Registry
 │   fedexquest.ts    the fedex quest for any MyBaseCreep (MyPowerCreep.questFedex, recruited by Startup): energy from a room's storage to another room's stores
 │   regen.ts         sources under PWR_REGEN_SOURCE: regenLevel / sourceWork, which size the srcers and the spawnminer of a regenerated source
 │   baitquest.ts     the bait quest for a power creep with PWR_SHIELD (MyPowerCreep.questBait, the Bait mission): bait range, shield, fortify, hop, renew/heal/reload trips
 │   renewbank.ts     renewing at a power bank (MyPowerCreep.renewDue / runRenew, every power creep's renew trip): ahead of the trip to the power spawn the highway rooms nearer than it are searched for a bank, intel first, then the radar; bankReport(here, spawnRoom) on the console
 │   newroomquest.ts  the newroom quest for an operator power creep (MyPowerCreep.questNewroom; a newroom_<creep> quest flag, placed by Startup's operator or by hand): enable, regen, operate spawn/extensions, haul, generate ops, renew trips
 │   operatequest.ts  the operate quest for a power creep in a mature room (MyPowerCreep.questOperate; an operate_<creep> quest flag): enable, operate factory (for the FactoryPlan) and reacting labs, ops
 │   swipe.ts         the swipe quest for any MyBaseCreep (Swiper job and Furiosa): targets (structures and ruins), skip list, deliver home, nomNearby
 ├─ spawn.ts        SpawnDaemon + energyDef + combatCarrier (CARRY/MOVE body that speeds up when shot); spawnold.ts supplies findSpawns/buildBody body table
 ├─ creep.role.ts   dispatch: creep name "asrc3" -> role "asrc" -> Creep.prototype.roleAsrc()
 │   creep.ts > creep.role.ts > creep.move.ts > creep.carry.ts > creep.harvest/build/repair.ts (mixins); creep.t is the creep's MyCreep, and creep.move.ts walks through t.walkTo, so a 2017 role's walk gets its job's WalkOptions
 │   role.*.ts (@injecter(Creep)) add roleXxx/afterXxx; the 2017 ones extend the creep.work -> creep.heal chain and are imported last, so they win a collision
 ├─ strat.ts        NullStrat/ClaimedStrat per room (also processes); registerStrat/setRoomStrat override via Memory.rooms[x].strat (strat.thor.ts: ThorStrat)
 ├─ metastruct.ts   base templates + flag-driven planning + construction upkeep + maxHits + spot lookup
 │   ├─ metaboot.ts     boot layout of a room without a hub: Meta_spawnsrc (flag on the spawn; spawn, tower, extensions around a no-MOVE miner's spot beside a source), Meta_dumper (flag on the storage; ctrl spots on the walk from it to the controller); either flag put on the source / controller is moved by the planner to the tile it picks (flee for the storage); Meta_boost (flag on the middle of a 3x3: one lab that boosts, terminal, 2nd tower, roads); the ramparts of Meta_spawnsrc and Meta_boost are repaired to 100k at most (`kBootRampHits`); fleePath, placeExtns, placeBoost, layoutBoot; placeWhite (a child flag coloured WHITE is moved by flee from the genesis flag, the room it needs from its class's `placeRadius`/`placeWall`, and recoloured) and placeBestExtn (the extna/extnb/extnc child flag whose flee is shortest less its radius; genesis PURPLE or the console)
 │   ├─ metakraken.ts   Meta_kraken: the Kraken mission's wall graffiti (the teamKraken mask as constructed walls at 1000 hits)
 │   ├─ metactrlwall.ts Meta_ctrlwall: ClaimedRemote's ring of 8000-hit walls on the tiles beside the controller, one of them the door
 │   ├─ metaetc.ts      Meta_etc: structures adopted by hand; the etc_<genesis> flag is a pointer and its secondary colour a command (YELLOW every site of ours, BLUE what is under the flag, RED forget all), saves itself, draws a line from the flag to each
 │   ├─ metabubble.ts   Meta_bubble: the rampart shell around a base (3 out from a structure, 5 from a spawn), planned by a generator 1 CPU a tick (MetaCtor.resume); the bubble child flag's secondary colour is the planning state (GREY idle, WHITE planning)
 │   ├─ entrances.ts    roomEntrances(room): the runs of adjacent exit tiles per edge, entranceTiles/entranceMiddle/roomExitTiles/edgeRange
 │   │   (MetaStructure.walkAvoid(): pocket tiles a meta names, which the Rewalker charges 25 for; the hub names its shovel spot, so walks reach the terminal by its open side)
 │   ├─ metatraffic.ts  road planner: metas declare traffic nodes (trafficRoots/trafficLeaves: a road between every two roots and from every root to every leaf, MetaManager.nodeTraffic) and traffic() src/dest entries, MetaManager plans the room's roads; the shared road weights (2:3:6)
 │   └─ roadplan.ts     room-to-room road planner on those weights (RoadPlanner): Remote legs, Startup's road, the Experiment service
 ├─ struct.link/tower/lab/terminal/container/controller/observer  structure logic and prototype helpers
 ├─ Rewalker.ts     movement engine (matrix.ts is dead); walkTo/planWalk take a WalkOptions (ignoreSK, chaseRepath: the fighters' coin-toss replan while the target is in the room within 25, stayInRoom: a walk inside one room is searched in that room alone, set by Toxic, averse: plan round armed hostiles, closed within 3 of a ranged / 1 of a melee one, set by Vulture and Skvulture with averse.ts's averseStep/averseHold for the flee) from MyBaseCreep.walkOptions(); every room matrix cached per tick under one composed key (matrixKey: <room>[SK][|avert|flee[K]][+danger]); planBetween for a walk between two points, walkDest/walkSteps/walkingTo to read a creep's stored walk
 ├─ staging.ts / heal.ts / suppress.ts / labplan.ts / routewatch.ts   shared mission helpers (routewatch: guarded route rooms, hold, decoys (toxics, or a power creep on the bait quest), the gate for creeps on the road; Swipe and Startup)
 ├─ cache.ts / debug.ts / roomobj.ts / lib.ts / shed.ts   infrastructure
 ├─ reactor.ts      Season 11 helpers: sectorCore, findReactors, thoriumMineral; defines the season globals as undefined off-season (main.ts imports it first)
 ├─ season12.ts     Season 12: the terminal node types and globals (undefined where the server has none), terminalNode / nodeRuin / nodeDownFor, terminalConnected, sideRooms, reachableOrders, isNpcUser; console season12(), npcUser() (season12/api.md)
 ├─ ms.npcsell.ts   NpcSell service: commodities to the NPC traders' buy orders over the terminal network
 ├─ labcentral.ts   LabCentral service: one task (a split or a reaction) per lab room toward one goal product from the pooled stock, and the share declarations that feed it
 ├─ factoryplan.ts  FactoryPlan service: the factory's product chooser (plan, makeable step, produce) and the shovel's orders (load / out); factoryOperator / factoryWantsOperate for the operate quest
 ├─ focus.ts        Balance's energy concentration as the Hub and the hub creep read it: focusCoast (the focus never coasts, a supporter as Balance says), focusFill (a supporter's terminal fill), focusRole; Memory.balance.focus, ignored 50 ticks stale
 ├─ energybuy.ts    buyEnergy(room, floor): a room's energy kept over a floor by a standing bid and deals (Startup's home room); buyPlanStock: a startup-plan room's energy and boost up to their `stock`
 ├─ optboost.ts     the boost pad: room config (Memory.rooms[x].optboost), runPad (lab claim), optBoostTake/optBoost for Upgrader, Ctrl, Pioneer
 ├─ objecthack.ts / roomhack.ts   invaderHarvested(sourceId) / invaderGoal(room): one number from the engine's raw object / room table (an Object.prototype Symbol getter, as markethack); nothing of the table kept; they throw when the trick fails or the id/room is not in sight
 ├─ market.ts       prices and their tracking (MarketTracker daemon); marketcfg.ts the shared blacklist/suspect state and room market plans; stockrules.ts the per-resource thresholds and the plans (kPlans: standard, startup)
 │   ├─ marketwatch.ts   MarketWatch daemon: pump suspects from the daily history, outlier-order watch, blacklist resolution
 │   └─ ms.trader.ts     Trader service: the dry-run paper trader with its scenarios
 └─ intel.ts / radar.ts / deposit.ts                      intel and radar are live; deposit only registers
```

Docs: [missions-and-jobs](docs/missions-and-jobs.md),
[spawning](docs/spawning.md), [creep-roles](docs/creep-roles.md),
[metastruct](docs/metastruct.md), [room-and-structures](docs/room-and-structures.md),
[movement](docs/movement.md), [memory-layout](docs/memory-layout.md).

## Live creep roles

Base-room roles laid by `GlobalRespawn`/`Hub` (legacy `roleXxx` methods behind
the `job.role.ts` bridge): `startup`/`reboot` (`role.bootstrap.ts`), `worker`
(`role.worker.ts`; `job.worker.ts` adds the XLH2O build boost for a worker the Hub marked), `hauler` (`role.hauler.ts`), `hub`
(`role.hub.ts`), `asrc`/`bsrc` (`role.src.ts`; the next one laid is sized to its source's PWR_REGEN_SOURCE level, 10 WORK at level 2); and pure jobs `ctrl`
(`job.ctrl.ts`: ctrl spot, fill to one upgrade's worth then upgrade, the
`carry` nudge when empty; in the focus room, with the Hub's `ctrlBoosts` set, one lab boost a life, `labBoost`), `upgrader`
(`job.upgrader.ts`, only while RCL < 8 and storage >= 100k energy, or the Hub's `reserve`, or one whatever the storage holds while a `Startup` of the room runs; laid only from a full pool; takes a boost pad's boost where the room is configured, as do `pioneer` and, while its `Hub` is at RCL7 or under (`Hub.ctrlBoost`), `ctrl`: `optboost.ts`),
`ctrlhauler` (`job.ctrlhauler.ts`; none for a ctrl container retired at RCL8 (kept beside the link through RCL7) once the ctrl link stands, and a living one recycles then), `spawnminer` (`job.spawnminer.ts`: the WORK/CARRY miner of a `spawnsrc`
meta, hatched onto its spot by the spawn beside it, renews itself, fills
spawn, extensions and tower, drop-mines into its container; a bigger one
replaces it as the room's capacity grows, 9 WORK once its source is under a level 2 regen), `hubminer` (`job.hubminer.ts`, drop-mines
the `min` meta's mineral, never thorium), `chemist` (`job.chemist.ts`: tends labs, boosts and the nuker; laid only while `Chemist.work` finds it something to do, an idle one lives out its life by the terminal), `hubminecart` (`job.hubminecart.ts`, a
Chemist that empties that container), `shovel` (`job.shovel.ts`: stands on the
hub meta's `shovel` spot and carries what the room's `FactoryPlan` orders between
the factory and the storage or terminal, renews at the spawn beside it, recycles
after 300 idle ticks).

Mission jobs (`job.*.ts`, no `roleXxx` method): `harvester`, `trucker`,
`reserver` (`Remote`; the harvester lays its own container site); `upkeep`
(`ClaimedRemote`: harvest until full, upgrade until empty); `graffiti`
(`Kraken`, and `ClaimedRemote` for its controller wall: a four-part pioneer); `paver`
(`PaveAll`); `claimer`, `pioneer` (the largest body the home room builds; renews at the mission room's spawn while it has no boost on it), `fedex` (both at spawn priority -1, behind the home room's own eggs) (`Startup`, `Xfer`, `XferStartup`;
a fedex in a room with no container hands its load to the creeps that take it,
`donate`); `scout`, `guard`, `mini`, `wolf` wherever a mission wants vision or
a fight (a guard or wolf egg with `memory.size` gets that level and waits for a pool that holds it, `JobRole.sizedSpawn`: the Farm family's `defense.ts` lays them so, and may take over another mission's idle ones (never a `RaidPolice` guard); `RaidPolice` lays sized guards and a scout that follow its moving target, and behind its first guard `raven`s (`job.raven.ts`: a guard with no HEAL part, RANGED_ATTACK and MOVE pairs with TOUGH from spare capacity; heals nobody and retreats to the mission's healer); no mini against armed hostiles since Dec 2026); `micro`, `pup` and `coyote` (`suppress.ts`: the micro first, then a one-ATTACK pup and up to two sized coyotes until the unarmed enemies in a farm or hub are down within 500 ticks); `toxic` (bait-and-trap mini, `Once Toxic <room>`, and `Swipe`'s decoy
for a guarded route room, `memory.troom`); `swiper` and `konmari` (`Swipe`;
the swiper's body is `spawn.ts`'s combat carrier); `vulture` (`Farm`/`Remote`/`ClaimedRemote` `scavenge`: a
combat carrier of `memory.size` pairs that carries a fight's dropped energy and tombstones home on averse walks, waits
50 ticks in the room with nothing to take, then recycles); `razer` (`Raze`); `declaimer` (`Declaim`);
`canopener` and `looter` (`Loot`); `chaos` (`Nidoran`); `bulldozer`
(`Bulldoze`); `skhunter`, `skvulture`, `skharvester`, `sktrucker`, `prospector`
(`SkFarm`; the prospector also for `Reactor`); `crow` (`Capture`); `wickone`, `wicktwo`,
`wickthree` and `ballerina` (`AssaultOne`/`AssaultTwo`/`AssaultThree`); `coredrillone`, `coredrillthree`,
`corecleaner` and `coresweeper` (`InvaderCoreOne`/`InvaderCoreThree`); Season 11 only: `warboy`, `warrunner`,
`immortan` (`Reactor`/`ReactorDepot`), `thoreater`, `cleanup` (`Thormine`),
`usurper` (`StealReactor`). Bodies, flee rules and quirks of each are in
[docs/creep-roles.md](docs/creep-roles.md) and the file headers. Everything
else with a `roleXxx` method is loaded but no job spawns it.

## Conventions that code depends on

- Creep name = `role` + integer; role = first word lowercased. `roleXxx` /
  `afterXxx` methods are found by `_.camelCase`.
- Method prefixes: `task*` persistent and self-restarting via `checkId`/
  `checkFlag` into `memory.task`; `go*` one intent, optional move; `idle*` no
  move. Return `TaskRet`: truthy string while busy, `false` when done.
  `Task2Ret` (`"again"|"start"|"wait"|false`) in the job layer.
- Intents (`intents.ts`): check `this.intents.canWork()`/`canAttack()`/
  `canRange()`/`canMove()`/`canTransfer()`/... before deciding on an action
  (skip the target picking too), and record after a successful one with
  `setWork(target)`/`setAttack`/`setRange`/`setMove(dir)`/`setTransfer`/... The CLAIM actions share the `claim` slot
  (`canClaim`/`setClaim`).
  A work intent also records the energy it spends (`setWork(target,
  workEnergyOf(creep, "build"|"repair"|"upgrade"|"harvest", target))`,
  negative for a harvest) and a transfer the energy it sends
  (`setTransfer(target, amount)`, `transferEnergyOf`); `MyCreep.nextEnergy`
  is the store's energy less both, `nextFree` the room that leaves, and
  `receive(() => giver.transfer(...))` hands energy into a creep sized to
  `nextFree` (`donatable()` answers it).
  The wrapper actions on `MyCreep`/`MyPowerCreep` record by themselves and
  refuse nothing. No `moveTo`/`moveByPath`: walks go through the Rewalker.
- Prototype extension: `@extender` (class extends the game class), `@injecter(Klass)`,
  `lib.merge(Klass, Mixin)`, or direct `Klass.prototype.x =`. Later merges win.
- Registries by decorator: `@register`/`@registerAs` (jobs, missions), `@daemon`,
  `@registerMeta`. Mission module must be `ms.<lowercase>.ts`.
- Swamp hop (`MyCreep.idleSwampHop`, call it in `after()` ahead of any
  nom: `this.idleSwampHop() || c.idleNom()`): about to step onto swamp, the
  creep drops its load (energy; the largest stack with an armed hostile in
  the room) so the step is weightless. `MyCreep.before()`, the first thing
  `run()` calls, picks the pile up next tick and shadows `creep.store` /
  `creep.carry` with the load already aboard (`fakeStore`), so the job runs
  every tick and never sees the empty store; a step onto more swamp on that
  tick is cancelled (two ticks a swamp tile). Guards and measurements in
  docs/creep-roles.md. Used by fedex, pioneer, skvulture, sktrucker (and
  looter), prospector.
- Energy sharing (`MyCreep.sharePull`, from `run()`): a `worker`,
  `upgrader` or `ctrl` that worked this tick and is at most half full
  takes a third of the gap from the adjacent creep whose `shareable` is
  true and holds over 12 x the giver's WORK parts more energy, both counted
  at `nextEnergy` (the giver's transfer intent, through `receive`, so once
  a tick per giver). `shareable` is false by default; worker,
  upgrader, srcers, spawnminer, harvester, skharvester and paver say true
  while their transfer slot is free. Details in docs/creep-roles.md.
- A one-tile miner idle on a full container asks for work:
  `idleSite(creep)` -> `MetaManager.requestSite` places the nearest planned
  site in build range (srcers, Harvester, Spawnminer; docs/metastruct.md).
- `obj.tick` (per tick) and `obj.cache` (tens of ticks) on Room/RoomObject;
  `Memory` only for what must survive a global reset.
- Bare module names (`import 'strat'`, `require('role.x')`); every `src/`
  basename must be unique; no subdirectories.
- Three coding styles coexist (2017 standard-style task chains, TypeScript since Nov 2026; 2019 TS decorators;
  2022 TS jobs). New behaviour goes in the 2022 style; see
  [docs/conventions-and-styles.md](docs/conventions-and-styles.md) including a
  legacy-role -> job migration recipe.
- `@task` persists a job method's arguments in `memory.task2` and resumes it
  each tick; it was a no-op until Oct 2026 and most former uses are the
  no-op `@taskbroken` (re-enters `start()` every tick). Move a job to the fixed
  `@task` deliberately (docs/known-issues.md).
- `nJobs(ctor, n)` / `nCreeps` keep a TTL *sum* of `(n-1) x 1500`, which is
  ~`2n-1` creeps at steady state, not `n` (`n = 1` is "replace as it dies");
  `paceNJobs(ctor, n)` is a head count (one egg per `1500/(n+1)` ticks while
  under `n`). Pick by what the mission means.

## Build & deploy

`npm install`; copy `blank_credentials.js` to `credentials.js` (gitignored).
`npx gulp season` compiles and pushes to the seasonal server, `deploy` = MMO
(`shard2`), `ptr` = PTR, `watch*` = on change. `npx gulp decodeStack --stack
"process:60:50"` maps stack tokens to `.ts` lines; `npx gulp console` and
`consoleTail` reach the live console from the shell (next section). Never run
`gulp fetch` casually (overwrites `src/*.js` from the server). `gulp
sim`/`swc`/`plus` push `src/*.js`, which no longer exists: dead. There is no test
suite: `npx gulp compile` (TypeScript plus the module-cycle check) and
watching the live game are the checks. `gulp consoleLog` is `consoleTail`
for 60 s; `gulp market`/`money` are 2017 MMO API probes. `npx gulp survey
--room E5N5 --range 5` and `npx gulp worldMap` read rooms over the HTTP
API without vision, before a spawn is placed too, and `npx gulp seasonInfo`
prints the season's chronicle posts and feature flags (`season-tools.js`,
[season12/tooling.md](season12/tooling.md)). Details:
[docs/build-and-deploy.md](docs/build-and-deploy.md).

## Console from the shell (for Claude)

Two gulp tasks reach the live game console without the web client, so game
state can be inspected, and changed, from this terminal. Implementation:
`console-tools.js` (auth is `credentials.token`). Both default to the season
world and its `shardSeason` shard; `SCREEPS_WORLD=season|ptr|mmo` and
`SCREEPS_SHARD` pick another.

```
npx gulp console --cmd "Game.time"                  # send one expression, print that tick's console output, exit
echo 'JSON.stringify(Memory.missions)' | npx gulp console    # expression on stdin (no quoting fights)
npx gulp consoleTail                                # stream to stdout + logs/console-<world>.log until Ctrl+C
SCREEPS_CONSOLE_SECONDS=30 npx gulp consoleTail     # ...or stop after 30 s
npx gulp room --room W25S5                          # every object in a room, vision or not (--json for the raw response, --map for the room drawn as text)
```

How to read the output:

- Locations are translated back to `src/` with `sourcemaps/`: `process:60:50`
  in a stack trace prints as `src/process.ts:90:18`, and the `file:line#func`
  prefix that `debug.ts` `log`/`dlog`/`warn` put on every line prints as
  `src/mission.ts:316#nCreeps`. The maps are from the last `gulp compile`, so
  push after editing `src/` before trusting line numbers.
- Command results are the lines starting with `< `. The game stringifies
  results, so wrap objects in `JSON.stringify(...)` or `[object Object]` comes
  back. The log lines above the result are the same tick's `console.log`
  output, so a quiet expression still shows what the loop printed that tick.
- HTML the console emits (room links, colours) is stripped.
  `SCREEPS_CONSOLE_RAW=1` prints the server text untouched.
- `consoleTail` lines carry `HH:MM:SS [shard]`. The file is appended to and
  rotates to `.1.log` ... `.5.log` at 5 MiB (`SCREEPS_LOG_MAX_BYTES`,
  `SCREEPS_LOG_KEEP`). `logs/` is gitignored.
- `SCREEPS_CONSOLE_TIMEOUT` (seconds to wait for a result, default 30); the
  task exits 1 on timeout, which usually means the script is not running on
  that shard.

Recipe for iterating on game state:

1. Ask with `npx gulp console --cmd "..."`. The expression runs inside the
   game VM at the start of the next tick with full access: `Memory.creeps.hauler0`,
   `getService('Hub W25S7').status()`, `lsProcess()`, or anything in
   [docs/console-operations.md](docs/console-operations.md). Assignments and
   calls take effect in the live game, so treat anything that is not a read
   as a change and check with the user before the destructive helpers.
2. To watch behaviour over several ticks, run `consoleTail` in the background
   and read the log, or run it in the foreground with `SCREEPS_CONSOLE_SECONDS`,
   or sample with console calls from a background shell loop (foreground
   sleeps over a few seconds are blocked by the tool).
3. After changing code, a push forces a global reset. A running tail survives
   the reset and reconnects if the websocket drops.

Quoting: PowerShell wants double quotes and no `$`; bash wants single quotes;
anything needing both kinds of quote goes through stdin. `VAR=value npx gulp
...` is bash syntax; in PowerShell set `$env:VAR = value` on the line before.
Expressions over about 1k characters are silently dropped: wrap long probes
in an IIFE and keep them short.

Debugging patterns that worked:

- Results only: `echo '<expr>' | npx gulp console 2>&1 | grep "^< "`.
  **No `< ` line means the expression threw** (typically a null deref such as
  `getService(x).status()` after that mission was killed). Rerun null-safe, or
  drop the grep and `| tail -5` to see the tick's output.
- Rates and movement: sample in a loop; calls land ~2 ticks apart; include
  `Game.time` in the result. Measure before theorising.
- Any module is requirable by bare name in the console, so verify code right
  after a push: `require("job.warboy").Warboy.body`,
  `require("spawnold").buildBody(Object.values(Game.spawns),{body:"immortan"},{maxRCL:8})`.
- Push and check in one line: `npx gulp deploy 2>&1 | grep -i "error\|Committed"`.
  `Committed` = pushed; a TS error fails the `compile` series (`tsErrors`
  task, since 4 Nov 2026) so nothing is pushed and the line is absent. The
  exit status of a pipeline is the last command's, so test the gulp output,
  not `$?`, when chaining a push after a compile. `npx gulp compile`
  compiles without pushing.
- Every push is a global reset: module-level state (memo `Map`s, constants
  edited in-game) is rebuilt from source, `Memory` (creep memory included)
  survives. Pushes are rate limited (the `RateLimiting: (N/240 ...)` counter in
  the output), so batch edits rather than pushing per line.
- The log lines above the result are greppable by their `file:line#func` tag,
  e.g. `| grep "#runGenesis"` shows the planned `mem:` JSON after a YELLOW.
- Multi-statement probes: wrap in an IIFE and return `JSON.stringify(...)`.
- `Game.creeps.x.debug = N` stores an expiry tick; writing a small number into
  `Memory.creeps.x.debug` directly is already expired.
- A creep that moves when `require('mycreep').getMyCreep(name).run()` is called
  from the console but never on its own means its mission is not being run:
  check `Memory.missions[m].hatch` (a hatched creep stuck there) and
  `require('process').Process.all()`.
- Bash heredocs holding big Python edit scripts with mixed quotes fail to parse
  in Git Bash; write the script to the scratchpad with Write and run
  `python -I <path>`.

## Console essentials

Room names below are placeholders.

```js
scheduleService('GlobalRespawn')      // persists in Memory; replayed by Service.boot()
spawnService('Swipe W5N8 W6N8')       // runs only until the next global reset
getService('Hub W25S7')               // = Service.getType; null once killed
getService('Hub W25S7').status()      // every mission: row, egg/hatch/creep counts, mission specifics
getService('Hub W25S7').layEgg('hauler')   // one extra egg (lowercased job class); nJobs never culls it
getService('Remote W27S9 W26S8').windDown()  // purge eggs, run creeps to death, kill + deschedule
getService('Thorhub W29S7').evolve('Hub W29S7')  // reschedule under new args, moving every egg/creep; kills the old one
getService('ReactorDepot W25S7').pause()     // Reactor and Capture missions: lay nothing, purge eggs, keep the mission; resume() undoes it
require('process').Service.getType('GlobalRespawn').kill()   // stops it now, stays scheduled
Game.creeps.asrc0.debug = 500; Memory.debug = true           // per-creep / global dlog
Game.flags.genesis.setColor(COLOR_ORANGE, COLOR_YELLOW)      // plan metas; GREEN commits
Game.rooms.W25S7.createFlag(30, 29, 'reactor_Port', COLOR_GREY, COLOR_GREY)  // child flag, then YELLOW, check log, GREEN
createFlagAt('W30S4', 25, 25, 'Loot', COLOR_ORANGE, COLOR_CYAN)   // any room, vision or not; genesis passes run blind too
Memory.creeps.hub1.fillTerminal = 50000       // hub creep fills the terminal from storage to this energy, ignoring storageBalance
getService('Thormine W29S4').teardownEnabled = true   // teardown gate (see the Thormine row)
Game.rooms.W25S7.findStructs(STRUCTURE_OBSERVER)[0].observeMax('W40S7')  // observe any room, range be damned (struct.observer.ts)
scheduleService('InvaderCore W25S6 W25S7')    // stronghold: evolves into InvaderCoreOne for a level 1 core, InvaderCoreThree for a level 3; status() shows eta, targets, loot
getService('SkFarm W25S6 W25S7').harvesting = false   // no skharvester/sktrucker eggs (persisted; = true restores)
getService('SkFarm W25S6 W25S7').invaderless = true   // background-radar the sector's 8 keeper rooms; no skharvesters while a core there is live
getService('LabPlan W25S7').add('XZHO2', 3000)   // lab targets: add(res, quota) appends, remove, setQuota, reset, replan; status() shows chain stocks
getService('LabPlan E6N7').split('GO', 500)   // reverse reaction by hand: split GO down to 500 ahead of the plan (split(null) cancels); not while LabCentral holds a task for the room
scheduleService('LabCentral'); getService('LabCentral').status()   // one lab task a room toward goal (default 'GH2O'), share declarations written; split('ZH', true/false/null), hold = true, goal = null
getService('Hub E6N7').ctrlBoosts = ['GH2O', 'GH']   // the ctrl may take these lab boosts while the room is Balance's focus, best first; GH only while no GH2O is being made of it (one name too; null = off, the default); status() shows ctrlBoosts:GH2O(on)
getService('Balance').addRoom('W25S7'); getService('Balance').boosts()   // balancer rooms; boost stocks
scheduleService('FactoryPlan W3N4'); getService('FactoryPlan W3N4').status()   // factory chooser: making/toward, the shovel's load and out orders, plan stock, totals; add('composite') / remove(res) / reset() edit the plan; mineralFloor = n
scheduleService('McDuck'); createFlagAt('W3N4', 28, 19, 'McDuck', COLOR_RED, COLOR_RED); createFlagAt('W3N4', 18, 11, 'operate_McDuck', COLOR_GREY, COLOR_GREY)   // a power creep operates the room's factory and labs; the quest flag's tile is where it waits by the hub
market(); market('H')                 // price tracker: bid/ask now, mid, slow per resource; one resource with its history slots
stockRules(); stockRule('H', {glut: 60000}); stockRule('H', null)   // merged stock rules (overrides and kRules starred) with each terminal room's band; override fields; drop the override; stockRules('ts') prints overrides as table lines
suspects(); blacklist(); blacklist('Taki', 'XKH2O')   // pump suspects with evidence; blacklist entries; blacklist a player on a resource for 8 days (blacklist('Taki', null) clears)
traderReport(); traderReport('vg15', 20); getService('Trader').reset()   // ledgers per variant (vg15, vg10, live); with the last 20 fills; start the paper ledgers over
getService('Trader').status()          // per room and ruled resource: stock, band and multipliers, cap/floor, candidate or why none (status('vg10') for that variant)
require('intel').RoomIntel.get('W24S8').centerPos     // room centre (findRoomCenter), cached in intel.center; recenter() redoes it
getService('Swipe W6N2 W3N4').resume()   // undo windDown() before the mission has killed itself
scheduleService('Declaim W4N3 W3N4')    // declaimers attack the controller together until the room has no owner; status() shows the timer, the CLAIM needed and what it lays or why not
scheduleService('ClaimedRemote W4N1 W5N1')    // Remote with the room claimed: claimer, then an upkeep below RCL2 or 3000 ticks from a downgrade; status() shows rcl and downgrade
createFlagAt('W4N1', 14, 4, 'Kraken', COLOR_RED, COLOR_RED); scheduleService('Kraken W4N1 W5N1')   // wall graffiti, top left corner on the flag; move the flag to move it; getService('Kraken W4N1 W5N1').show = true draws the plan
getService('Capture W5N6').setParent('InvaderCoreThree W5N6 W3N4')   // any mission: wind down when that mission winds down or is gone (status() shows parent:[...]); setParent(null) clears
season12(); season12('E10N10'); npcUser('Raider')   // Season 12: nodes in sight, terminals cut off, the order book by room and our reach (one room's orders); add an NPC owner name
scheduleService('NpcSell'); getService('NpcSell').dry = true; getService('NpcSell').status()   // the sale to NPC traders: look first, then dry = null; hold(res), allow(res), keep(res, n), buy(res, stock, maxPrice), floor = price
layoutHome('Port'); layoutHome('Port', 'Home', true)   // hub layout around the spawn that stands: genesis + hub_ (turned onto the spawn) + asrc_/bsrc_/ctrl_; third argument true = dry; then YELLOW, GREEN; then the WHITE cap_ flag its output names, and YELLOW, GREEN again once that flag has moved
layoutBoot('W5N1', 'Dawn', 24, 39); placeExtns('Dawn', 7)   // boot layout: genesis + dumper_/spawnsrc_/bsrc_ flags (YELLOW, GREEN), then extna fields by flee from the spawnminer (YELLOW, GREEN again)
getService('Startup W5N1 W3N4').recruit = 'Furiosa'   // a power creep as fedex for the room (null releases); status() shows recruit:Furiosa[<doing>; trips hauled]
require('renewbank').bankReport('W5N1', 'W3N4')   // the power banks a power creep in W5N1 would renew at rather than walk to W3N4's power spawn (rooms, the ticks to live it sets out under, decay), and how stale the highway rooms are
getService('Startup W5N1 W3N4').operator = 'Lilith'   // a power creep as the room's operator: the mission keeps the quest flag newroom_Lilith on the controller (null removes it), the Lilith service runs it; status() shows operator:Lilith[<doing>; casts ops hauled]
scheduleService('Lilith'); createFlagAt('W3N4', 30, 19, 'Lilith', COLOR_RED, COLOR_RED); createFlagAt('W5N1', 11, 15, 'newroom_Lilith', COLOR_GREY, COLOR_GREY)   // a power creep's service, its parent flag (pins the home power spawn room) and a quest flag by hand
scheduleService('Bait W5N3 W3N4 Pilot'); getService('Bait W5N3 W3N4 Pilot').pause()   // power creep Pilot baits W5N3's armed hostiles from W3N4's power spawn; resume(); windDown() walks it home and releases it
Game.flags.hub_Dawn.setColor(COLOR_GREY, COLOR_WHITE)   // WHITE child: moved by flee from the genesis flag (room from Meta_hub.placeRadius), colour back next tick; then YELLOW, GREEN as usual
replanMetas('W5N1', 'extn')   // replan the saved metas named extn* from their child flags and save; every plan drops tiles on terrain walls and room edges (pruneTerrain; a class with static wallRoads keeps its wall roads)
placeBestExtn('Dawn', 2); Game.flags.Dawn.setColor(COLOR_ORANGE, COLOR_PURPLE)   // the best next extension field(s) as GREY child flags (console: n of them; PURPLE genesis: one); then YELLOW, GREEN
getService('Startup W5N1 W3N4').keep = true   // no automatic wind-down at RCL4 with a terminal (null = off); status() shows keep
placeBoost('Dawn'); getService('Startup W5N1 W3N4').boost = 'XGH2O'   // boost pad: boost_<genesis> child flag by flee (YELLOW, GREEN), then the switch (null = off); boostRoles, creditFloor = n
marketPlan(); marketPlan('W5N1', 'startup'); stockRule('XGH2O', {stock: 5000}, 'startup')   // market plans per room (null = standard); a plan's rule patch
getService('Balance').share('W5N1', 'startup'); getService('Balance').shares()   // share pass opt-in (preset or {want, give}), unshare(room)
getService('Hub W5N1').coast = 6; getService('Startup W5N1 W3N4').lean = true   // Hub: from RCL6 a small ctrl and no upgraders or ctrlhaulers (null = off); Startup: one pioneer, one fedex, no harvesters, guard only against an enemy in the room (null = off)
rampCap('W5N1', 500000); rampCap('W5N1'); rampCap('W5N1', null)   // ceiling on what the room's ramparts and walls are repaired to (Memory.rooms[x].rampCap, read by ClaimedStrat.maxHits); at or under their hits it pauses the repair; read; lift
getService('Hub W5N1').reserve = 30000   // storage energy banked before the controller gets the rest: full-size ctrls from there, one upgrader per 30k (null = the stock 150k / 100k)
getService('Hub W5N1').ctrls = 2; getService('Startup W5N1 W3N4').fedexes = 6; getService('Startup W5N1 W3N4').homeFloor = 0   // Ctrl head count on a dumper's spots (null = by stock); fedex head count (null = own rule); home energy floor kept by buying (0 = never)
createFlagAt('W3N4', 25, 25, 'bubble_Play', COLOR_GREY, COLOR_GREY); Game.flags.Play.setColor(COLOR_ORANGE, COLOR_YELLOW)   // bubble: GREY child + YELLOW genesis starts it (WHITE while planning, saves itself, GREY when done); BLUE replans
require('metabubble').Meta_bubble.status('bubble_Play')   // what the bubble planner is doing
createFlagAt('W3N4', 46, 44, 'etc_Play', COLOR_GREY, COLOR_BLUE)   // etc meta: BLUE adopts what is under the flag, Game.flags.etc_Play.setColor(COLOR_GREY, COLOR_YELLOW) every site of ours in the room, COLOR_RED forgets all; the flag goes GREY when done
(rw => [rw.getRoute('W3N4', 'W6N2'), rw._getRoomCost('W5N3')])(require('Rewalker').defaultRewalker())   // defaultRewalker is a function; route and cost of a room (Memory.Rewalker.rooms[x].cost holds blind costs); rw._routes.clear() + delete Memory.creeps.x._walk re-plans after a cost change
```

Genesis flags reset themselves to CYAN (secondary `4`) when a command is done.
Remove a stuck egg: `delete Memory.creeps.warboy0` and `_.pull` it from
`Memory.missions[m].eggs`.

More in [docs/console-operations.md](docs/console-operations.md), including the
destructive `wipe`/`worldWipe`/`scalp`/`purgeWalls` helpers.

## Seasons

- Season 12 (terminal nodes, live from 1 Dec 2026): [season12/](season12/README.md).
  The mechanics the code encodes are in [season12/rules.md](season12/rules.md)
  ("What the engine does") and [season12/api.md](season12/api.md).
- Season 11 (thorium and reactors, ended 1 Nov 2026):
  [season11/README.md](season11/README.md), with the mechanics that used to
  be listed here.
- General API facts learned in a season stay true: `transfer` with no
  amount is `ERR_FULL` unless the whole load fits, so pass
  `min(carried, getFreeCapacity)`; `pickup` has no amount; only `withdraw`
  can be limited. A safe mode blocks every action of ours in the room,
  healing included.

## Memory keys you will touch

`Memory.scheduler.services`, `Memory.missions[name]`, `Memory.creeps[name]`
(`nest`, `home`, `task`, `task2`, `_walk`, `rewalksk`, `size`, a worker's `wboost`/`norenew`, the vultures' `vid`/`vkind`/`vwait`/`vdone`/`vtrips`), `Memory.powerCreeps[name]` (`home`, `birth`, `recruit`, `rbank` the power bank a renew trip is committed to, the quests' `fedexq`/`startq`/`baitq`/`opq`), `Memory.rooms[x].{intel, meta,
links, labs, spots, containers}`, `Memory.intel`, `Memory.flags[genesis].newer`,
`Memory.spawns[name]` (spawn telemetry, `spawnload.ts`; read it with
`spawnLoads()`), `Memory.labload[room]` (lab telemetry, `labload.ts`; read it with `labLoads()`), `Memory.Rewalker.rooms[x].{sk, cost}` (what blind walks know of
keeper tiles and route costs, written by `Rewalker.gatherIntel` from `strat.init`),
`Memory.labplan[room]` (the plan, the current product, a split's `reverse`/`split`/`force`), `Memory.labcentral` (LabCentral's goal, tasks by room, split overrides), `Memory.rooms[x].labs.reverse` (the labs run their plan backwards), `Memory.factoryplan[room]` (the factory plan: console plan, mineral floor, operator note, totals), `Memory.balance` (`share`, `shared`: the share pass), `Memory.energybuy[room]`, `Memory.planbuy[room][res]` (a startup-plan room's buying), `Memory.rooms[x].optboost` (a boost pad's config), `Memory.rooms[x].upgraderAsk` (a Startup's ask for an upgrader), `Memory.rooms[x].armedAt` (last tick an armed non-keeper creep was seen, strat.init), `Memory.missions[m].def` (the Farm family's defence event, `defense.ts`)
(the buy order and totals of a room held over an energy floor), `Memory.market` (prices),
`Memory.marketcfg` (rule overrides, room market plans and plan patches, suspects, blacklist), `Memory.trader`
(paper ledgers), `Memory.npcsell` (the NPC sale: switches, pending deals, totals), `Memory.season12.npc` (NPC owner names added from the console), `Memory.debug`. Shapes in
[docs/memory-layout.md](docs/memory-layout.md).

## Known traps (full list in docs/known-issues.md)

- `GlobalRespawn` uses the spawn named `Home`, else the first spawn in
  `Game.spawns`, else (the spawn destroyed) the first room of ours; with
  neither it throws every tick.
- A fresh world's `Memory` is `{}`: the engine makes `Memory.rooms` only
  through `room.memory`, and code that reads `Memory.rooms[x]` directly
  throws before that. main.ts `ensureMemory` makes the top-level keys at
  load; a new top-level key needs its own guard.
- `shed.run` skips `strat.init` for every room while the bucket is under
  `500 - Game.cpu.limit` (400 on a season): the hostile lists are then
  empty (main.ts `stratDefaults`), not current. A global reset costs about
  94 CPU, the whole of a season tick.
- A hub must be planned with its spawn tile on the spawn that stands (the
  first spawn of a respawn is placed by hand): planned anywhere else it
  wants a second spawn at RCL1, and `makeSite`'s `purge` would destroy the
  unplanned one to make room. `layoutHome` turns the hub onto the spawn,
  and `removeDestroy` refuses a room's last spawn (30 Nov 2026).
- Season 12's terminal node is an unowned `Structure` with 2M hits on a
  terrain wall: anything that picks targets among structures that are
  "not ours" picks it unless told not to (`isNode`). It can be shot but
  not dismantled, repaired or destroyed. The razer, the chaos, the wicks
  and `blockHits` skip it; a new attack job must too.
- `terminal.send` and `Game.market.deal` return `ERR_NO_PATH` on Season 12
  between rooms the node network does not join; ask `terminalConnected`
  first (`Balance.cutOff`, `NpcSell`). The two rooms' own nodes do not
  count, and rooms that share a side always connect.
- `afterWorker` exists in both `role.worker.ts` (wins) and `role.mason.ts`.
- `Game.terminals`/`Game.storages`/`Game.ncreeps` are referenced but never
  defined (dead paths only).
- `room.turtle` / `room.wallMax` do not exist; `taskTurtle*` in live roles
  degrade silently.
- Hardcoded MMO rooms (`W29N11`, `W21N15`, ...) and username `deft-code`
  remain in dead code and `routes.isHostile`/`controller.reservable`.
- `MetaMem.retire` is per tile, not per structure: a meta that plans two
  structures on one tile in turn (the dumper's container, then its storage)
  cannot retire the first; `Meta_dumper.findSite` stops offering it instead.
- `MetaManager.purge(STRUCTURE_EXTRACTOR)` destroys a built extractor no meta
  claims, the first time a meta's extractor site hits `ERR_RCL_NOT_ENOUGH`.
  Plan `min`/`reactor` on the tile the extractor already occupies.
- Strongholds: the melee defenders walk their ramparts and hit one tile
  out from any of them, so a walk must stay two tiles off the bunker while
  the core stands (`Rewalker.applyRampartReach`; one hit on top of three
  towers strips a wick's TOUGH parts and it dies). The towers refill from
  the core when empty and fire only at the hostile nearest the core. Once
  the core is gone the towers and defenders do nothing, the defenders keep
  their tiles, and the core's ruin lasts until the stronghold collapses.
- A base layout can seal its own exit (two extensions in the only terrain
  gap did, in Season 11); `findRoute` still routes through it, so
  `Rewalker._search` falls back to an unrestricted search when the
  route-restricted one is exhausted (logged `Rewalker route ... dead ends`).
- `room.enemies` includes Source Keepers and unarmed scouts; `room.hostiles` is
  the armed subset. Gate spawning on `hostiles`, and filter `creep.keeper` for
  anything walking through an SK room.
- Creep names (`role` + integer) are reused the moment a creep dies, across
  missions. Key any per-creep state that outlives the creep by `id`, never by
  name.
- `terminal.send` to a terminal in a room we unclaimed returns OK and the
  resources vanish: structures there stay `my` but `isActive()` is false.
  Filter on `isActive()` before sending or balancing.
- If every creep of one mission freezes while others move, the mission's
  process fell out of the run table (a throw escaping `runRow`); `lsProcess`
  still shows it with a row. A push rebuilds the table.
- The Rewalker prices rooms by ownership, towers and keepers, never by the
  creeps in them: an armed player creep in a reserved room costs nothing until
  one of ours dies there (`_checkMurder`, +20 for 2000 ticks). A mission that
  walks civilians through foreign rooms watches its route itself
  (`routewatch.ts`, used by `Swipe` and `Startup`: radar + hold + toxic decoy).
- The kraken's inside opens only through the gaps of its top row. With
  terrain above those gaps (W4N1's flag at 14,4) the finished shell seals
  it, and the walls in the middle of the head can never be repaired:
  `Kraken.seal` counts them apart (`sealed:n`) and nothing is sent to them.
- `attackController` works on our own controller: 300 ticks off the
  downgrade timer per CLAIM part and no upgrades for 1000 ticks
  (`upgradeBlocked`). A reserver left over when its room was claimed did
  that in W5N2; `Reserver.reserve` now stands down on a controller of ours,
  and `ClaimedRemote` lays no upkeep while the block outlasts the walk from home (50 ticks a room)
  (`status()` shows `blocked:n`).
- `walkRoom` is not a target: it ends within 20 of the room's middle in
  whatever corner the creep comes in by, and that can be a pocket the real
  target is reached from only by leaving again (W3N4's west exit). The
  walk to the target then leads back out, and a `walkRoom` there used to
  turn the creep round, flipping it on the border for good. Walk to the
  target itself from wherever the creep is when it is known (`runRenew`,
  the bait quest's trips); `walkRoom` now holds a stored walk whose
  destination is in the room it is asked for.
- `new SomeJob("name")` for a creep with no `Memory.creeps` entry throws on
  its first memory read; probe body plans through `require("spawn")`
  helpers or `getMyCreep(existingName)` instead.

## Legacy and orphans

`team.ts`/`team.egg.ts` (flag teams), `spawnold.run`, `room.keeper.ts`,
`planner.ts`, `struct.terminal.run`, `matrix.ts`,
and 30-odd 2017 `role.*.ts` mixins are loaded but not driven.
`FindRoute.ts`, `PriorityQueue.ts`, `history.ts`, `memprof.ts`, `memhack.ts`,
`profiler.ts`, `role.ts`, `role.legacy.ts`, `role.recycle.ts`, `server.ts`,
`stack.ts`, and the root `hacking.js`/`markethack.js` are not imported at all.
Status of every file: [docs/file-inventory.md](docs/file-inventory.md); what the
legacy systems did: [docs/legacy-systems.md](docs/legacy-systems.md).

## Working on this repo

- Before changing a function, check `docs/file-inventory.md` for whether it is
  live, reachable, dead, or orphaned; grep alone will mislead you.
- Prefer adding a `job.*.ts` class over extending a 2017 `role.*.ts` mixin. Keep role
  methods on `Creep.prototype` until a Task2 port exists.
- Keep `main.ts` import order: the 2019 `role.*.ts` modules before the 2017
  mixins (`creep.attack` ... `role.zombiefarmer`, which win a collision), and
  `process.Service.boot()` after every `@register`.
- A TypeScript error or a require cycle fails `gulp compile`, and with it
  `deploy`/`season`/`ptr`, before anything is pushed (`tsErrors` and
  `cycles` tasks); `distjs/` is still written. `npx gulp compile` alone
  runs both checks.
- When you change what a mission or job does, update its row here and in
  `docs/missions-and-jobs.md`, `docs/creep-roles.md` and
  `docs/file-inventory.md`. Do not write live game state (rooms, schedules,
  dates, results) into this file; it goes stale within days. History that
  explains a design belongs in the relevant `docs/*-design.md`.
- `spike/` plus `tsconfig.spike.json` is the compile-only prototype of
  [docs/tcreep-design.md](docs/tcreep-design.md). Nothing imports it and
  `gulp` never sees it. Since `src/tobj.ts`, `src/tstruct.ts` and
  `src/tcreep.ts` exist (Oct-Nov 2026) the spike's own copies are shadowed
  by `tsconfig.spike.json`'s path order and `npx tsc -p tsconfig.spike.json`
  no longer passes; the shipped wrappers (Appendix D of the design doc)
  supersede it. `node spike/surface.js` still reports the member surface.
- A season's designs, recon and status go in `season<N>/`, not in `docs/`
  (which describes the code) and not here.
- **Deploy only from `master` in the main checkout.** A push replaces the
  whole code on the server, so a push from a worktree or a feature branch
  silently drops every other session's work from the shard. Work in a
  worktree goes as far as `npx gulp compile`; once it is ready to deploy,
  merge it to `master` and run `gulp season`/`deploy`/`ptr` from there, so
  what runs on a shard is always one known commit line. A new worktree gets
  `credentials.js` from `.worktreeinclude`; `node_modules/` it must link to
  the main checkout's or install itself.
- Commit messages: five-word subjects; commit only when asked or at the
  milestones of an unattended run.

## Docs index

| doc | when to read |
|---|---|
| [docs/runtime-tick.md](docs/runtime-tick.md) | anything about "what runs when", CPU, process rows |
| [docs/missions-and-jobs.md](docs/missions-and-jobs.md) | adding/changing missions or jobs, egg lifecycle, every mission's command string and rules |
| [docs/spawning.md](docs/spawning.md) | bodies, spawn selection, priorities, naming |
| [docs/creep-roles.md](docs/creep-roles.md) | role dispatch, mixin chain, task conventions, role tables |
| [docs/metastruct.md](docs/metastruct.md) | base layouts, genesis flag protocol, construction order, maxHits, traffic (roads) |
| [docs/traffic-design.md](docs/traffic-design.md) | why and how roads are a MetaManager service: entries, the planner, replan triggers, decisions taken |
| [docs/hub-design.md](docs/hub-design.md) | the hub creep's planned refactor: a per-tick snapshot and two first-truthy-wins chains of named rungs |
| [docs/balance-design.md](docs/balance-design.md) | how `Balance` moves thorium, minerals and energy between terminals and the lab idle ladder |
| [docs/room-and-structures.md](docs/room-and-structures.md) | strat, towers, links, labs, factory, terminal, intel |
| [docs/movement.md](docs/movement.md) | Rewalker, route costs, xy packing |
| [docs/conventions-and-styles.md](docs/conventions-and-styles.md) | the three eras, decorators, naming, migration recipe |
| [docs/memory-layout.md](docs/memory-layout.md) | every `Memory` key and shape |
| [docs/legacy-systems.md](docs/legacy-systems.md) | teams, keeper/planner, market, radar, power creeps, orphans |
| [docs/file-inventory.md](docs/file-inventory.md) | status of every file |
| [docs/known-issues.md](docs/known-issues.md) | latent bugs and hardcoded state |
| [docs/console-operations.md](docs/console-operations.md) | in-game console commands |
| [docs/build-and-deploy.md](docs/build-and-deploy.md) | gulp tasks, sourcemaps, credentials |
| [docs/boost-mechanics.md](docs/boost-mechanics.md) | how a boost ends (renew, death, recycle, unboost), the lab cooldown cap, and why the pad does not unboost |
| [season12/](season12/README.md) | Season 12: rules, API, world recon, strategy, lab plan, launch checklist, tooling, the Discord plan |
| [season11/README.md](season11/README.md) | Season 11's mechanics and where its code lives |
| [docs/tcreep-design.md](docs/tcreep-design.md) | the wrapper-class migration: `TCreep`/`TStruct` design, retirement, coexistence path, per-file plan |
