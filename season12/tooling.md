# Reaching the season server

Everything here uses the auth token in `credentials.js` (the same one the
deploys use). Vetted against the season server on 30 Nov 2026, before the
first tick.

## What works, and when

| tool | before tick 1 | after |
|---|---|---|
| `npx gulp room --room E6N7` (objects of one room, no vision; `--json` raw, `--map` the room drawn as 50 x 50 text, terrain under its objects) | yes | yes |
| `npx gulp survey --room E5N5 --range 5` (a square of rooms) | yes | yes |
| `npx gulp worldMap` (every room: owner, mineral) | yes | yes |
| `npx gulp seasonInfo` (chronicle posts, feature flags, tick, market) | yes | yes |
| `npx gulp season` (compile and push the code) | yes, nothing runs yet | yes |
| `npx gulp console --cmd "..."`, `consoleTail` | no: the script is not running, the task times out | yes |

All default to the season world (`SCREEPS_WORLD=season`, shard
`shardSeason`); shard2 needs `SCREEPS_WORLD=mmo`.

## survey

```
npx gulp survey --room E5N5 --range 5            # our sector, 121 rooms, about 70 s
npx gulp survey --room E6N7 --range 2 --quiet    # the neighbourhood, summary lines only
```

One `GET /api/game/room-objects` a room, paced at 550 ms (the API allows
120 requests a minute over everything). Prints a line a room: kind
(`room`, `highway`, `crossing`, `sk`, `core`), owner or reservation,
sources, mineral and density, the terminal node (tile, `INACTIVE`, hits
when damaged), keeper lairs, an invader core's level, power banks,
deposits, creeps by owner. **Any object type it does not know is printed
in full the first time** (`# new object type ...`), which is how the
Raider Nests will show up; add the type to `KNOWN_TYPES` in
`season-tools.js` once it is understood. The summaries go to
`season12/survey/<room>-r<range>.json`.

## worldMap

```
npx gulp worldMap                        # the whole world, 12 requests
npx gulp worldMap --room E5N5 --range 8  # a part of it
```

`POST /api/game/map-stats` (60 an hour), 900 rooms a request. Which rooms
exist, who owns each, its mineral. Writes `season12/survey/world.json`.
Rerun it to see who settled where and which keeper rooms hold a stronghold
(owner `Invader`, with its level).

## seasonInfo and the chronicle

```
npx gulp seasonInfo           # the season's dates, post titles and dates, feature flags, custom object types, the tick, our world status, order counts per resource
npx gulp seasonInfo --full    # with the posts' text and the custom object types' definitions
```

Run it first after the start and whenever something seems to have
changed: a new or updated post, a new feature flag or a custom object
type is how a rule change shows up.

The chronicle page itself needs a browser login, but its data is one
request:

```
GET https://screeps.com/season/api/seasons/current            -> { _id, title, startDate, endDate }
GET https://screeps.com/season/api/seasons/<_id>/posts?       -> { list: [{ title, content (HTML), createdAt, hot }] }
GET https://screeps.com/season/api/seasons/current/posts/last
```

with the header `X-Token: <token>`. Two posts existed on 30 Nov 2026:
"Rules" and "Rewards" (rules.md). Check again after the start: rule
changes and announcements land here.

## Other endpoints worth knowing

All under `https://screeps.com/season/api/`, `X-Token` header,
`?shard=shardSeason` where a shard applies.

| endpoint | gives |
|---|---|
| `version` | `serverData.features` (the season's feature flags), `customObjectTypes` and `renderer.metadata` (new object types, when the season has any), `users` |
| `game/world-size` | 102 x 102 (the grid; 62 x 62 of it exists) |
| `game/time` | the tick (1 until the start) |
| `game/room-terrain?room=E6N7&encoded=1` | 2500 digits: bit 1 wall, bit 2 swamp |
| `game/room-status?room=E6N7` | `normal`, or out of borders |
| `game/market/orders-index`, `game/market/orders?resourceType=wire` | the order book (60 an hour each); empty before the start |
| `user/world-status` | `empty` until a spawn is placed, then `normal` |
| `game/shards/info` | rooms (2628 active), users |

`docs-season.screeps.com` (the season API page the client's menu links to)
redirected to `screeps.com` on 30 Nov 2026.

## The engine source

The terminal-node mechanics are in the open: `screeps/engine` (tag 4.4.0,
`src/terminal-network.js`, `src/processor/intents/terminal-nodes/`,
`src/game/market.js`, `src/game/structures.js`), `screeps/common`
(`lib/terminal-nodes.js`, `lib/strongholds.js`), `screeps/renderer`
(`metadata/src/objects/terminalNode.metadata.js`), `screeps/tern-screeps`
(`build.js`: the doc strings of the new API). `gh api
repos/screeps/engine/commits` shows what changed last. The season's own
additions (nests, raiders, traders, score) are server mods and are not
there.

## New constants: diff the globals

The season's own additions (a `FIND_` constant for the nests, a score
getter) show up as global names shard2 does not have.
`survey/globals-shard2.txt` is shard2's list of upper-case globals (430
names, 30 Nov 2026). Once the season runs, in Git Bash:

```
echo 'Object.keys(global).filter(k=>/^[A-Z][A-Z0-9_]+$/.test(k)).sort().join(" ")' | npx gulp console 2>&1 | grep "^< " | sed 's/^< //' | tr ' ' '\n' | sort > season12/survey/globals-season.txt
tr ' ' '\n' < season12/survey/globals-shard2.txt | sort | comm -13 - season12/survey/globals-season.txt
```

The second command prints the names only the season has (the three
`TERMINAL_NODE` ones at least). Their values:
`npx gulp console --cmd "JSON.stringify([STRUCTURE_TERMINAL_NODE, TERMINAL_NODE_HITS])"`.
New methods hide on prototypes instead:
`Object.getOwnPropertyNames(Game.map)`, `Object.keys(Game)`,
`Object.keys(Game.market)`.

## After the first tick

1. `npx gulp seasonInfo --full`: new posts, custom object types, the
   market's order counts. Then `npx gulp console --cmd "season12()"`:
   credits, nodes, the order book by room.
2. `npx gulp survey --room E5N5 --range 5`: what stands in the highways.
3. `npx gulp worldMap`: strongholds and neighbours.
4. The globals diff above.
5. Write what they show into rules.md ("Not known before the first tick")
   and api.md ("Still to declare").

## Discord channel log

`python tools/discord_watch.py` logs one Screeps Discord channel from the
Windows toasts the Discord desktop app raises (no token, no API, no
browser): `--list` shows the Discord toasts Windows holds, a plain run
appends the new ones of the channel to `season12/discord/<channel id>.md`
and warns on `watch.log` when Discord is down or toasts stop. Setup, the
proposed 2-minute schedule and the limits: [discord-plan.md](discord-plan.md).
