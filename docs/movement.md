# Movement and Pathing

Three generations of movement code exist. Only **Rewalker** is live.

| Module | Status | Used by |
|---|---|---|
| `src/Rewalker.ts` (2019) | **live** | `creep.move.ts` (`moveTarget`), `job.creep.ts`, `job.scout.ts`, `job.swiper.ts`, `powercreep.ts`, `metastruct.ts` (xy helpers), `intel.ts` |
| `src/matrix.ts` (2017) | loaded, dead | cost-matrix helpers for team pathways; `getMat` cache, stall tracking in `Memory.rooms[x].stalls` |
| `src/routes.ts` | **live** (`dist` only) | `spawnold.findSpawns`, `role.depositfarmer.ts`, `deposit.ts` |
| `src/path.ts` | **live** (xy packing) | `pos.xy`, `room.packPos/unpackPos`; its `Path` class (multi-room road paths) is dead with `team.ts` |
| `src/FindRoute.ts`, `src/PriorityQueue.ts` (2022) | orphan | a custom `Game.map.findRoute` replacement, never imported |
| `src/spots.ts` | loaded | `getSpots(pos)` / `getBestSpot(pos)` scored neighbour tiles; used by `team.ts` only |

## Rewalker API

`defaultRewalker()` returns the module singleton. Main calls:

- `walkTo(creep, destPos, range=1, opts=null): WalkReturnCode` -> a `DirectionConstant`
  (1-8) when a move was issued, `OK` when already in range (and `_walk` memory
  is cleared), or an `ERR_*`. `opts` is a `WalkOptions` (`ignoreSK`,
  `chaseRepath`, `stayInRoom`, `averse`; every field optional, null = `kDefaultWalkOptions`, filled out
  by `walkOptions(opts)`). Nobody but the Rewalker's own callers passes it by
  hand: `MyBaseCreep.walkOptions()` is what a creep wants (null in `MyCreep`
  and `MyPowerCreep`; the fighters Guard, Wolf, Micro, Skhunter, Wicktwo and
  Immortan answer `mybasecreep.ts fighterWalk`, `{chaseRepath: 0.5}`), and
  `MyCreep.walkTo` folds `memory.rewalksk` in as `ignoreSK`. `creep.move.ts`
  goes through it too since 7 Nov 2026: `Creep.t` (creep.ts) is the creep's
  MyCreep and `moveTarget` calls `t.walkTo`, so a 2017 role's walk gets its
  job's options; `moveTarget` returns a `"move N@pos"` string while walking
  and `false` on arrival (as do `JobCreep.movePos`/`walkRange`).
- `chaseRepath`: chase mode. While the destination is in the creep's room
  and within 25 tiles (`kChaseRange`), each step plans afresh with that
  probability instead of following the stored path; a path trimmed and
  extended after a moving target (`kChaseCutback`) is a trail of where the
  target was, and a guard chasing psy372's ranger in W5N3 followed it (7 Nov
  2026). 0 (the default) keeps the trim-and-extend.
- `planWalk(creep, goals, opts=null)`, `getRoute`, `getRouteSet`, `getRouteDist`,
  `getMatrix(roomName, spec=false)` (`spec` a boolean for ignoreSK, or a
  `MatSpec`, see "Combat-averse walks" below), `getStuckTicks(creep)`. `planWalk` issues no move
  but overwrites `creep.memory._walk`, which the next `walkTo` builds on.
- `ignoreSK`: plan keeper rooms on a matrix without their keeper layer
  (`applyKeepers`: lair rings and keeper rings), for a creep sent at the
  keepers (Skhunter sets `memory.rewalksk`). Only a keeper room
  (`isKeeperRoom`: lairs seen, keepers known, or blind intel) gets that
  second matrix, cached for the tick under the room name plus an `SK`
  suffix; every other room answers its one matrix either way. Without it a
  walk to a keeper's side swept the whole room (2 a tile against 200+ in
  the rings) inside its op budget and stopped short (Oct 2026).
- Creep-free plans: `planRoad(from, goals, {maxCost}?)`, `planOffRoad`,
  `planSwamp` for a body that keeps full speed on roads only (plains 2, swamps
  10), on plains (1/5), or everywhere (1/1). They return a `PlanResult`
  (`path` without the origin, so `path.length` is steps; `goal` index or
  `ERR_NO_PATH`; `incomplete`, `cost`, `ops`), store nothing, and copy the
  goals before `cleanGoal` edits them. `moveTerrain(creep)` says which tier a
  creep is in. `ms.hub.ts` `srcDist` uses `planRoad`.
  `planBetween(from, to, range=1, terrain="offroad", opts?)` is `plan` with
  one goal: the walk between two points (`ms.invadercorethree.ts` takes its
  `cost` as `coreDist`).
- The stored walk, for a job that decides by what is already planned:
  `walkDest(creep)` (its destination, or null with none stored),
  `walkSteps(creep)` (steps left on the stored path) and
  `walkingTo(creep, dest)`. `walkTo` follows a stored walk to the same
  destination as it is, whatever range it is asked for; only a new
  destination replans (a detour or a path that runs out replans at the range
  then asked). `Corecleaner.approach` plans to range 1 of its spot and walks
  at range 40, so it stops early on the path that leads all the way in.

Helpers exported for everyone: `coordsToXY/coordsFromXY/toXY/fromXY` (the
`x*100+y` packing shared with `path.ts`), `getDirectionTo` (cross-room aware),
`positionAtDirection` (wraps to the next room), `atExit`, `cleanGoal` (shrinks
goals that spill over room edges), `matrixSerialize/Deserialize` (sparse when
small), `matrixAvoid(mat, pos, range, base = 10, step = 10)` (adds `base +
(range - d) * step` to each walkable tile at Chebyshev distance `d`),
`calcWeight(creep)` -> `[weight, moves]`,
`hasActivePart`, `whoami()`.

## How a walk proceeds (`class Step`)

Per-creep state lives in `creep.memory._walk = [destXY, destRoom, [firstXY, firstRoom, dirString], incomplete?]`.
The path is stored as a start position plus a string of direction digits
(`Path`), so it is cheap to serialise and to `step()`.

Each tick `walkTo`:
1. If the destination changed: re-plan when it moved more than 3 tiles or the
   path is short, otherwise `trim` the tail at the first tile within range of
   the new destination. If no tile is in range, cut the path back to the first
   tile within range + 2 (so the target's zig-zags are re-planned rather than
   recorded as a trail), re-plan from the creep if fewer than 3 steps remain,
   otherwise plan an extension from that tile and splice it on. Nothing
   compares the kept path with a fresh one, so a trail that stays more than
   range + 2 from the target (a wide loop or U-turn) is walked in full.
2. If the creep is on `path.first` or adjacent to `path.second`, advance the
   path (twice if it was bumped forward) and take a `waryStep`.
3. If it was bumped off the path, `rewalkTo`.
4. If stuck 3+ ticks (`RoomInfo.creeps` tracks same-position ticks per creep,
   ignoring fatigue), `rewalkTo`; otherwise retry the step.

`step()` also `bump`s a friendly, unfatigued creep standing on the next tile
into a random free neighbour. `waryStep` -> `needJuke` replans if the next tile
is more dangerous (hostile ATTACK within 2 / RANGED within 4) than the current
one. `rewalkTo` plans to fibonacci-spaced waypoints along the old path so it
rejoins instead of recomputing everything.

## Costs

`planSteps` and the `plan*` helpers share one search, `Rewalker._search`,
with the costs of the creep's `moveTerrain`: `plainCost 2 / swampCost 10`, or
`1 / 5` when MOVE parts >= other parts, `swamp 1` at 5x MOVE; `maxCost` =
`CREEP_LIFE_TIME` for `planSteps` (until Sept 2026 the creep's ticks to live, which
aborted the search on the first node for a creep short on life and left it standing), unbounded for `plan*`; `maxOps` = `4000 * route rooms`, capped at 20000 (PathFinder's
heuristic ignores `plainCost`, so slow creeps need several times the default
2000). Rooms are limited to the `findRoute` set via `restrictedRoomCallback`
for walks over 4 rooms; shorter walks search unrestricted. Either way a room
the route costs call deadly (`unsafeRoom`) that the walk would only cross,
neither its start room nor a goal room, is searched on `dangerMatrix`: its
own matrix with every tile that is not a wall or an obstacle raised to
`kDangerTile` (25), so a crossing costs more than a two-room detour (29 Oct
2026; before, a walk of 4 route rooms or fewer searched every room at terrain
cost and two crows cut through W26S5's level 3 stronghold and died). A restricted
search that comes back incomplete with ops to spare had nowhere left to go
(`findRoute` picks rooms by exits alone; an exit walled off inside its room,
W24S7's north exit behind two of its own extensions since Oct 2026, is one
it cannot see): `_search` then runs an unrestricted search with the same budget that
still refuses the rooms the route costs call deadly (`unsafeRoomCallback`:
`_getRoomCost` at `ROUTE_HOSTILE_CLAIMED` or more, so a hostile base with
towers or a deployed core, by sight, by the cost `gatherIntel` kept in
`Memory.Rewalker.rooms[x].cost` after an observation, or by name), logs
`Rewalker route A -> B dead ends ...`, and keeps whichever result is
complete or longer. An incomplete
search is logged (`Rewalker incomplete path ...`), `Step.incomplete` is set
(stored as `_walk[3]`), and only the first half of the partial path is walked
so the replan happens early. A walk whose start and goal share a room but
whose path leaves it is logged (`Rewalker intra-room walk leaves ...`) with
the rooms, cost and ops, since that only happens when the room's own tiles
were made expensive. Room matrices (`calcMatrix`) mark: foreign ramparts and all
non-walkable structures `0xFF`, roads `1`, the pockets the room's metas name (`setWalkAvoid`, from `MetaStructure.walkAvoid()`: the hub's shovel spot) `25`, keeper lairs avoided at range 3 (by `applyKeepers`, with the keeper rings; `calcMatrix` leaves the lair tile alone),
stuck creeps and, since 18 Nov 2026, parked power creeps `10+ticks` capped at `kMyStuckCap` 50 (own, since `bump()` can
move them) or `100+ticks` (others: `CostMatrix.set` clamps at 255, so one
parked over 155 ticks is a wall; never on a tile already `0xFF`: until 5 Nov
2026 a defender parked on its rampart made that tile walkable for its first
155 ticks there), hostile melee/ranged
avoided at range 2/4 (own and system creeps are skipped; until Sept 2026 our
guards repelled our own paths), every walkable tile beside a foreign rampart
`+kRampartReach` (150) while an invader core stands and an Invader creep with
a working ATTACK part is on a rampart (`applyRampartReach`: a stronghold's
defender walks its ramparts and hits one tile out, far from where the range-2
avoid sits, and killed a drill that way; not once the core is gone, when the
defenders are inert and the cost on a dismantler's last tile only floods the
search), and any recent own tombstone marks the whole room
expensive for a while. Matrices for rooms without vision are kept serialised in
`RoomInfo.mat` and rebuilt when vision returns.

Source Keepers are not in that creep loop. A keeper walks once from its lair
to a tile beside its resource and stands there attacking within range 3, so
`SKInfo` (exported by `Rewalker.ts`) records the four standing tiles, one per
source and ordinary mineral sorted by id, `0` until a keeper has been seen
there. Each `RoomInfo` keeps one and, every visible tick while an entry is
still `0`, fills the zeros from the keepers standing beside their resources
(`SKInfo.recalc`) and then from `Rewalker.blindSKInfo(roomName)`, which reads
`Memory.Rewalker.rooms[x].sk`. `Rewalker.gatherIntel(room)` (called from
`strat.init` for every visible room, after `updateIntel`) writes that copy
whenever the heap's `SKInfo` changes, so the two agree. Until Oct 2026 the
copy lived in `Memory.rooms[x].intel.sk` behind callbacks `intel.ts` set on
the Rewalker; it is Rewalker's own memory now (`Rewalker.memory()`, which
makes `Memory.Rewalker` on first use and can be overridden). With vision
the matrix gets a range 3 avoid at every known tile (50 per ring: 50, 100, 150 on top of the terrain, since a keeper does 100 a tick at range 3 and the old 10 let a 12-cost ring beat a 15-tile detour) and a range 4 avoid (40 per ring)
around a resource whose keeper is still unknown (`applyKeepers`, which also rings the lairs). The snapshot in
`RoomInfo.mat` is taken before that layer, so without vision it is laid
again from the cached `SKInfo`, the callback asked only for entries still
`0` (a known tile is never replaced). A room never seen gets the callback's
answer alone.

Route costs for `Game.map.findRoute` (`routeCallback`): own claimed 1, own
reserved 2, highway 3, ally reserved 4, normal 5, ally claimed 6, hostile
reserved 7, SK 8 (equal to a reservation at 7 until 7 Nov 2026, when a tie
sent swipers through W5N4's keepers instead of a reserved W4N3), hostile
claimed 50 when the room has a tower (a towerless foreign claim costs 7, as a
reservation, since Oct 2026), and 50 for any room holding a deployed invader
core (level 1 and up, whatever its controller); a room where we were recently
killed costs +20 for 2000 ticks. The tower cost was 25 until 7 Nov 2026: a
murder in a reserved room (7 + 20 = 27) then outranked a tower room, so the
W6N2 swipers were routed through psy372's W6N3 towers, and counted as deadly
itself (`unsafeRoom`); at 50 a murdered room always stays the cheaper and the
safer. `isAllied` only treats `SYSTEM_USERNAME` as allied. Routes are cached
500 ticks per unordered room pair, and every cached route that starts, ends
or passes through a room is dropped the moment that room's cost changes:
recomputed to a different value in sight (`purgeRoutes`, from
`RoomInfo.update`, logged `Rewalker W18S6 route cost 5 -> 50: dropped N
cached routes`; a first look compares against the blind or guessed cost), or
its blind entry lapsing (`blindRoomCost`, since 7 Nov 2026; before, a murder
mark lapsing out of sight left the detour it had caused cached), so a base's
towers coming into view reroute the next plan instead of the one 500 ticks
later. A room that got cheaper also drops the cached routes that go round
it (since 13 Nov 2026): every route with the room no further off its two
ends, in rooms, than the route is long plus 2. Until then only the routes
through the room went, so the detour a murder mark had caused outlived the
mark by up to 500 ticks: W4N4 back at 8 from 28, and the W3N4 > W5N1 walk
still went round by W2N3 and its guard.
`calcRoomCost(room)` returns the cost with a
`ttl` (how long to trust it blind: 20000 for a base, the collapse timer for
a core, the reservation's `ticksToEnd`, 2000 for a murder) and a visible
room's `RoomInfo` recomputes it every 50 ticks (a murder holds its +20 for
the whole 2000; until Oct 2026 `until` held a duration, so the cost was
recomputed every tick and the hold never held). Those costs live on the
heap; `gatherIntel` writes `[cost, expire]` to `Memory.Rewalker.rooms[x].cost`
whenever a visible room's cost differs from its name's guess and drops the
entry when it no longer does, and a room out of sight (or every room after a
push) is asked of `Rewalker.blindRoomCost(roomName)`, which returns that
entry while it has not expired, and only then guessed from its name
(`guessRoomCost`: highway, SK, normal).

## `routes.dist(from, to)`

Room distance via `Game.map.findRoute` length, memoised in a module map and in
`Memory.dists` when >4. `isHostile(roomName)` reads `RoomIntel` (owner not
`deft-code` with RCL>2, or an invader core).

## Job-level movement (`src/job.creep.ts`)

`JobCreep.moveRoom(roomName, xy=2525, range=20)`, `moveTargetRoom(target)` (steps
off the exit tile once inside), `moveDir`, `moveTarget`, `movePos` return
`Task2Ret` (`"start"` on arrival, `"wait"` while moving). `walkRange(target)`
is range 3. `moveChase(target)` walks (Rewalker) to range 1 and then steps
with `moveDir` toward the target, so the last step needs no path and follows
a target that moves, and the Rewalker never paths onto the target's tile, so
a stationary target (one of our creeps) is not bumped off it; `"wait"` once
on the target's tile. It takes any target with a `pos`, creeps, structures
and construction sites alike, so callers must not special-case the target's
type: a walkable target is stepped onto (`Paver.shield` on a road or
container site), a blocking one keeps the creep pressed against it
(`Wolf.attack` on an invader core).

## Walk options: `stayInRoom` (Nov 2026)

`WalkOptions.stayInRoom` (default false): a walk whose start and goals all
lie in one room is searched in that room alone. By default a walk of four
rooms or less may search any room, and a path to a tile a few steps away
leaves through an exit and comes back when the room's own tiles are dear
(the danger zone the matrix puts round an armed creep); `Step.planSteps`
logs `Rewalker intra-room walk leaves ...` when that happens. `Toxic` sets
it (`kToxicWalk`): baiting psy372's ranger in W5N3 its approach stepped out
of the room, `decide()` read that as out of position and walked it back
toward the room's middle, and the next approach took it out again. Not the
default, because a pocket behind an exit is only reached through the next
room (W3N4's west edge at y 39).

## Combat-averse walks: `WalkOptions.averse` (15 Nov 2026)

Opt-in, for civilians that work beside armed creeps (Vulture, Skvulture:
their `walkOptions()` return `{ averse: spec }`). Every other walk is
unchanged: `averse` defaults to null and none of the code below runs.

- `AverseSpec = { keepers: boolean }`: whether Source Keepers count.
  `threats(roomName, keepers)` (cached per tick) lists the armed hostile
  creeps in sight: "ranged" with a working RANGED_ATTACK part (keepers
  have both, so they are ranged), "melee" with ATTACK only. Unarmed creeps
  and WORK-only dismantlers are no threat; allies (`isAllied`) are skipped.
- Bands per threat (`kAverseRanged` / `kAverseMelee`, exported):
  `block` 3 / 1, `flee` 4 / 2, `replan` 5 / 3, `fleeTo` 6 / 4, `soft` 6 / 4.
- The averse layer (`applyAverse`, on a clone of the room's ordinary
  matrix; per tile the highest weight any threat puts there, so rings do
  not stack; terrain walls and 0xff tiles untouched, an empty tile priced
  2 plain / 10 swamp first, the sum clamped at 254):
  - `avert` (the ordinary averse walk): `block` rings 0xff (closed),
    the flee band out to `flee` +`kAverseNear` 60, out to `soft`
    +`kAverseSoft` 20.
  - `flee` (stiff): the `block` rings cost `kAverseStiff` 100 plus
    `kAverseStiffStep` 30 a ring further in instead of closing, the rest
    as `avert`. Used by `fleeWalk`, and by an averse `_search` whose start
    lies inside a block ring (every neighbour would be closed).
- `averseViable(goal, spec)`: a goal (range 3 or less; wider ones are left
  to the search) is viable when some floor tile within its range lies
  beyond every threat's `flee` band. `walkTo` with `averse` returns
  `ERR_NO_PATH` without moving for a goal that is not, and `planWalk`
  searches only the viable goals (`ERR_NO_PATH` when none; the index
  returned is still into the caller's list).
- A stored walk (`_walk`) is not trusted: with `averse`, `Step.walkTo`
  replans when any of the next 8 tiles of the stored path lies in a
  `block` ring of this tick's threats (`Step.averseBlocked`).
- `fleeWalk(creep, spec, ignoreSK, out)`: a PathFinder flee search on the
  stiff matrices to `fleeTo` of each threat (with `out`, one past `soft`),
  in the creep's room alone unless that finds no complete flight (then two
  rooms, never an unsafe one), and one step of it; stores nothing.
- The creep side is `averse.ts`: `averseStep(me, spec)` each tick first
  (within `flee`: flee, "flee"; within `replan`: drop `_walk`, "replan";
  else null), `averseHold(me, spec)` (out of every ring, for a job whose
  target is not viable), `averseViable(pos, range, spec)`,
  `averseReport(name)` on the console.

### Matrix cache keys

Every room matrix lives in one per-tick cache (`_cache`, dropped when
`Game.time` changes, so a matrix laid round this tick's hostile positions
is never read on a later tick) under a key composed by `matrixKey`:

```
<room>[SK][|avert|flee[K]][+danger]
```

`SK` only for a keeper room built without its keeper layer (ignoreSK on any
other room collapses to the plain key, as before); the averse part only
while the room holds a threat of that spec (a room without one shares the
plain matrix: the common case), `K` when keepers count; `+danger` for
`dangerMatrix`, which is built from the matrix of the same key without it.
`RoomInfo.update` primes the plain key. `matrixKeyFor(roomName, spec)`
returns the key a walk would use this tick. `RoomInfo.mat` (the serialised
snapshot for blind rooms) is only ever the plain build. Until 15 Nov 2026
the keys were the room name, plus `SK`, plus `+danger`, written out at each
call site; the plain keys are unchanged.

## `walkRoom` and the border flip (Nov 2026)

`walkRoom(room, range = 20)` (`mybasecreep.ts`, behind `MyCreep.walkRoom`
and `MyPowerCreep.walkRoom`) is `walkTo` to within 20 of the room's middle.
It ends in whatever corner the creep comes in by. Where that corner is a
pocket (the same W3N4 west edge), the job's walk to its real target leads
back out through the neighbour, and there the job, seeing the creep outside
its room, called `walkRoom` again: a new destination, a replan, and a first
step back onto the border tile. The creep stood on the exit tiles flipped
between the rooms every tick (the power creep Magellan, W4N4 49,39 and
W3N4 0,39, 500 ticks on 12 Nov 2026, on a renew trip).

Two rules since:

- A job that knows its target in the other room walks to the target from
  wherever the creep is, one destination the whole way:
  `MyPowerCreep.runRenew` walks to the power spawn, the bait quest's trips
  to the home storage, the reload store, the controller or its wait spot.
  `walkRoom` is for rooms the job cannot pick a target in yet.
- `walkRoom` holds: called outside the room while the stored walk
  (`memory._walk`, the last walk asked for) has its destination inside it,
  it keeps walking that walk instead of planning to the middle. So a job
  that picks its target only once inside, and whose path then leaves the
  room, is carried round by the same path. A stored destination of exactly
  25,25 is not held (that is `walkRoom`'s own).

