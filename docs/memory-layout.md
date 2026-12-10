# Memory Layout

What each top-level `Memory` key holds, who writes it, and whether the current
build still uses it. Screeps `Memory` is JSON-serialised every tick, so keep it
small; per-tick data belongs in `obj.tick` / `obj.cache`
([conventions-and-styles.md](conventions-and-styles.md)).

## Live keys

### `Memory.furiosa` (`ms.furiosa.ts`)

`{ home?: roomName }`: the room whose power spawn the Furiosa service homes its
power creep on; pinned by a flag named `Furiosa`, else re-picked at random among
our power spawns when unset or stale. `Memory.powerCreeps[name]`: `birth` is the
room the creep was last spawned in (`MyPowerCreep.spawn`; before Nov 2026 it
was written to `home`, which is still read as the fallback), `home` the room
it works for when a service sets one, `swipe` the swipe quest's state
(`swipe.ts`: `{ target, skip, dry, unload, dropid }`), `debug` an expiry tick.

### `Memory.labplan` (`labplan.ts`)

`{ [room]: { plan?: [{res, quota}], current?: resource | null, since?: tick, why?: string, idle?: boolean, demand?: { [res]: { quota, by, until } } } }`:
the `LabPlan <room>` service's priority list of lab products (console-edited;
absent = the default derived from the room's market plan, since 13 Nov 2026;
rooms planned before then hold the old default as a console plan until
`reset()` deletes it), the product its labs are set to (null
when cleared), when that was set, the reason, and whether it came from the
idle ladder rather than the plan (27 Oct 2026). `demand` (14 Nov 2026):
products other missions asked this room's labs for (`labDemand`; `by` the
asking mission, `until` the tick it lapses unless asked again), which stand
ahead of the plan; written for a room with no `LabPlan` too, where nothing
reads it. Survives resets; the service's `kill()` leaves it.
Splits (9 Dec 2026, reverse reactions): `reverse?: true` while `current` is
being split rather than made, `split?: { keep }` the stock it stops at,
`force?: { res, keep }` the console split waiting or running, `splitAt?:
{ [res]: tick }` when each compound was last split (not made forward again
for 3000 ticks), `yielded?: true` while LabCentral holds the room's labs.

### `Memory.labcentral` (`labcentral.ts`)

`{ tasks?: { [room]: { res, reverse?, since, at, why } }, goal?: resource |
null, splits?: { [res]: boolean }, hold?: true }`: each lab room's task (`at`
the last tick LabCentral confirmed it; `LabPlan` obeys it for 200 ticks),
the goal product (absent = GH2O, null = none), the console's split
overrides, the hold switch. `Memory.missions['Hub <room>'].ctrlboosts`: the
lab boosts that Hub's ctrl may take while the room is the focus; a ctrl's
`lbwait` / `lbdone` in its creep memory are that boost's wait and its
once-a-life mark. `Memory.balance.share[room].by = 'LabCentral'` marks the
declarations it writes, and `feed` lists the wanted resources the room is fed (remnants under 100 are sent too, from 5 up).

### `Memory.factoryplan` (`factoryplan.ts`)

`{ [room]: { plan?: resource[], mineralFloor?: number, current?: resource | null, target?: resource | null, busy?: tick, operator?: { level, by, until }, made?: { [res]: units }, err?: string } }`:
the `FactoryPlan <room>` service's console plan (absent = the default for
the factory's level), the base-mineral reserve it leaves alone (absent =
10k), the step being made and the plan target it serves, the last tick it
had work (Hub lays a shovel within 200 ticks of it), the note of the power
creep with PWR_OPERATE_FACTORY on duty there (`factoryOperator`, written
for a room with no plan too), units produced by product, and what the last
`produce` waited for.

### `Memory.balance` (`ms.balance.ts`)

`{ rooms: string[], thorium?: string, share?: { [room]: { preset?: "startup" | "standard", want?: { [res]: n }, give?: "all" | { except: res[] } | res[] } }, shared?: string[], focus?: { at, room, stock, full, resume, paused, support: { [room]: { keep, surplus, coast: boolean | null, fill } } }, concentrate?: false }`:
the rooms whose terminals the
`Balance` service balances energy and minerals across (edited by
`addRoom`/`removeRoom` on the service) and the room every terminal sends its
thorium to (`setThoriumRoom`; W25S7 when unset). The pre-27 Oct 2026
`minerals` key (the single mineral room) is deleted on sight. `share`: the
rooms opted in to the share pass and their declarations (13 Nov 2026;
`share`/`unshare` on the service, Startup for its room and home); `shared`:
the last 20 share sends, `"<tick> <from>-><to> ~<n> <res>"`. `focus`: the energy concentration as `focusPass` last decided it (7 Dec 2026, `focus.ts`; rewritten every run, ignored by the Hubs once 50 ticks old); `concentrate: false` turns it off.

### `Memory.selloff` (`ms.selloff.ts`)

`{ [roomName]: { bid?: orderId } }`: the energy buy order that room's `Selloff`
service manages (created, repriced and extended by `bidEnergy()`); an order of
ours already standing for the room is adopted when the id is missing or stale.

### `Memory.energybuy` (`energybuy.ts`)

`{ [roomName]: { bid?: orderId, last?: string, bought?: n, spent?: credits } }`:
the energy buy order `buyEnergy()` keeps for a room held over an energy floor
(Startup's home room), its last action, and the totals bought by deals.

### `Memory.planbuy` (`energybuy.ts`, 13 Nov 2026)

`{ [roomName]: { [res]: { bid?: orderId, last?: string, bought?: n, spent?: credits } } }`:
per resource of a startup-plan room (`buyPlanStock`, driven by Startup while
`boost` is set) the standing buy order, the last action and the deal totals.

### `Memory.npcsell` (`ms.npcsell.ts`, 30 Nov 2026)

```
{ dry?: true, floor?: credits, hold?: [res], allow?: [res], keep?: { [res]: units },
  buy?: { [res]: { stock, max } },                 // keep `stock` of res by NPC sell orders at `max` or under
  pending?: { [room]: { res, amount, price, to, order, buy?, room, before, at } },  // last tick's deal, booked from the store
  sold?: { [res]: units }, bought?: { [res]: units }, earned?, spent?, missed?, last?: [line]  }
```

### `Memory.season12` (`season12.ts`)

`{ npc?: [username] }`: NPC owner names added with `npcUser(name)` on top
of the built-in list (Invader, Source Keeper, the guessed `Raider`).

### `Memory.scheduler` (`process.ts`)
```
{ services: ["GlobalRespawn", ...],   // command strings replayed by Service.boot()
  next: number }                       // next tick the "extra" row runs
```

### `Memory.missions` (`mission.ts`)
`ClaimedRemote`: `unwall` (a wind-down could not destroy the controller wall's door yet, hostile creeps in the room; retried every tick). The ring itself is the meta `ctrlwall_<room>` in `Memory.rooms[x].meta.metas`, its door tile in the meta's `door`.
Mission knobs kept here: `Hub`: `ctrls` (fixed Ctrl head count in a room with several ctrl spots); `Startup`: `fedexes` (fixed fedex head count), `homeFloor` (home energy floor kept by buying, default 200k, 0 = never), `razed` (leftover structures destroyed since the claim), and the boost pad's `boost` (the boost, e.g. `XGH2O`), `boostRoles`, `creditFloor` (13 Nov 2026).
`Startup` also keeps `recruit` (name of the power creep it drives as a fedex), `operator` (name of the power creep it drives with the startup quest) and `pioneers`; `guard` (route rooms held by an armed player creep, `routewatch.ts`) is shared with `Swipe`. `Memory.powerCreeps[name]`: `recruit: {by, at}` (the mission driving it, stale after 3 ticks), `rbank: {room, xy, exp, home}` (the power bank a renew trip is committed to, `renewbank.ts`; dropped when the bank is gone or renewed at), `fedexq` (the fedex quest's latch, container and `trips`/`hauled` totals), `startq` (the startup quest, `newroomquest.ts`: `room` the task belongs to, `task: {k, id?, at, unload?, fromStore?}` with `k` one of enable/regen/spawn/extn/haul/idle, `renew` the renew-trip latch, `n` the running totals `enable`/`regen`/`spawn`/`extn`/`ops`/`hauled`), `baitq` (the bait quest, `baitquest.ts`: `room` and `spot` (its wait tile, x * 50 + y), `renew` and `trip` (`heal`/`reload`, with `load` the room it loads in) latches, `loaded` (tick a reload trip ended still short: no relatch for 100 ticks), `turtle` (shields in a row while leaving), `shot` (the last shield cast and the energy then), `free` (shields learned to cost no energy), `at` and `on` (the last tick the quest ran for the room, and the last tick she was at work in it: read by `routewatch.ts`), `hits`, `seen`, `nopath` (target id -> tick), `n` the totals `shield`/`fortify`/`hop`/`ops`/`dmg`/`baited`/`enable`/`miss`/`trips`), `shields`. `Bait` keeps `paused` in its mission memory.
```
{ "GlobalRespawn": { eggs: ["startup2"], hatch: ["hauler0"], creeps: ["startup0", "asrc0", ...],
                     parent?: "<command>",  // a child mission: winds down when that mission winds down or is no longer live (Mission.setParent/watchParent; evolve() re-points it)
                    windDown?: true, tombs?: { <creepId>: tick },  // set by windDown(); tick = expected tombstone decay (keyed by creep id since Oct 2026, names are reused across missions; old name keys still expire)
                     when?: { wolf: tick },                           // paceCreeps: tick the last paced egg was laid
                     sparkjoy?: tick,                                 // Swipe: next sparkJoy look at the home stores
                     def?: { level, failed: [lvl], first?, last?, respond?, hold?,   // Farm family: the defence event (defense.ts DefenseMem): first/last armed sighting, hostile-tick gate passed, outmatched until
                             threat?: { dps, heal, hits, count, npc, seen },        // the threat as last seen
                             batch?: { level, at, eggs: [name], ids: [creepId], seen?, arrived?, hits? } },  // the batch out: eggs by name, then creeps by id; arrival tick and the threat's hits then
                     doze?: [[xy, roomName], ...],                    // Bulldoze: tiles to clear, the first is the destination
                     target?, why?, tneed?, hold?, gather?,           // RaidPolice: the room worked now and why, the last need in sight there, outmatched until, last gather tick (JobCreep.gatherHold)
                     watch?: { <room>: { h?, t?, rate?, goal?, reset?, err? } },  // RaidPolice: invaderHarvested sum and tick read, harvest a tick, invaderGoal, last counter reset, why the read failed
                     player?, reserved?, claimed?, bad?,              // Nidoran: the target player and its rooms from intel; reserved rooms no route reaches
                     active?, since?, scanned? } }                    // Nidoran: the room the chaos creeps work, when picked, last intel scan
  "Remote W27S9 W26S8": { ..., metas?: { W27S9: ["rsrc_608", "rroad_W27S9_608"], W26S9: [...] },  // room -> metas the mission planned (rroads hold traffic entries)
                          planned?: tick,                             // present once planning was attempted; windDown removes the metas
                          legSteps?: 115 }                            // longest planned source leg, one-way trucker trip
  "Hub W25S7": { ..., srcDist?: { asrc: { xy, dist, at } } }          // Rewalker steps nearest spawn -> asrc/bsrc spot; remeasured when the spot moves or after 5000 ticks
  "InvaderCoreThree W4N6 W3N4": { ..., flag?: "InvaderCore",         // the mission flag, on the spot
                          corexy?, level?, collapse?,                 // the core's tile and level, the tick its stronghold collapses, as last seen
                          spotxy?, spotAt?,                           // the drill's tile; tick of the last failed search for one
                          coreDist?, distAt?,                         // walk cost home centre -> spot; tick of the last try at planning it
                          deadAt?, capture? }                         // tick the core was first seen gone; tick Capture was scheduled
```

### `Memory.creeps[name]` (`mission.ts`, `spawn.ts`, roles)
`ctrlspot`: index of the ctrl spot a `Ctrl` creep holds where the room has several (`Meta_dumper`).
`rsrc`: name of the rsrc meta a Harvester works (`job.harvester.ts`).

New-system creeps start as eggs:
```
{ laid: tick, cpu: 0, mission: "GlobalRespawn", home: "egg", birth: tick, nest: "egg" }
```
After spawn: `nest = spawnName`, `home = roomName`. Roles then add:
`task` (legacy `{task, id?, flag?, first?, resource?, max?, spot?}`), `task2`
(`{name, args, id?}`), `_walk` (Rewalker `[destXY, destRoom, [xy, room, dirs], incomplete?]`), `rewalksk` (true: Rewalker walks keeper rooms without their keeper layer, Skhunter),
`srcid/contid/linkid` (srcer), `struct` (ctrl), `repairid`, `spawnid`, `wboost` (Worker: take the XLH2O build boost at the start of its life, set on the egg by Hub.workerPlan), `norenew` (no renewing in idleImmortal: a surplus worker, or an unboosted one where boosted workers are wanted), `ecap` (room capacity at the first `idleImmortal`; renewing stops once the room exceeds it),
`swipe` (Swiper: the swipe quest's state, `swipe.ts`: `{ target, skip: { [id]: untilTick }, dry, unload, dropid }`), `noboost` (Bulldozer: a lab refused it, stop asking), `idle`/`decomm` (Razer: ticks with nothing to do; decommissioning, walking back to its spawn to be recycled), `backoff` (Corecleaner: hit by a tower in the core's room while the core stood, stays out until it is gone), `retire` (Coredrillthree: decided once the core is gone, true = home to be recycled, false = wrecking ramparts), `retreat`/`fled` (Chaos: the owned room it walks into once hurt or old; the tick it last fled), `contid` (Trucker: the remote container it is heading to load from), `tripStart`/`tripLeg` (Fedex: last tick loading at the home storage; ticks the last loaded leg took, which sizes the too-old-for-another-trip check), `size` (Coyote: ATTACK + MOVE pairs asked for, set on the egg by `suppressPup` in `suppress.ts`; Guard and Wolf: the body level, RANGED_ATTACK or ATTACK parts, set on the egg by `defense.ts`; Vulture: CARRY + MOVE pairs, set on the egg by `Farm.scavenge` from `lootEstimate`), `vid`/`vkind` (Skvulture and Vulture: the locked loot target's id and `"pile"` or `"tomb"`), `vwait` (Vulture: the tick it began waiting in the mission room with nothing to take), `vdone` (Vulture: finished, unload then recycle), `vtrips` (Vulture: loads unloaded at home), `stray` (Chemist: the load in hand was gathered off the floor and goes to the storage), `obgo` (optboost.ts: on its way to the boost pad's lab for the optional boost), `boosts[]`, `debug` (expiry tick), `spot`, `start`, `team`.
Legacy team eggs used `{ team: flagName, egg: { team, body, laid, spawn, priority, ... } }`
and are no longer created; `Mission.hatchEggs` treats any `nest !== "egg"` as
a stuck egg and resets it.

### `Memory.labload[room]` (`labload.ts`)

Lab telemetry. `epoch` (floor(Game.time / 500) of the live window), `n` the live window and `old` the last five closed ones, oldest first. A window is `{ r: { <reason>: lab-ticks }, m: { <product>: units }, nochem: lab-ticks }`: `r` counts one per reacting (outer) lab per tick by what it did (`busy` = reacted or cooling down; the idle reasons are listed in the file header), `m` the units reacted (`-GO` = GO split), `nochem` the lab-ticks that waited on a chemist with none in the room. Read it with `labLoads()`.

### `Memory.spawns[name]` (`spawnload.ts`)
Spawn telemetry, integers only. `{ epoch, skip?, busy: Series, born: Series }`
with `Series = { n, old: number[], ema? }`. `epoch` = `floor(Game.time / 500)`
of the live window; `skip` = ticks of the entry's first window that passed
before it existed (deleted at the first rollover). `busy.n` counts ticks with
`spawn.spawning` set, `born.n` counts successful `spawnCreep` calls. `old` holds
the last 3 closed 500-tick windows, oldest first; `ema` is the alpha-0.1 moving
average of windows that aged out, stored x1 for `busy` and x100 for `born`.
Entries for spawns that no longer exist are deleted every 500 ticks. Safe to
delete by hand: it restarts from empty.

### `Memory.rooms[name]`
| field | writer | live | shape |
|---|---|---|---|
| `intel` | `intel.ts` | yes | `{ last, enabled?, owner?: [userIdx, rcl], core?: [lvl, expire], power?: [xy, amount, expire, hits?], deposit?: [xy, cooldown, expire], src?: xy[], ctrl?: xy, min?: xy, thor?: [xy, amount], center?: xy, portal? }` (`src`/`ctrl`/`min` written once on first sight, `thor` rewritten every visit and deleted when the thorium is gone, `owner` deleted when the controller is neither owned nor reserved; `RoomIntel.srcPos`/`ctrlPos`/`minPos`/`thorPos`/`thorAmount` read them; the keeper tiles that were `sk` here until Oct 2026 live in `Memory.Rewalker`; `center` is the room centre from `findRoomCenter` over `src` and `ctrl`, computed and cached on the first `RoomIntel.centerXY`/`centerPos` read, never expires, `recenter()` redoes it) |
| `meta` | `metastruct.ts` | yes | `{ name?: string, metas: MetaMem[], traffic?: TrafficPlanMem, keep?, drop?, roadkeep?, roaddrop?: xy[], rampart?, constructedWall?: {xy: MAXHITS} }`; `name` is the genesis flag's name (stamped by every `runGenesis` pass) and names the room's spawns; `MetaMem.retire?: {xy: rcl}` retires a tile from that RCL; `MetaMem.traffic?: [{src, dest, range?, rcl, swamp?, swampCost?}]` are stored traffic entries (`rroad_*`; `src: -1` is the room's traffic origin); `traffic` is the manager's road plan, a `MetaMem` named `traffic` with `structs.road` by level plus `sig` (input hash, `""` = replan pending), `at` (tick) and `fail?: string[]`; see [metastruct.md](metastruct.md) |
| `links` | `struct.link.ts` | yes | `{ [xy]: { mode: "^"|"+"|"-"|"="|"x" } }` (old entries may still say `"src"`/`"sink"`) |
| `labs` | `struct.lab.ts`, `labplan.ts`, `optboost.ts` | yes | `{ current?: resource, reverse?: true (the labs run `current`'s plan backwards: the outer labs split it into the central ones, 9 Dec 2026), order?: labId[], managed?: true (a LabPlan chooses here, or the room has a boost pad config; autoReactAll stays off), [labId]: { note, planType?, boost?, boostTime? } }` |
| `armedAt` | `strat.ts` `legacyInit` (read by `defense.ts`) | yes | tick an armed creep that is no keeper was last in sight in the room; never cleared |
| `upgraderAsk` | `job.upgrader.ts` (written by `Startup`, read by `Hub`) | yes | `{ by: mission name, until: tick }`: a mission's ask for at least one upgrader in the room whatever its storage holds (14 Nov 2026); lapses at `until` (50 ticks after the last ask), withdrawn by the asker's wind-down |
| `optboost` | `optboost.ts` (written by `Startup`'s `boost`) | yes | `{ res, roles: string[], n?: { boosted? } }`: the room's boost pad config (13 Nov 2026): the boost, the job roles that take it (a `ctrl` only while its Hub asks too), the boosts taken. Absent = no pad behaviour anywhere in the room |
| `spots` | `room.ts` | yes (read) | `{ [name]: xy }` manual standing spots; metastruct points are the usual source |
| `containers` | `struct.container.ts` | yes | `{ [id]: { v: 2, mode: "src"|"sink"|"hub" } }` |
| `strat` | `strat.ts` (`setRoomStrat`), `strat.thor.ts` | yes | name of a registered strat override for an owned room (`"thorclaimed"`); absent = `ClaimedStrat` |
| `nstructs`, `thostiles`, `tassaulters`, `tenemies`, `hostilestime`, `assaulterstime`, `enemiestime` | `strat.ts` | yes | hostile presence ratchets |
| `structs` | `tstruct.ts` | yes | `{ [note]: StructMemory }`: `TStruct.memory` keyed by `note` (`stype6` + packed xy, e.g. `obser3306`) so it survives a rebuild under a new id; `TStruct.delete()` drops it, which the `Registry` does once the structure has been gone for two collection periods. Nothing writes it yet. |
| `bestSpots` | `source.ts` | yes (read) | `{ [srcNote]: [x, y] }` manual override of best harvest tile |
| `role` | manual | yes (read) | overrides `room.role` |
| `keeper` | `room.keeper.ts` | dead | old planner `{ plans: {stype: xy[]}, last, lastStructs, rcl }` |
| `stalls` | `matrix.ts` | dead | per-creep stall tracking |

### `Memory.Rewalker` (`Rewalker.ts`)

```
{ rooms: { [roomName]: { sk?: xy[4],          // keeper rooms: the Source Keeper standing tile per source and ordinary mineral sorted by id, 0 until seen (SKInfo memory)
                         cost?: [cost, expire] } } }   // route cost while it differs from guessRoomCost (a base, a stronghold, a reservation, a murder) and the tick it stops being trusted
```

`Rewalker.memory()` makes it on first use (override it to store elsewhere).
`Rewalker.gatherIntel(room)` writes both keys each visible tick (`strat.init`)
and deletes a room entry with nothing left in it; `blindSKInfo`/`blindRoomCost`
read them for rooms out of sight, `blindRoomCost` deleting an expired `cost`.

### `Memory.intel` (`intel.ts`)
```
{ users: string[],          // username table; intel.owner[0] indexes into it
  recs: string[],           // sorted highway rooms with deposits/power banks
  recExpire: tick }
```

### `Memory.flags[name]` (`flag.ts`, `metastruct.ts`)
Genesis flags: `{ newer: { [childSelf]: MetaMem } }` (planned but unsaved
metas). `flag.temp()` uses `{ room, born }`. Legacy team flags used
`{ creeps, when, pace, over, junior, depositDist, <srcNote>: PathMem }`.

### `Memory.dists` (`routes.ts`)
`{ "W1N1_W5N5": n }` for room-route lengths above 4.

### `Memory.debug`
Boolean; when true, every module-level `debug.dlog` prints.

### `Memory.stats`
Created by `main.init()` (never called) and written only by the dead heap
code; effectively unused.

## Dead or historical keys

| key | writer | notes |
|---|---|---|
| `Memory.market` | `market.ts`: on-demand pricing and the `MarketTracker` daemon (milli-credits; energy = effective price for our terminal room) | `{ [resource]: { v: 2, b: SideTrack, s: SideTrack, due, hdue } }` with `SideTrack = { now, mid, h: [[1h,1h],[2h,2h],[4h,4h],[8h,8h]] }`: `now` the last price, `mid` the moving average folded at each refresh (`due`, 100 +- 20 ticks), `h` the round-robin hourly history (`hdue`) whose duration-weighted mean is `slow`. The 2020 layout (`buy`, `buy95`, `buy99`, `x9500`...) is migrated at load. Read by `swipeworth.ts` (`buyOrderPriceEma` = `b.mid`). ~200 bytes a resource. |
| `Memory.marketcfg` | `marketcfg.ts`, written by `stockrules.ts`, `marketwatch.ts` and the console | `{ rules: { [res]: partial StockRule }, plans?: { [room]: plan } (rooms not on the standard market plan, marketPlan(); 13 Nov 2026), planRules?: { [plan]: { [res]: partial StockRule } } (stockRule(res, patch, plan)), suspects: { [res]: { since, base, txBase, why, seen, lifeSum, rooms } }, blacklist: { [player]: { [res]: expiryMs } }, blocked: { [res]: { [room]: expiryMs } } }`. `blocked` is derived from `blacklist` by the detector (rooms of the player in that resource's book). |
| `Memory.trader` | `ms.trader.ts` | `{ sim: { [variant]: { start, cash, energy, deals, cool: { [room]: tick }, delta: { [room]: { [res]: units } }, consumed: { [res]: { [orderId]: units } }, stats: { [res]: [bought, spent, sold, earned, deals] }, fills: [[tick, res, dir, band, orderId, orderRoom, price, qty, delta, room]...] } } }`: the paper ledgers per band variant (`vg15`, `vg10`; ledgers under the old scenario names `fairA`/`fourState`/`fairB`/`fourGap` are dropped on the first load after 8 Nov 2026); `getService('Trader').reset()` starts them over. `Memory.trader.live = { scenario (the live variant; an old scenario name migrates to `vg15`), floor, halted?, pending: [{ tick, room, res, dir, kind, orderId, orderRoom, price, qty, delta }], failed, ledger, watch: [[tick, player, res, dir, qty, price, orderRoom, orderId, ok]...] }` is the live side. `Memory.trader.eorders = { [room]: { id?, made, priced? } }`: the emergency energy sell order per room (id once it shows in `Game.market.orders`, tick created, tick last repriced). |
| `Memory.evil`, `Memory.client`, `Memory.theMatrix`, `Memory.logo` | `main.ts` hacks, `console.ts`, `team.ts` | dead paths |
| `Memory.servers` | `server.ts` | orphan module |
| `Memory.history` | `history.ts` | orphan module |
| `Memory.zProfileAccumulator`, `Memory.zPostProfile` | `profiler.ts` | commented out |

## Cleaning up after a season reset

A fresh season needs a spawn (named `Home` for preference) and the
genesis/child flags for the metastructures; `Memory` starts empty and
everything in it is recreated lazily. Since 30 Nov 2026 `GlobalRespawn`
is scheduled by the code itself once a spawn stands in a room at RCL2 or
under with nothing scheduled (main.ts `autoBootstrap`), and
`layoutHome('<genesis>')` makes the hub's flags around that spawn
(season12/launch-checklist.md). Stale `Memory.creeps` entries with
`nest === "egg"` but no mission will be spawned by `SpawnDaemon` forever
if their role class resolves, so delete them when retiring a mission.
