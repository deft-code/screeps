# Season 12: terminal nodes

1 Dec 2026 18:00 UTC to 1 Feb 2027, on `shardSeason`. Room: E6N7.

Score is factory commodities sold to NPC traders. A sale needs the
terminal network: a chain of active terminal nodes, one in every room,
between our terminal and the trader's. Raiders from nests in the highways
attack the nodes.

## Status (30 Nov 2026, before the first tick)

| | |
|---|---|
| spawn | **not placed.** Placement is open and 45 players have used it; E6N7 was free at the last look |
| code on the season server | pushed (`npx gulp season`), build `2026-11-30a`, read back: 266 modules |
| code on shard2 | the same build, 150 s of console with no error |
| season `Memory` | empty; `GlobalRespawn` schedules itself once a spawn stands |
| rules | read (rules.md); the raiders, the nests, the traders and the score table are unknown until ticks run |
| tooling | room view, sector survey, world map and code push all work before the start; the console only after |

Not verified, because nothing can run there yet: anything that needs a
tick on the season server. launch-checklist.md marks each step tested or
untested.

## Files

| file | what |
|---|---|
| [launch-checklist.md](launch-checklist.md) | what to do tomorrow, in order |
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
