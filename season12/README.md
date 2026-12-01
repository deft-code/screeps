# Season 12: terminal nodes

1 Dec 2026 18:00 UTC to 1 Feb 2027, on `shardSeason`. Room: E6N7.

Score is factory commodities sold to NPC traders. A sale needs the
terminal network: a chain of active terminal nodes, one in every room,
between our terminal and the trader's. Raiders from nests in the highways
attack the nodes.

## Status (1 Dec 2026, the opening)

| | |
|---|---|
| spawn | `Home` in E6N7 at 14,32, placed 17:57 UTC once the 4 access keys were accepted (`POST /api/seasons/access/granted`; refused as "not enough" until then) |
| start | ticks from 18:00 UTC; the first global reset cost 73 CPU, `autoBootstrap` scheduled `GlobalRespawn`, no error. RCL2 at tick ~800 |
| layout | genesis `Port` at 14,34: hub (spawn tile on the spawn), asrc, bsrc, ctrl, cap at 9,34, all committed |
| bootstrap lessons | launch-log.md |
| code on shard2 | build `2026-11-30a`; the bootstrap changes of 1 Dec are on the season server only |
| rules | read (rules.md); the raiders, the nests, the traders and the score table are unknown until ticks run |
| tooling | room view, sector survey, world map and code push all work before the start; the console only after |

Still untried: `NpcSell` against a real order book, the raiders' owner
name, level 2 strongholds on the level 3 mission.

## Files

| file | what |
|---|---|
| [launch-checklist.md](launch-checklist.md) | the order of the first day's steps |
| [launch-log.md](launch-log.md) | what the first 1700 ticks showed and what was changed for it |
| [rules.md](rules.md) | the chronicle's rules, what the engine source adds, what is still unknown |
| [api.md](api.md) | the new API (terminal nodes, `hasTerminalConnection`, market changes) and what `src/season12.ts` declares |
| [world.md](world.md) | the world's shape, our sector's minerals, E6N7's terrain, where the hub fits |
| [strategy.md](strategy.md) | where score comes from, phases and gates, the terminal network for us, what the code lacks |
| [lab-plan.md](lab-plan.md) | boosts for the stronghold drills: minerals, lab time, the console plan |
| [powerbank-design.md](powerbank-design.md) | power banks: the numbers, three teams, the mission to write |
| [tooling.md](tooling.md) | reaching the season server from the shell: `room`, `survey`, `worldMap`, the chronicle API |
| [discord-plan.md](discord-plan.md) | how to read the Screeps Discord with the user's account without risking it |
| `survey/` | raw recon: `world.json` (every room: owner, mineral), `E5N5-r5.json` (our sector, every room's objects) |

Season 11's notes are in [../season11/](../season11/README.md).

## The five findings that matter most

1. **Spawns can be placed now.** Waiting for the opening risks the room.
2. **Our own node is irrelevant; our neighbours' nodes carry us.** Rooms
   that share a side always reach each other, so a base of touching rooms
   has safe internal logistics (rules.md, "Connectivity").
3. **A stronghold's worth is its level**: 1,000 points of loot at level 1,
   3,000,000 at level 5. Our sector's is level 1. The first generation
   deploys at tick 5,001 and is gone near tick 80,000, before we can have
   boosts (strategy.md).
4. **L is the long pole of the lab plan.** No keeper room in the sector
   has it; E5N7 next door does (density 4, two sources). Second room.
5. **The code would not have scored, or started**: no factory was ever
   built on the seasonal shard and every market service kills itself
   there; and on an empty `Memory` every `room.strat` threw
   (`Memory.rooms` was read before anything made it), so a fresh world
   would have spawned nothing. Fixed: factories are on, `NpcSell` is the
   sale (untested against real NPC orders), and main.ts makes the
   top-level `Memory` keys at load. The second was found by a code review
   of the fresh-world path, not by running it: nothing can run there
   before the first tick.

## Keeping this folder honest

Rules and numbers go in rules.md and world.md with the date they were
read. Decisions go in strategy.md. When something here turns out wrong,
fix the file rather than adding a note beside it. Live state (RCL, what is
scheduled) does not belong here: `Memory.scheduler.services` and
`Game.rooms` are the truth.
