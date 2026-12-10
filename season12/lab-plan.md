# Lab plan for Season 12

What the labs make, in what order, from which minerals, and how long it
takes. The strategy it serves is in strategy.md: boosts for the stronghold
drills first, then for power banks, then for the economy. The service that
runs it is `LabPlan <room>` (labplan.ts), fed a console plan.

## What the boosts are for

| creep (mission) | body | XGHO2 | XLHO2 | XKHO2 | XZHO2 | boost labs |
|---|---|---|---|---|---|---|
| coredrillone (`InvaderCoreOne`, level 1) | 4 TOUGH 25 MOVE 15 RANGED 6 HEAL | 120 | 180 | 450 | - | 3 |
| wicktwo (`AssaultTwo`) | 4 TOUGH 25 MOVE 12 RANGED 9 HEAL | 120 | 270 | 360 (optional) | - | 2-3 |
| coredrillthree / wickthree (`InvaderCoreThree`, `AssaultThree`) | 6 TOUGH 10 MOVE 21 RANGED 13 HEAL | 180 | 390 | 630 | 300 | 4 |

30 units a part, plus 20 energy. A creep takes none until every boost it
needs stands ready in its lab, so **a three-boost creep is an RCL6 creep
(3 labs, all of them holding boosts while it loads, no reaction running)
and a four-boost creep needs RCL7 (6 labs).** A boosted creep is never
renewed: one life, 1,500 ticks (docs/boost-mechanics.md).

Later: XUH2O (ATTACK x4) for power bank attackers, with XGHO2 and XLHO2
again; XGH2O for upgraders (the boost pad, optboost.ts); XLH2O for workers
at RCL7-8 (`Hub.workerPlan` asks for it by itself).

## Minerals: where each comes from

Detail in world.md. In short, from E6N7:

| mineral | source | available |
|---|---|---|
| H | our own room (density 2) | RCL6 (extractor) |
| Z | E6N6, the keeper room next door south (density 3) | once `SkFarm E6N6 E6N7` holds it |
| K | E6N5 (keeper, density 3), two rooms south | a second `SkFarm` or a longer prospector run; or E6N8 claimed |
| O | E5N4 / E4N4 / E4N5 (keeper); or E5N8, E7N6 claimed | same |
| U | E4N6 (keeper, density 4); E5N5, the core (density 2) | `SkFarm E4N6 E6N7`; `CoreMiner E5N5 E6N7` |
| X | **E6N4 (keeper, density 2)**, three keeper rooms south; E2N9 | `SkFarm E6N4 E6N7`: the long run, through E6N6 and E6N5 |
| L | **E5N7 only (density 4), next door west** | needs our extractor: GCL 2, then E5N7 to RCL6 |

Every tier-3 boost needs X, one unit a unit. Every heal and every tough
boost needs L, and so do G, XGH2O and XLH2O. **L is the long pole**: no
keeper room has it, so it waits for the second room's RCL6, days after the
first labs. Until then the labs make what needs no L.

Ways to L sooner, to check on day one:

- the NPC traders may sell it (`season12()` lists `sell:` rows;
  `getService('NpcSell').buy('L', 6000, <max price>)` then keeps a stock),
- stronghold containers pay partly in lemergium bars (100 bars and 200
  energy make 500 L in a factory, RCL7),
- push E5N7 with everything `Startup` has (`fedexes`, `pioneers`, an
  operator later): it is next door and has two sources.

Splitting what we hold (9 Dec 2026): `LabCentral` (docs/balance-design.md)
plans the lab rooms together. First run: E6N7 splits its looted GO into G
and O, E8N8 the KO, then the two make GH, OH and GH2O for the controller of
the energy focus room (`getService('Hub E6N7').ctrlBoosts = 'GH2O'`).
`getService('LabPlan E6N7').split('ZH')` splits a compound by hand in a
room LabCentral holds no task for.

## Lab time

A reaction makes 5 units a cooldown in each output lab. Cooldowns
(`REACTION_TIME`): OH 20; ZK, UL, G 5; the oxides (ZO, KO, LO, GO, UO) 10;
ZHO2, KHO2, LHO2 5; GHO2 30; XZHO2, XKHO2, XLHO2 60; **XGHO2 150**; UH 10,
UH2O 5, XUH2O 60; GH 10, GH2O 15, XGH2O 80; LH 15, LH2O 10, XLH2O 65.

Output-lab ticks for one unit, whole chain from base minerals:

| product | chain | ticks a unit |
|---|---|---|
| XKHO2, XZHO2, XLHO2, XUH2O | oxide or hydride 2 + tier 2 1 + catalyst 12 + OH 4 | **19** |
| XGHO2 | ZK 1 + UL 1 + G 1 + GO 2 + GHO2 6 + catalyst 30 + OH 4 | **45** |
| XGH2O | G 3 + GH 2 + GH2O 3 + catalyst 16 + OH 4 | 28 |
| XLH2O | LH 3 + LH2O 2 + catalyst 13 + OH 4 | 22 |

Output labs: 1 at RCL6 (3 labs: two inputs, one output), 4 at RCL7, 8 at
RCL8. So in ticks:

| what | lab-ticks | RCL6 | RCL7 | RCL8 |
|---|---|---|---|---|
| one coredrillone (120 XGHO2, 180 XLHO2, 450 XKHO2) | 17,400 | 17,400 | 4,350 | 2,200 |
| one coredrillthree (180, 390, 630, 300 XZHO2) | 33,200 | (4 boosts: RCL7) | 8,300 | 4,150 |
| 1,000 XGH2O (two upgrader lives) | 28,000 | 28,000 | 7,000 | 3,500 |

The catalyst step is two thirds of every chain. That is the cost of
tier 3; see "If lab time is the wall" below.

## The plan

One console plan, the same list in every lab room, in priority order.
`LabPlan` walks the list top down and skips an entry nothing in whose chain
can be made, so the L boosts sit first and simply wait for L:

```js
scheduleService('LabPlan E6N7')
// stage 1, RCL6: one drill's worth and a spare of each
(p => { p.add('XLHO2', 400); p.add('XGHO2', 250); p.add('XKHO2', 900); p.add('XZHO2', 600) })(getService('LabPlan E6N7'))
```

Stage 1 is 34,700 lab-ticks with everything in stock, more than a day on
one output lab at 3 s a tick. What it does in practice at RCL6:

1. No L yet: XKHO2 to 900, then XZHO2 to 600 (28,500 ticks). The idle
   ladder then turns spare O and H into OH and ZK.
2. L arrives: XLHO2 and XGHO2 go to the top by themselves.
3. With 180 XLHO2, 120 XGHO2 and 450 XKHO2 in stock the first
   coredrillone can be laid (`InvaderCore <room> E6N7`).

Stage 2, at RCL7 (four outputs, four boost labs for a coredrillthree):

```js
(p => { p.setQuota('XLHO2', 2000); p.setQuota('XGHO2', 1000); p.setQuota('XKHO2', 2500); p.setQuota('XZHO2', 1500); p.add('XUH2O', 2000) })(getService('LabPlan E6N7'))
```

That is 9,000 units of tier 3: 197,000 lab-ticks, 49,000 ticks on four
outputs, 25,000 on eight. Mineral bill: X 9,000, O 16,000, H 11,000,
K 3,500, U 3,000, L 3,000, Z 2,500. One keeper room mineral holds 35,000 to
100,000 a regeneration, so the bill is small; the work is the prospector
runs, X's most of all.

Stage 3, once the war stock stands: `p.add('XGH2O', 3000)` for the
upgraders (and `Startup`'s boost pad asks the home room for it by itself,
`labDemand`), `p.add('XLH2O', 2000)` when the hub starts asking for
boosted workers.

A second lab room (E5N7 at RCL6) gets `LabPlan E5N7` with the same list;
`Balance` (`addRoom` both) levels minerals and boosts between them, and the
two rooms share a side, so no node can separate them.

## What has to be standing for it

- The `lab_<genesis>` child flag planned and committed before RCL6 (a WHITE
  child is placed by flee: docs/metastruct.md), and `min_<genesis>` on the
  one tile beside the mineral (25,28): extractor and container at RCL6.
- A terminal (RCL6): the Chemist feeds the labs from it.
- `SkFarm E6N6 E6N7` running before RCL6, so Z is in store when the labs
  come up; then the farms for X (E6N4) and U (E4N6) or `CoreMiner E5N5
  E6N7`. Each keeper farm is a hunter, a vulture, three harvesters and
  truckers: CPU and spawn time. With `harvesting = false` a farm lays no
  harvesters or truckers and keeps the hunter, the vulture and the
  prospector, which is all the mineral needs.
- The stronghold in E4N5 is in the O keeper room: no farm there while a
  core stands (`SkFarm` holds every role but the scout).

## If lab time is the wall

At RCL6 one output lab is the constraint, not minerals. Options, cheapest
first:

1. **Tier 2 drills.** GHO2, LHO2 and KHO2 need no X and no catalyst step:
   7 lab-ticks a unit for LHO2 and KHO2, 15 for GHO2, a third of tier 3.
   They are weaker (damage taken x0.5 instead of x0.3, heal x3 instead of
   x4, ranged x3 instead of x4), so a level 1 drill needs a bigger body:
   one tower shot is 300 through tier-2 TOUGH, which 9 HEAL at x3 (324)
   hold, where tier 3 needs 6. The boosts are named in `job.wicktwo.ts`
   (`Boost`); a tier switch on the mission is a small change. Worth it only
   if a level 1 or 2 stronghold is in reach before RCL7.
2. **A second lab room early.** E5N7's three labs double the output at
   RCL6, and it is the L room anyway.
3. **RCL7 first.** Four outputs make stage 1 a 9,000-tick job. If the
   strongholds worth taking are far and level 3 or higher, nothing is lost
   by reaching RCL7 before the first drill.

## Open questions

- Do the traders sell L or X, and for how much? (day one)
- How big is a prospector's load against the X run's length, three keeper
  rooms each way? Measure the first trips; a forward container or a second
  claimed room near E6N4 may pay.
- Is the first stronghold in reach worth a tier-2 body? Depends on what
  level our sector rolls after tick 80,000.
