# The Season 12 world and our corner of it

Read off the season server on 30 Nov 2026, before the first tick
(`npx gulp worldMap`, `npx gulp survey --room E5N5 --range 5`; raw data in
`survey/`). Rerun both after the start: this file is a snapshot.

## Shape

- 62 x 62 rooms, W30..E30 by N30..S30: 36 sectors of 10 x 10. 3,844 rooms:
  2,592 claimable, 288 keeper rooms, 36 sector cores, 928 highway rooms.
  No portals (rules), so the map is all there is.
- Every room has a terminal node, highways and keeper rooms included. None
  was damaged or inactive.
- No Raider Nest, power bank or deposit stood anywhere in our sector's
  highways yet.
- Minerals over the world: O 1,931, H 1,804, L 1,019, Z 1,014, K 1,005,
  U 1,005, X 322.
- 45 players had placed a spawn. Nearest to E6N7: Maxion E2N11 and Davaned
  E2N4 (4 rooms off; Davaned is in our sector), Odiodin E15N11 (9),
  Slyreus E12S2 and joethebarber E4S2 (10).
- 36 strongholds, one a sector, already standing (owner `Invader`): 9 of
  level 1, 6 of level 2, 6 of level 3, 7 of level 4, 8 of level 5. All
  deploy at tick 5001. Nearest: **E4N5 level 1** (our sector), E4N15 level 5
  (the sector north), E16N4 and E16N14 level 3 (east), E15S4 level 2,
  W6N5 level 2 (west), E6S6 level 4 (south).

## Our sector (E0-E10, N0-N10)

Mineral and density per room; `*` E6N7, `@` Davaned, `!` the stronghold.
E4-E6 by N4-N6 are the keeper rooms, E5N5 the core.

```
      E1   E2   E3   E4   E5   E6   E7   E8   E9
N9    O3   X3   Z3   O2   K2   H3   H4   K1   H3
N8    Z3   O2   O2   H2   O3   K2   O4   L3   O3
N7    L2   Z2   L1   H2   L4   H2*  O3   Z4   H1
N6    K2   O2   H2   U4   H2   Z3   O3   Z3   H3
N5    Z3   O2   K3   O4!  U2   K3   H1   K2   O2
N4    O3   O3@  O2   O2   O2   X2   O3   H1   U2
N3    L3   Z1   H4   L3   H4   K3   L1   H2   K2
N2    O2   H3   K2   K3   L2   Z3   U2   K2   L3
N1    Z4   O4   K4   O2   O2   L3   H2   H3   Z2
```

Counts over the 81 rooms: O 23, H 18, K 13, Z 11, L 10, U 4, X 2.
**U and X are the scarce ones, and L is in no keeper room.**

Where each mineral is nearest E6N7:

| mineral | nearest | how we get it |
|---|---|---|
| H | E6N7 itself (density 2); E5N6 (keeper) | our extractor at RCL6 |
| Z | **E6N6** (keeper, density 3), next door south | `SkFarm` prospector |
| K | E6N8 (density 2), next door north; E6N5 (keeper, density 3) | claim, or `SkFarm` prospector |
| O | E5N8 and E7N6 (2 sources each), E7N7; E5N4/E4N4/E4N5 (keeper) | claim, or prospector |
| L | **E5N7** (density 4, 2 sources), next door west | claim only: needs our extractor, so GCL 2 and RCL6 there |
| U | E4N6 (keeper, density 4), E5N5 (core, density 2) | `SkFarm` prospector, `CoreMiner` |
| X | E6N4 (keeper, density 2), three keeper rooms south; E2N9 (density 3) | `SkFarm` prospector through E6N6 and E6N5 |

Two sources: E5N7, E5N8, E7N6, E8N8, E9N8, E5N9, E2N8, E1N7, E2N7, E3N7
and more; keeper rooms have three each.

## Players to watch

As of 5 Dec 2026, from the `#seasons` Discord channel
(`season12/discord/`) and the user's watching of replays:

- **DroidFreak**: rooms E2N24, E2N18, E8N24 (11 to 17 rooms north of
  E6N7). Attacked Slacker's room from about 10 rooms away and wiped it on
  5 Dec, so distance does not protect us; watch for him moving closer.
- **Slacker**: wiped by DroidFreak, rebuilding in W2N29. Had tried spawn
  stomping (crowding another player's spawn) before that.
- **Xerxes II** (in game `Xerces_2`): rooms E11N12, E13N15, E13N18.
  E11N12 is the nearest player base we know of, 5 rooms east and 5 north
  of E6N7, just across the E10 highway. Known to be more aggressive than
  DroidFreak. GitHub `Xerxes-2` (he linked his Screeps client
  `Xerxes-2/lazycreep` there on 5 Dec); said the same day he will open
  his bot, which is not public yet. Iterates on defaul.to's fast server.
  Lives in Australia (confirmed 6 Dec), so he is at the keyboard in his
  daytime and evening, about UTC+10/+11. Said on 5 Dec that mining a deposit
  costs him too much effort.
- **kwaa**: new to Screeps, yet 6th by GCL on 6 Dec and harassing other
  players. Runs a bot built on part of Xerxes II's code (Xerxes II said
  so on 6 Dec), and the two are friends: expect the same tactics, maybe
  cooperation. Rooms not yet known.
- **Kalgen**: near GCL4 on 5 Dec, the fastest pace mentioned in the
  channel.

## E6N7

Controller 38,23. Sources 31,35 and 17,38. Mineral H (density 2) at 26,27.
Terminal node at 19,15. 817 wall tiles, 655 swamp, 1,028 plain.

```
   01234567890123456789012345678901234567890123456789
 0 ##...................#############################
 1 ##...~~~.............###.....~~~~...~~~...###..###
 2 ##...~~~...........####......~~~~..~~~~.........##
 3 ##.............~~~#####......~~~~..~~~..........##
 4 ..######......~~~~####.......~~~~..............###
 5 ...######....~~~~~####.......~~~~..............###
 6 ....#####...~~~~~~####........~~~...............##
 7 .....###...~~~~~~~####~........~~........~~.....##
 8 ......##..~~~~~~~~####~.................~##~....##
 9 ......###.~~~~~~~~####~.................####~...##
10 ...~~#####~~~~~~~~####~.................####~~..##
11 ...~######~~~~~~~~####~..................##~~~..##
12 ....#####~~~~~~~~~####~...................~~~~...#
13 ....~~###~~~~~~~~~~###~....................~~....#
14 ....~~~##~~~~~~~~~~##~~....~~...................##
15 .~~~~~~~##~~~~~~~~#N#~~....~~...................##
16 .~~~~~~~~##~~~~~~~###~~..........#####....~~...~##
17 .~~~~~~~~##~~~~~~~###~~....#....##########~~..~~~#
18 .~~~~~~~~##~~~~~~~###~~...###....##########....~~#
19 .~~###~~~#~~~~~~~~###~~....###....#########......#
20 .~~####~~~~~~~~~~####~......###...########......##
21 .~~####~~~~~~~~~~###~.......####.########.....~~##
22 .~~#####~~~~~~~~####........############.....~~~##
23 .~~#####~~~~~~~~#####.....############C#...###~~.#
24 .~~~###~~~~~~~~~######~~.##########...###~~####.##
25 .~~~~~~~~~~~~~~~~..##############......#~~~~######
26 .~~~~~~~~~~~~~~~...~~###########........~~~~.#####
27 .~~~~~~~~~~~~~~....~~~~###M###..........~~~~.#####
28 .~~~~~~~~~~~~~............###............~~~.#####
29 .~~~~~~~~~~~~..............##.............~~.#####
30 .~~~~~~~~~~~..............###..#............######
31 .~~~~~~~##~.......###....########..........#######
32 .~~~~~~~~~.......#####...#######..........########
33 .~~~~~~~~........#######..######...........#######
34 ..................#######..######............#####
35 ...................#######..~~#S###.....~~....####
36 ............##.....#######.~~~~#####...~~~~...####
37 ............#####..###....~~~~~#####..~~~~~~.#####
38 ...........~#####S###....~~~~~~####..~~~~~~~######
39 ..~~...##...~#######.....~~~~~~###..~~~~~~~~######
40 .~~~~.####...######......~~~~~####.~~~~~~~~~~~~.##
41 .~~~~.####...######......~~~~#####~~~~~~~~~~~~~~.#
42 .~~~~.###....######......~~~######~~~~~~~##~~~~~~#
43 ..~~........#######......~~~######~~~~~~####~~~~~#
44 ............#######.~~~......####.~~~~~~~####~~~##
45 ............#######~~~~~......##..~~~~~~~~########
46 .~~.##......######.~~~~~..........~~~~~~~~~#######
47 .~~####....#####....~~~~..........~~~~~~~~~#######
48 ###############......~~...........~~~~~~~~########
49 ###############......#############################
```

`#` wall, `~` swamp, `C` controller, `S` source, `M` mineral, `N` node.

What the terrain means:

- **Exits: north (x 2-20) to E6N8, west (y 4-47) to E5N7, south (x 15-20)
  to E6N6. No exit east.** E7N7 is two rooms away by road.
- The south exit opens straight into the keeper room E6N6 (Z, three
  sources). The room's whole west side is the exit to E5N7.
- **One tile beside the controller** (37,24), reached from the pocket
  south-east of it. Nobody can `attackController` or claim it except from
  that tile: a rampart there closes the controller. Upgraders stand within
  3: 22 open tiles, most of them in that pocket (x 33-38, y 24-26) and
  north-east (x 40-42, y 20-23).
- **One tile beside source A** (30,36), swamp. Source B (17,38) has two
  (17,37 and 18,37). The mineral has one (25,28).
- The node (19,15) sits in the wall between the west swamp and the north
  east plain; its one open neighbour is 18,14 (swamp). Ranged attackers
  reach it from the north-east plain too.
- The room is three pockets joined the long way round: the north-east
  plain (x 23-47, y 1-22; the only way out is down the east side to the
  controller pocket), the controller pocket (x 32-43, y 25-34), and the
  west and south (the sources, the exits). The sources are 20 steps apart;
  source A to the controller's range is 36, source B 50.

### Where the hub fits

The hub is 4 x 4 with a ring of roads; `layoutHome` turns it so its spawn
tile is the spawn that stands. Walk distances (plain 1, swamp 1.5) from
the hub flag to each target, for the spots where the 4 x 4 and its ring
are clear of walls, best first by sources + controller:

| hub flag | spawn (as drawn) | source A | source B | controller range | mineral | nearest exit | swamp in the 6 x 6 |
|---|---|---|---|---|---|---|---|
| 14,33 | 14,32 | 17 | 4 | 47 | 11 | 14 | 1 |
| 23,42 | 23,41 | 10 | 22 | 30 | 14 | 9 | 8 |
| 16,28 | 16,27 | 15 | 9 | 45 | 9 | 16 | 10 |
| 38,33 | 38,32 | 29 | 43 | 7 | 35 | 27 | 1 |
| 36,28 | 36,27 | 34 | 48 | 2 | 40 | 32 | 0 |

No spot is near both the sources and the controller. The choice:

- **West (14,33).** Both sources close, dry ground, room around it (the
  open strip x 12-25, y 28-30 and x 0-18, y 34-36 for the cap and the
  extension fields). The controller is 47 steps off: until a link at RCL5
  the upgrade energy is hauled the long way, so the first days upgrade
  slower. Nearest the west and south exits, which is where remotes and the
  keeper room are, and where a raid comes in.
- **Controller pocket (38,33 or 36,28).** Upgrading is at the door from
  the first tick and the base sits in the room's most defensible corner
  (one way in from the south, one down the east side). Both sources are
  30-48 steps off, so every joule is hauled until the links.
- **South middle (23,42).** The compromise: source A 10, source B 22,
  controller 30. Eight swamp tiles under the hub and less room around it.

The first days of a season are won on energy in and controller points
out, and both source links come at RCL5-6 while the controller link is
RCL5 at the earliest. My lean is the **west site**: harvest and spawn
energy never travel, the early haul is one road to the controller pocket,
and the second room (E5N7, the L room) is through the west exit. It is the
user's call; the script that ranked these is not in the repo (it was a
one-off over `game/room-terrain`), but `layoutHome` reports how many wall
tiles each turn of the hub would hit around whatever spawn is placed.
