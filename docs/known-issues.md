# Known Issues and Latent Bugs

Found while tracing the code. Ordered by how likely they are to bite on the
current build; anything fixed has moved to [Fixed](#fixed) at the bottom.

## Affects the live path

1. **`afterWorker` defined twice**: `src/role.worker.ts` and
   `src/role.mason.ts:19`. The worker's is imported later in `main.ts` and wins,
   which is the intended behaviour for workers, but the mason copy is
   unreachable and was probably meant to be `afterMason`.
2. ~~Strat never evolves~~ Fixed 2026-09: `NullStrat.evolve()` returns a
   `ClaimedStrat` when the controller becomes ours (and an `ActiveStrat` when
   metas appear); the outgoing strat kills its own process.
3. **`spawnHatches` double-push** (`src/mission.ts:109`). A hatch whose creep
   disappeared is pushed to `done` and then, because `undefined?.spawning` is
   falsy, also pushed into `memory.creeps`; `runCreeps` removes it next tick
   with a spurious "Creep Died!" log.
4. **`Startup.spawn` / `Reboot.spawn` ignore the `spawns` argument** and use
   `_.sample(Game.spawns)`; fine with one room, wrong with several.
5. **`@task` never persisted until 14 Oct 2026** (`src/mycreep.ts`). The
   decorator patched `prototype[name]` with its wrapper but returned
   nothing, so TypeScript's `__decorate` re-defined the method with the
   original descriptor and the wrapper was lost. No `memory.task2` was ever
   written (which is why it "often read null"), `runTask` always answered
   `"start"`, and every job re-entered `start()` every tick: a job that
   plans a walk there (Bulldozer, Razer/Canopener) ran a multi-room
   PathFinder search a tick until they got a memory-kept target (`dozeTo`,
   `razeId`). `task()` is fixed (`desc.value`), and every former use is now
   `@taskbroken`, a no-op that keeps the old behaviour, so the 36 methods in
   20 jobs can be moved back to `@task` one at a time: a persisted task
   resumes through `runTask` without the per-tick guards in its job's
   `start()` (keeper and hostile flees, retargeting, mission-room checks)
   until it returns `"start"`, so each move is checked live. Still on
   `@taskbroken`: guard `hunt`/`duel`
   /`healCreep`/`retreat`, wolf `fight`/`retreat`, crow `retreat`, warboy
   `mine`/`deliver`/`scavenge`, thoreater `mine`/`deposit`, chemist
   `fetch`/`fill`/`drain`/`gather`/`stash`, cleanup `gather`/`deliver`,
   chaos `chew`, claimer/reserver `claim`/`reserve`, immortan
   `reserve`, paver `take`, konmari `loadFrom`,
   warrunner `load`/`retire`, prospector/thoreater/cleanup `recycle`,
   razer `chew`/`decomm`, bulldozer `doze`/`boost`, JobCreep `dropAt`
   (the swiper's `withdrawFrom` is gone: Swiper runs `swipe.questSwipe`
   every tick). The `dismantle`/`harvest`/`attack` task names became
   `chew`/`mine`/`fight` in Nov 2026 when `MyCreep` got intent-tracking
   wrappers of the engine's names.
   First on the fixed `@task`: Fedex `donate` (15 Oct 2026, a new method).
6. **A base layout can wall off its own exit** (W24S7 in Season 11, Oct
   2026: the terrain left a two-tile gap between the room and its north
   exit tiles, and the genesis metas put extensions on both).
   `Game.map.findRoute` still routes through that exit (it only knows exits
   exist), so every Rewalker route through such an exit dead-ends;
   `Rewalker._search` falls back to an unrestricted search when the
   restricted one is exhausted. The metastruct planner does not check for
   this; look at a new layout's exits before committing it. The fallback skips rooms the route costs call
   deadly (a hostile base with towers such as Kalgen's W18S6, a deployed
   core), so a dead-ended walk never cuts through one.
5. **`room.turtle` and `room.wallMax` do not exist** (`src/creep.oldrepair.ts`).
   `taskTurtleMode` is always false; `taskTurtlePrep` only triggers on safe mode
   at RCL3+; `taskRepairWall`/`idleRepairRoad` compare against `undefined`.
   These are called by the live `roleWorker` and `roleBootstrap`.
6. **`shed.run` hard CPU cap of 300** (`src/shed.ts:3`). When exceeded during
   `strat.init()`, remaining rooms skip `legacyInit`, and their `ClaimedStrat.run`
   throws on `room.assaulters.length` (caught and deferred by `runRow`).
7. **Too-old eggs are never removed** (`src/spawn.ts:158`, TODO in code). An egg
   whose `spawn()` keeps failing is retried forever.
8. **`GlobalRespawn` used to hard-require `Game.spawns.Home`**; since Sept 2026
   it falls back to the first spawn in `Game.spawns`, and only a room with no
   spawns at all makes it throw every tick (the whole mission then stalls: its
   creeps are neither run nor replaced, which is how shard2's W3N4 lost four of
   seven creeps while the spawns were named `Spawn1-3`).

12b. **A fresh world could not start** (fixed 30 Nov 2026, found by review,
    not by running): `strat.ts` `claimedStratFor` (added 30 Sept 2026)
    reads `Memory.rooms[x]` directly, and on an empty `Memory` nothing had
    made `Memory.rooms` yet, so every `room.strat` threw, `SpawnDaemon`
    with it, and no creep was ever spawned. main.ts `ensureMemory` now
    makes `rooms`, `creeps`, `flags`, `spawns` and `powerCreeps` at load
    and each tick. Related: `shed.run` skips `strat.init` for every room
    while the bucket is under `500 - limit`, leaving `room.hostiles` and the
    other lists undefined for readers that do not ask; main.ts now sets
    them empty first (`stratDefaults`).
13. **Season 12 code written before the season's first tick** (30 Nov 2026):
    `NpcSell` has never met a real NPC order book, `autoBootstrap` and the
    flag creation of `layoutHome` have never run on a fresh world, and the
    raiders' owner name in `season12.ts` `kNpcUsers` is a guess. Each is
    marked untested in season12/launch-checklist.md; strike them there as
    they prove out.
14. **Player-market code is off on `shardSeason`** (`markethack.ts`
    `kNoMarketShards`) although Season 12 has a market of NPC orders:
    `unitValue` falls back to static loot weights there
    (`swipeworth.ts` `staticValue`), `worthSwiping` says yes to everything,
    and `Startup` buys neither energy nor boosts. Deliberate: those
    services price against a deep player book.

## Latent bugs in code that is loaded but currently unreachable

9. *(Fixed Sept 2026.)* The tower "overheal" branch in `src/struct.tower.ts`
    called a never-exported `dynMaxHits`; it now uses `room.maxHits` (the
    metastruct maxHits via `strat.maxHits`).
10. **`Game.terminals`, `Game.storages`, `Game.ncreeps` are never assigned**
    (defined by a deleted `globals.js`). Used by `struct.terminal.ts` market
    functions, `team.ts:427`, `team.egg.ts:5`.
11. **`markethack` depends on engine internals** (`src/markethack.ts`):
    `enable()` runs at import (not on `shardSeason`) and patches
    `Object.prototype` with a Symbol getter that `getOrderById(symbol)` trips on
    the engine's raw order table. It checks itself against the API once per
    global reset and falls back to `Game.market` when the capture fails;
    `require('markethack').status()` says which path is in use. The raw table
    (`getRawMarket()`) is engine state with prices in milli-credits: never
    write to it.
12. **`Swiper` never picks up anything** (`src/job.swiper.ts`): it walks to the
    target room, and once over half full walks home to drop; no withdraw/pickup
    step exists. Commit `6a9979b` describes it as in progress.
13. **`Meta_lab.maxHits` returns a raw `number`** where the `MAXHITS` enum is
    expected (`src/metastruct.ts:1236`); harmless because both are numbers.
14. **Unused lodash named imports** (`kebabCase` in `job.ctrl.ts`, `max` in
    `metastruct.ts`) pull in `require('lodash')` for nothing.
15. **`Rewalker.guessRoomCost`** (`src/Rewalker.ts:516`) dereferences `parsed!`
    inside `if (!parsed)`; it only runs for malformed room names.
16. **`flag.ts` `missionTasker`** is created and never used.
17. **`spawnold.run` deletes eggs whose team flag is gone** ("Bad Egg!"): if it
    were ever re-enabled it would delete every new-system egg (they have no
    `egg.team`).

## Hardcoded MMO / personal state

- Shard guard accepts only `shard2` and `shardSeason` (`src/main.ts`).
- Username `deft-code` in `routes.ts`, `struct.controller.ts`, `team.ts`,
  `creep.dismantle.ts`, `history.ts`.
- Room names `W21N15`, `W29N11`, `W23N15`, `W49N10`, `W41N10`, spawn `Aycaga`,
  object id `5c574d80b8cfe8383392fb37`, market order ids, in `main.ts`,
  `powercreep.ts`, `role.power.ts`.
- Player names `TuN9aN0`, `smokeman`, `Disconnect`, `omnomwombat` territory
  in `powercreep.ts`.
- `mineralPlan()` has a `swc` shard branch.

## Housekeeping

- The previous `CLAUDE.md` referenced planning notes in `~/screeps`; that
  directory does not exist on this machine.
- `gulp fetch` overwrites `src/*.js` from the server.
- `gulp sim`, `swc`, `plus` push uncompiled `src/*.js` and cannot run the TS code.

## Fixed

- **Two metas planning different structures on one tile fought over the
  site every tick** (`src/metastruct.ts`, Oct 2026). Rote's `ctrl` link was
  planned on a tile the `hub` meta plans a road on: the hub laid its road
  site, the link's `makeSite` found it as a blocker and removed it, and so on
  every other tick. `Meta_ctrl.plan` now puts the link on a tile no other
  meta claims (`linkTile`, with `migrate()` moving saved links), `setMeta`
  logs every clash between a new meta and the planned ones (`warnClashes`,
  visible on a genesis YELLOW), and `makeSite` leaves a blocker alone when
  the meta that planned it sorts ahead of the one wanting the tile
  (`protectedBlocker`, logged every 100 ticks), so a remaining clash costs
  one unbuilt structure and a log line instead of a site a tick.

- **Console scheduling helpers** (`src/main.ts`). `global.spawn =
  process.spawn` assigned `undefined` and `console.schedule =
  process.Service.shedule` was a typo. Replaced by `global.spawnService(cmd)`
  and `global.scheduleService(cmd)`, arrow wrappers that resolve `process`
  lazily and keep `this` bound to `Service` (a bare
  `global.x = process.Service.schedule` would have thrown on `this.spawn`).
- **`kill()` did not stop a running process** (`src/process.ts:25,55,147`).
  `Service.kill()` removed the name from `Memory.scheduler.services` and the
  services map but left the instance in the priority table until the next global
  reset. `Process` now carries a `dead` flag that `kill()` sets; `runRow` skips
  a dead process and does not re-file or defer one that died during its own
  `run()`, so self-kill works too.
