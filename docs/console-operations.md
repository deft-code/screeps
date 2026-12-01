# Console Operations

Everything here is typed into the Screeps in-game console, or sent from the
shell with `npx gulp console --cmd "..."` (see
[build-and-deploy.md](build-and-deploy.md) and CLAUDE.md, "Console from the
shell"). Console output is HTML; most `toString()` overrides print clickable
room links, which the gulp tasks strip.

## Missions

```js
const P = require('process');

P.Service.schedule('GlobalRespawn')          // start and persist across resets
P.Service.schedule('Swipe W5N8 W6N8')        // target room, home room
P.Service.getType('GlobalRespawn')           // live instance (or null)
P.Service.getType('GlobalRespawn').kill()    // stops now: dropped from the priority table and from Memory
P.Service.getType('Swipe W5N8 W6N8').windDown()  // stop laying eggs, purge eggs, run creeps to death, then kill()

spawnService('Swipe W5N8 W6N8')              // global helper for P.Service.spawn
getService('Swipe W5N8 W6N8')                // global helper for P.Service.getType
lsService()                                  // names (command strings) of every live Service, as an array
statusServices()                             // `name [status()]` (Process.toString) of every live Service, as an array
getService(lsService().find(n => n.startsWith('Remote'))).windDown()   // names feed getService
getService('Farm W25S8 W26S8').evolve('Farm W25S8 W25S7')   // reschedule under new args, moving every egg/creep; kills the old one
getService('ReactorDepot W25S7').pause()     // Reactor missions only: lay nothing, purge eggs, keep the mission scheduled; resume() undoes it
lsProcess()                                  // print every live process: daemons, room strats, services; name [status()]
scheduleService('GlobalRespawn')             // global helper for P.Service.schedule
scheduleService('ClaimedRemote W4N1 W5N1')   // a Remote that claims its room (GCL slot); upkeep below RCL2 or near a downgrade
createFlagAt('W4N1', 14, 4, 'Kraken', COLOR_RED, COLOR_RED)   // the kraken's top left corner; then:
scheduleService('Kraken W4N1 W5N1')          // wall graffiti in a room of ours at RCL2+; move the flag to move it; .show = true draws the plan
scheduleService('Hub W25S7')                 // GlobalRespawn's loop (no startups) for another owned room, from its own spawns
Memory.scheduler.services                    // what boot() will replay
Memory.missions.GlobalRespawn                // { eggs, hatch, creeps }
```

`kill()` takes effect on the next `runAll()`: it sets `proc.dead`, which
`runRow` checks before running a process and again before re-filing it, so the
instance is dropped from the priority table as well as from
`Memory.scheduler.services`. A process may also retire itself by returning
`"kill"` from `run()`, which parks it in the `kill` row that `runAll()` never
runs.

Every process that passes through `exec()` (daemons, `NullStrat`/`ClaimedStrat`
per room, and services) is tracked in a module `Map` with its current row;
`Process.all()` returns them; `Process.toString()` is `name [status()]`, which
`lsProcess()` prints and `statusServices()` returns as an array of strings
(`lsService()` returns only the names). Both service helpers first log any
scheduled command that has no live instance as `[scheduled NOT LIVE]`. A dead
process is removed from that map when `runRow` drops it. Killing a daemon is
only a pause: it has no memory entry, so the `@daemon` decorator recreates it at
the next global reset. `status()` prints `daemon` so that is visible.

`kill()` abandons living creeps (nothing else runs them) and leaves laid eggs
in `Memory.creeps`, where the `SpawnDaemon` will still spawn them. `windDown()`
is the clean alternative: it purges the eggs, keeps running the creeps until
they and their tombstones are gone, then kills and deletes
`Memory.missions[name]`. It is persisted in mission memory, so it survives a
global reset.

Forcing a global reset (to reload stuck module state) is still done by pushing
code (`npx gulp season`); assigning to a top-level module from the console and
re-`require`ing is unreliable.

## Inspecting creeps

```js
lup('<id>')                                  // Game.getObjectById shorthand (console.ts)
busyCreeps(10)                               // top CPU users by memory.cpu per tick alive
Game.creeps.asrc0.debug = 500                // enable creep.dlog for 500 ticks (Debuggable setter)
Game.creeps.asrc0.debug = false
Game.rooms.W5N8.debug = 200                  // room-level dlog
Memory.debug = true                          // every module-level debug.dlog prints
require('mycreep').getMyCreep('hauler0')     // the MyCreep wrapper
Memory.creeps.hauler0                        // task / task2 / _walk / nest / home
```

Legacy task memory can be cleared with `delete Memory.creeps.X.task`; new-style
with `delete Memory.creeps.X.task2`.

## Spawning

- Force a body preview: `require('spawn').energyDef({move:2, base:[MOVE,CARRY], per:[WORK,CARRY], energy: 800})`.
- Eggs waiting: `_.filter(_.keys(Memory.creeps), n => Memory.creeps[n].nest === 'egg')`.
- Remove a stuck egg: `delete Memory.creeps.startup3` and pull the name from
  `Memory.missions.<m>.eggs`.
- Spawn-energy order a room will use: `Game.rooms.X.strat.spawnEnergy()`.

## Metastructures

Boot layout of a new room (`metaboot.ts`, works blind; details in metastruct.md):

```js
layoutHome('Port')                        // hub layout around the spawn that stands (Home, else the first): genesis on the hub's storage tile, hub_ turned so its spawn tile is that spawn, asrc_/bsrc_/ctrl_; then YELLOW, GREEN; the cap as a WHITE child after that GREEN (the command is in the output), YELLOW and GREEN again once it has moved
layoutHome('Port', 'Home', true)          // dry: what it would place, and which turns of the hub fit
layoutBoot('W5N1', 'Dawn', 24, 39)        // genesis + dumper_/spawnsrc_/bsrc_ child flags; then YELLOW, GREEN
placeExtns('Dawn', 7)                     // extna child flags by flee from the spawnminer; then YELLOW, GREEN
replanMetas('W5N1', 'extn')               // replan the saved metas named extn* from their child flags and save (drops tiles on terrain walls; mission metas and flagless ones are kept)
placeBestExtn('Dawn', 2)                  // the best next extension fields (extna/extnb/extnc, flee from the genesis flag, shortest less radius) as GREY child flags; then YELLOW, GREEN
Game.flags.Dawn.setColor(COLOR_ORANGE, COLOR_PURPLE)     // the same for one field, from the genesis flag; it goes back to CYAN
Game.flags.lab_Dawn.setColor(COLOR_GREY, COLOR_WHITE)    // move a child flag by flee from the genesis flag (classes with a placeRadius); colour back next tick; then YELLOW, GREEN
getService('Startup W5N1 W3N4').keep = true      // no automatic wind-down at RCL4 with a terminal (null = off); the room's Hub keeps one upgrader while the mission runs
getService('Hub W5N1').ctrls = 2          // fixed Ctrl head count where the dumper gives several spots (null = by stock)
getService('Hub W5N1').reserve = 30000    // storage energy banked before the controller gets the rest: full-size ctrls from there, one upgrader per 30k in the storage (null = 150k / 100k)
getService('Startup W5N1 W3N4').fedexes = 6     // fixed fedex head count (null = feedRoom's own); none are laid once the room has a terminal, whatever this says
getService('Startup W5N1 W3N4').homeFloor = 0   // home energy floor kept by buying (default 200000; 0 = never buy)
getService('Startup W5N1 W3N4').operator = 'Lilith'   // power creep operator for the room: the mission keeps the quest flag newroom_Lilith on the controller, the Lilith service (scheduleService('Lilith'), parent flag Lilith) runs the newroom quest from it; null removes the flag
JSON.stringify(Memory.powerCreeps.Lilith.startq)   // its task, renew latch and totals
scheduleService('McDuck'); createFlagAt('W3N4', 28, 19, 'McDuck', COLOR_RED, COLOR_RED); createFlagAt('W3N4', 18, 11, 'operate_McDuck', COLOR_GREY, COLOR_GREY)   // power creep McDuck: home pinned by the McDuck flag, the operate quest (factory, labs, ops) in the quest flag's room, waiting on the flag's tile
getService('McDuck').status(); JSON.stringify(Memory.powerCreeps.McDuck.opq)   // what he is doing; casts by kind, ops generated, the waiting tile
scheduleService('FactoryPlan W3N4'); getService('FactoryPlan W3N4').status()   // the factory's chooser: step and target, the shovel's load/out orders, plan stock, totals made
getService('FactoryPlan W3N4').add('composite'); getService('FactoryPlan W3N4').remove('composite'); getService('FactoryPlan W3N4').reset()   // console plan (ordered targets, no quotas); reset = the default for the factory's level
getService('FactoryPlan W3N4').mineralFloor = 20000   // base minerals the plan leaves in the room (null = 10k)
scheduleService('Bait W5N3 W3N4 Magellan')   // a shield power creep baits the room's armed hostiles; spawned at W3N4's power spawn
getService('Bait W5N3 W3N4 Magellan').pause()      // home and wait; resume() sends it back; windDown() walks it home and releases it
JSON.stringify(Memory.powerCreeps.Magellan.baitq)  // the bait quest's latches, wait spot and totals
```

```js
Game.rooms.W5N8.meta                          // MetaManager
Game.rooms.W5N8.meta.metas.map(m => [m.name, m.priority])
Game.rooms.W5N8.meta.getSpot('hub')
Game.rooms.W5N8.meta.getMeta('asrc').targetid()
Memory.rooms.W5N8.meta                         // persisted plans
Game.flags.genesis.setColor(COLOR_ORANGE, COLOR_YELLOW)   // plan children
Game.flags.genesis.setColor(COLOR_ORANGE, COLOR_GREEN)    // commit
Game.flags.genesis.setColor(COLOR_ORANGE, COLOR_GREY)     // recreate child flags from memory
Game.rooms.W5N8.meta.trafficStatus()          // roads by level, entries, stale?, failed entries
Game.rooms.W5N8.meta.getTraffic()             // every declared traffic entry {src, dest, range, rcl, swamp}
Game.rooms.W5N8.meta.replanTraffic()          // replan the roads now (bucket and vision permitting)
Memory.rooms.W5N8.meta.traffic                // the road plan (structs.road by level, sig, at, fail)
```

Flags in a room without vision: `createFlagAt('W30S4', 25, 25, 'Loot',
COLOR_ORANGE, COLOR_CYAN)` (global from `flag.ts`; `Room.createFlag` needs
the room object, `RoomPosition.createFlag` throws blind). `setColor` and
`remove()` on a dark room's flag work as they are. With the room's
`RoomIntel.srcPos`/`ctrlPos` for the `asrc`/`bsrc`/`ctrl` children, the whole
genesis pass (YELLOW, GREEN) runs without vision; the roads follow once the
room is seen.

Flag protocol details in [metastruct.md](metastruct.md). Draw the current plan
without changing anything: set YELLOW and then back to CYAN; planned-but-
uncommitted metas sit in `Memory.flags.genesis.newer`. The road plan is
drawn every tick with the metas while the genesis flag has a child flag. The roads replan by themselves a tick or so after any saved change (GREEN, BROWN, a mission plan).

## Links, labs, spots

```js
Game.rooms.X.findStructs(STRUCTURE_LINK).map(l => [l.pos.xy, l.mode])
Memory.rooms.X.links                           // per-xy mode overrides ("^" "+" "-" "=" "x")
Game.rooms.X.terminal.autoReactAll(true)       // re-pick lab plan now
Game.rooms.X.orderedLabs()
Game.rooms.X.addSpot('ctrl', new RoomPosition(20, 21, 'X'))   // manual spot override
Game.rooms.X.drawSpots()
```

## Destructive helpers (console.ts) — read before using

| call | effect |
|---|---|
| `purgeWalls(room, dry=true)` | With `dry=false` destroys every wall more than 5 tiles from the edge. |
| `wipe(room)` | Suicides all creeps, removes all flags and construction sites, destroys every structure except extractors. |
| `worldWipe(keepRoomName)` | `wipe()` every room that has a flag, except one. |
| `scalp(shard, ptr)` | Wipes rooms named `*N21`-`*N24` on the given shard. |
| `injectAbuse()` / `clientAbuse()` | Print HTML that patches the web client to log clicks into `Memory.client`. |

## Reading errors

Screeps stack traces name compiled modules (`process:60:50`). `npx gulp
console` and `consoleTail` translate them (and the `module:line#func` prefix
from `debug.ts`) as they print; for a trace copied from the web client:

```
npx gulp decodeStack --stack "process:60:50 job.hub:12:3"
```

Processes that throw are reported through `Game.notify` (30-minute grouping)
and deferred, so a single bad mission spams notifications rather than crashing
the tick. `Bucket Throttled` / `Max CPU Throttled` warnings come from
`process.canRun` and `shed.canRun` and include the caller location.


## Season 12 (`season12.ts`, `ms.npcsell.ts`)

```js
season12()                                // shard, CPU, credits; the node of every visible room (ok / hit n / DOWN nt); our terminals and which are cut off from which; the order book by room with reach from the first terminal room
season12('E10N10')                        // the same, plus that room's orders
npcUser(); npcUser('Raider'); npcUser('Raider', false)   // the NPC owner names (not a player's guard for the route watch, no murder mark); add; remove
Game.map.hasTerminalConnection('E6N7', 'E10N10')         // the raw test: no vision, no CPU
require('season12').nodeDownFor(Game.rooms.E6N7)         // ticks until the room's node relays again (0 = active)
scheduleService('NpcSell')                // the sale to NPC traders, every terminal room; idle off shardSeason
getService('NpcSell').dry = true          // report only (null = deal); status() shows what each room would sell and why nothing went
getService('NpcSell').hold('wire'); getService('NpcSell').allow('utrium_bar'); getService('NpcSell').keep('switch', 500)   // never sell; sell something outside the default set; hold back n
getService('NpcSell').buy('L', 6000, 2)   // keep 6000 L in every terminal room from NPC sell orders at 2 credits or under; buy('L') drops the rule
getService('NpcSell').floor = 0.5         // no sale under this price (null = any)
```