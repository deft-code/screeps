# Season 12 API

No official page documents it (rules.md, "Sources"). This is the surface
as the engine implements it, and what `src/season12.ts` declares for it.
`@types/screeps` knows none of it.

## Constants

| name | value | note |
|---|---|---|
| `STRUCTURE_TERMINAL_NODE` | `"terminalNode"` | |
| `TERMINAL_NODE_HITS` | `2000000` | |
| `TERMINAL_NODE_REPAIR_PER_TICK` | `400` | |
| `TERRAIN_MASK_LAVA` | `4` | already on shard2; not used by this season |

The three node constants do not exist on shard2 (checked 30 Nov 2026:
`typeof STRUCTURE_TERMINAL_NODE === "undefined"`). `season12.ts` defines
the missing ones as `undefined` at load, as `reactor.ts` does for Season
11's, so a bare reference never throws, and declares them
`... | undefined`. Compare against the string `"terminalNode"`
(`kNodeType`, `isNode(s)`) rather than the constant.

## StructureTerminalNode

```ts
interface StructureTerminalNode extends RoomObject {
    readonly id: Id<StructureTerminalNode>
    readonly structureType: "terminalNode"
    readonly hits: number        // 0..2,000,000
    readonly hitsMax: number     // 2,000,000
    readonly room: Room
    isActive(): boolean          // false while it regrows
}
```

A `Structure` subclass in the engine (`Structure.call(this, id)`), with the
one override `isActive()`. No `owner`, no `my`. `destroy()` and
`notifyWhenAttacked()` are inherited and refuse (`ERR_NOT_OWNER`). It is
not in `@types/screeps`' `StructureConstant` union, so the declaration
extends `RoomObject` and code reaches it through `terminalNode(room)` or a
cast.

As the room-objects HTTP endpoint returns it (no vision needed):

```json
{ "_id": "6b0c6e84584cb8b9ab3a7a27", "type": "terminalNode", "room": "E6N7",
  "x": 19, "y": 15, "hits": 2000000, "hitsMax": 2000000, "active": true }
```

A destroyed node's ruin is a normal `Ruin` whose `structure.structureType`
is `"terminalNode"` (`nodeRuin(room)`).

## Game.map.hasTerminalConnection(roomName1, roomName2): boolean

Whether terminals in the two rooms can `send` or `deal` with each other
this tick. Needs neither vision nor a terminal in either room. CPU cost:
none (a lookup in a grid built once a tick). False for a malformed name or
a room outside the world. The rule is in rules.md, "Connectivity".

Declared optional on `GameMap` (it is missing on shard2). Call
`terminalConnected(a, b)` instead: it answers `true` where the method does
not exist.

## Game.market

- `getAllOrders(filter?, roomName?)`: with `roomName`, only orders a
  terminal in that room could deal this tick. `reachableOrders(room,
  filter)` wraps it and falls back to the plain call off-season.
- `deal(orderId, amount, targetRoomName)`: new returns `ERR_NO_PATH` (-2)
  and `ERR_FULL` (-8, the 11th deal of a tick).
- `StructureTerminal.send(...)`: new return `ERR_NO_PATH`.

## What season12.ts exports

| export | does |
|---|---|
| `hasNodes()` | this server has terminal nodes |
| `isNode(s)` | type guard on `structureType === "terminalNode"` |
| `terminalNode(room)` | the room's node (per-tick memo), null without vision or between destruction and respawn |
| `nodeRuin(room)` | the ruin of a destroyed node |
| `nodeDownFor(room)` | ticks until the node relays again: 0, the regrowth left, or ruin decay + 5000 |
| `terminalConnected(a, b)` | `hasTerminalConnection`, true off-season |
| `sideRooms(room)` | the four rooms sharing a side (their nodes carry the room's transfers) |
| `reachableOrders(room, filter?)` | the orders a terminal there can deal this tick |
| `isNpcUser(name)` | Invader, Source Keeper, the raiders (guessed `Raider`), and names added with `npcUser()` |

Console: `season12()` (shard, CPU, credits, the node of every visible room,
which terminal rooms are cut off from which, the market's orders by room
with reach from the first terminal room), `season12('E10N10')` (plus that
room's orders), `npcUser('Name')` / `npcUser('Name', false)` / `npcUser()`.

## Who uses it

- `ms.npcsell.ts`: the sale to NPC traders, over connected orders only.
- `ms.balance.ts`: every send asks `terminalConnected` first (`cutOff`),
  and the energy leveller picks the emptiest terminal the sender reaches.
- `job.bulldozer.ts` (`dozeableStruct`, so the razer too), `job.chaos.ts`,
  `job.wicktwo.ts` (all the wicks), `staging.ts` (`blockHits`, so the
  assault and stronghold breach matrices): a node is never a target and
  never a way through.
- `routewatch.ts`, `Rewalker._checkMurder`: `isNpcUser`.

## Still to declare

The Raider Nest and anything else the season server adds on top of the
open-source engine (a score getter, `FIND_*` constants). Earlier seasons
shipped such objects as `customObjectTypes` in `/season/api/version`; on 30
Nov 2026 that list was empty and the only feature flags were `season12`,
`season-world`, `season-chronicle`, `docs-season` and `map-url-replace`.
When the nests appear: add the type to `KNOWN_TYPES` in `season-tools.js`,
declare the object here and in `season12.ts`, and decide who fights the
raiders (strategy.md, "Raiders").
