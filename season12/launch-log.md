# Launch log: E6N7, 1 Dec 2026

What the first ticks of the room showed, measured by sampling the console
once every ~30 ticks, and what was changed. A tick was about 2.2 s.

## Timeline

| tick | what |
|---|---|
| 13 | the counter stood here until 18:00 UTC; spawn placed 17:57 |
| ~20 | first global reset: 73 CPU on an empty bucket; `GlobalRespawn` scheduled by `autoBootstrap` |
| 150 | bucket 10,000; `reboot0` mining, `startup0` waiting for 300 energy |
| 204 | hub, sources, ctrl and cap planned and committed (`layoutHome`) |
| 650 | six creeps out |
| ~800 | RCL2 |
| 1300 | `asrc0`, then `bsrc0`: stationary miners |
| 1716 | first extension at 2606 / 3000 |
| ~1850 | 350 capacity; the 3 WORK miners replaced the 2 WORK ones within 130 ticks (`srcers` upsizing, first run) |
| ~2400 | 400 capacity |
| ~2780 | 450 capacity, 4 WORK miners |
| ~3150 | 500 capacity |
| 3963 | 550 capacity (five extensions, ~2,200 ticks after the first miner); 5 WORK miners; `GrowFarm E5N7 E6N7` scheduled, E5N7 still unowned |
| ~10149 | RCL3 (watcher over ticks 6592-9536: 11 energy a tick into the controller, the piles at the sources down from 7,100 to ~1,000) |
| 10450 | `Farm E6N8 E6N7` and `Farm E7N6 E6N7` scheduled beside the grow farm |
| 10754 | tower built |
| 10875-12571 | extensions 6 to 10 (the four source ones, then the cap's first RCL3 one): 800 capacity |
| 12584 | `Farm E6N8` evolved into `Remote E6N8 E6N7`; harvester on the source at 12816, room reserved at 12937 |
| ~17300 | no road site left in E6N8 or E6N7 (95 roads at home, 9 in E6N8); `PaveAll E6N8` gone |
| 17333 | cap meta moved one tile left (flag 9,34 to 8,34): too close to the hub. Four extensions to move; `removeDestroy` takes one only while no extension site of ours stands, so the room is at 750 capacity, not 600 |
| 18024 | cap move done in 690 ticks: replacements at 17540, 17661, 17903, 18024, never under nine extensions or 750 capacity; the old container (9,34, now a road tile) left standing beside the new one's site at 8,34 |
| 18372 | `GrowFarm E5N7` evolved by hand into `Remote E5N7 E6N7` (two sources) with the spawn 59% busy, ~30 creeps per 1,500 ticks; reserved at 18634, both harvesters on at 18877, roads done at 21180 |
| 20330-21057 | 18 to 21 energy a tick into the controller with two remotes and a farm (11 before them) |
| ~22380 | first NPC Invader, in E5N7 (ranged, melee and a WORK part, 1,000 hits): a harvester, the reserver and the mini lost, the reservation gone at once; the mission's guard (TOUGH, MOVE x3, RANGED_ATTACK, HEAL) kited it dead by 22521 unhurt; reserved again at 22649 |
| ~23376 | RCL4 (13,200 ticks after RCL3); the cap's RCL3 extensions and the storage (14,34) sited |
| 25191 | storage built (14,34); no site left: the metas plan 19 extensions through RCL4, so capacity stops at 1,250 of 1,300 |
| ~27300 | third Invader, in E5N7 again (same body): harvester3 dead at 27358, four tiles off its source, and the mini (`mini1`) by 27385; hostile ticks at 84 then, the guard due at 100. By 27458 the other harvester, a trucker and the reserver were dead too, one by one, each having fled three tiles and stood; the guard arrived at ~27470 and killed it by 27522. Fixed: a harvester, trucker or reserver in the room walks home round the armed creep (`JobCreep.evacuate`) |
| 31690 | the guard's wait cut from 100 hostile ticks to 30 (`kGuardHostileTicks`, Farm and Remote) |
| 31701 | `Remote E6N9 E6N7` scheduled (one source, two rooms out through E6N8) with the spawn 76% busy, 33 creeps per 1,500 ticks; to be wound down if the spawn cannot carry it |
| ~33020 | fourth Invader (E5N7 again), the first under `evacuate`: both harvesters and three truckers walked out and waited in E6N7 at full hits; the reserver was pinned in the south-east corner and lost. The guard egg, laid at 30 hostile ticks, was still an egg at 103 behind a hub and a trucker (priority 0 like them): guards are priority 7 since 33120, as the mini |
| 33233 | `Remote E6N9` wound down after 1,530 ticks: spawn 88% busy (42 creeps per 1,500 ticks, 76% and 33 before), nothing carried home from E6N9 yet, the controller at 13 a tick (18-21 before), the upgrader egg waiting since 32310 behind priority-0 eggs, and 123k energy banked in the storage: spawn time was the limit, not income. Its road stays |
| 33350 | an upgrader egg over 500 ticks old queues at priority 0 (`kStarved`): the egg of 32310 was still waiting, the controller at 11.3 a tick over ticks 32227-33339 |
| 34818 | after the wind-down and the upgrader fix: spawn 81% busy, 35 creeps per 1,500 ticks; the upgrader egg hatched at 33463 (1,153 ticks old), two upgraders alive; 16.2 energy a tick into the controller since 33339 |
| 35570 | a second upgrader egg waited 381 ticks: farmer eggs at 350 each kept the pool at 1,100-1,150 of 1,250 and it wants a full one. A starved upgrader egg (300 ticks now) holds the pool from lower-priority eggs (`Upgrader.spawnHold`) |
| 37202 | fifth Invader, in E6N8. The harvester and both reservers were out by 37240, and with them the sight of the room: blind, `holdOutside` held nobody, so all three walked back in, saw it, walked out, every other tick for 12 ticks until the Invader reached the border; the harvester fled north along the room and died at 37291 (room history). Fixed at 37340: the hold lasts 200 ticks after the last sight (`Memory.rooms[x].armedSeen`) |
| ~38300 | first Invader group, in E5N7: the usual melee/ranged one, a ranger (3 RANGED_ATTACK) and a healer (5 HEAL, 60 a tick), 1,390 ticks to live at 38412. harvester0 died at 38363 walking out east, the side they came in by; the rest waited in E6N7. A guard (3 RANGED_ATTACK at 1,250 capacity, 30 a tick) cannot out-damage the healer, and the mission's wolf comes only at 300 hostile ticks: one wolf (9 ATTACK, 9 MOVE) laid by hand at 38428 |
| 38580 | the wolf killed the melee/ranged Invader in 8 ticks at 110 a tick taken, then chased the healer, which keeps away, with the ranger three tiles behind it, and died. Lost to the group: a harvester, a mini, a guard, a scout and the wolf; a second wolf (the mission's own, at 300 hostile ticks) was already spawning. From 38680 a mission sends no mini, guard or wolf at an NPC Invader group that heals 30 a tick or more (`Farm.outhealed`); the room waits it out, to about tick 39800 |
| ~39880 | the group expired and E5N7 worked again at 40129, about 1,800 ticks after it came; a guard and a wolf laid in the 10 ticks the hostile ratchet outlasts the group (`outhealed` now holds 30 ticks after the last sight) |
| 40650 | `GlobalRespawn` lays no startup once a storage stands: three 17-part startups took a tenth of a spawn 78-81% busy, with 184k banked and upgrader, ctrlhauler and farmer eggs waiting 300-400 ticks each |
| 44675 | after the startups: no home egg waited over ~130 ticks since 42200 (300-400 before), four upgraders alive, spawn 74% busy |
| 46400 | Invader in E7N6: the farmers (a `Farm`, not a `Remote`) mined on beside it. From 46425 a farmer on the farm walks home round it, one at home waits, one on the road turns back (`evacuate`, `holdOutside` in `Farmer.start`) |
| 47126 | Invader in E5N7: mini lost, cleared by 47246 |
| 47365 | Invader in E6N8: a reserver deep in the room was cut off and lost; the guard fought it |
| 49641 | RCL5, storage at 289k. Extension field `extnb1_Port` at 12,28 (15 extensions, 11 of them allowed at RCL5) planned and committed at 49683 |
| 51416 | Invader in E5N7 by the south exit: the harvester at the far source (17,12) walked the road toward home, was cut off and run down at 51452. From 51575 a harvester or reserver cut off from home leaves by another exit it reaches first (`evacExit`). It would not have saved this one: E5N7 has only the home exit and one into keeper room E5N6, and the harvester is slower than the Invader over 32 tiles |
| 52007 | A ctrlhauler egg (priority -1) had waited 418 ticks behind four upgraders and the remotes, none alive. From 52050 a ctrlhauler egg over 300 ticks old queues at priority 0, as the upgrader's does |
| 56270 | Pushed the sized, escalating, recruiting remote defence (`defense.ts`; no mini against armed hostiles) and the `ctrlLinkFirst` switch. Switched on for E6N7: the asrc link at 17,36 destroyed, the ctrl link sited at 36,27 (21 tiles from the hub link: about 37 energy a tick at most). Before: controller about 19 a tick with three or four upgraders |
| 57163 | Ctrl link built; controller about 27 a tick over 56934-57281. The asrc container, with no link, filled to 2,000 by 57281 and spilled: haulers refilling the pool loaded at the storage three tiles away. From 57305 an empty hauler takes from a source container that fills it first (`taskDrainNear`) |
| 57750 | The container was full again: with two haulers alive, one was walking 600 at a time to the retired ctrl container at 36,26 (70 ticks a round). From 57810 haulers leave a sink container with a link beside it alone; the asrc container fell from 2,000 to 1,400 by 57836 |
| 57871 | First player creep seen near us: Davaned's unarmed one-MOVE scout `changeling_9` in E6N8 |
| 59279 | Ctrl link, 2,116 ticks on: the controller averaged 27.4 a tick (29.9 over the first 1,000 with four upgraders, about 25 over the second with three), against about 19 before. The ctrl link is often empty: its 21 tiles cap it near 37 a tick. First event on the new defence (E5N7, 56934): a size 5 and a size 1 guard, nothing lost |
| 64051 | Invader in E7N6 (63933): the two guards left from E5N7 answered, no eggs. The size 1 guard met it alone and died, the size 5 arrived after and was unhurt. Since then a remainder under 20% of the need gets no creep of its own (`kSlack`). Davaned scouts (one MOVE) in E6N8 at 57871 and E5N7 at 63594 |
| 69400 | Four upgraders gave no more than three (26.6 against 26.2 a tick): the hub loaded its link only at cooldown under 2, so each send was one hub load, 433 of 800, every 22 ticks (19 a tick of the 37 the link carries). The hub now loads a send-only hub link through its cooldown. Upgrader eggs yield 100 ticks, not 300 (67110). Spawn load 93% long-run at 68790. joethebarber scout (from E6N3) in E7N6 at 65407 and 67555 |
| 76604 | Controller 37-38 a tick since the hub link fix (71318, 73384, 75311). Invaders in E5N7 at 72738 (size 3 guard, no loss) and 76433 (size 5 guard, about 110 ticks from egg to hatch). The second idled by the home exit and killed harvester3 when it made for that exit after 50 ticks untouched ten tiles away: a harvester or reserver cut off from every exit now holds where it is |
| 80895 | First healer raid (E5N7, 80628: a five-HEAL healer and a melee/ranged Invader, need 103). Two size 5 guards were laid but went in 100 ticks apart; the first died at 80838 for 176 damage dealt. Since 80893 a batch gathers at the border of the next room until its ready members answer the need or stand together, and a batch that loses a member and falls short fails at once (level 2 here: two more guards, the survivor pulled out). harvester2 (11 ticks left) and reserver2 (269) died holding |
| 81133 | The level 2 batch (three size 5 guards) gathered in E6N7, entered E5N7 within 35 ticks of each other from 81048 and killed both Invaders by 81133, all three at full hits. The lone healer drew a micro, a pup and a coyote egg from `suppress.ts`: guards now count toward its power |
| 83480 | An Invader in E7N6 (82640) fell to one size 3 guard; two scouts lost. Controller 33.5 a tick on two upgraders (storage 183k). The asrc container filled to 2000 in 70 ticks from E7N6's farmers unloading at the nearest store; a farmer's energy now goes to the storage |
| 85798 | An Invader came into E5N7 by the south exit (85715); harvester2 at the far source judged the home exit reachable by range (32 against the Invader's 38) and walked its road south-west into it. Since 85950 an exit counts only when no armed creep can be within 4 of any step of the planned walk by the time the creep is on it (`evacClear`); else another exit, else it holds. One size 5 guard cleared the room by 85908 |
| 88879 | `GlobalRespawn` evolved into `Hub E6N7` by hand (RCL5, progress about 1.12M of 1.215M, storage 182k); all ten creeps moved over. Scheduled now: `Hub E6N7`, `Farm E7N6 E6N7`, `Remote E6N8 E6N7`, `Remote E5N7 E6N7` |
| 88898 | `Hub E6N7` given `reserve = 50000` (88895), and `Farm E7N6 E6N7` wound down by hand: its farmer eggs kept starving at the spawn (one waited 490 ticks). Three farmers and a scout live out their time |
| 89699 | The Hub sizes haulers by dropped energy and kept one; the asrc container backed up to 1870 with 91 on the floor. A source container at 1500+ now asks for one more hauler (pushed 89720, `haulers:2` at once). E6N8's Invader (88964) was the first raid under the exit-walk test: the harvester left by the home exit, the reserver by the north one, no loss |
| 89934 | Second room: `Startup E8N8 E6N7` and `GrowFarm E8N9 E8N8 E8N8` (pinned to E8N8's spawns, so idle until one stands) scheduled. E8N8 is free, two sources (45,23 and 24,19), controller 43,16, its only exit north into E8N9; the layout (genesis `Cave`, hub at 29,7) was placed by hand. Route E6N8 > E6N9 > E7N9 > E8N9. Maxion holds E9N8 (RCL2) next door and reserves E9N9: the aim is to out-level that room. At E6N7's RCL6 the upgrading is to slow and the energy to go to E8N8 |
| 90107 | One spawn for two rooms: `Startup E8N8 E6N7` set `lean = true` (one pioneer, one fedex, no harvesters, guard only against an enemy in the room) and `Hub E6N7` set `coast = 6` (at RCL6 by itself: one small ctrl, no upgraders or ctrlhaulers). The remotes keep their full crews; the monitor reports spawn congestion and headroom, and Cave's fedex and pioneer counts are raised by hand as the spawn allows |
| 100497 | State after about 9,600 unwatched ticks. Port: RCL6 (59k of 3.645M), terminal, three labs, 40 extensions (2,300), coasting; the builds and the rampart repair (seven near 1M, 9M hits still wanted) took the storage from 128k to 7k, so the Startup laid no fedex (it needs 50k at home). Cave: RCL2 at 786 of 45,000, spawn and four extensions, one pioneer, sources unmined, because no `Hub E8N8` was scheduled; scheduled now (reboot, hauler, worker, ctrl, upgrader eggs at once; srcers wait for 550 capacity, one more extension). Maxion: a scout in Cave and a one-RANGED creep on E8N9's east edge that guard3 has not caught since 100325 |
| 100562 | A Maxion scout is stamping out Cave's construction sites. `Once Pup E8N8 1 E6N7` and `Once Pup E8N9 1 E6N7` scheduled: one pup each, spawned from Port (`Once`/`Always` take a spawn room as a fourth argument now, and the pup honours it; Cave's own spawn is nearest and has no energy to spare) |
| 100698 | Both pups hatched in Port (100596, 100607). Port's ramparts and walls capped at 500k (`rampCap('E6N7', 500000)`; they hold 0.8-1M), which pauses their repair so the income refills the storage (10k) toward the 50k the Startup's fedex needs. Monitor restarted |
| 101348 | Four fixes pushed at 101330. `min_Port` sat on the mineral and `Meta_min` refused it: a flag on the mineral now moves to the standing spot (25,28; extractor 26,27), saved. Cave's bubble had a rampart on 30,1, a tile beside the exit where only roads and containers can be built: the lab meta's spawn at 25,4 kept reach 5 through a gap in the edge test; replanned to 32,2 31,2 30,2 29,2 28,3 27,4. The Hub lays a chemist only while there is work (`chemist:0(idle)` in Port). The Hub lays small drop miners under 550 capacity and replaces them as the room grows (Cave: an asrc egg at once); Cave's controller had stood at 786 since 100729 with the downgrade timer falling |
| 101991 | Port's extractor built (101766), hubminer alive (101812), first H in store (101987). The hubminer's long body and its cart hatched ahead of a trucker, a reserver and a harvester egg of the remotes, which then stood 220-250 ticks: hubminer and hubminecart eggs now queue at priority -1, behind every other egg. Cave's first miner hatched about 101690 (bsrc), the second about 101800 |
| 102575 | Both pups lived 1,500 ticks without a kill (Maxion's reservers walk away); an armed two-part Maxion creep in E8N9 held the Cave route at 102100 and the GrowFarm's defence put a wolf there from Cave's own pool. Cave reached 550 capacity and the miner upsizing misfired twice: the old bsrc was retired as the new one hatched (source unmined for the walk), and a 550 asrc egg at the head of the queue kept the pool from the hauler egg with 2,500 on the floor. Now the small one goes only once the bigger stands beside it, and no bigger miner is laid while another egg waits or no hauler lives; the asrc3 egg was removed by hand. Cave's controller still 786, downgrade 2,437 |
| 106617 | Cave recovered: the upgrader hatched about 102800 and fed from the far source's pile, the E8N9 farm's six farmers bring energy in, and the controller went from 786 to 27k of 45k at 12-16 a tick (RCL3 due about 107200). An armed one-RANGED Maxion creep entered Cave at 103751 and hurt seven creeps; the farm's idle guard next door was handed to the Startup by hand and killed it at 103878. Port's storage passed 50k at 104292 and the first fedex left; one fedex is about two loads a life over five rooms, 2.5 a tick, with the home stores at 88k. An NPC Invader in E6N8 (106474) killed a fedex walking through: the route gate now also closes on any armed creep seen in the next room (`armedAt`), not only player guards. The defence there recruited the E8N9 farm's guard, the first live recruit. A level 0 invader core stands in E5N7; the wolf egg for it waited 270 ticks behind other eggs |
| 107456 | Cave (E8N8) reached RCL3, about 16,600 ticks after the claim and 4,650 after its controller started moving (786 at 102800). Port: RCL6 at 138k of 3.645M, storage 88k, coasting at 13 a tick (ctrl plus the idle worker) |
| 108697 | Maxion's E9N8 is RCL3 at 84.9k of 135k and gaining about 14 a tick (108004); Cave is RCL3 at 7.4k, tower built (108004), 8 extensions. Cave's far source stood full: between 550 and 800 capacity the miner body was trimmed to five or six WORK over one MOVE, five or six ticks a tile for 40 tiles. Those capacities now get three MOVE and the WORK the rest pays for (4 at 550, 5 from 650, 6 at 750), and the upsizing rule counts the same. A chemist was laid for 146 minerals in an Invader's tombstone inside Port |
| 109458 | Cave's controller fell to 4.6 a tick at RCL3 (10k of 135k) with a full pool of 750 and no egg waiting: a 5-WORK ctrl and one 2-WORK upgrader were all it had to spend 20 a tick mined plus the farm. A room with no storage now lays one upgrader and one more per 1,500 energy in its containers and piles, three at most, each from a full pool. Port: 12 a tick, storage 109k |
| 110556 | Cave at 800 capacity (ten extensions, a tower; RCL3 16.6k of 135k): `GrowFarm E8N9` evolved by itself into `Remote E8N9 E8N8 E8N8` with `PaveAll E8N9` (110534). Port's spawn gave the headroom signal (68% and 74% busy, longest wait 13 ticks) with 125k in storage: the Startup's `fedexes` raised from the lean 1 to 2 |
| 113729 | Cave at 63.7k of 135k, 19 a tick over 111870-113395 with four to five 4-WORK upgraders (the young-room rule), E8N9 reserved by us since 110757. The second fedex was withdrawn at 111108 when a trucker egg passed 200 ticks: Port's spawn swings between 52% and 99% as 45-part truckers, a 32-part worker and the hubminer come due together. A coasting room now lays no worker while it has under a tenth of a worker's life to build or repair. Port storage 161k, H 27k unused. An Invader in E5N7 ran harvester2 down from the far source to the east exit (113705) |
| 114581 | Maxion is gone from beside Cave: E9N8's controller reads unowned (it was RCL3 at 84.9k of 135k at 108004), no Maxion creep is in E9N8 or E9N9, and E9N9's reservation has lapsed. A spawn and a tower of Maxion's still stand in E9N8. E9N8 has two sources and the O mineral. Cave: RCL3, 85.8k of 135k |
| 116739 | Cave (E8N8) reached RCL4, 9,280 ticks after RCL3; its last 3,000 ticks ran at 19-23 a tick on four to five 4-WORK upgraders. Port's H mineral was mined out about 114040 (35,000, back in about 48,600 ticks), and with no hubminer and no idle worker the spawn fell to 60-72%: the Startup's `fedexes` went to 2 (115881) and 3 (116540). Port storage 213k |
| 118037 | Three fedexes were one too many (a trucker egg at 230 ticks, 117183): back to two. Port's controller fell to 5.4 a tick with no idle worker. Cave: RCL4 at 17.9k of 405k, 15 extensions, capacity 1,100, storage planned at 27,6 behind the last extensions. `Remote E9N8 E8N8 E8N8` (Maxion's old room, two sources, O; three rooms out by E8N9 and E9N9) and `Remote E9N9 E8N8 E8N8` scheduled by hand, both from Cave's spawn |
| 118276 | `LabPlan E6N7` scheduled by hand. It reads `labs:idle (nothing makeable under quota)`: Port holds H 35,000 (the whole deposit), GO 252, KO 34, ZH 29, UH 11 and no O, so neither a plan target nor an idle-ladder rung has its inputs. Two Invaders in E8N9 (118171) met by Cave's own guards and a wolf |
| 118335 | That level 1 batch (need 83 from a 1,100 pool: two size 3 guards and a size 2 wolf) went in split: the 400-hit wolf and one guard entered while the other guard hatched, the wolf died in 20 ticks and the batch failed. A batch now waits for every member for its first 200 ticks, whatever the ready ones add up to, and no wolf is laid under level 4. Level 2 (four size 3 guards) gathered at Cave's north exit with one Invader at 346 hits. E9N9 reserved by us (118298), its first harvester on the source (118179) |
| 120887 | All three of Cave's remotes deliver (E9N8 both sources and reserved, 118853; first loads home 120091 and 120206); Cave at 45k of 405k with all 20 extensions and the storage site at 21k of 30k. An Invader in E9N8 (120778) killed both harvesters there: they ran along the south edge one tile from the exit, since the flee search stays inside the room, and never stepped out. An evacuating civilian now walks onto any exit tile within 3 before it flees (not into a keeper or foreign-held room). The guard came over from E8N9 and killed the Invader by 120887 |
| 121585 | Cave's storage built (121560) at 27,6; controller 54k of 405k at 15.8 a tick. With a storage the Hub sizes the ctrl and counts upgraders by what it holds, against a mature room's 150k and 100k: `Hub E8N8` given `reserve = 10000` so a young storage does not shrink the crew to a small ctrl and one upgrader. Port coasts at 3.9 a tick with 278k in storage and two fedexes out |
| 123726 | Cave's storage rose from 2.6k to 45k in 2,000 ticks under the 10k reserve, with six 6-WORK upgraders and the controller at only 18 a tick: the 10-WORK ctrl stood empty 20 tiles from the storage, because a ctrlhauler was laid only from 100k stored. The ctrlhauler's threshold now follows the Hub's `reserve`. A third congestion at Port (three 45-part truckers) took the Startup back to one fedex (121927). Port storage 316k, still coasting |
| 125411 | With its ctrl fed, Cave ran 28-29 a tick (143k of 405k at 125390), storage level near 60k on eight upgraders. The ctrlhauler then died and its replacement egg stood 180 ticks at priority -1 behind an upgrader egg waiting for a full pool, the ctrl empty again: with a `reserve` set the ctrlhauler egg queues at priority 0 from the start. Port 5.7 a tick, storage 348k |
| 125689 | Second Invader in E9N8 (125606): both harvesters took the south exit as the new rule says, into E9N7, a side room off the way home, and died on that border: one stood on the exit tile, the other walked back in on its job's retreat home. A creep that dashed out now holds beyond the exit, off the border, while the room it left still has its armed creep (in sight, or seen within 200 ticks). The trucker got home west |
| 126529 | An Invader in E6N8 (126107-126410) cost a scout; the size 6 guard's egg stood 160 ticks behind a 45-part trucker already in the spawn. Port had no ctrl for 500 ticks: its coast-sized egg (550) held for a full 2,300 pool, which every remote egg emptied first. A ctrl whose size the mission pins no longer waits for more than that size in the pool. Port storage 369k |
| 126890 | Two Invaders in E9N9 (126719) killed in 170 ticks with nothing lost: a batch of three guards, two recruited from Remote E9N8 next door, entered together at 126794 (the wait-for-all rule's first pair). The harvester left by the home exit but stood on the border tile and was shot to 356: a harvester or reserver now holds off the border beyond whichever exit it leaves by. Cave 28.7 a tick, 178k of 405k |
| 127972 | Cave's one spawn at 83-88% with three remotes of 26-part truckers and eight 16-part upgraders; a trucker egg for E8N9 stood 407 ticks behind an upgrader egg holding the pool. `Hub E8N8` `reserve` raised from 10k to 20k (3-4 upgraders at 72k stored), the queued upgrader egg removed, and a banked room may keep a second ctrlhauler while it holds three times its bank. Cave 205k of 405k at 27.5 a tick; Port storage past 400k, growing 25 a tick, still coasting |
| 130815 | Under the 20k reserve Cave ran 32-33 a tick (305k of 405k at 130685) with three ctrlhaulers, faster than with eight upgraders walking their loads. But its storage rose to 92k, the upgrader count followed it back to seven with an eighth queued, and a trucker egg for E9N9 waited 314 ticks. In a room run on a `reserve` the upgraders are now a head count, five at most. Port storage 460k |
| 131274 | An E6N8 harvester egg waited 253 ticks behind two 45-part truckers: harvester eggs are now priority 1, ahead of truckers and reservers. Port's coast lifted (storage 472k, RCL6 at 322k): the stored energy goes into the controller, reserve still 50k |
| 131496 | Invader in E9N8 by the south exit. harvester1 left by that exit as designed, but reserver4 held on E9N7 32,1, the one tile `stepOffEdge` stepped to, so the harvester flipped over the border beside the Invader and died. `stepOffEdge` now takes any free tile of the three inward |
| 132465 | Two Invaders in E5N7 (first seen 131831) killed both harvesters inside the room in 75 ticks; the guards arrived after 167. E5N7's only other exit is the keeper room E5N6. An invader core (level 0) stands in E5N7 at 22,15. With Port's upgraders now sharing its spawn an E6N8 trucker egg waited 245 ticks: the Startup's fedexes set to 0 (Cave's storage 105k and rising) |
| 132663 | `Startup E8N8 E6N7` wound down: Cave (RCL4, storage 107k) runs on `Hub E8N8` and its three remotes without Port's help |
| 134265 | Cave RCL5 (RCL4 at 116739: 17,500 ticks for 405k). Port upgrades at ~34 a tick since its coast was lifted, storage ~446k and falling slowly |
| 137444 | Cave's hub and ctrl links stand (the link order now builds those two first). At RCL5 its 11 ramparts and walls wanted 10.4M hits of repair, two 26-part workers, and an E9N8 reserver egg waited 303 ticks: `rampCap('E8N8', 100000)`, load 8.6 to 0.4 |
| 138140 | Invader in E9N8 from the east. Two reservers and a harvester left by the south exit and filled the three tiles inward of E9N7 32,0; the second harvester had no tile and was shot down to 140 hits on the border before one freed up (the creep on it died of old age). Holders now move inward until four tiles from the edge (`clearEdge`). Also today: hub eggs at spawn priority 8, stale vulture eggs dropped |
| 142161 | E5N7 again: the west-source harvester held until the Invader was beside it, then ran the road for 55 ticks one tile ahead and died a tile short of the east exit. An evacuating harvester now drops its 50 energy (one tile a tick on road in place of two) and, when cut off, runs for home once an armed creep is within 15. Also since 138140: remote eggs spawn ahead of upgraders (reserver eggs had waited 229-377 ticks), civilians hold short of a raided room on their route (a reserver died crossing E9N9) |
| 148440 | E5N7 once more: the west-source harvester left at the new trigger (raider 13 off), empty, but on 3 MOVE it made half a tile a tick across open ground and was run down 9 tiles short of the east exit. Harvesters now get one MOVE per WORK where the home affords it (6W 1C 6M, 950) and the cut-off run starts at 20. Also: a lone worker egg spawns ahead of truckers and reservers (Port went 450 ticks without one). Port storage 131k, GCL 2.82M of 4.28M |
| 150693 | Port storage 81k, down from 310k at 139845: two workers were taking the 54 bubble ramparts toward the 500k cap (9.3M hits left, weakest 183k). `rampCap('E6N7', 200000)`. Core wolves now spawn ahead of the remote civilians (one waited 370 ticks and the core stood 700) |
| 152330 | The full-MOVE harvester held up: in the E5N7 raid of 152274 the west-source harvester (6 MOVE) crossed the room at a tile a tick, the raider 6-9 behind, and reached Port undamaged. It first followed the road south toward the raider (range 8) before turning. Port storage level again at 78k after the 200k rampart cap |
| 152651 | Two raids at once, E9N9 then E8N9 (the one road to Cave's three remotes). A loaded trucker walked home into E9N9's raid and lost half its hits; three E9N9 civilians holding in E8N9 died when the second Invader came in there (two reservers that never moved, a trucker pinned on the west edge). Loaded truckers now hold short of a raided transit room, and a civilian leaves any raided room away from home, never by an exit into another raid |
| 166255 | E9N8: the south-source harvester (full MOVE) judged every exit cut off, held 30 ticks, then ran for the way home, north, into the Invader coming down it, and died; the south exit was 18 tiles behind it. The cut-off run now goes to the exit it has the most lead to (`evacBest`). The raid of 155097 after the any-room evacuation was clean. Port storage swings 35-50k round its reserve |
| 168500 | Pushed to GitHub. On the user's word: no standing guard in E5N7, losing a harvester now and then is acceptable, soft limits are wanted (Port's 50k reserve may bounce; back to the default at RCL7). Harvesters back to 3 MOVE; an evacuating harvester puts its load in the container beside it; a Remote lays a decoy scout during a raid |
| 170240 | Third room: `Startup E5N8 E6N7` scheduled (`lean`, `pioneers = 2`) about 1,000 ticks before GCL3 (4.217M of 4.278M), so it reserves and prebuilds roads, then claims. E5N8 free, sources 14,23 and 25,40, controller 7,23, mineral O 70k (density 3), the user's layout `Oxy` at 27,35 (21 child flags, saved). Home Port: route E6N8 > E6N9 > E5N9, one room nearer than Cave, spawn 68% busy against Cave's 79%, and Cave (RCL6 since about 170000, 1,850 capacity) needs its energy for its own RCL6 builds. On the user's word `GrowFarm E5N9 E5N8 E5N8` and `Farm E4N8 E5N8 E5N8` (one source) scheduled, pinned to E5N8's spawns, idle until one stands; the grow farm is to be evolved by hand once built |
| 170341 | Cave RCL6 (RCL5 at 134265: 36,000 ticks for 1.215M). Terminal site placed at 29,7. `Startup E5N8 E6N7` scheduled (lean) by the E5N8 session ahead of GCL3, due about 171200; `RaidPolice` services for Port and Cave from the invader-tracking session |
| 171241 | GCL3. `coast = 6` set on `Hub E6N7` and `Hub E8N8` on the user's word (minimal upgrading while E5N8 is pushed to RCL4 and Cave builds its terminal and labs), held until now so GCL3 was not delayed. The Startup laid `claimer0` at once; E5N8 reserved by us (1,931 left), one pioneer there, road prebuilt to level 3 |
| 172044 | E5N8 claimed (claimer0 laid at 171241, waited 527 ticks at priority 0 behind Port's remote civilians until claimers went to priority 3 in 84e285f, then 220 ticks on the road), RCL2 at once (240 progress). Two pioneers on, spawn site 21,28 at 427 of 15,000, two extension sites. Startup `fedexes = 2` (lean caps at 1): fedex eggs are priority -1 and Port coasts, its storage 52k. `Hub E5N8` scheduled at 172056, ahead of the spawn (it reads `no-spawn` and lays nothing until one stands) |
| 172418 | Davaned's `infestor_4` (3 CLAIM 3 MOVE) hit E5N8's controller once from 6,22: 900 ticks off the timer (8,756 at RCL2), upgrades blocked to about 173418; it left by 172512 with `guard0` (laid by the lean Startup for an enemy in the room) closing in. Only 6,22 7,22 8,22 beside the controller are open ground: a `Meta_ctrlwall` ring (`ctrlwall_E5N8`, ClaimedRemote's) saved by hand at 172448 and its three wall sites placed by hand at 172497 (the upkeep places none while over two sites stand, and walls come after extensions). The pioneer builds them only after the spawn and extensions (`taskBuildOrdered`), about 173700; guard0 lives to about 173775. All three stood at 172729, far sooner (8,22 already at 4,201 hits) |
| 172744 | pioneer0, fresh from Port, died in keeper room E5N6 (19,20). Caused by the controller wall: a pioneer not yet in its room walks to the controller at range 1 (`roleBootstrap` `taskMoveRoom`, `moveRoom`'s default range), the Rewalker treats our own wall sites as obstacles, so from 172497 no tile beside E5N8's controller was reachable; the route search dead-ended and the unrestricted fallback led south through E5N7 into E5N6. Fixed in `role.bootstrap.ts` (walk to range 3); the push was refused by the session's permission check, so at 172821 the Startup's `pioneers = 0` and the pioneer egg dropped until the fix is live (then `pioneers = 2`). Spawn site at about 6.4k of 15k |
| 174636 | E5N8's first spawn `Oxy` (21,28) built; `Hub E5N8` (scheduled since 172056) laid its reboot, srcers, hauler, worker, ctrl and upgrader eggs from it at once. The range-1 walk fix moved from `role.bootstrap.ts` into `taskMoveRoom` (`creep.move.ts`: a controller is walked to at range 3), so the farmers' walk home is covered too; still unpushed. `GrowFarm E5N9` and `Farm E4N8` stopped with `kill()` until it is live: `Mission.kill` deletes the mission's memory and deschedules it (not "stays scheduled"), and the SpawnDaemon then threw on their four orphaned eggs (174667-174675) until those were deleted from `Memory.creeps`. Both farms to be rescheduled after the push |
| 175144 | E5N8's srcer eggs waited 510+ ticks: at exactly 550 capacity the Hub lays only full 550 miners (the small drop miners stop at 550), and only `reboot1` filled the spawn, at about 1 a tick; 1,316 energy sat in the ctrl sink container, which haulers leave alone. An extra `reboot2` laid by hand (`layEgg('reboot')`, priority 10). A room with no srcer alive could lay one sized to the energy on hand: left for after the walk-fix push |
| 180404 | E5N8 RCL3, 8,300 ticks after the claim. The controller wall ring held: a Davaned infestor (3 CLAIM 3 MOVE) stood at range 2 at 180147 and landed no attack, with the walls at about 8k hits each. Startup's own fedex rule now applies (cap 1 while lean; it runs while E5N8 has no storage and Port holds more): fedex2 and fedex3 delivered and were recycled beside Oxy |
| 180933 | The range-3 controller walk (99b1015, `taskMoveRoom`) pushed on the user's word and live. `GrowFarm E5N9 E5N8 E5N8` and `Farm E4N8 E5N8 E5N8` rescheduled (their first eggs, farmer0 and farmer2, laid at once) and `Startup E5N8 E6N7` back to `pioneers = 2` (pioneer0 laid at Port) |
| 181121 | On the user's word `Startup E5N8 E6N7` evolved into `Startup E5N8 E8N8`, so E5N8's pioneers and fedexes now come from Cave. `lean` and `pioneers = 2` were set again by hand because evolve carries no subclass memory. The living fedex5, guard2 and pioneer0 moved with it. Route E8N9 > E7N9 > E6N9 > E5N9, Cave storage 113k |
| 188805 | On the user's word the controller wall ring came down. Meta `ctrlwall_E5N8` deleted and saved, and its three walls at 6,22 7,22 8,22 destroyed by hand (about 8k hits each; deleting the meta leaves the walls standing). Ramparts of ours now stand on those three tiles and keep claim creeps off them (761-1,241 hits; an unarmed infestor cannot break them) |

E5N7's controller has one standable tile beside it, so its reservers are
laid 500 ticks apart (`reserveHoldPace`) and never overlap: with one CLAIM
part the reservation stays at 1 tick and is gone the tick a reserver dies.
A two-CLAIM reserver needs 1,300 capacity.

Second Invader, in E6N8 (ticks ~24440-24720): the mini went at 10 ticks
and died, the guard at 100 and won; meanwhile a harvester on its way in
and two truckers walked into the room and died. Fixed: a harvester or
trucker outside the room holds while an armed creep is in sight there
(`JobCreep.holdOutside`). A wolf egg laid at 300 hostile ticks, just as
the Invader died, was removed by hand. The guard's 100-tick wait
(`kGuardHostileTicks`) cost more than the guard all three times; it is
30 since tick 31690.

Site progress between ticks 3195 and 3835 (4 WORK miners): 12.6 energy a
tick into the extension and the two source containers, with 100-500
energy lying in piles at any sample.

## What went wrong, in order

1. **Every load to the controller at RCL1** (fixed before the first tick):
   the controller is 47 tiles from the spawn, and the spawn made one creep
   per 300 ticks from its own trickle. Startups now fill the spawn first.
2. **Two creeps on a road site for 500 ticks** (ticks 275-800). The east
   source (31,35) has one free tile. The creep on it mined 4 a tick and
   built the swamp road site beside it at 10 a tick, so it never filled
   and never left; a second waited behind it. About 1,000 energy went into
   a road before any extension. Fixed: no road built in passing below
   RCL3, extensions before roads, a full source is given up.
3. **Three harvest tiles in the whole room** (one east, two west). Eight
   generalists mined about 5 energy a tick out of 20, five of them
   standing empty at the west source. Fixed: `asrc`/`bsrc` are laid from
   the first tick as WORK WORK MOVE drop miners and the startups carry.
   Measured after: about 9 a tick (4 and 5 from the two sources), the
   extension sites gaining 4.2 a tick.
4. **Eggs that could do nothing**: a ctrl with nobody to feed it stood at
   the controller for 400+ ticks, a one-WORK worker took the east tile.
   Now the ctrl waits for a store, the worker for 550 capacity.

5. **The controller is behind a wall band** (ticks 4000-5300). Walls at
   x 17-34, y 31-37 and x 26-28, y 27-30 put the controller a 35-tile
   walk from the east source and 55 from the spawn, round by y 44-46 and
   up a swamp edge at x 34. The only site left was the controller's
   container (5,000): 100-carry startups put 2.7 energy a tick into it
   out of 16 mined, the two haulers (150 and 200 carried, built from half
   the capacity) stood full beside a full spawn, and the piles at the
   sources grew to 6,800. Fixed: a hauler with nowhere to put a load
   carries it to the ctrl creep and drops it there (`feedCtrl`), and
   `GlobalRespawn`'s haulers are built from the whole capacity (350
   carried at 550).
6. **Startups walking back for every 100 energy** (ticks 5640-6000): with
   the container built the controller got 3.9 a tick. Fixed: a startup
   near the controller takes from the container or the piles there and
   upgrades (`ctrlFeed`), and the mission keeps more haulers until a
   storage stands. Measured after: 7.0 a tick over ticks 6048-6532, 10
   over the last 180, both sources mined out each cycle (20 a tick),
   6,000+ still in piles at the sources and decaying.
7. **Farmer eggs starved the home eggs** (ticks 10450-10900, RCL3). Three
   farms (E5N7, E6N8, E7N6) laid 18 farmers at 350 energy in 700 ticks.
   A farmer was taken whenever the spawn was free; the ctrl egg, which
   waits for a full pool, and a startup egg, which costs the whole pool,
   waited 400+ ticks and the controller got nothing from tick 10512.
   Fixed: farmers are priority -1, and an egg waiting for a full pool
   (`Ctrl.spawnHold`) holds the room's energy back from eggs of a lower
   priority. A farmer on E7N6 (through the keeper room E6N6, ~240 ticks a
   round trip, 100 carried) returns about 600 energy for 350 spent.

## Still slow

- An extension is 3,000 energy: 550 capacity (five of them) is 15,000,
  about 1,500 ticks at 9-12 a tick. The miners grow with each extension
  (3 WORK at 350, 4 at 450, 5 at 550).
- Seven to nine startups share that income; several walk to the same
  small pile. Their upkeep is about 0.2 energy a tick each.
- The farm (E5N7) waited for 550 capacity: the farmer body needs it.
- The controller got nothing between RCL2 (tick ~800) and tick 3963
  (progress 155, downgrade timer at 7,000 of 10,000): everything went to
  capacity. RCL3 is 45,000.
