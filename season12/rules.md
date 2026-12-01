# Season 12 rules

Sources, in order of authority:

1. The chronicle's **Rules** post (30 Nov 2026), read through the API the
   chronicle page itself uses (`tooling.md`).
2. The engine, open source since 28 Nov 2026 (`screeps/engine` 4.4.0, commit
   "terminal nodes support"; `screeps/common` `lib/terminal-nodes.js`), and
   the doc strings of `screeps/tern-screeps`. Everything under "What the
   engine does" is read from that code, not inferred.
3. The season server itself, before the first tick (`survey`, `worldMap`).

There is no season API page: `docs-season.screeps.com` redirects to
`screeps.com`, and `docs.screeps.com/api` does not mention terminal nodes
yet (checked 30 Nov 2026).

## Calendar

- Ticks start **1 Dec 2026 18:00 UTC**. The season runs to **1 Feb 2027**
  (the API says `endDate` 1 Jan 2027 18:00 UTC; the post says February).
- Spawns can be placed before the first tick: 45 players had on 30 Nov.
  Code can be pushed before too; nothing runs until tick 1.
- Rewards: places 1-3 get 10 access keys, 20,000 pixels, 90 CPU unlocks
  and 10 of each decoration; then tiers of 5 keys / 10,000 pixels / 60
  unlocks, 3 / 3,000 / 30, 2 / 2,000 / 20, 1 / 1,000 / 10, and 500 pixels /
  5 unlocks.

## What the post says

- **Terminal Nodes.** Every room holds a neutral `StructureTerminalNode`.
  Terminals in rooms that share a side talk directly. Any longer send or
  market deal needs an unbroken chain of active nodes joined through room
  sides between the two rooms, else `ERR_NO_PATH`.
  `Game.map.hasTerminalConnection(roomName1, roomName2)` checks a route
  for the current tick without vision.
- Nodes cannot be built or repaired by players. Creeps, towers and nukes
  can attack them. 2,000,000 hits, self-repair 400 a tick. A damaged node
  keeps working. A destroyed node respawns elsewhere in the room with 400
  hits and stays inactive until fully restored, about 5,000 ticks.
- **Raider Nests** stand in highway rooms. Hostile creeps come out of them
  periodically and hunt terminal nodes.
- **Score** comes from commodities: made in factories, sold to NPC traders
  on the market. Every unit sold scores; higher-level commodities score
  more. A trader buys only from terminals connected to its room.
- Also: a constant 100 CPU for everyone; the market holds only NPC orders;
  terminals send only to our own terminals; no portals.
- It is the first world with terminal nodes, "a new logistics mechanic that
  we are preparing for the persistent world".

## What the engine does

### Placement

A node stands on a **terrain wall tile** (x and y in 1..48) with at least
one open tile beside it, 3 or more tiles (Chebyshev) from every source,
mineral, controller, keeper lair, deposit, power bank and portal. Highway
rooms have one too. It is a `Structure` with no owner: in `FIND_STRUCTURES`
and `LOOK_STRUCTURES`, `my` undefined.

Consequences: a node is never in the way of a walk; melee needs one of the
open tiles beside it, and some nodes have a single such tile (E6N7's node
at 19,15 has only 18,14); ranged attackers and towers reach it from
anywhere in range.

### Connectivity

At the start of each tick the rooms with an **active** node are grouped
into components joined across room sides (corners do not join). Two rooms
are connected when

- they are the same room, or share a side, or
- each has a side neighbour whose active node is in one component.

**The two rooms' own nodes do not count.** The connection is fixed for the
tick. A room name off the world is never connected.

What follows:

- Our own rooms need no node at all between them while they share sides.
  A base of rooms that touch each other keeps its internal logistics
  whatever the raiders do.
- For a far partner (a trader) the chain starts at any of our four side
  neighbours and ends at any of the trader room's four. Losing the node of
  our own room, or of the trader's, costs nothing.
- Two rooms two apart in a straight line (A, X, B) are connected through
  X's node alone; diagonal neighbours (A at 0,0 and B at 1,1) through
  either of the two rooms that touch both.
- A chain is as weak as its narrowest crossing. The network is the grid
  minus the dead nodes, so one dead node is routed around; a cut needs a
  whole line of dead nodes or a ring around one end.

### Damage and repair

- `attack`, `rangedAttack`, towers and nukes damage a node. `repair`,
  `dismantle` and `destroy()` are refused (`creep.repair` now rejects any
  target not in `CONSTRUCTION_COST`).
- +400 hits a tick, capped at 2M. A node stays `active` while damaged.
- At 0 hits it leaves a **ruin** (`RUIN_DECAY` 500 ticks). Only once
  neither node nor ruin remains does a new node appear, on another random
  wall tile that passes the placement rules, with 400 hits and
  `active: false`. It turns active on reaching 2M hits: 5,000 ticks. So a
  kill takes a room out of the network for about **5,500 ticks**.
- To kill one: 2M hits plus 400 a tick of repair. A creep with 40 ATTACK
  (1,200 a tick) needs 2,500 ticks: longer than it lives. The raiders must
  come in groups or boosted, or the nodes are in less danger than the post
  suggests.

### Terminals and the market

- `StructureTerminal.send`: `ERR_NO_PATH` when the rooms are not connected.
  The terminal transfer range no longer wraps around the world's edges.
- `Game.market.deal`: `ERR_NO_PATH` when the order's room and
  `targetRoomName` are not connected; `ERR_FULL` from the 11th deal of a
  tick on (was a silent drop). At processing time a deal between rooms that
  are not connected fails without a word. Where several players deal on one
  order in a tick, the nearest terminal is served first.
- `Game.market.getAllOrders(filter, roomName)`: with `roomName`, only the
  orders of room resources in rooms connected to it this tick (orders in
  the room itself always; account resources always).

### Strongholds

One per sector at the start, levels 1 to 5, each in a keeper room, each
`deployTime` 5001 (invulnerable until then). With the stock
`STRONGHOLD_DECAY_TICKS` (75,000) they collapse around tick 80,000. Loot,
from `screeps/common` `lib/strongholds.js`:

| level | towers | containers | core ruin (`coreAmounts`) | containers' loot (`containerAmounts`) |
|---|---|---|---|---|
| 1 | 1 | 1 | 1,000 | 500 |
| 2 | 2 | 2 | 16,000 | 4,000 |
| 3 | 3 | 3 | 60,000 | 10,000 |
| 4 | 4 | 4 | 400,000 | 50,000 |
| 5 | 6 | 4 | 3,000,000 | 360,000 |

Tower and container counts are from the `bunker1`..`bunker5` templates;
every structure stands under a rampart. What defends each, from the
engine's `invader-core/stronghold/stronghold.js`:

| level | defenders | towers |
|---|---|---|
| 1 | none | shoot the nearest hostile |
| 2 | one weak melee defender | nearest hostile |
| 3 | two full melee defenders | nearest hostile |
| 4 | four drawn from a fortifier, boosted melee and boosted rangers, coordinated | repair the ramparts; shoot the hostile they hurt most |
| 5 | a fortifier and eight boosted melee and rangers, coordinated; ramparts raised against nukes | same |

Our missions: level 1 `InvaderCoreOne`, levels 2 and 3 `InvaderCoreThree`
(2 not yet tried), 4 and 5 none.

The numbers are budgets in "density" points. The core's ruin holds
commodities of the sector's deposit chain up to the stronghold's level, a
unit costing 10 / 220 / 1,400 / 5,100 / 14,000 / 31,500 points at commodity
levels 0 to 5 (a level 5 core is some 95 devices, or 590 microchips). The
containers hold compressed minerals: bars, oxidant, reductant, purifier (5
points a unit), battery and composite (10), crystal (15), ghodium melt (20),
liquid (30).

A level 1 stronghold is worth a thousand points; a level 5 three thousand
times that. The level decides everything.

## Not known before the first tick

| question | how to find out |
|---|---|
| The Raider Nest's object type, hits, spawn period; the raiders' owner name, bodies, targets; whether they attack creeps | `npx gulp survey --room E5N5 --range 5` prints every object type it has not seen; then `npcUser('<owner>')` on the console |
| Where the NPC traders are, what they buy, at what price, how much, how fast an order refills | `season12()` on the console; `season12('<room>')` lists a room's orders |
| Points per unit by commodity level; whether compressed bars score | the scoreboard after the first sales; the season's scoreboard API |
| Whether NPC traders sell minerals (L and X are scarce here) | `season12()`: any `sell:` rows |
| Starting credits | `Game.market.credits` (first line of `season12()`) |
| Deposit type of our sector, power banks and deposits in the highways | `survey` over the highway rooms once ticks run |
| Whether new strongholds appear after the first ones collapse, and at what levels | `worldMap` (the `Invader` rows) |
| The exact season API beyond the engine's (a score getter, new constants) | `/season/api/version` `serverData.customObjectTypes` and `features`; `tooling.md` |
