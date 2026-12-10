# Metastructures: Base Planning and Upkeep

File: `src/metastruct.ts` (1739 lines, 2019-2020). Driven by `FlagService`
(`src/service.flag.ts`) and run from `ClaimedStrat.run()` -> `room.meta.run()`.
The flags described here are the only flags that exist in the game today.

## Concepts

- **MetaManager** (`room.meta`, or `getMetaManager(roomName)` for a room
  without vision; one instance per room per global, in a module-level map):
  loads `Memory.rooms[name].meta.metas` into `MetaStructure` instances sorted
  by priority desc then name, and exposes `run()`, `runUnowned()`, `getSpot`,
  `getSite(s)`, `getMatrix`, `path`, `spawnEnergy`, `maxHits`, `getLinkMode`.
  It also owns the room's **traffic** (roads; see Traffic below).
  Never construct a second manager for a room: each `save()` overwrites the
  room's meta list with that instance's view. `hasMetas(roomName)` answers
  from raw memory without allocating anything.
- **MetaStructure**: one planned cluster. Persistent form is `MetaMem`:

  ```
  { name: "hub", color: COLOR_x (template rotation), priority?: number, xy: anchor,
    points: { hub: xy, shovel: xy },            // named standing spots
    structs: { extension: { 2: [xy...], 3: [xy...], 9: [xy...] }, ... }, // by RCL
    onramps?: xy[],                             // Meta_wall only
    retire?: { [xy]: rcl },                     // tile retired from this RCL on (see Retiring structures)
    traffic?: TrafficMem[] }                    // stored traffic entries (Meta_rroad); see Traffic
  ```

  Level `9` (`kAllLvls`) means *optional*: offered at every RCL but only by
  `makeSite`'s second pass, after all required sites, and purged when
  `ERR_RCL_NOT_ENOUGH`.
- **Templates**: ASCII layouts with a legend `{ char: [rcl, STRUCTURE_x] }`,
  digits for named points, `.` for empty. `rotate()` flips/rotates by the child
  flag's secondary colour (RED, ORANGE, BLUE, YELLOW, PURPLE; anything else = as
  drawn).

## Registered metas (`@registerMeta`, class name `Meta_<role>`)

| role | priority | what it plans |
|---|---|---|
| `hub` | 104 (`kHubPriority`, a getter; saved hubs say 102) | 4x4 core: spawn(1), towers(3/5/7), roads, storage(4), link(5, built with the ctrl link ahead of the source links: Link order below), terminal(6), factory(7), power spawn(8); points `hub`, `shovel`; ramparts on everything important. Link mode `hub`. The `shovel` spot (between storage, terminal and the hub spot, one way in) is a walk pocket: `walkAvoid()` has the Rewalker charge `kPocketCost` 25 for it, so walks reach the terminal by its open side (13 Nov 2026). |
| `cap` | 101 | 5x5 extension cluster with a centre container (RCL2-4). Link mode `sink`. |
| `lab` | 0 | 10 labs (RCL6-8), 2 spawns, observer, nuker. Its spawn energies are filled last. Traffic: a road from the storage (level 3) and one from the planned terminal (level 6; since 13 Nov 2026) to beside its anchor. |
| `extna` / `extnb` / `extnc` | 0 | Optional (level 9) extension fields, 3x3 / 5x5 / 7x7 checkerboards with roads at RCL5. Tiles are stored nearest the `hub` spot first (`Meta_extn.orderByHub`; storage site, then the anchor, without a hub), which is the build order; `migrate()` re-sorts fields planned earlier. |
| `asrc` / `bsrc` | 103 | Source cluster: container(2, but held back below RCL3 until a spawn stands in the room; `migrate()` moves older RCL3 entries) on the path step nearest storage (the parent flag stands in for storage while no storage meta is saved), road, link at the adjacent tile nearest storage (asrc 5, bsrc 6 via `Meta_asrc.linkLevel` / `kLinkLevels`; ctrl and hub outrank both, so asrc's is built at RCL6 and bsrc's at RCL7: Link order below; `migrate()` and `relevelLinks()` move a link saved at another level), extensions(3) on the other free neighbours, except a neighbour beside terrain wall (any of its 8) that is not beside the source (`Meta_asrc.extnTile`, Dec 2026: E5N8's bsrc in a corridor planned its extensions across the way past) (RCL3 since 26 Sept 2026: an RCL2 srcer is too small to keep them filled, so `cap`'s hauler-fed RCL2 field builds first; `migrate()` lifts entries saved at RCL2). `myspot` = container tile; `targetid()` = the source. Link mode `src`. The child flag's secondary colour overrides the container tile: RED takes the second-best neighbour, PURPLE the third-best (ranked by weighted path cost to storage, `Meta_asrc.pickSpot`); any other colour keeps the best. |
| `min` | 0 | Flag beside an ordinary (non-thorium) mineral: extractor(6) on the mineral, container(6) on the flag tile, point `mineral` there. Needs vision to plan. A flag put on the mineral is moved to the standing spot: the last step of the walk from the storage (else the parent flag) to the mineral, else the free tile beside it nearest that origin; the plan then matches the moved flag next tick, so YELLOW then GREEN works as usual. |
| `spawnsrc` | 103 | (`metaboot.ts`) A source worked by a creep with no MOVE (`job.spawnminer.ts`). **The flag stands on the spawn** (the anchor); the source is kept in `mem.src`. Put the child flag on a source and the planner lays the meta out and moves the flag to the spawn tile it picked: the miner's spot is the free tile beside the source with the most free tiles around it (ties: the cheaper walk to the storage, or the genesis flag standing in for it; child flag RED = second best layout, PURPLE = third), the spawn the tile beside the spot with the most tiles to hatch other creeps onto. Move the flag afterwards and the replan takes the flag's tile as the spawn (it needs a free tile beside it that touches a source; else the plan fails and logs why). Around the spot: the access tile (first step of the spot's path to the storage; an optional road, kept free so haulers reach the container), the spawn(1), a tower(3), extensions(2) on every tile left; ramparts(4) over the spawn and tower. Container(1) on the spot, held back below RCL3 until the spawn stands (the miner lays the site itself). Point `spawnsrc` = the spot, `targetid()` = the source. `spawnDirections()` keeps every creep but the miner off the spot (see spawning.md). `migrate()` re-anchors metas saved while the flag stood on the source. |
| `dumper` | 0 | (`metaboot.ts`) The storage a room fed from outside dumps into, with the upgrade spots beside it. **The flag stands on the storage** (the anchor, storage(4)). Put the child flag on the controller and the planner picks the tile and moves the flag there: one flee search (`fleePath`, below) from the controller to the nearest tile 4 from it with one clear tile between it and every terrain wall. Move the flag afterwards and the replan is built around the flag's tile. From the storage a path is walked to the controller: its first tile within upgrade range (3) is the point `ctrl` (the `Ctrl` job's spot) and holds the second container(1); with the storage 4 out that is the tile beside it. The other tiles beside the storage within 3 of the controller become `ctrl2`, `ctrl3`, ... (at most 4 spots), each kept only while creeps standing on all of them leave a way from the controller's side to the storage (child flag RED: all of them regardless). Until RCL4 a container(1) on the storage tile (not offered from RCL4; the upkeep destroys it for the storage site); the spot's container is retired at RCL5 when it is beside the storage and kept when the flag was put further out. `migrate()` re-anchors metas saved while the flag stood on the controller. |
| `boost` | 0 | (`metaboot.ts`, 13 Nov 2026) The boost pad of a room booted without a hub (optboost.ts, Startup's `boost`). The flag stands on the middle of a 3x3 template `.ar / rrT / .tr`: `a` the pad's one lab(6), which boosts creeps beside it (no unboosting: [boost-mechanics.md](boost-mechanics.md)), `.` unplanned, `T` the terminal(6), `t` the room's second tower(5), `r` roads(5): the middle one joins the other three, the corner one beside the lab and the terminal both is the Chemist's stand. No point; `migrate()` drops the `unboost` point and container of pads saved before 14 Nov 2026. Ramparts over the lab, terminal and tower at their levels (maxHits: full, ramparts at the RCL table). Secondary colour rotates it. The plan fails (logged) when a tile is terrain wall or on the edge. Placed with `placeBoost(genesis)` (below). |
| `cont` | -10 | A lone container(1) on the flag tile, point `cont` there; road origin -> flag tile, range 1. The lowest priority of any container holder, so `makeSite` fills it last and `purge` removes it first when containers run short. |
| `reactor` | 10 | Season 11: extractor(6) over the thorium mineral on or beside the flag, nothing else (warboys carry thorium straight to the sector core); traffic: a road from the origin to beside the thorium on swamp tiles only (`rcl kNoRoad, swamp 3`). Outranks `min` because `CONTROLLER_STRUCTURES.extractor` is 1 at every RCL and `makeSite` spends it in priority order. |
| `ctrl` | 105 (`kCtrlPriority`, a getter) | Path from flag to storage (parent flag without a storage meta). Flag on the controller: point `ctrl` at step 2, link(5) at step 3. Flag anywhere else: point `ctrl` on the flag tile itself, link(5) at step 1 (warns if the tile is beyond upgrade range 3). The link tile is the path step only when no other planned meta claims it (`MetaManager.claimants`: any structure at any level, roads included, or a spot); otherwise `Meta_ctrl.linkTile` takes the free neighbour of the spot nearest the storage site, and `migrate()` moves a saved link off a claimed tile the same way (Rote's sat on the hub's road, Wind's on its factory, Oct 2026: the path walks planned roads cheaply, so step 1 landed on one). Child flag secondary colour RED: no link at all and the container is never retired (`Meta_ctrl.addContainer(mem, false)`); recolour and YELLOW to replan. Otherwise: container(2) on the `ctrl` point, kept beside the link through RCL7 and retired at RCL8 (`kCtrlContainerRetire`; until 10 Dec 2026 at the link's level, 5: a room pushing its controller at RCL6-7 spends more than one link delivers; the meta outranks every other link holder, so its link is the first built: Link order below) and left to decay (`Meta_ctrl.addContainer`; `migrate()` adds it to metas planned before Sept 2026). Link mode `sink`. |
| `tripod` | 0 | Three towers around a point (`parkedLayout`); deployed layout with link and roads exists but is not used. Declares a traffic entry from the origin to the tripod spot (range 0). |
| `shield` | 0 | Rampart shell sealing a gap: the flag's row out to terrain wall each way is the gap. Every gap tile is a range-2 goal in one PathFinder search from the parent (genesis) flag, restricted to the room, on a terrain-only matrix; a path ends on entering that band so it never crosses the gap. The tile reached gets a rampart (level 3) and is blocked, repeated until no complete path remains (at most 80 ramparts, CPU-gated). Needs the parent flag in the room. Ramparts repair at the RCL table. Declares a traffic entry from the origin to the flag tile (range 0), so the road to the exit crosses the shell. |
| `wall` | 0 | Rampart line through the flag, east and west along its row, or north and south along its column when the flag's secondary (or primary) colour is RED, saved as `mem.vertical` so a recolour replans (Dec 2026: only the primary counted, and a GREY/RED child planned a row); each way runs to terrain wall or the room edge. Every tile of the line is a rampart(3) with a road(7) under it, as the bubble's shell, and so are the first 2 steps of the walk from the flag back toward the storage site, else the parent (genesis) flag (`storageOrParent`): the gate. One traffic entry, origin to the flag tile (range 0). Until Dec 2026 every other tile was a constructed wall, crossed by a parallel road and an on-ramp (road + rampart, `mem.onramps`, repaired at `rcl-3`) from each rampart, and a room whose hub was not yet saved (E5N8) planned no wall; `check()` replans such a plan (no road under the flag). |
| `nuke` | 200 | Auto-created by `checkNukes(room)` (never called): ramparts over blast tiles with hits scaled by expected damage. |
| `etc` | 0 | (`metaetc.ts`, 18 Nov 2026) Everything else: a list of structures adopted by hand, so what was built outside the templates is rebuilt, repaired and counted as planned (`purge` destroys a built structure no meta plans). No template; the `etc_<genesis>` flag is a pointer and its secondary colour a command, run by `Meta_etc.resume()` on every pass that walks the children (CYAN included), after which the meta saves itself (`setMeta` + `save`) and the flag goes GREY: **YELLOW** adopts every construction site of ours in the room (`Game.constructionSites`, so blind too), **BLUE** every buildable structure under the flag that is not another player's plus a site of ours there (needs vision), **RED** forgets them all (the meta is deleted, the structures stand). A structure another meta or the traffic plan already plans on the tile is left to it. Adopted at the room's RCL at the time (0 in a room not ours). `check()` ignores the flag's tile and colour; a genesis BLUE replans it as itself. `draw()`: the usual ghosts of what is not built, and a line from the flag to every planned tile (green built, dashed orange not). Ramparts and walls repair at the RCL table, the rest in full. |
| `bubble` | 0 | (`metabubble.ts`) A rampart shell around the whole base, from a `bubble_<genesis>` flag anywhere in the room (its tile means nothing). Covers every structure the other metas plan, roads, ramparts and constructed walls aside: a planned wall is part of the defence, so no shell goes round it and every search takes its tile as impassable, a shell ending against a wall line as it does against terrain (18 Nov 2026; a wall built by hand counts once an `etc` meta adopts it). A rampart another meta plans on a tile where nothing else is planned (a `shield` line, another meta's gate) is a barrier to the shell searches the same way, though not to the gates' roads (Dec 2026): an entrance a shield seals gets no shell, nor does what lies behind it only that way. Each structure has a reach, 3, or 5 for a spawn (18 Nov 2026; a saved bubble keeps its shell until a BLUE replan): (1, 2) a structure within its reach of an exit tile or of an inner tile (a walkable tile one step in from an exit, where the engine builds only roads and containers), whatever its distance from the edge, gets a rampart of its own (level 5; a spawn that close at 5 is tried at 3 first and keeps that reach when it fits; the older test also asked for edge bands and missed E8N8's lab spawn at 25,4, whose shell ended on the unbuildable inner tile 30,1, Dec 2026); no rampart is ever planned on an edge, wall or inner tile (`buildable`: a phase 3 search that ends on one gives the structures in reach of it their own ramparts instead, a gate stops short of one); (3) the shell: from the middle exit tile of each entrance (`entrances.ts`), one PathFinder search to within its reach of any structure left, every structure, exit tile and earlier shell tile impassable; the path's last tile gets a rampart (5) with a road under it (7) and blocks, repeated until no complete path remains (cap 400); (4) the gates: a path from the traffic origin to each entrance, the 2 path tiles before its first shell crossing become shell tiles and the last one a traffic entry (`src kOrigin, range 0, rcl 7`). Planned as a generator yielding after each search, driven 1 CPU a tick by `Meta_bubble.resume()` from every `runGenesis` pass (see Multi-tick planning below). Ramparts repair at the RCL table (`calcRampWallHits`), roads at Full. `check()` ignores the flag's tile and colour, so only BLUE replans a saved bubble. |

Roads are not a meta role: the manager plans them (next section).

## Traffic (`MetaManager` + `src/metatraffic.ts`)

Design notes: [traffic-design.md](traffic-design.md).

A meta declares the roads it wants as **traffic entries** by overriding
`traffic(): TrafficMem[]` (default: `mem.traffic`, entries stored at plan
time, used by the mission metas):

```
{ src: xy | kOrigin, dest: xy, range?: n (default 0), rcl: level, swamp?: level (default rcl) }
```

Both tiles are in the meta's room. Plain tiles of the road are built from plan
level `rcl`, swamp tiles from `swamp`; `kNoRoad` (10, above every level) means
never, so `{rcl: kNoRoad, swamp: 0}` is a road built on swamp only. Where
entries share a tile the lowest level wins. `src: kOrigin` (-1) starts at the
room's traffic origin, resolved when the traffic is planned. Every entry
searches at the shared weights (an old `swampCost` field in memory is ignored).

| meta | entry (`rcl = swamp = 3`, `kTrafficLevel`) |
|---|---|
| hub | nodes (below) |
| cap / lab | origin -> anchor, range 2 / 1 |
| extna / extnb / extnc | nodes (below) |
| asrc / bsrc | nodes (below) |
| ctrl | origin -> the ctrl spot, range 1 |
| spawnsrc / dumper | nodes (below); the dumper also declares origin -> beside its `ctrl` spot, plain tiles from level 3 and swamp tiles from level 2 |
| min | origin -> anchor (container), range 1 |
| boost | origin -> beside the middle (the flag tile), range 1, plain and swamp from level 5 (the terminal is ringed as every planned terminal) |
| cont | origin -> anchor (container), range 1 |
| wall | origin -> the flag's rampart, range 0 |
| rroad (missions) | stored entries, levels 0 (see Mission-planned metas) |

**Traffic nodes** (Nov 2026). The entries above tie one meta to the origin
and nothing else, which leaves two parts of a base that are near each other
but far from the storage joined only through the fork of their branches (in
W5N1 the spawnsrc and an extension field 4 tiles away were 21 road tiles
apart). So the metas that are ends of the room's traffic declare **nodes**
instead (`MetaStructure.trafficRoots()` / `trafficLeaves()`, `TrafficNode =
{ xy, range, rcl?, swamp? }`), and the manager derives the entries
(`MetaManager.nodeTraffic`): a road between every two roots (each pair once)
and from every root to every leaf.

| meta | nodes |
|---|---|
| hub | two roots: the storage and the terminal, range 1 |
| dumper | a root at its storage, range 1 (swamp from level 2) |
| asrc / bsrc | a root at the container spot, range 1 |
| spawnsrc | a root at the miner's spot, range 1 (swamp from level 2) |
| extna / extnb / extnc | a leaf at the anchor, range 1 / 2 / 3 |

`range` is how near the road must come when the node is the far end; as the
near end the search starts on the node's own tile. Levels default to 3
(`kTrafficLevel`) and an entry takes the lower of its two nodes'. Roots go in
meta order with the root on the traffic origin first, so the trunks still
radiate from the storage; with no root on the origin (a genesis flag
standing in for a storage not planned yet) the origin itself is a root.
Node entries are planned ahead of the metas' own entries, which coalesce
onto them. A room whose plan already joins its nodes well keeps its roads:
W3N4's replan came out at the same 135 tiles.
All base entries start at `kOrigin`. The **origin** (`trafficOrigin()`) is the
planned storage site, else the genesis flag (`memory.name`) while it is in the
room: the rule `storageOrParent` applies at plan time, applied at traffic time,
so a moved storage moves every road (a mission leg's home-room entry too).
Entries whose origin is missing are left out; with only the flag, its tile is
kept free of roads for the storage.

The **plan** is `Memory.rooms[x].meta.traffic`, a `MetaMem` named `traffic`
holding only roads by level plus `sig` (input hash), `at` (tick planned) and
`fail`. It is not in `meta.metas`: at runtime it is a `TrafficPlan` held by the
manager (`man.traffic`), and `makeSite`, `purge`, `maxHitsInner` and
`getMatrix` walk `man.planned()` (metas plus the plan, in `metaOrder`; the plan
sorts at priority 0 under the name `traffic`, where the old meta sorted).
`getMatrix()` includes the plan's roads; the planner itself uses
`getMatrix(['traffic'])`.

**Planning** (`trafficMatrix` + `planTraffic`):

1. The matrix: the metas' own (standing spots `0xFE`, structures `0xFF`,
   roads 10), then with vision every structure a road cannot share a tile with
   (containers too) and every source, mineral and deposit `0xFF`, and every
   site but our own road and rampart sites `0xFF`. Roads go on a ladder below
   plain: a road laid by the plan in progress 8, a road another meta plans or
   the traffic plan being replaced holds 10, a built road in no plan its
   terrain; plain 12, swamp 24. The free tiles beside every source, mineral
   and the controller cost 48 (`kNearCost`). Exit tiles cost `0xFE` (only an entry's own end
   uses one). Terrain walls never get a walkable cost, except built tunnels.
2. Rings: level 3 roads on the free neighbours of every planned storage,
   terminal and spawn.
3. Entries grouped by `(src, rcl, swamp)` in order (metas by
   priority then name). Per group: multi-goal
   searches from `src` to every open entry's dest (single room, heuristic
   weight 8), closing the entries the path ends in range of; each path is laid
   at the group's levels and stamped 7, so later paths coalesce onto it. The
   `src` tile is laid with the first path when a road can stand there (a
   storage or spawn src is blocked, a border src is an exit). A search that
   reaches no goal closes the nearest open entry as failed (`fail`); its partial
   path is laid only if it ends within range + 1 of the dest.
4. Lay order is build order: in our rooms each path from its src outward, in
   rooms we do not own from its dest back (a remote's first sites sit by the
   containers, where the harvesters build them).
5. Out of CPU (`canRun`, bucket 8000) the whole plan is discarded and retried
   50 ticks later; a plan starts only with the bucket at 9000.

**When** (`updateTraffic()`, first thing in `run()` and `runUnowned()`):
`setMeta`, `deleteMeta` and `save()` mark the traffic dirty; the next upkeep
pass with vision compares `trafficSig` (hash of the resolved entries and of
every meta's name, priority, anchor, colour, structs and points) with the
plan's and replans if they differ, so any saved change (a field moved or
rotated, a meta added or deleted, the storage moved) replans. One room per tick,
not in a manager's first 10-60 ticks after a global reset, and that pass places
no site. A room whose metas stop declaring traffic has its plan dropped a tick
later unless traffic is back by then (Startup and Remote remove and re-save
their road metas in one tick). Committing or dropping a plan removes our road
sites on the tiles it no longer holds (unless another meta plans a road there),
through `Game.constructionSites`, so without vision too; dropped built roads
decay, as retired ones do. BLUE clears the plan's stored signature. Bump
`kTrafficVersion` to replan every room after changing the planner.

Console: `Game.rooms.X.meta.trafficStatus()`, `.replanTraffic()` (now, bucket
and vision permitting), `.getTraffic()`, `Memory.rooms.X.meta.traffic`.

## Flag protocol (`runGenesis`, driven by `FlagService`)

`FlagService` (a `@daemon` in the `low` row) iterates `Game.flags` every tick:
`COLOR_ORANGE` primary -> `runGenesis(flag)`; `COLOR_GREY` primary with no parent
-> `flag.remove()`; `COLOR_PURPLE` primary -> the flag's name, with `_` read as a
space, is a service command (`Swipe_W4N3_W3N4`): `Service.spawn` it if not live
and remember it, and `kill()` any remembered command whose purple flag is gone.
Missions are refused: one that spawns is killed at once (its empty
`Memory.missions` entry removed) and counts as a failure. A failure, or a name that
spawns nothing, turns the flag white with purple secondary; recolour it purple to
retry. The processes
are transient and the set is in-memory, so both rebuild from the flags after a
global reset; a purple flag naming an already-live scheduled service is left alone.

Every `runGenesis` pass first stamps the flag's name into the room's meta
memory (`Memory.rooms[x].meta.name`). `makeSite` names spawn sites from it:
`<name>`, then `<name>er`, then `<name>est` (a genesis `Port` gives `Port`,
`Porter`, `Portest`); a name already used by any of our spawns or spawn sites
is skipped, and with all three taken the game picks its own name
(`MetaManager.spawnNames` / `createSite`). Rooms whose genesis flag has not
run since this was added have no name and get game-picked spawn names.

A **genesis flag** is any flag with primary `COLOR_ORANGE`. Its secondary colour
is a command; after acting it usually resets itself to `COLOR_CYAN` (idle):

| secondary | action |
|---|---|
| GREY | Create a `COLOR_GREY` child flag for every meta already in memory (so you can see/move them). |
| WHITE | Remove all child flags. |
| BROWN | Delete metas whose child flag is also BROWN, then save. |
| YELLOW | Plan (`Meta_<role>.plan`) for children that have no meta yet; draw the result. |
| GREEN | Save all newly planned/changed metas into room memory (`setMeta` + `save`). |
| BLUE | Force re-planning of every child even if its meta still matches, and of the traffic. |
| PURPLE | Make the child flag of the best next extension field (`placeBestExtn(genesis, 1)`, below), log what it compared, then CYAN. Children are not walked that tick. |
| CYAN | Idle. |

**WHITE child flags** (14 Nov 2026): a child flag whose secondary colour
is WHITE is placed by flee (`metaboot.ts` `placeWhite`) on any pass that
walks the children: every genesis colour but GREY, WHITE and PURPLE, so a
CYAN genesis does it on its next tick (CYAN walks the children every tick
anyway; no planning is woken). One `fleePath` search from the **genesis
flag's** tile with the room the class declares (`MetaStructure.placeRadius`,
the template's half-width, and `placeWall`, clear tiles to terrain walls,
default 0): the template off the genesis tile, off terrain walls, 4 tiles
beyond it from the exits, overlapping no tile a saved meta or the traffic
plan claims (roads included) and no footprint (square of its radius) of
another unsaved child flag; the path crosses no planned structure. The
flag's own saved meta and footprint do not count against it (the traffic
plan's roads to it do). The flag moves to the path's end and its colour
goes back to its saved meta's `mem.color`, else its plan's in
`memory.newer`, GREY when that is missing or WHITE (on the pass after the
move: the server applies one flag intent a tick). No radius on the class,
or no site: the flag stays, is recoloured all the same, and the log says
why (`WHITE placement: ...`). Nothing is planned or saved that pass; the
moved flag then follows the usual rules (a saved meta or a plan in
`newer` fails `check()` and is replanned into `newer` on the next pass,
one with neither waits for YELLOW, GREEN saves). A class with `resume()`
(`Meta_bubble`, WHITE = planning) is left to itself, and so is a flag that
passes its saved meta's `check()`: the mission metas (`rsrc`, `rroad`,
`kraken`, `ctrlwall`) save WHITE as their colour, so their GREY-pass child
flags are WHITE and stay put. One placement per
flag per 10 ticks (heap).

| role | `placeRadius` | `placeWall` |
|---|---|---|
| hub | 2 (4x4, anchor one off the middle) | 1 |
| cap, lab | 2 | 0 |
| extna / extnb / extnc | 1 / 2 / 3 | 0 |
| tripod, boost | 1 | 0 |

None on the classes a game object or the terrain positions (asrc, bsrc,
spawnsrc, dumper, ctrl, min, reactor, wall, shield), `cont` (its tile is
its point), `nuke`, the mission metas, `bubble` and `etc` (both have
`resume()`, so their flags' colours are their own).

**Multi-tick planning** (since 7 Nov 2026): a meta class may have a static
`resume(f, man)` beside `plan` (`MetaCtor`); `runGenesis` calls it for every
child flag of that class on every pass, whatever the genesis colour. The
first user is `Meta_bubble`: its `plan()` (a YELLOW or BLUE pass) only starts
the plan, and only from a GREY child flag, turning the flag WHITE and keeping
a generator on the heap; `resume()` runs the generator for 1 CPU a tick while
the flag is WHITE (any other colour drops the plan), draws the partial result,
and when the generator finishes sets the flag GREY and saves the meta itself
(`setMeta` + `save`): GREEN cannot be timed to the tick a long plan ends. A
push while WHITE starts the plan over. `Meta_bubble.status(flagName)` prints
the generator's last step.

Traffic is not a child: GREEN and BROWN save, and the manager replans the
roads on its next upkeep pass. Every pass, CYAN included, draws the road
plan along with the metas while the genesis flag has at least one child flag (the `traffic_<genesis>` display-toggle flag is
gone since 26 Sept 2026). Every pass also checks the traffic origin, so moving the genesis flag while
no storage is planned replans the roads.

**Child flags** are named `<self>_<parentName>` (`FlagExtra.childName`), e.g.
`asrc_genesis`, `hub_genesis`, `extna1_genesis`. `self` is the part before `_`
and its first word (lowercased) selects `Meta_<role>`; a trailing digit makes
several of the same kind unique (`extna1`, `extna2`). The child's **secondary
colour is the template rotation** and is stored in `mem.color`;
`meta.check(flag)` fails (forcing a re-plan) if the flag moved or changed colour.
Planned-but-unsaved metas are parked in the genesis flag's `memory.newer[self]`.

Vision is not needed for any of this (since 26 Sept 2026): `runGenesis`
works from the flags, terrain and the saved metas, `Meta_ctrl` takes the
controller position from `RoomIntel.ctrlPos` when the room is dark, child
flags are made with `createFlagAt` (flag.ts: `Room.prototype.createFlag`
on a pseudo room, which the server accepts blind), and `RoomVisual` draws in
any room. Only the roads wait for vision: `updateTraffic` runs from the
strats' upkeep. `Meta_min`/`Meta_reactor` still need vision to find their
mineral. A dark room's source and controller tiles come from
`RoomIntel.srcPos`/`ctrlPos` (intel.ts), so a room seen once can be laid out
and planned from the console with no creep there.

Manual workflow: place `genesis` (orange/cyan) in the room; add child flags
(`hub_genesis`, `cap_genesis`, `asrc_genesis` on source A, `bsrc_genesis` on
source B, `ctrl_genesis` near the controller, `lab_genesis`, `extn*_genesis`,
`wall_genesis`, `min_genesis` on or beside the mineral, moved to its spot when on it); set genesis secondary to YELLOW to plan and inspect
the visuals; set GREEN to commit, and the roads follow a tick or so later.
`asrc`/`bsrc` and `ctrl` path to the saved storage site; with no storage meta
saved they path to their parent (genesis) flag instead (`storageOrParent`),
so put the genesis flag where the storage will be or re-plan them with BLUE
once the hub is saved (an unsaved hub in `newer` does not count). The traffic
follows the saved storage by itself. `wall` still needs the saved storage site.

## Impossible tiles (`MetaStructure.pruneTerrain`)

A plan never holds a tile the room cannot build on. `pruneTerrain()` drops
from a meta's `structs` and `points` every tile on a terrain wall and every
tile on the room's edge (x or y 0 or 49), and `makeTemplate` skips template
cells that fall off the room. So a template laid against a wall (an `extna`
with one corner in it) keeps the tiles that fit and loses the rest, roads
included. Kept on a wall: an extractor (a mineral's tile is wall) and, for a
class with `static wallRoads = true`, its roads (tunnels); no class sets it
yet, and `Meta_etc.adopt` skips a road standing on a wall for the same
reason. It runs on every genesis plan (`planMeta`, so a YELLOW pass draws
and logs `on terrain wall, not planned: ...`) and on every meta the manager
takes (`MetaManager.setMeta`: mission metas, bubble, etc). A meta loaded
from memory is not pruned: plans saved before 29 Nov 2026 keep their wall
tiles until replanned. `replanMetas(room, prefix)` (console) replans the
saved metas whose name starts with `prefix` from their child flags and
saves them, without the YELLOW/GREEN round. A field pruned to nothing
declares no traffic leaf.

## Boot layouts and flee placement (`src/metaboot.ts`)

A room booted without a hub (first: W5N1, Nov 2026) is planned from three
child flags and a helper, all usable blind:

```js
layoutBoot('W5N1', 'Dawn', 24, 39)   // genesis flag on the dumper's storage tile, dumper_ on the controller,
                                     // spawnsrc_ on the source at x,y, bsrc_ on the other source
Game.flags.Dawn.setColor(COLOR_ORANGE, COLOR_YELLOW)   // plan (dumper_ moves onto the storage tile, spawnsrc_ onto
                                                       // the spawn tile); check the log; then GREEN
placeExtns('Dawn', 7)                // seven extna1.._Dawn child flags by flee; YELLOW, GREEN again
```

The genesis flag stands on the tile `Meta_dumper.site()` answers, so the
source metas (which path to `storageOrParent`) plan toward the storage in
the same YELLOW pass that plans the dumper.

`fleePath(room, from, opts)` is the 2017 planner's technique
(`planner.ts` `BasePlan.findPath`): one `PathFinder.search` in flee mode from
`from`, with `from` itself, every terrain wall, every exit tile and a list of
tiles to avoid as goals to get out of range of; the path ends on the nearest
tile clear of them all (plain 2, swamp 3, so a tie goes to dry ground). The
dumper uses it for the storage. `placeExtns(genesis, n, role = 'extna')`
uses it for extension fields: starting from the spawnminer's spot (the
storage site, then the genesis flag, without a spawnsrc), each field's centre
is the nearest tile whose whole template is clear of terrain walls, of every
tile a saved meta or the traffic plan claims and of the fields placed before
it in the same call (unplanned field flags count as their footprint); it
makes a GREY `extnaN_<genesis>` child flag there, and the usual YELLOW/GREEN
plans and saves them. The field radii (1/2/3) and the pad's (1) are the
classes' `placeRadius`; unplanned child flags of any class with a radius
count as their footprint.

`placeBestExtn(genesis, n = 1)` (14 Nov 2026; also a PURPLE genesis pass,
one field) picks the field size: per round one flee search from the
**genesis flag** per candidate extnc, extnb, extna (the WHITE placement's
search; extnc left out while one is planned: a saved extnc meta, one in
`newer` or an extnc child flag), each scored `path length - radius`
(`ret.path.length` in tiles, not the weighted cost), lowest wins, a tie to
the larger field: an extnb one tile further out than an extna still wins,
so the extensions gather in the larger fields. A GREY
`<role><k>_<genesis>` child flag goes there (next k free of flags, saved
metas and `newer`); later rounds avoid its footprint and look at the
extnc rule again. It returns (PURPLE: logs) every candidate's tile,
length, radius and score and the winner.

`placeBoost(genesis)` (13 Nov 2026) does the same for the boost pad: one
flee search from the dumper's storage site (the genesis flag without one)
to the nearest tile whose 3x3 template keeps one clear tile from terrain
walls (a second search lets walls touch it when no site has that room),
from every tile a saved meta or the traffic plan claims and from the
footprints of unplanned child flags (fields and pad), and 4 tiles from
the exits, and
a GREY `boost_<genesis>` child flag there; it refuses when that flag
exists. YELLOW plans it (check the log line `boost: middle ... lab ...`),
recolour the child for another rotation, GREEN saves. `placeExtns` now also
keeps clear of an unplanned pad flag.

```js
placeBoost('Dawn')                   // boost_Dawn by flee from the storage
Game.flags.Dawn.setColor(COLOR_ORANGE, COLOR_YELLOW)   // plan, check; then GREEN
```
## Mission-planned metas (`src/metaremote.ts`)

The Remote mission ([missions-and-jobs.md](missions-and-jobs.md)) plans metas
without flags through `RemotePlanner(home, remote)`:

| role | what it holds |
|---|---|
| `rsrc` (`rsrc_<source xy>`, priority 1) | container (level 0) on the container tile, point `rsrc` on it, `targetid()` = the source. The tile is chosen the `Meta_asrc` way: the source's neighbours are weighted by openness and the first step of a path to the home storage wins. Sources are planned most-cramped first and a tile touching two sources is never a candidate. |
| `rroad` (`rroad_<remote>_<leg>`, priority 0) | the traffic entries of one leg inside one room (`mem.traffic`, no structs); each room's manager plans the roads with its other traffic. A leg is one multi-room `PathFinder` search to the home storage at range 1, cut into its stay in each room (`pathTraffic`): in the home room its storage (`kOrigin`, so the leg follows a moved storage) -> the border tile it enters by, in rooms between border -> border, in the remote room the border it leaves by -> beside the container (range 1), all level 0. The controller leg keeps only its remote-room entry, border -> controller (range 1) with `rcl kNoRoad, swamp 0`: roads on swamp only. |

Both classes have `static plan = noPlan`, so genesis flags cannot re-plan them
(a BROWN genesis pass can still delete them). The planner searches on a
`RoadPlanner` (`roadplan.ts`): the shared costs (road 8, plain 12, swamp 24),
rooms restricted to the map route plus both ends (rooms other players own are
impassable, keeper rooms dear), every existing structure that is not a road
or rampart `0xFF` in every room (so the upkeep never finds a "blocker" to
destroy), 48 (`kNearCost`) on the free tiles around every source, mineral and
controller, blocks each chosen container tile for later legs, and stamps
earlier legs (roads 7, plains 10) so legs share corridors and room crossings.
Rooms without vision use Rewalker's remembered matrix. Everything is level 0
because an unowned room's `roomLevel` is 0. The `Startup` mission makes
`rroad_<room>_startup` legs the same way (see missions-and-jobs.md).

`MetaStructure.draw(v)` works for rooms without vision (it then draws every
planned structure instead of hiding built ones).

### The kraken (`src/metakraken.ts`)

`Meta_kraken` (`kraken_<room>`, priority -1) is planned by the Kraken
mission from its flag, not by a genesis flag (`static plan = noPlan`): the
22-row mask of `team.ts` `teamKraken`, one constructed wall per `#`, its
anchor the mask's top left corner. Walls are at level 2 (RCL1 allows none,
and a level-0 wall would have `makeSite` hit `ERR_RCL_NOT_ENOUGH` and run
the purge every tick). `make()` leaves out terrain walls, tiles within 1 of
the edge, tiles within 1 of a position the mission passes to keep clear
(sources, minerals, the controller) and tiles any other planned meta
claims, and returns the counts. `maxHits` answers `MAXHITS.Mid` (1000) for
its walls at any RCL; `findSite` caches a pass with nothing to place for
100 ticks and never answers a blocker, so the upkeep destroys nothing for a
wall (a tile under an unplanned structure stays wall-less, and the
mission's count of walls left skips it). `setSealed(xys)` (from
`Kraken.seal`, kept on the heap) names the wall tiles no creep can get
within range of any more; `maxHits` answers `MAXHITS.Skip` for those, and
the mission drops the manager's maxHits cache when the set changes.

### The controller wall (`src/metactrlwall.ts`)

`Meta_ctrlwall` (`ctrlwall_<room>`, priority 0) is planned by
`ClaimedRemote` once the room is ours and the remote's own metas are
planned: a constructed wall at level 2 on every tile beside the controller,
so no creep gets within `attackController`'s range 1 (two 19-CLAIM creeps
of Robalian's took W4N1 from RCL2 to neutral that way, 12 Nov 2026). Left
out and counted by `make()`: terrain walls, tiles one step from the room's
edge (the game refuses a wall there unless the edge beside it is terrain
wall) and tiles another planned meta keeps for a standing spot or a
structure other than a road. `maxHits` answers 8 (8000 hits) at any RCL: a
wall in a room that is no longer ours can only be dismantled, and 8000 is
160 ticks of one WORK part. `mem.door` is the ring tile a claimer walks
onto: the last ring tile of a PathFinder walk over terrain from the
controller to the nearest exit tile on the home side (`pickDoor`; the
first wall with open ground beside it when there is no such walk).
`findSite` puts a site on the first ring tile with no wall and no site,
treats a road or rampart there as no obstacle (the game allows a wall on a
road), never answers a blocker, and remembers an empty pass for 20 ticks.
`has()` answers for its walls at every level, so at RCL1 the upkeep does
not destroy a ring wall standing where another plan wants a road
(`protectedBlocker`); `fillMatrix` is empty, so the ring blocks no planner
(`Remote`'s controller leg ends at range 1). The mission, not the meta,
opens the door (`ClaimedRemote.openDoor`).

## Upkeep (`MetaManager.run()`, every tick for owned rooms; `runUnowned()` every 10 ticks from `ActiveStrat`)

`runUnowned()` keeps the two-site gate and only calls `makeSite` for
containers (level 0) and roads up to `unownedLevel` (`ManagerMem.prebuild`,
else 0; Startup sets it to `kTrafficLevel` while GCL is full and the room is
free, so the genesis roads are built ahead of the claim; `ActiveStrat.maxHits`
keeps the built ones at that level too). In a room we do not own (`roomLevel`
0) `makeSite` never purges on `ERR_RCL_NOT_ENOUGH`. Both start with `updateTraffic()`
(see Traffic); a pass that replans the traffic places no site.

Every `kRetirePace` (10) ticks, first clears one retired tile (below). Skips when more than 2 of the room's construction sites exist. Then in order:
tower or spawn if the room has none; extensions while
`energyCapacityAvailable < 600`; then
`terminal, tower, spawn, extension, storage, wall, link, container, extractor
(planned by `min`/`reactor`; there is no mineral scan outside the metas), lab, observer, nuker, power spawn, factory (skipped on
`shardSeason`: no market to sell its products on), rampart,
road`. `makeSite` walks metas in priority order, tries required levels
`0..RCL`, then optional level 9. A tile blocked by a wrong structure, a
foreign site or a site of ours of another type is `removeDestroy`ed
(storage/terminal/factory are protected while a replacement site exists).
`checkSitePos` decides what blocks. Structures: a rampart shares with
anything, and a road and a container share a tile in either build order.
Sites (a tile holds one): a site of another type is purged, except that
everything waits for a rampart site, a rampart waits for any site of ours,
and a road and a container wait for each other's site (13 Nov 2026; before,
a meta planning both on one tile had the road pass remove the container
site every time it was placed). So a meta may plan a road under its own
container; the traffic planner itself still lays none there. `ERR_RCL_NOT_ENOUGH` triggers `purge` of structures
no meta claims at this RCL. While the room has armed hostiles other than
Source Keepers (`hostileHold`), `makeSite` places only rampart and tower sites
(and destroys no blockers for anything else); upkeep resumes once they leave.
Road sites additionally wait for every enemy creep, armed or not, to leave,
since any hostile creep stepping onto a site removes it.

**Sites on request** (Nov 2026). A miner that cannot leave its tile has
WORK parts and, once its container is full, nothing to spend them on, while
the upkeep above places two sites at a time in the room's order, usually
somewhere else. `idleSite(creep, range = 3)` (metastruct.ts) is called by
the srcers (`role.src.ts` `afterAsrc`), `Harvester.after()` and the
`Spawnminer` when they have nothing to build or repair: if the creep stands
on a completely full container and none of our sites is within `range`, it
calls `MetaManager.requestSite(pos, range)`, which places a site for the
nearest planned, unbuilt structure within range that the room may build now
(types in the upkeep's order, roads last, never ramparts or walls; levels up
to the room's and the optional ones in a room of ours, level-0 containers
and roads up to the prebuild level in a room nobody owns). It ignores the
two-site gate but serves one request a room per 10 ticks and none while the
room holds 6 of our sites, purges nothing, and logs `site on request: ...`.
The creep's own idle build finds the site the next tick.
## Retiring structures

`MetaMem.retire` maps a tile to the RCL from which whatever the meta plans
there is retired. `addMemRetire(mem, xy, rcl)` sets it at plan time. From that
RCL on: `findXys` skips the tile so no site is created, `has` denies it so
`purge` may remove it, `calcStructHits` answers Unknown so nobody repairs it,
`draw` hides it, and `MetaManager.retire()` (top of `run()`, one tile per
pass every 10 ticks) `removeDestroy`s a planned-type site, or a planned-type
structure that would not decay on its own, then clears the maxHits cache.
Roads, containers and ramparts (`kDecays`) are left to decay unrepaired
instead of being destroyed; `purge` keeps its older rules.
`MetaStructure.migrate()` is a per-class hook run when the manager loads (before
its `save()`) for one-shot memory upgrades. First user: the `Meta_ctrl`
container, previously built ad hoc by `role.ctrl.ts` `structAtSpot` with no
repair and no removal.

## Services metas provide to the rest of the bot

- `maxHits(stype, xy, rcl)` -> repair ceilings used by `room.maxHits(struct)`,
  `creep.repair.ts`, and towers. Results are cached in room memory
  (`keep/drop/roadkeep/roaddrop` arrays, `rampart`/`constructedWall` maps) and
  wiped on every `save()`. Ramparts/walls scale with RCL via `calcRclHits`
  (Skip, 100, 1000, 5k, 1M, 5M, 10M, 20M); `Meta_wall` on-ramps use `rcl-3`.
  The boot metas (`Meta_spawnsrc`, `Meta_boost`, metaboot.ts) cap theirs at
  100k (`kBootRampHits`, 14 Nov 2026: W5N1's pioneers were building five
  ramparts toward 5M at RCL6); ramparts already over it are left to decay.
- `spawnEnergy()` -> extension fill order for `spawnCreep` (see
  [spawning.md](spawning.md)).
- `getSpot(name)` -> standing tiles for `hub`, `shovel`, `ctrl`, `asrc`, `bsrc`,
  `mineral`, `tripod`.
- `getLinkMode(xy)` -> initial `Mode` for links (`struct.link.ts`).
- `getMeta('asrc').targetid()` -> the source a srcer mines.
- `getTraffic()` -> every declared traffic entry; `trafficStatus()`,
  `replanTraffic()`, `drawTraffic(v)` for the plan.

## Path costs used while planning

`kPathRoad = 8`, `kPathPlain = 12`, `kPathSwamp = 24` (defined in
`metatraffic.ts`, 2:3:6 settled with the `Experiment` service in Sept 2026)
with `heuristicWeight` 8; the same weights drive the room-to-room planners in
`roadplan.ts` (Remote legs, Startup's road). Existing metas
fill the matrix with `0xFF` (roads `10`, ramparts ignored) so new plans avoid
them. `calcWeight` (asrc) prefers tiles with fewer wall neighbours. The
traffic planner's own matrix is described under Traffic.

## Link order (Dec 2026)

asrc's, the hub's and the ctrl link are planned at RCL5, bsrc's at RCL6 (`kLinkLevels`).
`makeSite` spends the link cap (2 at RCL5, 3 at RCL6, 4 at RCL7) in meta priority order,
and `Meta_ctrl` (105, `kCtrlPriority`) and `Meta_hub` (104, `kHubPriority`) outrank
`asrc`/`bsrc` (103): the RCL5 pair is the ctrl link and the hub's, so the upgraders draw
beside the controller from RCL5 on; asrc's link is the third at RCL6 (asrc before bsrc
by name) and bsrc's the fourth at RCL7. Both classes answer `priority` from a getter, so
saved metas (the hub saved 102, the ctrl meta nothing) follow without a replan; the ctrl
container stays until RCL8 (`kCtrlContainerRetire`). A link already built is never torn down for
the order: a room that built its source links first keeps them, and the ctrl link gets
the next slot. While a lower link waits at the cap, each upkeep's `makeSite(link)` meets
`ERR_RCL_NOT_ENOUGH` and `purgeOptional` finds nothing to purge (every standing link is
planned), which logs `purging link` and moves on.

The srcer of a source without its link mines into its container, as below RCL5.

History: before Dec 2026 the RCL5 pair was asrc's and the hub's (102) and the ctrl link
(priority 0, RCL6) lost RCL6's third slot to bsrc, so it stood at RCL7. For a few days a
per-room console switch (`ctrlLinkFirst(room)`, `Memory.rooms[x].ctrlLinkFirst`) moved the
source links to RCL6/7 and destroyed a built one (`clearCtrlLink`) to make room for the
ctrl link; the priorities replaced it, and `migrate()` moves its rooms' saved source
links back to RCL5/6. A stale `Memory.rooms[x].ctrlLinkFirst` is ignored.
