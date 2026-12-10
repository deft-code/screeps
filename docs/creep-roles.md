# Creep Roles: Dispatch, Mixin Chain, and Task Conventions

The 2017-2020 creep behaviour lives as methods merged onto `Creep.prototype`.
The 2022 job system reaches it through `JobRole.start()` -> `creep.run()` and
`creep.after()`. See [missions-and-jobs.md](missions-and-jobs.md) for the outer
loop.

## Dispatch (`src/creep.role.ts`)

```
CreepRole.run():   role = _.camelCase('role ' + this.role)   // 'asrc' -> 'roleAsrc'
                   (this[role] || this.roleUndefined).apply(this)
                   accumulate memory.cpu; dlog per-creep CPU
CreepRole.after(): _.camelCase('after ' + this.role) if it exists
```

`this.role` is the first word of the creep name. `run()` refuses spawning
creeps. `roleUndefined` logs `Missing Role!` and returns `false`.

## The wrappers (Nov 2026)

Every creep and power creep has a wrapper class on `TAnyCreep`
(`tanycreep.ts`): `MyCreep` (`mycreep.ts`, by name, there from the egg on),
`EnemyCreep` (`tcreep.ts`, by id, through `enemy.ts`), and `MyPowerCreep` /
`EnemyPowerCreep` (`powercreep.ts`). `c` is the game object this tick or
null and every reader has a null-safe default. `MyCreep` and `MyPowerCreep`
share the `MyBaseCreep` contract (`mybasecreep.ts`): per-tick `intents`
(`intents.ts`: `canWork()`/`canAttack()`/`canRange()`/`canMove()`/... checks
before an action, `setWork`/`setAttack`/`setMove(dir)`/... records after),
action wrappers that record on `OK` and refuse nothing, `homeName`/
`birthName`, `walkTo`/`walkRoom`. A MyCreep's intents are its Creep's
`tick.intents`, the record the legacy chain below reads and writes through
the same helpers, so new jobs may mix `this.withdraw(...)` with legacy
`this.c.goWithdraw(...)`. Full description: [tcreep-design.md](tcreep-design.md)
Appendix D. The legacy chain on `Creep.prototype` is unchanged:

## The mixin chain

TypeScript classes each `extends` the previous one for typing, but at runtime
`@injecter(Creep)` copies each class's *own* prototype methods straight onto
`Creep.prototype` (see [conventions-and-styles.md](conventions-and-styles.md)).

```
Creep
 ├─ CreepExtra   (creep.ts)      @extender  partsByType, activeByType, info/fullInfo (bodyInfo), hostile/assault, weight, bodyCost, spawnTime, hurts, toString(link)
 └─ CreepRole    (creep.role.ts) @injecter  run/after dispatch, home/team/teamRoom/atTeam/atHome, checkMem/checkId/checkFlag, taskTask, boosts (taskNeedBoost/taskBoost*), nearSpawn, idleImmortal (renew at an adjacent spawn when the pool is full, never a boosted creep; stores memory.ecap on first call and stops renewing once room capacity exceeds it)
     └─ CreepMove    (creep.move.ts)    moveDir/movePos/moveNear/moveRange/moveTarget (Rewalker), moveRoom, taskMoveRoom, taskMoveFlag, moveSpot, fleeHostiles/idleFlee (optional maxRooms lets a flight cross an exit on Rewalker matrices, never into a hostile-claimed room), idleRetreat, actionHospital, moveBump
         └─ CreepCarry  (creep.carry.ts)  transfer/withdraw/pickup families: idleTransfer*, taskTransfer*, goTransfer, idleWithdrawExtra, idleRecharge, taskRecharge(Limit), taskWithdraw*, goWithdraw, idleNom/idleNomNom, taskPickup*, goPickup, taskDrop
             └─ CreepHarvest (creep.harvest.ts)  goHarvest
                 └─ CreepBuild (creep.build.ts)  idleBuild, taskBuildOrdered/Structs/Sites/..., goBuild (builds from buildRange: 3, 2 within 3 of the edge, 1 within 2)
                     └─ CreepRepair (creep.repair.ts)  idleRepairAny, taskRepairOrdered (repairScale, repairPick), taskRepair, goRepair; exports repairable()
                         ├─ SrcerExtra  (role.src.ts)     roleAsrc/roleBsrc, afterAsrc/afterBsrc
                         └─ RoleMason   (role.mason.ts)   roleMason (+ a stray afterWorker)
             ├─ CreepHub    (role.hub.ts)     roleHub/afterHub
             ├─ CreepShunt  (role.shunt.ts)   roleCore/roleAux, structAtSpot, nearSpawn
             ├─ CapRole     (role.cap.ts)     roleCap/afterCap
             ├─ RoleMineral (role.mineral.ts) roleMineral
             └─ RoleDepositFarmer (role.depositfarmer.ts)

Legacy mixins (2017, TypeScript since Nov 2026): the chain CreepWork -> CreepOldRepair -> CreepAttack -> CreepDismantle -> CreepHeal, each @injecter(Creep), imported by main.ts after the TS roles so they overwrite on collision:
 creep.attack.ts  goAttack/goRangedAttack/goMassAttack/idleAttack/taskAttack...
 creep.dismantle.ts  goDismantle/taskDismantle(Any)/idleDismantle
 creep.heal.ts    goHeal/goRangedHeal/idleHeal
 creep.oldrepair.ts  idleRepairRoad, taskRepairWall, taskTurtleMode/Prep/Turtle

### Repair order (`taskRepairOrdered`, creep.repair.ts, Oct 2026)

Worker, Mason, Farmer, Cart, Bootstrap and Paver repair through
`taskRepairOrdered`, one task at a time (Oct 2026: the random-order
`taskRepairHurt`/`taskRepairRemote`/`taskRepairStructs` are gone):

1. The most damaged (lowest hits / hitsMax) of our own structures that do
   not decay (spawn, extension, tower, storage, link, ...): they only lose
   hits to attack, so they go first and are made whole (the task's cap is
   hitsMax, whatever a retired tile's meta says). Foreign structures, an
   invader core included, are never repaired.
2. Otherwise the nearest of the worse half of the decaying structures on
   the repair scale (`repairPick`: every finite `repairScale`, ramparts and
   walls only while within `kWaveBand` (100k) hits of the lowest of them, so
   the shell rises in waves; sorted, the lower half kept rounding up, then `Rewalker.planWalk` to repair range
   picks the cheapest walk among them and stores it; with no walk to any of
   them the same among the better half, so what is walled in does not
   starve what can be reached; the lowest scale when no walk is found at
   all). `repairScale` is `hits / room.maxHits(struct)`, with ramparts and walls
   read `kRampartBias` (0.1) lower so they win ties and near-ties. Left
   out: anything at or over its `maxHits` (or with none), a road or
   container still above the `wear` fraction of its ceiling
   (`taskRepairOrdered(wear = kWearFraction)`, half; the Paver falls back
   to `taskRepairOrdered(1)`, anything under its ceiling, when the default
   finds nothing and there is nothing to build): repair restores up to the creep's power a tick at 1
   energy per 100 hits, so letting the wear build up makes each intent
   count (until Oct 2026 the road gate was one tick of the creep's repair,
   which with 8-16 WORK workers excluded every plain road above 3400 of
   5000 for good). A road's `maxHits` is its own
   terrain ceiling (5k plain, 25k swamp, 750k wall; `roadFullHits`), not
   the flat `ROAD_HITS`, which until Oct 2026 read every swamp road as over
   its ceiling and left them to decay.
3. The task repairs up to `kRepairChunk` (100k) above where the structure
   started, never past `maxHits` (`taskRepair` keeps the bound in the task
   memory), then the pick is made again.

Examples (max in brackets): a road at 2,500 [5,000] is 0.50, a container
at 120k [250k] is 0.48, a rampart at 600k [1M] is 0.60 - 0.1 = 0.50, and a
swamp road at 20k [25k] is 0.80: the worse half is the container and one of
the tied pair (the shuffle breaks the tie), and whichever of those two is
the shorter walk is repaired first; the swamp road waits until it is in
the worse half. A rampart at 1.2M
[1M] is never touched, however low the ramparts around it read. A road at
4,200 [5,000] is above half and waits; at 2,500 it joins the scale at 0.50.
Five ramparts at 0.9 and one at 0.3 [1M]: the worse half is the 0.3 one
and two of the 0.9 ones, and the nearest of those three is taken, so the
0.3 one is not necessarily first; over a few tasks they all come up and
even out. Thirty ramparts under 2.5k and one at 1.2M [20M], with fifty worn
roads: the 1.2M one is out of the wave until the rest reach 1.1M (until
Nov 2026 the roads made the worse half big enough to hold it, and W3N4's
worker1, refilling beside it, took it every time). With hurt
extensions present the lowest one is made whole first, then the next.

Until Oct 2026 a task ran to `hits + 100k` whatever `maxHits` said and the
pick always found the lowest rampart again, so ramparts climbed for ever
(66M in W25S7 against a 20M max) while roads waited.
 creep.work.ts    idleEmergencyUpgrade, idleUpgrade, taskUpgrade(Room), goUpgradeController, taskReserve, idleHarvest, taskHarvestSpots, taskHarvest, taskCampSrc(s)
                  (taskHarvest remembers task.spot but adopts the current tile when bumped onto another source-adjacent one, so farmers do not walk back and re-bump)
 role.*.ts (36 legacy files, each `extends CreepHeal`)  roleXxx/afterXxx and role-private task helpers
```

## Live roles on the current build

Spawned by `GlobalRespawn` -> `JobRole`/`JobCreep` -> these prototype methods:

| Creep name prefix | Job class | Method | File | Behaviour |
|---|---|---|---|---|
| `startup` | `Startup` | `roleStartup` -> `roleBootstrap` | `role.bootstrap.ts` | Generalist: emergency upgrade, harvest from source spots, fill towers/extensions/spawns, build towers, turtle repairs, build/repair ordered, upgrade, camp sources. Until RCL2 it only upgrades once the spawn pool is full (the pool comes first since 1 Dec 2026; only in a room we own; in an unowned room every upgrade task returns false and it falls through to building and repairing). Within 6 of our controller, with a hauler in the room, no storage and no site but roads, it takes from the container within 4 of the controller or a pile within 5 and upgrades (`ctrlFeed`, 1 Dec 2026). Spawn, extension and container sites come before `taskBuildOrdered`'s roads. `after`: nom, recharge, transfer extra, build/repair/upgrade when over half full (below RCL3 only a non-road site in reach), harvest. `taskHarvest` gives a source up when the creep is within 3 of it and every tile beside it holds another creep. |
| `reboot` | `Reboot` | `roleReboot` -> `roleBootstrap` | `role.reboot.ts` | Same as startup; exists to spawn from whatever energy is available when the room has no creeps. |
| `pioneer` | `Pioneer` | `rolePioneer` -> `roleBootstrap` | `role.bootstrap.ts` | Same as startup, laid by the `Startup <room>` mission (not GlobalRespawn): spawned outside the mission room and homed on it, so `atHome`/`home` point at the assisted room. Its `after()` (nom, recharge, harvest) runs only in the mission room or a room with an exit into it (`Pioneer.nearMission`), so it walks out empty and unfatigued and leaves carrying energy in to the fedexes. Also sent before the claim to build the planned roads/containers (`Startup.canPioneerEarly`). Shot down to no WORK part (`Pioneer.crippled`) it waits by a tower of ours in the mission room, else beside a creep of ours there with HEAL, else recycles at the room's spawn, else suicides, so the mission's pioneer slot is not held by a creep that cannot work. Upgrading (`taskUpgrade` -> `goUpgradeController`) it walks on to a parking tile (`Creep.upgradePark`: within 3 of the controller, no road or structure, not a ctrl spot, no creep; nearest first, kept in `memory.upark`), as the `upgrader` job does, so the first tiles in range stay open for the creeps behind. In a room whose optboost config lists `pioneer` (Startup's `boost`, 13 Nov 2026) its tick starts with the renew, then `optBoostTake` (over 1400 ticks to live, lab loaded for all its WORK; no unboosting); a pioneer with any boosted part is never renewed (neither on arrival nor under 250 ticks to live) and works on to its end, so one boosted after its arrival renew lives one boosted life; see missions-and-jobs.md "Boost pad". |
| `graffiti` | `Graffiti` | `roleGraffiti` -> `roleBootstrap` | `role.bootstrap.ts` | A pioneer with the fixed body WORK, CARRY, MOVE, MOVE, laid by `Kraken <room>` while a planned wall is missing or under 1000 hits: harvests in the mission room, builds the wall sites the upkeep places (1 energy each), repairs them to the meta's 1000 hits, upgrades with nothing else to do. `ClaimedRemote` lays one the same way while a wall of its controller ring (`Meta_ctrlwall`, 8000 hits) is missing or under its hits. |
| `upkeep` | `Upkeep` | Task2 `start()` | `job.upkeep.ts` | `ClaimedRemote`'s controller keeper, WORK, CARRY, MOVE, MOVE: in the mission room harvests until full, then upgrades until empty (`memory.upspend`), for its whole life. Every source dry: upgrades with what it has, else withdraws from a container, else waits at the source back first. Flees armed hostiles; noms energy beside it while filling, in the mission room only. |
| `vulture` | `Vulture` | Task2 `init()` (`decide`) | `job.vulture.ts` | The scavenger of a `Farm`/`Remote`/`ClaimedRemote` room (15 Nov 2026, `Farm.scavenge`): a combat carrier of `memory.size` CARRY + MOVE pairs sized from `lootEstimate`. Walks averse to every armed hostile but Source Keepers (Rewalker `WalkOptions.averse`, `averse.ts`): never within 3 of a ranged or 1 of a melee one, flees from 4 / 2 to 6 / 4, picks its target again on a fresh plan within 5 / 3. Picks the nearest-by-path energy pile worth its steps (piles beside sources too), else the tombstone that decays first; empties tombstones of anything. Full: home storage (`unloadHome`), then out again. Nothing left: home, unload, `recycleAt` the spawn it came from; empty with nothing to take it waits 50 ticks in the room first (out of every ring). Swamp hop and `idleNom` outside home. |
| `skvulture` | `Skvulture` | Task2 `init()` (`decide`) | `job.skvulture.ts` | `SkFarm`'s scavenger; since 15 Nov 2026 averse to every armed hostile, Source Keepers included (the same walk mode and `averseStep` flee, replacing its `idleFlee` to 5); a target or a hunter inside a live keeper's rings is waited for out of every ring (`averseHold`). Details in missions-and-jobs.md. |
| `worker` | `Worker` | `roleWorker` | `role.worker.ts` | Build towers, turtle mode, build ordered, repair ordered, turtle prep/turtle, upgrade when storage > 10k or no storage; otherwise recharge (harvest fallback). `after`: idle nom/recharge/build/repair/upgrade, then `idleImmortal` when beside a spawn. |
| `ctrl` | `Ctrl` | Task2 `start()` (no `roleCtrl`; `role.ctrl.ts` deleted Nov 2026) | `job.ctrl.ts` | Sit on the `ctrl` spot (within 3 of the controller without one; where the metas give several, `ctrl`, `ctrl2`, ... of a `Meta_dumper`, the first no other ctrl creep of the mission holds, kept in `memory.ctrlspot`), then every tick fill before upgrading: under one full-power upgrade's energy (WORK parts, 15 at RCL8) it withdraws from an adjacent store (storage, else the one used last, kept on the heap, else the fullest; never towers/extensions/spawns; with no store holding energy it picks up an energy pile within reach, which is where the fedex quest drops a load before a dumper's containers stand), and when empty nudges `carry.energy` so the same tick's upgrade passes the API gate (the engine runs withdraw before upgrade). No boosts, except at a boost pad (13 Nov 2026): where the room's optboost config lists `ctrl` (Startup's default) and while the creep's mission asks for it (`ctrlBoost(room)`: `Hub` at RCL7 and under, no other mission), `optBoost` first thing takes the pad's boost while young. Labs there are never drawn from. No `after`; the container on the spot is planned by `Meta_ctrl` and retired at RCL6 to decay ([metastruct.md](metastruct.md)). |
| `spawnminer` | `Spawnminer` | Task2 `start()` | `job.spawnminer.ts` | The miner of a `Meta_spawnsrc`: WORK and CARRY only (2W 2C at 300 energy, 5W 1C at 550, 6W 4C from 800), hatched by the meta's spawn straight onto the meta's spot (`spawnDirections`), never moves. Each tick: renews at the spawn (whenever the whole `floor(600/parts)` bonus fits; with a replacement on the way only under 150 TTL); one transfer to the spawn, then the extensions beside it, then the tower (tower first with armed hostiles in the room), topping up from the pile, tombstone or container under it; harvests (overflow lands in the container); builds the container on its tile (lays the site) and our sites beside it, and repairs the container, once nothing waits to be filled. `Spawnminer.keep` (Hub): an egg when there is no miner (not while a creep of ours on the spot, a Startup harvester, mines with more WORK than the room can yet give a miner, up to 5), and one more when the room's capacity affords a bigger body (the WORK cap is 6, or what empties its source under PWR_REGEN_SOURCE, `Spawnminer.maxWork` / `regen.ts`: 9W 4C at level 2, so the first regen seen on the source brings the bigger miner); on the last tick of a miner's spawning the spawn recycles whoever of ours stands on the spot (suicide if refused). `donatable()` 0. |
| `shovel` | `Shovel` | Task2 `start()` | `job.shovel.ts` | The factory's loader: CARRY x 20 and one MOVE, hatched onto the hub meta's `shovel` spot (beside storage, terminal and factory) by the spawn beside it, self-renewing there. One withdraw or transfer a tick from the room's `FactoryPlan` orders: a component the factory is short of goes in, the plan's `out` list comes out (finished targets and leveled commodities to the terminal, the rest to the storage). Laid by Hub while the plan has work; recycles after 300 idle ticks. Replaced the 2020 `role.shovel.ts` on 19 Nov 2026 (which also fed the power spawn and balanced energy). |
| `chemist` | `Chemist` | Task2 `start()` | `job.chemist.ts` | The lab tender, 10 CARRY 5 MOVE: spawn priority 3 and laid 150 ticks before the last one dies (`Hub`: `nJobs(Chemist, want * 1.1)`), kept while the room's stock can run the labs' reaction; drains and reaps labs, fills claimed boost labs and reaction inputs, ghodium to the nuker, gathers stray minerals, a startup room's terminal energy to the storage. Laid by `Hub` only while `Chemist.work` finds one of those duties doable (a boost claim, a lab to drain or reap, a reaction with both inputs stocked, G for the nuker, 100+ strays, terminal energy over its band), held 300 ticks after the last (Dec 2026); an idle one lives out its life by the terminal. |
| `hauler` | `Hauler` | `roleHauler` | `role.hauler.ts` | Fill towers, then extensions/spawns (`taskTransferPool`), pick up drops, drain src containers / terminal surplus, distribute to labs/nuker/power spawn/sink containers, dump minerals to terminal/storage; in a room with no storage and nowhere else for a load of half its capacity or more, `feedCtrl` (1 Dec 2026) carries it to the ctrl creep and drops it beside it, and the hauler leaves the piles within 2 of that creep alone. `GlobalRespawn`'s haulers are built from the whole capacity while it is under 800 (`job.hauler.ts`). `after`: idle nom/recharge, then `idleImmortal` when beside a spawn. |
| `hub` | `Hub` | `roleHub` | `role.hub.ts` | Stationary on the `hub` spot: a per-tick rung ladder (transfer side, then withdraw side; the refactor into a snapshot and two rung chains is planned in [hub-design.md](hub-design.md)) that shuttles energy among storage, terminal, hub link, and adjacent spawn/tower using `storageBalance` and `hubNeed`; with an empty hand and nothing else to do, move non-energy stock from storage into the terminal while the terminal holds under 150k non-energy, under 5k of that resource and under 180k in all (minerals in hand go to the terminal first, or to the storage while the terminal is past 180k total); a supporter of `Balance`'s energy concentration fills its terminal with energy from the storage to `focusFill` (focus.ts) as with `memory.fillTerminal`, which wins; the withdraw side's last rung takes a hand of the terminal's largest mineral stock, thorium excepted (the depot reads it from the terminal), while the terminal is past 185k total (`withdrawTerminalMineral`, 21 Oct 2026). `after`: renew in place (`idleImmortal`). |
| (any upgrading creep) | | `goUpgradeController(ctrl, true)` | `creep.work.ts` | `upgradePark`: walks on to a parking tile within 3 of the controller with no road, structure, ctrl spot or creep on it, the nearest by walk (one `planWalk` over every free tile; by range until 12 Nov 2026, which sent W5N1's worker to a walled-off swamp tile for good). A tile the walk to fails for is forgotten and the creep closes in on the controller instead. `idleRepairAny` keeps its target only while it is under the room's `maxHits` for it (it ran walls up for as long as the creep stood in range). |
| `upgrader` | `Upgrader` | Task2 `start()` (no `roleUpgrader` call) | `job.upgrader.ts` | Surplus sink, laid while RCL < 8 and storage holds >= 100k energy (storage energy / 100k, so 150k = 1.5; the Hub's `reserve = n` replaces the 100k; at least one whatever the storage holds while a `Startup` of the room runs, `askUpgrader`, 14 Nov 2026, drawing from containers and piles while the storage is low; priority -1; only from a pool holding min(capacity, 4000), the body being sized from the energy on hand): `taskRecharge` from storage/links/containers, then `goUpgradeController`. `after`: `idleNom` + `idleRecharge`. In a room whose optboost config lists `upgrader` (Startup's `boost`, 13 Nov 2026) `optBoost` runs first: the pad's boost while over 1400 ticks to live and the lab is loaded for all its WORK; `taskRecharge` never draws on labs in such a room. `role.upgrader.ts` is the unported original. |
| `asrc`, `bsrc` | `Srcer` | `roleAsrc`/`roleBsrc` | `role.src.ts` | Static miner on the meta spot (body level = the PWR_REGEN_SOURCE level its source runs under, `Srcer.regenLvl` / `regen.ts`: 6 WORK, 8 at level 1, 10 at level 2; the living one is not replaced for it): harvest, fill adjacent extensions/spawn, manage the source link mode (`src`/`dump`/`pause`), sip from container/link when recharging. `after`: idle build/repair. |

With the ctrl link and the hub's taking the RCL5 pair (Dec 2026, docs/metastruct.md Link order) the srcers have no link
until RCL6 (asrc) or RCL7 (bsrc) and work as below RCL5: the container under them and the
haulers (`mylink()` finds none, so nothing sets a link mode); the ctrl creep and the upgraders
draw from the ctrl link beside the controller (`pickSource`, `taskRecharge`/`idleRecharge`),
haulers leave the ctrl link alone while anything else holds energy, and the ctrlhauler is not
laid for the ctrl container retired at RCL8 once the ctrl link stands (a living one recycles).

Guards and wolves of the Farm family are sized by `defense.ts` (`memory.size` = the body level:
RANGED_ATTACK parts for a guard, ATTACK + MOVE pairs for a wolf; `JobRole.sizedSpawn` waits for a
pool that holds the whole body), and a guard or wolf of any mission may be taken over by a Farm,
Remote or ClaimedRemote fighting within 3 rooms while it is idle in its own room (in sight, no enemy
creep or invader core, no armed creep for 50 ticks)
(`Mission.donateCreep`; it stays with the new mission, and retreats to that mission's home).
No mini is laid against armed hostiles any more. A `raven` (`job.raven.ts`) is a guard without the
HEAL part, laid by `RaidPolice` behind its first guard: RANGED_ATTACK and MOVE pairs (`memory.size`
of them) with TOUGH from spare capacity. It runs the guard's logic but heals nobody, and hurt past
the guard's retreat rule it goes to stand beside the mission's healer in its room (the guard, which
heals an adjacent friendly while it shoots), else home to the towers. While a `RaidPolice <home>` runs, the Farm family
of that home lays none: its guards (sized the same way, from the home room's spawns) serve every
remote of the home, follow the mission's target room as it moves (the guard's arena is the
mission's `roomName`), wait at the border while `memory.gather` is set, and are never recruited.

Everything else with a `roleXxx` method is loaded but not spawned by any job.
To bring one back, write a `Job*` class ([missions-and-jobs.md](missions-and-jobs.md)).

| Prefix | File | Notes |
|---|---|---|
| `cap` | `role.cap.ts` | Extension filler around `Meta_cap`. |
| `core`, `aux` | `role.shunt.ts` | Link/storage shunt (pre-hub design). |
| `mason` | `role.mason.ts` | Boosted wall/rampart repairer. |
| `mineral`, `minecart` | `role.mineral.ts`, `role.minecart.ts` | Extractor miner and its hauler. |
| `depositfarmer` | `role.depositfarmer.ts` | Highway deposit farming (needs the dead radar/deposit pipeline). |
| `harvester`, `harvestaga`, `miner`, `srcer`, `coresrc`, `auxsrc` | 2017 mixins | Older source miners; `srcer` (159 lines) is the pre-meta static miner. |
| `trucker`, `truckaga`, `collector`, `cart`, `farmer`, `zombiefarmer`, `dropper` | 2017 mixins | Remote-mining logistics for the flag team system. |
| `upgrader`, `paver`, `reserver`, `claimer`, `scout`, `manual`, `recycle` | 2017 mixins / `.ts` | Utility roles. `role.recycle.ts` is not imported at all. `paver`, `reserver`, `claimer`, `scout` have Task2 job ports (`job.*.ts`) that the missions use instead. The 2017 `declaimer` (`role.declaimer.ts`, one MOVE and every CLAIM the room afforded) was deleted on 18 Nov 2026 for the `Declaimer` job (`job.declaimer.ts`, the `Declaim` mission): equal MOVE and CLAIM, MOVE in front, and a squad that fires on one tick. |
| `guard`, `mini`, `tower`, `wolf`, `micro`, `defender`, `medic`, `caboose`, `archer`, `rambo`, `ram`, `bulldozer`, `opener`, `cleaner`, `stomper`, `drain`, `chemist`, `power` | 2017 mixins | Combat, siege, lab, and power roles. `role.power.ts` has hardcoded MMO room `W29N11`. |

## Task and return conventions (legacy layer)

Method prefixes are a contract, not decoration:

- `roleXxx()` / `afterXxx()`: entry points. `after` runs once per tick after
  the role and is for opportunistic zero-cost actions on the way past.
- `taskXxx()`: chooses a target, records it with `checkId(name, obj)` /
  `checkFlag(name, flag)` into `memory.task = {task, id|flag, first, ...}` and
  performs the action, moving if needed. Returns a truthy string while busy or
  `false` when done/impossible. `taskTask()` replays `memory.task` by calling
  `_.camelCase('task ' + memory.task.task)` with no arguments; each `taskXxx`
  therefore must accept `undefined` and fall back to `checkId(name, undefined)`
  to reload its target from memory.
- `goXxx(target, move=true)`: perform one intent now; move toward it on
  `ERR_NOT_IN_RANGE` only when `move` is true. Returns `'success'`/a string or
  `false`. Sets `this.intents.<kind>` so later `idle*` calls do not double-book
  the same intent type (`melee`, `range`, `transfer`, `withdraw`, `pickup`, `move`).
- `idleXxx()`: `goXxx(..., false)` variants used from `after`.
- Return type is `TaskRet` (`src/Tasker.ts`): `false` | `'done'` | `'role'` |
  `'again'` | any other string means "busy, stop". `run()` warns on `'done'` or
  `'again'`.
- Chains are written as `a() || b() || c()`; ordering is priority.

## Where creeps stand: spots

`room.getSpot(name)` (room.ts) checks `Memory.rooms[x].spots[name]` first, then
`room.meta.getSpot(name)` (metastruct points: `hub`, `shovel`, `ctrl`,
`asrc`/`bsrc`, `mineral`, `tripod`). `moveSpot()` walks to
`getSpot(memory.spot || role)`. `hub`, `shovel`, `ctrl`, `asrc`, `bsrc`, `core`,
and `aux` are all spot-parked roles.

## Team and home (legacy fields still used)

`creep.team` (creep.role.ts) now fabricates a transient `Flag` object at the
mission room centre, so legacy code that does `this.moveRoom(this.team)` or
`this.atTeam` keeps working without real flags. `creep.home` is
`memory.home` (set by the spawner) or the team room.

## Energy sharing (`MyCreep.sharePull`, Dec 2026)

A pile-up of workers or upgraders where only one reaches the energy
shares it out. `MyCreep.run()` ends with `sharePull()` for a creep whose
`pullsShare()` says yes (`worker`, `upgrader`, `ctrl`): on a tick it has
worked (its work slot taken: build, repair, upgrade...), not withdrawn or
picked up, and holds at most half its capacity and at most its capacity
less 2 per WORK part, it looks at the adjacent creeps of ours whose
`shareable` says yes and takes from the one holding the most energy over
its own, when that gap is over 12 per WORK part of the giver
(`kShareGap`): a third of the gap, capped by its `nextFree`.

Both sides are counted at `MyCreep.nextEnergy`: the store's energy less
what this tick's work intent spends and what its transfer intent sends
(`intents.ts`: `setWork` records `workEnergy` from `workEnergyOf`, a
build 5 per WORK up to the site's progress left, an upgrade or repair 1
per WORK, 15 at most for an RCL8 upgrade, a harvest negative; `setTransfer`
records `transferEnergy`, the amount passed or what the engine sends
without one). The transfer goes in through `receive()`: for the one call
the puller's store reads `nextEnergy`, since the API's ERR_FULL check
reads the target's `store` (the spawn's `renewRefill` debits a spawn the
same way); the engine caps a transfer at the target's room when it lands,
and a creep's transfers are processed before its own work, so the room
past what it has now arrives only when the puller is processed first.
`donatable()` answers `nextFree` too, and its givers (`Trucker.idleShare`,
`Fedex.donate`, the fedex quest) hand in through `receive()`.

The transfer is the giver's intent, so a giver shares once a tick
whoever asks. `shareable` is false on `MyCreep`; `worker`, `upgrader`,
the srcers (`asrc`/`bsrc`), `spawnminer`, `harvester` (and `skharvester`)
and `paver` answer true while their transfer slot is free (`canShare`).
A giver whose own job runs later that tick and transfers anyway
overrides the share (last intent wins); one whose job checks
`canTransfer()` first (the `goTransfer` legacy roles) keeps its load for
the puller that tick.

## Swamp hop (`MyCreep.idleSwampHop`, Nov 2026)

The engine runs a tick's `drop` before it charges the tick's step with
fatigue (`processor/intents/creeps/intents.js`: drop, transfer, withdraw,
pickup, ...; `movement.execute` reads the store afterwards), so a creep that
drops its load and steps takes the step with empty CARRY parts, and picks
the pile up from one tile on the next tick.

- **Drop** (`idleSwampHop()`, called from a job's `after()` once the tick's
  move is decided, ahead of any nom: `this.idleSwampHop() || c.idleNom()`):
  if the step goes onto a swamp tile and a hop is worth it (`hopPlan`), drop
  the energy aboard (with an armed hostile in the room the largest stack,
  whatever it is) and record the tile and resource in `memory.hop`.
- **Pickup** (`MyCreep.before()`, the first thing `run()` calls each tick):
  `hopRetrieve()` picks the pile up and `fakeStore()` shows the job the load
  as already aboard for the rest of the tick, so no state machine reads the
  empty store of the tick in between (a fedex would turn round to reload).
  The engine's `Store` answers `getUsedCapacity`/`getFreeCapacity` from the
  server's data whatever is written to the object, so `creep.store` and
  `creep.carry` are shadowed on the instance with a stand-in. The API's own
  checks still see the real store: a transfer on that tick fails, a build,
  repair or upgrade (processed after the pickup) goes through.
- **The pickup tick cannot hop**: a drop only takes what the creep held when
  the tick began, and a pickup and a step in one tick is charged for the
  full load. So on that tick `idleSwampHop()` cancels a step onto swamp that
  would be worth a hop (the creep stands, and hops on the next tick: two
  ticks per swamp tile) and lets a step onto plain ground or a road go
  ahead loaded. It returns true on both the drop and the pickup tick, so the
  chained nom neither picks something else up nor replaces the hop's pickup.

`hopPlan` refuses: a step not onto swamp, onto an exit tile, a built road or
a tile a creep stands on (a blocked hop is a tick and a pickup for nothing);
from a container's tile (the drop lands in the container);
the walk's last step (`Rewalker.walkSteps <= 1`: fatigue costs a standing
creep nothing); an armed hostile within 5; and a load that is not what slows
the creep (`loaded > max(2, lighter)` ticks, MOVE and CARRY boosts counted).
`idleSwampHop` also stands down on a tick the creep transfers, withdraws or
works, and for 5 ticks after a hop whose step was blocked (`memory.hopwait`;
the Rewalker only sees a creep as stuck while it keeps trying to step). The
pile is given up only when it is gone or out of reach, however many ticks
the creep was not run.

Used by `fedex`, `pioneer` (its `start()` runs the role, then the hop, then
the role's `after()` only when the hop did not use the tick and it stands in or beside the mission room), `skvulture`,
`vulture`, `sktrucker` (and `looter`, which inherits it) and `prospector`. Measured on
the first day: a 6 WORK 7 CARRY 7 MOVE pioneer with 340 energy crossed
consecutive swamp tiles at one per 5 ticks (its WORK parts still weigh)
where the loaded step costs 10, losing 1 energy per hop to decay. A CARRY,
CARRY, MOVE fedex with 1,650 energy crossed five consecutive swamp tiles in
W5N3 at one per 2 ticks; the one swamp tile it entered loaded (from the
room's exit tile, where the hop was then switched off) held it for 10. A hop
off an exit tile is allowed since: should its step lose the tile to another
creep the border carries the creep back, and `memory.hop` is kept 3 ticks so
the pile is picked up when the walk returns it to that tile. While the hop
is being watched `memory.hopno` holds `<tick>:<why>` of the last loaded step
onto swamp it stood down for.
