# Season 11 (Sept-Oct 2026): thorium and reactors

Archive. Season 11 ran on `shardSeason` and ended on 1 Nov 2026. Its code
still compiles and loads, inert without the season's structures. Nothing
here describes a live game; the rules of the current season are in
[../season12/](../season12/README.md).

There was never a separate Season 11 design document: the designs were
written into the mission rows of `CLAUDE.md` and into `docs/` as the season
went. This file gathers the season's mechanics (moved here from `CLAUDE.md`
on 30 Nov 2026) and points at the rest where it lives.

## Mechanics the code encodes

Kept so the reactor and thorium code can be read; none of it applies off a
Season 11 server.

- Rooms held two minerals, an ordinary one and thorium (`RESOURCE_THORIUM` =
  `"T"`, declared `ResourceConstant | undefined` in `reactor.ts`), but
  `CONTROLLER_STRUCTURES.extractor` was 1 at every RCL. Extractors are planned
  structs: `Meta_reactor` (thorium, priority 10) outranks `Meta_min`; there is
  no mineral scan outside the metas.
- Thorium aging: a creep lost `1 + floor(log10(thorium on its tile))` TTL per
  tick, cargo, piles, tombstones and ruins on the tile all counting; under 10
  was free. A loaded warboy's 1500 TTL was ~500 real ticks.
- The sector core (an x5y5 room, `Kind.Portal` in `intel.ts`) held a reactor
  (`findReactors(room)[0]`): 1000 capacity, burning 1/tick, `continuousWork`
  reset the tick it ran dry. Anyone with a CLAIM part could `claimReactor` it,
  hence the standing immortan and the `StealReactor` mission.
- Scoring was the reactor's continuous work: thorium carried into a reactor
  we held.
- General API facts learned there: `transfer` with no amount is `ERR_FULL`
  unless the whole load fits, so pass `min(carried, getFreeCapacity)`;
  `pickup` has no amount; only `withdraw` can be limited. A safe mode blocks
  every action of ours in the room, healing included.

## The code that is Season 11's

| what | where |
|---|---|
| season globals as `undefined` off-season, `sectorCore`, `findReactors`, `thoriumMineral` | `src/reactor.ts` |
| scoring: thorium runners, the immortan on the reactor | `Reactor <home>`, `ReactorDepot <home> [cap]` (`ms.reactor.ts`, `ms.reactordepot.ts`); jobs `warboy`, `warrunner`, `immortan` |
| temporary thorium rooms and their teardown | `Thorhub <room>` (`ms.thorhub.ts`, `strat.thor.ts`), `Thormine <room> [dest]` (`ms.thormine.ts`); jobs `thoreater`, `cleanup` |
| taking a reactor | `StealReactor <core>` (`ms.stealreactor.ts`); job `usurper` |
| the thorium survey of a sector | `ThorSurvey <room>` (temporary, `Memory.thorsurvey`) |
| the thorium extractor | `Meta_reactor` (`metastruct.ts`) |
| thorium to one room, by terminal | `Balance`'s rule 1 (`ms.balance.ts`, `kThoriumRoom`) |

What each mission does is in its row of `CLAUDE.md` ("What is actually
running") and in [../docs/missions-and-jobs.md](../docs/missions-and-jobs.md).
`Balance` and `LabPlan` were designed during the season and outlived it:
[../docs/balance-design.md](../docs/balance-design.md).

## What carried over

Built for Season 11 and in use since: the tower assaults (`Assault*`, the
wick jobs), the stronghold missions (`InvaderCore*`), `Capture`, `SkFarm`,
`CoreMiner`, `Loot`, `Swipe`, `Startup`, `Remote`, `LabPlan`, `Balance`.
Season 12 leans on the stronghold and lab ones:
[../season12/strategy.md](../season12/strategy.md).

## Decision still open

`CLAUDE.md` used to carry this as a status item: decide whether to keep,
generalise or delete the Season 11 code once the next target is known, and
record the decision in `docs/file-inventory.md`. Season 12 has no thorium
and no reactors, so the code is dead weight on `shardSeason` now (it costs a
few module loads at each global reset and nothing per tick: every mission
is scheduled by hand, and none is). Deleting it is safe once nobody wants
to read it next to this file.
