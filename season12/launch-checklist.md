# Launch checklist

Ticks start 1 Dec 2026 18:00 UTC. Room: **E6N7**. Console commands below
go through `npx gulp console --cmd "..."` (season is the default world) or
the game's console.

What has and has not been tried is marked: **[tested]** ran on shard2 or
against the season server on 30 Nov 2026; **[untested]** compiles and
loads but has not met the situation it is for.

## Before the first tick

1. **Place the spawn in E6N7, named `Home`.** Spawn placement is open
   already and 45 players have used it; the room was free at the last
   look (`npx gulp room --room E6N7` shows the controller's owner).
   Where: world.md, "Where the hub fits". The west site is spawn tile
   **14,32**; the controller-pocket site is **38,32**. Any tile works as
   long as a 4 x 4 block touching it is clear of walls in one of the
   hub's turns, and `layoutHome` says so if none is.
2. **The code is on the season server** (`npx gulp season`, build stamp
   `2026-11-30a`). Nothing runs until tick 1. Push again after any change.
3. Nothing else can be done yet: the console does not answer before the
   first tick [tested: it times out].

## First ten ticks

4. `lsProcess()`. With a spawn standing and nothing scheduled the code
   schedules `GlobalRespawn` by itself within ten ticks and logs
   `fresh world: ...` [untested: there is no fresh world to try it on].
   If it has not: `scheduleService('GlobalRespawn')`. The first creeps
   are startups (they harvest and carry for themselves); haulers come
   once there is something to haul, srcers once their metas are planned.
5. `layoutHome('Port')` (any genesis name; `layoutHome('Port', 'Home',
   true)` first to see what it would place) [dry run tested on shard2;
   the flag creation itself untested]. It puts the genesis flag on the
   hub's storage tile, `hub_Port` turned so the hub's spawn tile is the
   spawn, `asrc_Port` and `bsrc_Port` on the sources and `ctrl_Port` on
   the controller. It warns when every turn that fits has the storage
   within 2 of a source or 5 of the controller (the source and controller
   metas cannot plan that close).
6. `Game.flags.Port.setColor(COLOR_ORANGE, COLOR_YELLOW)`, look at the
   drawing in the client, move what is wrong (a moved child replans), then
   `Game.flags.Port.setColor(COLOR_ORANGE, COLOR_GREEN)` to commit.
   The metas plan at any bucket (the genesis pass can skip ticks while the
   bucket is between about 4,000 and 8,000: the process gate's lottery,
   process.ts `canRun`). **The roads wait for a bucket of 9,000**
   (`kTrafficBucket` + headroom, a hard gate): if the season starts with
   an empty bucket, no road is planned for the first hundred ticks or so.
   Two things particular to E6N7: source A and the controller have one
   free tile each, so check where `asrc` puts its container (30,36) and
   that `ctrl`'s spot is within 3 of the controller.

   **Then the cap** (the RCL2-4 extensions), after that GREEN:
   `layoutHome` prints the command, `createFlagAt('E6N7', x, y,
   'cap_Port', COLOR_GREY, COLOR_WHITE)`. A WHITE child is moved by flee
   on the next pass and turns GREY a tick later; only then YELLOW and
   GREEN again. A YELLOW sent before the flag has moved leaves the cap out
   of the plan without a word.

   **Do not plan a hub by hand with its spawn tile anywhere but on the
   spawn.** The planner would want a second spawn the room cannot have.
   (It can no longer destroy the only spawn to make room: metastruct.ts
   `removeDestroy`, 30 Nov 2026 [untested].)

## First hour

7. Look at what the season really is, and write it down:
   - `season12()`: credits, the nodes in sight, the order book by room and
     whether we reach it. `season12('<room>')` lists a trader's orders.
   - `npx gulp survey --room E5N5 --range 5`: the sector. Any
     `# new object type` line is a Raider Nest or something else nobody
     has documented; the JSON is printed in full.
   - `npx gulp worldMap`: who settled where; the strongholds.
   - the chronicle (tooling.md) for new posts.
   - rules.md has the list of what to fill in ("Not known before the first
     tick"); api.md what to declare.
8. When the first raider is seen: `npcUser('<its owner name>')`, so the
   route watch and the Rewalker's murder marks treat it as the game's
   creep and not a player's guard. The guess `Raider` is built in.
9. Remotes when the spawn has time to spare: `scheduleService('GrowFarm
   E5N7 E6N7')` (evolves into `Remote` at 800 energy capacity), then E6N8.
   E5N7 is the room to claim second, so nothing built there is wasted.

## Milestones

| when | do |
|---|---|
| the room stands (storage, RCL4) | `getService('GlobalRespawn').evolve('Hub E6N7')` |
| RCL4-5, bodies big enough for a keeper hunter | `scheduleService('SkFarm E6N6 E6N7')`: three sources and the Z |
| any time before RCL6 | child flags `lab_Port` (WHITE, placed by flee) and `min_Port` on 25,28; YELLOW, GREEN |
| GCL 2 | `scheduleService('Startup E5N7 E6N7')`: the L room, sharing a side with home |
| RCL6: terminal and labs | `scheduleService('LabPlan E6N7')` and the plan of lab-plan.md; `scheduleService('Balance')` once two rooms have terminals (`addRoom` each); `scheduleService('CoreMiner E5N5 E6N7')` for U; a farm on E6N4 for X |
| RCL6: the first terminal | `scheduleService('NpcSell')`, `getService('NpcSell').dry = true`, read `status()`, then `dry = null` [untested against real NPC orders] |
| boosts in stock (lab-plan.md, stage 1) | `scheduleService('InvaderCore <room> E6N7')` on a level 1 or 3 stronghold in reach |
| RCL7: factory | `scheduleService('FactoryPlan E6N7')` |
| RCL8: power spawn | power banks (no mission yet: strategy.md) |

## If something is wrong at the start

- A global reset (every push) costs about 94 CPU on shard2 with 17
  services booting (measured 30 Nov 2026; the log line `global reset:
  modules loaded ...` prints it). The season's limit is 100: with an
  empty bucket the tick of a reset has nothing left and may time out
  once. Do not push in a loop while the bucket is near zero.
- For the first ticks of an empty bucket (under 400) the per-room init is
  skipped (`shed.ts`): no intel, empty hostile lists. It clears by itself.

- Nothing happens at all: `Game.shard.name` must be `shardSeason` (the
  guard in main.ts accepts it); `npx gulp consoleTail` shows a throw at
  load with its `src/` line.
- `GlobalRespawn: no spawns at all` every tick: the spawn is not placed,
  or was placed after the mission was scheduled by hand. It clears itself
  once a spawn stands.
- Creeps idle with energy: no sites, because no plan is committed (step 6)
  or the bucket is under 8,000.
- A push is a global reset; `Memory` survives. 240 pushes a day.
