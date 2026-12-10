# Missions, Jobs, and MyCreep (the 2022 architecture)

Files: `src/process.ts`, `src/mission.ts`, `src/mycreep.ts`, `src/job.creep.ts`,
`src/job.role.ts`, `src/job.*.ts`, `src/ms.*.ts`, `src/spawn.ts`.

This is the active design and the target for any new behaviour. It replaced the
flag-driven "team" system ([legacy-systems.md](legacy-systems.md)).

## Class map

```
Process                      run(): Priority; kill()           (process.ts)
 └─ Service                  named by a command string, e.g. "Swipe W5N8 W6N8"
     ├─ Balance      @register  (ms.balance.ts)   "Balance"; no creeps (docs/balance-design.md, 27 Oct 2026). Rooms come from addRoom(room)/removeRoom(room) (Memory.balance.rooms). Each tick every listed terminal off cooldown makes at most one send, the first rule that applies: all its thorium to the thorium room (Memory.balance.thorium, default W25S7, setThoriumRoom); a room under RCL8: one non-energy resource to the nearest RCL8 terminal in the list, only what it holds more of than that room (terminal + storage, Balance.stock), at most the gap; an RCL8 room: a base mineral (H O U L K Z X) it holds the most of among the RCL8 rooms and more than 10k of (kBaseFloor), to the RCL8 room holding the least while that is under 10k, keeping 10k itself. Every send (ship) is capped by the destination's room and the fee the sender's energy pays, never under TERMINAL_MIN_SEND, and never a partial send that would strand under TERMINAL_MIN_SEND (the lot goes when it fits and the fee covers it, else the terminal holds until it can). The old single mineral room (setMineralRoom, Memory.balance.minerals) is gone; the thorium room defaults to the scheduled ReactorDepot's home. Energy concentration (focus.ts, 7 Dec 2026; docs/balance-design.md): the listed RCL6 room with the least progress left (else RCL7) is the focus; the other listed terminals joined to it send it their energy over their keep (Hub reserve, else 100k; 75k at least for a fedex home) until its storage holds its Hub's per-upgrader energy x 5, and resume one upgrader's worth under; supporters below RCL8 coast while it takes energy (and while it is full until their surplus reaches 100k), the focus never coasts; with a focus the energy levelling does not run; concentrate = false turns it off, focus() shows it.
     │                                            Then the fullest terminal off cooldown that did not send this tick sends half the
     │                                            energy gap to the emptiest when the gap is at least 5k, shrunk to what it can pay with the transfer fee. stocks() prints the base minerals per RCL8 room.
     │                                            Then the share pass (13 Nov 2026), for the terminals opted in to it (Memory.balance.share, independent of the rooms
     │                                            list): each one off cooldown that did not send sends one resource it gives and holds a surplus of (stock over its own
     │                                            want) to the opted-in terminal furthest under its want of it, min(deficit, surplus), within ship()'s caps (energy with
     │                                            its fee from the same store). Presets from the market plans: `startup` wants the plan's resources at their `stock`
     │                                            and gives everything else, `standard` wants every ruled resource's `stock` and gives what is above it. share(room,
     │                                            preset | decl), unshare(room), shares(); Startup opts its room (startup) and its home (standard) in.
     ├─ NpcSell      @register  (ms.npcsell.ts)   "NpcSell"; no creeps; Season 12 only (idle off shardSeason): every terminal of ours off cooldown sells one lot a tick, the highest-level finished
     │                factory product it holds (the regional chains, composite, crystal, liquid; never a FactoryPlan input; bars and batteries only by allow(res)), into the best-priced NPC buy order
     │                the terminal network joins it to (season12.ts terminalConnected; the nearer on a tie), as much as the order takes and the terminal's energy ships; at most ten deals a tick (the
     │                engine's cap). Booked the next tick from what left the terminal (a deal another player's nearer terminal took counts as missed). With nothing to sell a room buys what a
     │                buy(res, stock, maxPrice) rule keeps, from NPC sell orders. dry = true reports only; hold(res), keep(res, n), floor = price; status() per room: sellable stock and why
     │                nothing went ("NO PATH to the buyers", no bid, no energy). Memory.npcsell. Written before the season's first tick: not yet run against a real NPC order book.
     ├─ Trader       @register  (ms.trader.ts)    "Trader"; no creeps; the market trader (docs/market-design.md section 8, bands): evaluates the ruled
     │                                            resources (stockrules.ts) five a tick and books, per variant (vg15, vg10) and room with a terminal, the
     │                                            trade the stock's band allows into a paper ledger (Memory.trader.sim), one fill per paper terminal per 10 ticks,
     │                                            each order's taken quantity remembered so it is not filled twice. live(variant, floor) deals one variant
     │                                            for real; while live, the emergency energy sell order. status(), traderReport(). Only rooms on the standard
     │                                            market plan (stockrules.ts kPlans, marketPlan(); 13 Nov 2026): a room on any other plan is left alone entirely.
     ├─ Selloff      @register  (ms.selloff.ts)   "Selloff <room>"; no creeps, so a purple flag "Selloff_<room>" may run it. To be replaced by Trader.
     ├─ Experiment   @register  (ms.experiment.ts) "Experiment"; road weight comparison from a purple flag "Experiment" to its child "dest_Experiment" (roadplan.ts).
     │                                            Kills itself when the room is not ours or has no terminal (room invisible counts).
     │                                            Each tick the room's terminal is off cooldown: non-energy stock in random order,
     │                                            per resource walk the buy orders (Game.market.getAllOrders cached 50 ticks,
     │                                            best price first) and Game.market.deal the first that fits; the transfer
     │                                            energy comes from this terminal, so the amount is halved until affordable; when
     │                                            not even one unit is, the tick's deal buys energy from the cheapest sell order
     │                                            instead (up to 100k in the terminal, capped by credits and transfer energy).
     │                                            One deal per tick (deal() starts the 10-tick terminal cooldown).
     ├─ Bait         @register  (ms.bait.ts)      "Bait <room> <home> <power creep>"; no eggs: stamps the power creep (MyPowerCreep.recruit), spawns it at <home>'s power spawn
     │                                            (spawnIn) and runs MyPowerCreep.questBait (baitquest.ts) every tick; pause()/resume(); windDown() walks it home, releases it, kills. See "Bait" below.
     ├─ Furiosa      @register  (ms.furiosa.ts)   "Furiosa"; manages the power creep of that name (Memory.furiosa.home).
     │                                            While a mission's recruit stamp on her is fresh (MyPowerCreep.recruitedBy; Startup's fedex quest or its operator, the startup quest) the service stands back (the fedex recruit stamps only a spawned creep, so the service spawns her for it; the operator stamps first and spawns her itself). Spawning goes through MyPowerCreep.spawnIn.
     │                                            MyPowerCreep.questFedex (fedexquest.ts): idleRenew, then with an armed non-keeper hostile within 3 idleShield (PWR_SHIELD: needs 100 energy aboard, no rampart on the tile, and power enabled on the room's controller if it has one) and stand in the shield while it lasts, 3 shields in a row at most; else the shared quest: fill at the source room's storage, deliver energy only (ops stay aboard).
     │                                            Keeps a home: a flag named Furiosa pins it to the flag's room (waits there if it
     │                                            has no power spawn); else the stored room if ours with a power spawn, else a
     │                                            random own power spawn's room, else none. Spawns Game.powerCreeps.Furiosa (via
     │                                            MyPowerCreep.spawn, which records memory.birth on the creep) at the home power
     │                                            spawn when she exists but is unspawned and the spawn cooldown has passed.
     │                                            Spawned: the Furiosa flag's child flags ("<prefix><n>_Furiosa", sorted by name)
     │                                            pick the behaviour; first known prefix wins, unknown ones are logged and skipped.
     │                                            swipe -> MyPowerCreep.questSwipe(child flag room, Furiosa flag room): the shared swipe quest (swipe.ts, also the Swiper job's) with targets by value, going for the structure that holds the most valuable resource (buy-order price per unit) and taking its resources most valuable first, only what swipeworth.ts prices as worth it for the flag room; the child flag is removed once
     │                                            questSwipe returns false (creep empty and the room has nothing left, judged at home after the last
     │                                            partial unload too), so the next child takes over without a trip back.
     │                                            No usable child flag: walk to within 5 of the Furiosa flag and wait. TTL < 300: runRenew
     │                                            at the home power spawn instead of any child behaviour.
     ├─ McDuck       @register  (ms.mcduck.ts)    "McDuck"; PowerCreepService (ms.furiosa.ts) for the power creep of that name, as Lilith (ms.lilith.ts).
     │                                            Quest flag "operate<n>_McDuck" -> MyPowerCreep.questOperate(flag room, flag tile) (operatequest.ts): enableRoom when
     │                                            the controller has no power enabled; factoryOperator(room, his PWR_OPERATE_FACTORY level) every tick; a power is
     │                                            cast again when its effect has 3 ticks or fewer left, the factory (only while factoryWantsOperate: the FactoryPlan's
     │                                            target is leveled) ahead of the labs (reactingLabs: output labs whose plan is what the two input labs make, inputs
     │                                            at 50+), the one nearest its end first; ops under the cast's cost are fetched from storage/terminal (to 500), over
     │                                            1500 with nothing due banked down to 500; PWR_GENERATE_OPS on any tick no other power went out. Idle: the free tile
     │                                            (no road, structure, site or meta spot) within 3 of the target due next, the flag's tile when in reach. Renews in
     │                                            passing beside the power spawn under 4000 ticks to live; the service's own trip under 1200 at home.
     ├─ FactoryPlan  @register  (factoryplan.ts)  "FactoryPlan <room>"; plain Service, no creeps. Ordered targets without quotas (default: the commodities of the
     │                                            factory's level, regional first, then the level-0 regional ones; console add/remove/reset). Every tick: choose() =
     │                                            the first target with a makeable step (the target with a batch of every component in the room, else the first short
     │                                            component that can be made; bars compressed only for a regional target; 10k of each base mineral and 20k energy
     │                                            left alone), produce() off cooldown when the factory holds the step's components (and the effect, for a leveled
     │                                            step). orders() for the shovel: load (10 batches), low (2 batches), out (off-chain leftovers; the finished target
     │                                            from 50). Leveled targets only under a fresh factoryOperator note. status(), mineralFloor.
     ├─ LabPlan      @register  (labplan.ts)      "LabPlan <room>"; plain Service, no creeps; the labs' product chooser (docs/room-and-structures.md, Labs; docs/balance-design.md).
     │                                            Every 100 ticks: a console split first (split(res, keep): a reverse reaction down to keep, 9 Dec 2026; split(null)
     │                                            cancels), then the first plan entry (labDemand demands, then the console plan or the market plan's default) under quota
     │                                            with a makeable step, then the idle ladder. setLabs(res, reverse); runLabs splits in the outer labs, the Chemist fills
     │                                            them with the compound and drains the central ones (lab.isOutput). Stands back from a room LabCentral holds a task for
     │                                            (centralTask) and chooses anew after.
     ├─ LabCentral   @register  (labcentral.ts)   "LabCentral"; plain Service, no creeps (docs/balance-design.md, 9 Dec 2026). Every 50 ticks: pooled stock of every owned
     │                                            room; candidates toward `goal` (default GH2O): splits of off-chain compounds holding a chain reagent pooled under 5000,
     │                                            the goal at 100 of each input, the chain's other reactions least-held first; one task a lab room (kept while wanted or
     │                                            under 500 ticks old, else to the room holding most of its inputs), applied with terminal.setLabs(res, reverse). Writes
     │                                            the lab rooms' share declarations (by: 'LabCentral'): 2000 of each task input, all of the goal for the focus room, the
     │                                            rest in play given. The focus room's Ctrl takes the boost where its Hub has ctrlBoosts set (Ctrl.labBoost). goal,
     │                                            split(res, on), hold, replan(), status().
     └─ Mission (abstract)   owns eggs/hatch/creeps lists in Memory.missions[name]
         ├─ GlobalRespawn    @register  (ms.globalrespawn.ts)  ACTIVE
         ├─ Bulldoze         @register  (ms.bulldoze.ts)       "Bulldoze <target> [home]"; args[2] is home and spawn room (every dozer hatches there; none: the target room and distance-picked spawns);
         │                                                     owns a flag "Bulldoze"/"BulldozeN" (memory.flag) on the anchor (memory.anchor, aim(x, y) from the console; the room centre until then) and a child
         │                                                     "doze<xy>_Bulldoze" per listed tile (syncChildren; a hand-placed child adds its tile); tile list in memory.doze fed by those, by legacy `bulldoze*` flags
         │                                                     (this tile next, flag removed) and by the breach plan (anchor, else the home spawn -> first tile, cost round(log10(hits)*20) per blocked tile, replanned
         │                                                     every 100 ticks, only with the target room in view: a blind plan ran through the walls; while a plan is pending (planPending: nothing listed, a new first target or a plan 100+ ticks old) and the room is out of sight, theRadar.observeNow(target) each tick; with nothing listed and vision, seed(): a breach to the nearest hostile spawn, else the controller, lists what blocks it);
         │                                                     paceNJobs(Bulldozer, dozers) (the `dozers` setter, persisted, default 1; one egg per 1500/(dozers+1) ticks while under the count) while the list is not empty; windDown() removes the anchor flag and its children; asks the home labs for XZH2O while a dozer is an egg/hatch
         ├─ Hub              @register  (ms.hub.ts)            "Hub <room>"; GlobalRespawn for any owned room, without the startup creeps:
                                                              (Nov 2026) asrc and bsrc each only where its meta is planned; Spawnminer.keep() for a room with a Meta_spawnsrc; Ctrl count nCtrls(room): 1 (nJobs), or with several ctrl spots (Meta_dumper) a head count (paceNJobs) of 1 + stock/15k (stock/1.5k before the storage; stock = energy in the storage, containers and piles beside the first spot) up to the spots, `ctrls = n` fixes it (status `ctrls:<n>/<spots>`); `reserve = n` (persisted, status `reserve:<n>`): Hub.ctrlCap sizes the ctrls small under n energy in the storage and full from n up, and nUpgraders is storage / n, in place of EnergyReserve (150k) and kEnergyPer (100k), for a room being booted toward its next RCL;
                                                              Reboot while the mission has no creeps, bsrc (only with a Meta_bsrc)/asrc (ecap >= 550; nCreeps 1 + (cached spawn->spot walk + 30)/1500 each) or haulers (1 + one per 2k dropped energy over 1k, max 3), Worker, Ctrl, Hub once storage exists, Upgrader.want(room) upgraders (below RCL8: storage energy / 100k, from 100k, fractional; at least 1 below RCL8 while a mission's ask is fresh, `upgraderAsker(room)`: a running Startup of the room, 14 Nov 2026; status `upgrader:[<asker>]`),
                                                              one Hubminer while the Meta_min extractor stands on a non-thorium mineral with minerals left and under 100k of it in storage + terminal (Hubminer.want); Hubminecarts, 1 while its container holds anything, 2 past half full (Hubminecart.want); (a Meta_min planned before it had an extractor entry, W3N4's from 2022, is read as the mineral beside its 'mineral' spot instead, Nov 2026)
                                                              all spawned "local"; idles (paced log) while the room is not ours or has no spawn of its own (status `no-spawn`). Distinct from the `Hub` job class (separate registries).
         ├─ Swipe            @register  (ms.swipe.ts)          "Swipe <target> <home>"; Scout while the target is invisible, else Swipers: 2 to 8 (kMinSwipers..kMaxSwipers), enough to carry the
         │                                                     loot worth taking out within 20k ticks or half the ruins' remaining decay, whichever is less, at 1,250 units a trip and a round trip of
         │                                                     2 x 50 x findRoute rooms + 60 ticks (wantSwipers; status shows loot/trips/trip/decay/swipers); `swipers = n` fixes the count (persisted, null = estimate);
         │                                                     that many heads at a time through paceNJobs (nJobs kept ~2n-1 and ran the home spawns at 97%, 7 Nov 2026);
         │                                                     watchRoute: the Rewalker route home -> target (home excluded; status `route:`) is observeBackground'ed every tick and each room in sight checked for an
         │                                                     armed creep (ATTACK/RANGED_ATTACK) of another player (not keepers, invaders or allies); one found is kept in Memory.missions[m].guard[room] =
         │                                                     [player, tick] (cleared when the room is seen clear, lapses after 1500 ticks unseen) and holds the mission (guardedBy, status `GUARDED:<room> by <player>`):
         │                                                     swiper eggs purged, none laid, empty swipers at home wait by the exit (Swiper.waitByExit); psy372's W5N3 ranger stripped four swipers' CARRY, 7 Nov 2026;
         │                                                     while guarded one Toxic is kept per guarded room (toxic(): one egg at a time as soon as one is short, the egg's memory.troom = its room, re-aimed
         │                                                     when a guard moves); once a toxic stands in every guarded room (`baited`) the hold lifts (Swipe.hold, what Swiper reads) and the swipers run
         │                                                     past the distracted guard (a HEAL guard outlasts a bait, so it is a decoy); windDown() lifts the hold too, so the swipers left run until they
         │                                                     die; Mission.resume() cancels a windDown (deletes Memory.missions[m].windDown and tombs)
         │                                                     winds down once the target room has no swipe targets left (swipe.ts swipeTargets: uncovered foreign stores, ruins, and since 7 Nov 2026 dropped piles
         │                                                     of kMinPile (100) or more of something worth taking, ranked with the stores by unit value and picked up; smaller piles are nomNearby's)
         │                                                     worth(res) (swipeworth.ts, shared with Furiosa's questSwipe): everything with `takeAll = true` (persisted Memory.missions[m].takeall; no price test), else energy always, unless `ignoreEnergy = true` (persisted Memory.missions[m].noenergy:
         │                                                     energy containers and energy-only ruins are not targets, swipers do not pick energy up, and the mission winds down once the other loot is gone
         │                                                     rather than contest the energy with the room's harvesters; Nov 2026); else market.getBuyOrderPrice(res) >= 2 x market.energyValue(home room)
         │                                                     (the trader's energy price: bid-side slow scaled down as the home storage fills past half; until 7 Nov 2026 the ask delivered to home, ~4x too high);
         │                                                     unpriceable resources (under 10k units bid) are skipped; no market (season) or no energy price = take everything.
         │                                                     Swiper and the wind-down test both use it, so "clean" means nothing worth taking is left
         │                                                     sparkJoy(): every 1000 + random(100) ticks (Memory.missions[m].sparkjoy = next look) lists the home storage/terminal
         │                                                     resources that are swipeworth.worthless (no buy-order price AND zero units bid; never energy; never without a market)
         │                                                     and lays one Konmari when there are any and none is out
         ├─ Reactor          @register  (ms.reactor.ts)        "Reactor <room>"; mission room = sector core of <room>
         │                                                     (both coords rounded to x5); paceJobs(Scout, 1400) from <room> keeps the core
         │                                                     visible at all times; while visible logs
         │                                                     the reactor (FIND_REACTORS) every 500 ticks (probe);
         │                                                     a creep dying in a room whose intel shows an invader core (level > 0) pauses all laying
         │                                                     for 1500 ticks (Mission.creepDied hook; queued eggs purged) so the survivors die off and the
         │                                                     next scout re-probes the core, dying to it again renewing the pause;
         │                                                     nJobs(Guard, 1) while any enemy creep (room.enemies) is in the core and homeHasThorium (a runner could be sent; else an idle guard wastes energy and spawn time);
         │                                                     paceNJobs(Toxic, 1) while an armed enemy (room.hostiles) with no active HEAL part is in the core;
         │                                                     nJobs(Immortan, 1) while homeHasThorium and the reactor is visible and either not `my` or `my` with over 100 thorium aboard (CLAIM creeps are costly);
         │                                                     nJobs(Warboy, min(args[2], 700 / tripLoad)) once the home room has an
         │                                                     extractor on a thorium mineral with thorium left, the core is visible with a reactor in it and no armed hostile (room.hostiles),
         │                                                     and a full load will still fit when it lands: store - 600 (lead ticks) + thorium inbound from every Reactor mission's warboys and eggs + 450 <= 1000
         │                                                     paceNJobs(Prospector, 1, 1450) from home while job.prospector's wantProspector holds for the core (no armed non-keeper enemy, mineral left, home under 50k of it; the core has no lairs so no tombstone rule)
         │   └─ ReactorDepot @register  (ms.reactordepot.ts)  "ReactorDepot <room> [cap]"; knows the core's `Capture <core>` (memory.capture, found among Memory.scheduler.services once): until 1 Nov 2026 watch() -> syncCapture() paused it the tick the depot was cold (the depot switch off and no warrunner alive, hatching or queued: `cold`) and resumed it once warm; with the season over that held the capture for good, so syncCapture now only lifts a pause it set (memory.coldPaused) and never sets one; Reactor with the runner hooks overridden: runnerClass Warrunner
         │                                                     (loads from the home terminal instead of mining), runnerCycle 300, leadTicks 300, runnerCount 1.2 (always one runner, replaced with 300 TTL left; Oct 2026), and homeHasThorium =
         │                                                     the depot is active: a persisted switch on at 25k thorium in the home terminal, off under 500 (`active`, status `depot:<n> on|off holding`; 1000 both ways until 14 Oct 2026, on at 10k until 15 Oct 2026, 25k until 20 Oct 2026, 10k until 27 Oct 2026). While the depot is off the mission is held as pause() holds it (`paused` is overridden): nothing laid, scouts included, eggs purged the tick it flips off, the living shepherded (27 Oct 2026; before that scouts, guard and immortan went on while off). Scout, probe, guard, immortan and the
         │                                                     invader-core pause are inherited; inboundThorium counts both missions' runners against the reactor.
         │                                                     Keeps Rewalker.getRoute(home, core) in memory.route (refreshed every 500 ticks) with its SK rooms in
         │                                                     memory.skRooms (status `route:.. sk:..`); watch() checks every visible SK room on the route each tick for an
         │                                                     invader core with a level, and one found (or a creep dying in such a room whose intel shows a core) sets
         │                                                     pauseUntil = now + 2500 and purges every egg but scouts (Mission.purgeEggs keep-list); while paused
         │                                                     paceJobs(Scout, 1400) still runs (Reactor.whilePaused hook), so passing scouts renew the pause until the core is gone
         ├─ Thorhub          @register  (ms.thorhub.ts)        "Thorhub <room>"; Hub subclass for a temporary Thormine room: nUpgraders() = 0 and nCtrlHaulers() = 0 from RCL6 (Hub's rules up to RCL5), and ctrlCap() = full capacity up to RCL5, RCL2Energy from RCL6 (Ctrl.spawn honours a mission's ctrlCap), everything else Hub; setRoomStrat(room, "thorclaimed") while running, cleared on windDown.
         ├─ Thormine         @register  (ms.thormine.ts)       "Thormine <room> [dest]"; mines <room>'s thorium into its terminal and ships it to [dest] (default W25S7).
         │                                                     With the room visible: nJobs(Thoreater, max(1, spots - 1)), spots = walkable tiles beside the thorium mineral
         │                                                     (spots.ts terrain minus obstacle structures), only while the mineral has thorium left, an extractor
         │                                                     stands on it and the room has a terminal of ours (status shows `closed:<reason>` otherwise, log every 500 ticks);
         │                                                     ship(): terminal off cooldown with >= TERMINAL_MIN_SEND (100) thorium -> terminal.send to [dest] (must be another
         │                                                     room with a visible terminal of ours), the amount halved until this terminal's energy covers calcTransactionCost.
         │                                                     Teardown (memory.teardown.phase, status `TEARDOWN:<phase>(<ticks>)`), begun when the mineral reads 0, the terminal
         │                                                     holds no thorium and no thoreater is left; abortTeardown() from the console undoes phases 1-2 only:
         │                                                     missions: windDown() every other Mission whose "home" alias is this room, or whose roomName is with no home (Hub, Startup);
         │                                                     clear the room's metas (MetaManager.save), remove every flag in the room, cancel construction sites (repeated each tick);
         │                                                     cleanup: nJobs(Cleanup, energy outside the terminal / 2000, 1..4) while the room's spawn energy is at least 300 (a full spawn); done under 50 loose, no sweeper, terminal < 100 or unable to afford a send;
         │                                                     ends under 50 energy outside the terminal, no cleanup alive/queued, terminal < 100 energy;
         │                                                     destroy: up to 10 structures a tick, everything but spawn/terminal first, then spawn and terminal (roads and ramparts are kept since 14 Oct 2026),
         │                                                     then controller.unclaim(); done: kill + drop memory. Throughout: shipAll() sends every terminal resource to [dest], energy last
         ├─ Farm             @register  (ms.farm.ts)           "Farm <farm> <home> [spawn]"; idles (no eggs, paced log, status `home-not-ready`) until <home> is ours and has a spawn or a
                                                              spawn construction site (`homeReady`; Remote overrides it to true); with [spawn] every creep comes from that room only
                                                              (`getRoomName("spawn")`, read by `JobRole.stratSpawn` and `Scout.spawn`; idles `spawn-not-ready` while it has no spawn; Remote nulls it); paceNJobs(Farmer, n), n = source capacity / (2*avg farmer store), max 2 per spot;
                                                              Scout while the farm room is invisible;
                                                              defend() (defense.ts, Dec 2026; Remote, ClaimedRemote and GrowFarm run it too), every tick with sight of the room or without, against armed
                                                              non-keeper creeps: an event runs from the first sighting until none for 50 ticks (200 while blind; then its unhatched eggs are purged,
                                                              the level is back at 1, memory.def is dropped). threat = the armed creeps plus the healers with them (dps 30/ATTACK + 10/RANGED_ATTACK,
                                                              heal 12/HEAL, boosts counted, total hits, count, all NPC or not), kept 200 ticks while blind; need = max(heal x 1.5 + hits / 150,
                                                              dps x 0.75) x 1.5^(level-1). From thostiles >= 10, while the threat is there, one batch at a time: the guards, wolves, coyotes and pups
                                                              of any mission on the room count first; then recruits: guards and wolves of other missions idle in their own room (in sight, no enemy
                                                              creep or invader core, no armed creep for 50 ticks by Memory.rooms[x].armedAt from strat.init, no event of its mission's), within 3 rooms by route (routes.dist), TTL over 150 + 50 a room,
                                                              over half hits, most damage first, handed over with Mission.donateCreep and kept; then eggs: up to 2 guards (10 dps a level), then
                                                              wolves (30 a level, 2 at least), 4 new members at most, each min(what is short, the largest level its spawn pool builds) as memory.size (the egg
                                                              waits for a pool that holds it, JobRole.sizedSpawn). A batch fails when every member is dead with the threat still there, or after
                                                              300 ticks in the room without the threat's total hits going down: level + 1 (never one that failed this event), a new batch less the
                                                              power alive. Outmatched (level 4 failed, or what is there, the recruits and the best eggs, guards then wolves or wolves only, cannot reach the need): nothing is laid until max(first sighting +
                                                              1500, now + 300), unhatched sized eggs purged, one log line; the civilians keep waiting outside (holdOutside); after the hold the next
                                                              sighting starts at level 1. Two missions on one room: the first to call defend() in a tick leads, the other only watches. Batch
                                                              members by egg name, then creep id. status shows ` def:L2 need:110 have:80 [guard0 wolf1]`, ` def:outmatched until <tick>` or
                                                              ` def:by <leader>`. Replaced (2 Dec 2026 rules): paceJobs(Mini, 1500) at 10 hostile ticks, paceJobs(Guard, max(1500 - thostiles, 350))
                                                              from 30, paceJobs(Wolf, same) from 300, each at the pool's size, and none against an NPC group healing 30+ a tick (outhealed);
                                                              paceJobs(Wolf, 1500) while an invader core stands;
                                                              scavenge() (15 Nov 2026; Remote, ClaimedRemote and GrowFarm run it too): one Vulture
                                                              (job.vulture.ts) per 1500 ticks (paceCreeps) while the room is in sight, has no armed hostile
                                                              and the mission has no vulture (egg, hatch or creep), sized memory.size = lootEstimate's
                                                              floor(energy / 100) CARRY+MOVE pairs (25 at most, capped by the largest spawn room), none under 1:
                                                              trip = 50 x routes.dist(home, room); every dropped energy pile not beside a source decayed
                                                              (ceil(amount/1000) a tick) over 7 trips (first arrival plus three round trips), every tombstone's
                                                              energy decayed only for the part of that window after the tombstone is gone; containers and
                                                              other resources not counted; status shows ` loot:<energy>/<size>` when non-zero;
                                                              paceJobs(Reserver, 550/ctrl spots) while someone else holds the reservation, no hostiles,
                                                              and living reservers' ttl*CLAIM < ticks left;
                                                              no farmers while that reservation has > 100 ticks left
         │   ├─ GrowFarm     @register  (ms.growfarm.ts)       "GrowFarm <farm> <home> [spawn]"; a Farm that evolve()s into "Remote <farm> <home> [spawn]"
                                                              once <home> is ours with energyCapacityAvailable >= 800 (full RCL3; 1300, full RCL4, if the
                                                              farm controller has one free tile; waits while the farm is invisible) and a storage built
                                                              or planned (RemotePlanner needs one); status shows `ecap:<n>/<need>`
         │   └─ Remote       @register  (ms.remote.ts)         "Remote <remote> <home> [spawn]"; port of team.ts teamRemote, phase 1. Extends Farm for
                                                              the defence rules (defend) but replaces run() and reserve():
                                                              [spawn] as Farm: the only room its creeps spawn from (Harvester/Trucker.spawn honour it too); idles `spawn-not-ready` without a spawn there;
                                                              Scout while invisible; defend() (Farm's, defense.ts) against armed hostiles, sight or not; Micro/Pup/Coyote against unarmed enemies; Wolf against an invader core; Farm's scavenge() (Vulture); reserve() is team.ts reserve():
                                                              paceJobs(Reserver, 225), 450 once our reservation > 450 ticks, none above 1000, never faster than 500 / free tiles around the controller,
                                                              none while hostiles are present or the controller is owned (the Reserver job attacks
                                                              a foreign reservation itself), and none until a live harvester of the mission stands in the
                                                              room (harvesterHere, 27 Oct 2026); no farmers.
                                                              Phase 2: planMetas() once the remote is visible (or planMetas(true) from the console):
                                                              RemotePlanner (metaremote.ts) saves rsrc/rroad metas into each room's meta memory and
                                                              memory.metas tracks room -> names; the rroads hold only traffic entries (per room the leg's
                                                              ends: storage -> border, border -> border, border -> beside the container; the controller
                                                              leg border -> controller on swamp only) and each room's MetaManager plans the roads;
                                                              drawMetas() while the remote room has > 1 of our construction sites (the metas and each room's traffic plan); windDown() removes them,
                                                              and each room's traffic replan removes our road sites left on dropped tiles.
                                                              schedulePavers(): PaveAll.request -> "PaveAll <room>" for any tracked unclaimed room with our
                                                              sites in view, unless one is already running.
                                                              harvest(): paceJobs(Harvester, (1500 - 50*route dist) / rsrc metas) while visible, no hostiles,
                                                              not foreign-reserved (civilians in remotes are paced, never replaced); while the mission has
                                                              fewer harvesters (creeps, hatches, eggs) than rsrc metas the pace is min(that, 300)
                                                              (kRelayPace, 12 Nov 2026: W4N1's one harvester died 200 ticks after its egg and the source
                                                              stood full for the 1400 ticks left of the pace).
                                                              truck(): paceJobs(Trucker, min(1500, 1500 / (5*min(live harvesters, sources)*avg src cap / (avg carry * 1500 / (2*legSteps+10))))) only while a container in the room (any container) holds more than 500 energy (kTruckMinEnergy; 50 until 27 Oct 2026), so a dry room leaves the spawn queue to its harvesters;
                                                              same gates; 1500 while no trucker or no harvester is alive; legSteps = longest source leg from planning; truckCarry() sizes each trucker to that haul (Trucker row), so a short leg gets a small trucker and truckPace adds more when one falls short
         │       └─ ClaimedRemote @register (ms.claimedremote.ts) "ClaimedRemote <remote> <home> [spawn]" (Nov 2026): a Remote whose room is
                                                              claimed instead of reserved. Overrides reserve(): controller ours -> upkeep rule; free and GCL has a slot ->
                                                              nJobs(Claimer, 1, 600) (none while armed hostiles are there, none for a room someone owns); GCL full ->
                                                              Remote.reserve(). Upkeep rule: nJobs(Upkeep, 1) while level < 2 or ticksToDowngrade < 3000 (needsUpkeep; kDowngradeSoon, 500 until 12 Nov 2026, when two 19-CLAIM creeps of Robalian's took W4N1 from RCL2 at 2215 to RCL1 at 816 in one tick and the 1000-tick block outlasted it: a timer of T leaves T - 2400 when the block lifts), and none while upgradeBlocked exceeds 50 x route distance from home (blockedWait; a flat 150 before).
                                                              No controller leg: ctrlLeg() answers false, so planMetas() skips RemotePlanner.controller()
                                                              (the swamp roads of the reservers' walk, 1500 energy a tile), and dropCtrlLeg() takes an
                                                              rroad_<room>_ctrl an earlier plan tracked out of the room and out of memory.metas.
                                                              Controller wall (keepWall, every tick the room is ours): planWall() plans Meta_ctrlwall
                                                              (metactrlwall.ts) as ctrlwall_<room> once memory.metas exists; staffWall(): nJobs(Graffiti, 1)
                                                              at RCL2+, no armed hostile, while a ring wall is missing or under 8000 hits (wallLeft, counted
                                                              every 20 ticks); at RCL1 with ticksToDowngrade <= 10 (kDoorTicks) openDoor() destroys the door's
                                                              wall and removes our site there instead (destroy() answers ERR_BUSY while a hostile creep or
                                                              power creep is in the room: logged, tried again the next tick). windDown(), and evolve() into
                                                              anything but a ClaimedRemote of the same room, call dropWall(): open the door, then remove the
                                                              meta and its sites (the other walls stand); with the door still shut (ERR_BUSY) memory.unwall
                                                              is set and run() tries again every tick of the wind-down. status() adds wall:<standing>/<planned>
                                                              door:x,y, "(open)" without its wall.
                                                              schedulePavers() also requests PaveAll for the claimed room itself while it has a site of ours that is not
                                                              a wall (Remote skips owned rooms; this one has no worker). The room runs ClaimedStrat, so MetaManager.run()
                                                              places the level-0 container and road sites. status adds rcl/downgrade or unclaimed gcl:n/m. windDown()
                                                              removes the metas as Remote and leaves the controller claimed (unclaim by hand).
         ├─ SkFarm           @register  (ms.skfarm.ts)         "SkFarm <room> <home>"; Source Keeper farm (Oct 2026): nJobs(Scout, 1) while the keeper room is out of sight (as Farm); paceNJobs(Skhunter, 1, 1450) `invaderless` (console, persisted): theRadar.observeBackground of the sector's 8 keeper rooms each tick and no Skharvester eggs while coreThreat (an invader core in one of them deployed or deploying within 3000 ticks, by sight else intel coreLvl) names a room; status() shows it. Core hold (any `invaderless`): coreHold = coreWithin([farm room], 1500) naming the farm room lays nothing but scouts (no hunter, vulture, harvester, trucker, prospector, wolf or guard), purges every other unhatched egg, and turns the out-of-sight scout into paceJobs(Scout, 3000); status() shows held:<room> (19 Oct 2026).
         │                                                     paceNJobs(Skvulture, 1, 1450), and while `harvesting` (console toggle, memory.noharvest; status shows `harvesting:off`) paceNJobs(Skharvester, 3, 1450) (not while an armed non-keeper enemy is in the room: `threatened`) and paceNJobs(Sktrucker, n, 1450) with n = source containers holding >= 500 energy (containers()),, and paceNJobs(Prospector, 1, 1450) while the room is visible with no armed non-keeper enemy, a Source Keeper tombstone lies within 5 of the mineral (if the room has lairs) and home holds under 50k of the mineral (prospect()), plus nJobs(Wolf, 2) while an Invader NPC creep with an active HEAL part is in the room (wolves(), healerInvaders()) and nJobs(Guard, 1) while `threatened` (guard()), from the home room: the hunter kills the keeper room's Source
         │                                                     Keepers one at a time (job.skhunter.ts), the vulture hauls the piles and tombstones home (job.skvulture.ts). With vision it picks
         │                                                     a spot per source and mineral (spots, heap only: the walkable tile beside it furthest by Manhattan distance from the nearest lair),
         │                                                     and keeps an rsrc meta (Meta_rsrc) per source spot in the room's MetaManager (ensureMetas; windDown removes them and
         │                                                     their sites) for Skharvesters (sourceMetas, HarvestMission). status(): keepers alive, the top one's hits, the spots
         ├─ Declaim          @register  (ms.declaim.ts)        "Declaim <room> [home]" (18 Nov 2026): plan() each tick in sight: need = ceil(ticksToDowngrade / 300) CLAIM, pairs = min(25,
         │                                                     pool capacity / 650), count = min(free ctrlSpots, ceil(left / pairs)), size = ceil(left / count), left = need less the CLAIM of
         │                                                     eggs, hatches and creeps the block will not outlive; one layEgg('declaimer') a tick with memory.size; nothing while upgradeBlocked
         │                                                     or safeMode > lead (size * 6 + 50 * dist + 50); theRadar.observe while blind, nJobs(Scout, 1) after 50 blind ticks with nothing
         │                                                     on the way; windDown() once the controller has no owner (or is ours)
         ├─ Raze             @register  (ms.raze.ts)           "Raze <room> [home]"; nJobs(Razer, 1) until the razer decommissions (memory.decomm) or the room is
         │                                                     visible with no dozeableStruct another player owns (FIND_HOSTILE_STRUCTURES), then windDown() (purges an unhatched egg)
         ├─ StealReactor     @register  (ms.stealreactor.ts)   "StealReactor <core>" (Oct 2026, `StealReactor W15S5`): theRadar.observe(core) every tick; memory.home = the owned
         │                                                     room with spawns whose route to the core crosses the fewest rooms (pickHome, repicked every 100 ticks), the Rewalker
         │                                                     route home -> core is radar-observed each tick, and nJobs(Usurper, 1) no matter what while a home is picked (since
         │                                                     1 Nov 2026). Until then the egg waited on judge() with vision (reactor with thorium that is not ours, no creep with a
         │                                                     CLAIM part; armed enemies stopped counting 28 Oct 2026) setting memory.spawning, on the reactor not reading my at the
         │                                                     last look (memory.ours) and on every route room's intel staleness under 50 (routeStale); judge() is still made for
         │                                                     status(): the judgement, judged ripe/unripe, home, route length, stalest, usurper positions
         ├─ ThorSurvey       @register  (ms.thorsurvey.ts)     "ThorSurvey <room> [quadrant]" TEMPORARY (1 Nov 2026): theRadar.observe every non-highway room of the room's
         │                                                     sector (sectorRooms; a quadrant NW/NE/SW/SE halves it at the core row and column, both halves keeping those), and
         │                                                     for each in sight writes Memory.thorsurvey[room] (tick, thorium by structure type/pile/tomb/ruin/creep, total,
         │                                                     owner or reserver, rcl, thorium mineral amount). No creeps; status()/table()/lines() list rooms most thorium first
         ├─ CoreMiner        @register  (ms.coreminer.ts)      "CoreMiner <room> <home>"; a Scout per 1400 ticks for vision, one Prospector per 1450 from home
         │                                                     while wantProspector holds and the centre room has no hostile creep or invader core (Nov 2026).
         ├─ Loot             @register  (ms.loot.ts)           "Loot <room> [home]"; loots a beaten invader stronghold (Oct 2026): nJobs(Scout, 1) without vision;
         │                                                     with it nJobs(Canopener, n) with n = containers under a rampart that is not ours (coveredRamparts: dozeableStruct on the
         │                                                     container's tile) and nJobs(Looter, 1) while an uncovered container (openContainers) holds anything, leftover invader
         │                                                     creeps ignored, neither while an invader core still stands (cored); windDown() once every container is empty (`empty`; no containers
         │                                                     counts). status(): each container covered/open @x,y:held
         ├─ Nidoran          @register  (ms.nidoran.ts)        "Nidoran <room> [player]"; harasses a player's remotes (the player reserving/owning the center, args[1], in intel, or args[2];
         │                                                     memory.player). Every 50 ticks scans every room's intel into memory.reserved/claimed for that player; the mission room
         │                                                     (roomName = memory.active, default the center; paceJobs(Scout, 1500 - 50*dist to the center) keeps it in view) is a reserved room within 2 hops of the center by Game.map.findRoute
         │                                                     with the claimed rooms forbidden (no such route -> memory.bad, never tried again), stalest intel first; re-picked when
         │                                                     seen with 2+ armed defenders, seen without any road or container, or no longer reserved. paceJobs(Chaos,
         │                                                     (1500 - 50*dist)/2), dist = route distance from the nearest owned room (nearestHome) to the active room: ~2 at work
         ├─ Once             @register  (ms.once.ts)           "Once <Job> <room> [count]"; lays an egg of the job whenever none is alive until count
                                                              (args[3], default 1) have been laid (memory.laid), winds down once the last has spawned,
                                                              kills and deschedules itself when the creep and its tombstone are gone
         ├─ Always           @register  (ms.always.ts)         "Always <Job> <room> [perLife]"; Once that never winds down: paceNJobs(job, perLife
                                                              (args[3], default 1)), one egg per lifetime, never while one is unhatched; windDown() to stop
         ├─ InvaderCore      @register  (ms.invadercore.ts)    "InvaderCore <room> [home]" (5 Nov 2026); vision of the stronghold (theRadar.observeNow, else nJobs(Scout, 1)), then evolve()s into the
         │                                                     sibling for the core's level (1: "InvaderCoreOne <room> <home>", 2 and 3: "InvaderCoreThree <room> <home>", level 2 since 30 Nov 2026 and untried; any other level, or no core, is logged every 100 ticks and the
         │                                                     mission waits). Without a home the owned room with a spawn nearest by Rewalker.getRouteDist is taken.
         ├─ InvaderCoreOne   @register  (ms.invadercoreone.ts)  "InvaderCoreOne <room> <home>" (12 Nov 2026): InvaderCoreThree for a level 1 stronghold (core, one tower, one loot container, each
         │                                                     under a 100k rampart, no defenders) with drillClass = Coredrillone and drillCleans: no Corecleaner while the core stands; once
         │                                                     it is down the drill wrecks the listed targets itself and counts in accessEta() with its shot, and a Corecleaner is laid only
         │                                                     while a target stands with no drill alive. Spot, flag, coreDist, targets, Coresweeper, Capture and wind-down as the base.
         ├─ InvaderCoreThree @register  (ms.invadercorethree.ts) "InvaderCoreThree <room> <home>" (5 Nov 2026); kills a level 3 invader core and carries the stronghold's loot home.
         │                                                     watchCore(): the core as a TStruct (heap), memory.corexy/level/collapse while it stands, memory.deadAt the tick the room is
         │                                                     seen without it (a mission scheduled late adopts the core's ruin). Spot (memory.spotxy, findSpot): a PathFinder flee from the
         │                                                     core's tile to range 3 (the bunker's own tiles cost 1), ending on a standable tile at least 4 from every keeper lair and 3 from
         │                                                     every keeper tile the Rewalker tracks; +50 for a tile beside a rampart (the melee defenders hold the ramparts). Flag InvaderCore /
         │                                                     InvaderCoreN (memory.flag) on the spot, secondary red while the core stands and yellow after; moved by hand within 3 of the
         │                                                     core it moves the spot, anywhere else it is put back. coreDist (memory.coreDist): Rewalker.planBetween(home centre, spot)
         │                                                     .cost, offroad, once per spot. Siege: one drill (drillClass = Coredrillthree) while boostsShort() is empty (home terminal +
         │                                                     storage + labs hold every boost for one); askBoosts() only while a drill is an egg, a hatch or bare at home; a deploying or
         │                                                     invulnerable core is waited out; nJobs(Corecleaner, 1) once coreEta() (core hits + its rampart over the shot damage of the
         │                                                     drills within 3) <= coreDist + 100. Salvage (core gone): nJobs(Scout, 1); holders() = containers, ruins, tombstones and piles
         │                                                     within 3 of the core's tile holding anything, openLoot() those with no foreign rampart over them and an open tile beside them;
         │                                                     planTargets() every 20 ticks and the tick a listed one falls: accessMatrix (a blocked tile costs 1 + cleaner ticks / 8, an
         │                                                     enemy creep its ticks to live, the ramparts over loot containers free) -> ruinTargets = blockers on the cheapest path from the
         │                                                     spot to beside the core's tile, coverTargets = the container ramparts and the blockers of the other loot, all TStructs;
         │                                                     targets() = the live ones, the ruin's first. nJobs(Corecleaner, 1) while targets() is not empty; nJobs(Coresweeper, 1) once
         │                                                     accessEta() (0 with loot other than energy open, takeable(); else the ruin
         │                                                     targets' hits over the cleaners' dismantle power) <= coreDist + 150; a drill still an egg is purged; an armed
         │                                                     creep that is neither the Invader's nor a keeper schedules "Capture <room>" once (memory.capture) as its child (Mission.setParent: the Capture winds down when this mission winds down or is gone; a Capture already scheduled by hand is left alone); nothing but energy in sight (lootLeft(); energy piles under 200 are not loot at all) -> windDown.
         │                                                     tooFar (2 x coreDist + 100 >= a lifetime: no sweeper round trip) lays nothing at all. kill() removes the flag.
                                                                     First run (5-6 Nov 2026, shard2, W4N6 from W3N4, coreDist 205): the first drill died 8 ticks after reaching
                                                                     the spot: its walk rounded the bunker's corner beside a rampart, a defender crossed the bunker and hit it once
                                                                     (750 on top of the towers' 1800 is more than the TOUGH parts absorb), and without TOUGH the towers out-damage
                                                                     the heals; hence Rewalker.applyRampartReach. The second drill held the spot at full hits for 700 ticks (towers
                                                                     540 through the TOUGH against 624 healed; they refill from the core when empty) and took the 500k rampart and
                                                                     the 100k core at 840 a tick. The towers fired only at the drill: the cleaner waited one tile inside the room
                                                                     untouched. The core's ruin lasts until the stronghold collapses, not 500 ticks; defenders and towers do nothing
                                                                     once the core is gone, and the defenders keep their tiles. Three 500k ramparts took two cleaners; two sweepers
                                                                     and four trips carried home muscle 2, tissue 2, phlegm 171, cell 2 and ~3100 units of bars, composite, battery,
                                                                     crystal, ghodium_melt, liquid and oxidant. Cost: two drills and 1.17M credits of XLHO2/XKHO2 for the second.
         ├─ Assault          @register  (ms.assault.ts)        "Assault <room> <home>"; vision of the room (theRadar.observeNow, else nJobs(Scout, 1) from home), then with it in sight
         │                                                     counts the hostile towers and evolve()s into the sibling for that count (1: "AssaultOne <room> <home>", 2: "AssaultTwo <room> <home>", 3: "AssaultThree <room> <home>"; a count with no
         │                                                     sibling is logged every 100 ticks and the mission waits). The scout goes along with the evolve.
         ├─ AssaultOne       @register  (ms.assaultone.ts)     "AssaultOne <room> <home>" (12 Nov 2026): AssaultTwo with wickClass = Wickone (job.wickone.ts), for one-tower rooms;
         │                                                     baseTargets() adds the room's invader cores after the towers and spawns, and finished() also waits for no core to stand, so it takes
         │                                                     a level 1 stronghold (one tower and the core under 100k ramparts, no defenders). The loot is then Loot's.
         ├─ AssaultThree     @register  (ms.assaultthree.ts)   "AssaultThree <room> <home>" (1 Nov 2026): AssaultTwo with wickClass = Wickthree (job.wickthree.ts), for three-tower rooms;
         │                                                     every rule below is shared.
         ├─ AssaultTwo       @register  (ms.assaulttwo.ts)     "AssaultTwo <room> <home>" (31 Oct 2026); one boosted wick (wickClass: Wicktwo, job.wicktwo.ts) at a time against a two-tower room, from the home
         │                                                     Shields (1 Nov 2026): findStaging finding no path -> planBreach(): the locator again with opts.matrix = staging.ts hitsMatrix
         │                                                     (a blocked tile costs log10(hits) * 20, as the Bulldoze breach) and maxOps 50000; the staging position and entry come from
         │                                                     that path and its blocked target-room tiles are memory.breach (packed xys, walking order; memory.breachAt). targets() =
         │                                                     blockers(tile) of each breach tile (rampart first) then the towers and spawns, each once. watchBreach() every tick with
         │                                                     vision drops cleared tiles and, once the list is empty or 200 ticks old, replans: a plain path open again deletes the
         │                                                     breach, else a new one is listed; the staging position is kept. Unshielded it rechecks the plain path every 25 ticks (a shield can close again) and
         │                                                     cleared tiles stay in memory.cleared for 1500 ticks: a blocker back on one is relisted the next tick (watchCleared; W28N1 rebuilt its
         │                                                     breach rampart the tick it fell). `wicks` (persisted setter, default 1) = wicks kept alive. status shows `shielded breach:<n> planned:<age> cleared:<n> wicks:<n>`.
         │                                                     room's spawns and labs ("home" and "spawn" aliases = args[2]). Staging room (memory.staging): the target's neighbour
         │                                                     (describeExits) that is not unsafeStaging (rewalker.unsafeRoom: a hostile base with towers or a deployed core, by sight,
         │                                                     Rewalker memory or name; or foreignOwned by intel (owner and rcl > 0) and not seen within CREEP_LIFE_TIME; any neighbour
         │                                                     when all are) with the shortest Rewalker.getRouteDist from home; a hand-set one is kept (set memory.staging, delete
         │                                                     memory.route; memory.stageRoom != staging drops stagexy so the flag follows); memory.route = target + getRoute(staging, home). Staging position (memory.stagexy) and entry tile (memory.entryxy, the path's first tile in the target room) from
         │                                                     staging.ts findStaging over the listed targets, once, with the target in sight. Flags Assault/AssaultN (memory.flag) at
         │                                                     roomCenterPos(target) and the child staging_<flag> at the staging position, re-created when gone, moved back only when found
         │                                                     outside their room; secondary colour = mode (plan yellow, stage/retreat orange, attack red, pause purple); blue set by hand =
         │                                                     manual: no mode change, nothing laid, the wick stages. targets(): hostile towers nearest the entry first, then spawns (empty blind;
         │                                                     cached per tick). switchMode() every tick: plan while no stagexy; pause while the target's safe mode (memory.safeUntil, last seen)
         │                                                     has over 400 ticks left: handOff() donateAll to the nearest other AssaultTwo not paused (routes.dist), else memory.recycle so the
         │                                                     wicks recycle at their origin spawn; retreat while a nuke lands within 75 ticks (memory.nukeAt); else stage from any of those, and
         │                                                     stage -> attack once the staging room has been in sight with no militant creep (creep.enemy.ts isMilitant, keepers excepted) for 5
         │                                                     ticks (memory.quietSince) and a fighter waits within 5 of the staging flag, with no safe mode. recruit() (not plan/pause/manual):
         │                                                     tower-free and no safe mode -> nJobs(Ballerina, 1) once no wick is left, plus nJobs(Scout, 1) to draw fire and stomp sites; else
         │                                                     nJobs(Wicktwo, 1) only while boostsInStock() (home terminal + storage + labs hold each wanted boost for a full wick; status shows
         │                                                     `boosts:short ...`). askBoosts(): home.requestBoost for each wanted boost while a wick is an egg or hatch. Winds down once
         │                                                     finished(): no hostile structure left but ramparts, controller, keeper lair, portal, power bank, invader core, after donateAll
         │                                                     to the nearest sibling (nearestSibling) so the fighters go on. Vision: observeNow
         │                                                     target + observeBackground staging while the radar has an observer, else nJobs(Scout, 1) while the target is out of sight.
         │                                                     boostRanged (persisted setter) adds XKHO2 to the wick's boosts. kill() removes both flags.
                                                                     Season 11 results (31 Oct 2026, from W27S4): against two-tower RCL6 rooms one wick killed both towers in ~50 ticks at full
                                                                     hits; two rooms popped safe mode the tick their spawn was hit (hence spawns spared while a tower stands, and the wick
                                                                     leaving a safe-moded room by its nearest exit: the first wick died walking the home route under fire); two more lost
                                                                     towers and spawn with no safe mode, one cleared to its ramparts in ~900 ticks.
         ├─ Capture          @register  (ms.capture.ts)        "Capture <room>"; a Capture another mission scheduled is its child (memory.parent, Mission.setParent/watchParent, checked first in run()): it winds down when the parent winds down or is no longer live; pause()/resume() (memory.held; status shows `held`): no crow or scout eggs, eggs purged, flags and living crows kept, observer and radar left alone; ReactorDepot no longer pauses it (it did while cold, until 1 Nov 2026); takes a room with Crows (job.crow.ts). First run picks the owned RCL7+ room with a spawn nearest the target by
         │                                                     route (routes.dist) and keeps it (memory.home; "home" and "spawn" aliases, so every egg spawns there); the staging room (memory.staging)
         │                                                     is route[1] of memory.route = routeHome(): Rewalker.getRoute(target, home), or with memory.core set findRoute on Rewalker's routeCallback prices with the core room at Infinity; watchCore() keeps memory.core = the first target neighbour with an invader core deployed or deploying within 1500 ticks (sight, else intel coreLvl; the remembered room sticks while out of sight) and on a change drops route and staging so they are picked again (19 Oct 2026); a hand-set staging is kept. Flags: Capture (CaptureN when taken; a free one already in the target room is adopted;
         │                                                     memory.flag) at roomCenterPos(target), red, and its child staging_<flag> (grey/red) 5 tiles into the staging room along a PathFinder path
         │                                                     from the target centre to the home centre over the Rewalker route and matrices (the staging centre when the path misses the room);
         │                                                     each is re-created when gone and moved back only when found outside its room, so hand-placed spots stand; kill() removes both.
         │                                                     Power = active RANGED_ATTACK x RANGED_ATTACK_POWER (no boosts, no towers); the enemy's is measured from the target room's
         │                                                     non-keeper enemies while visible and kept in memory.power for blind ticks. recruit(): one crow egg at a time while
         │                                                     ourPower (living crows' active parts + a full crow per hatch and egg) <= enemyPower, so an empty room draws one crow.
         │                                                     Mode (memory.mode, Crow.init drops the task on a change): staging -> attack when the crows within 5 of the staging flag outgun the
         │                                                     enemy (stagedPower > enemyPower); attack -> staging when the crows in the target or staging room (availablePower) fall under half the
         │                                                     enemy's. Vision: while theRadar has an observer, theRadar.observeNow(target) and observeBackground(staging) every tick (20 Oct 2026; the home observer pointed directly was re-pointed by theRadar.run the same tick),
         │                                                     no radar observer: nJobs(Scout, 1) while the target is unseen; the target's neighbours (describeExits) go to the radar every tick, theRadar.observe while memory.tenemies > 0 there, theRadar.observeBackground otherwise. status(): mode, rooms, flags, powers
         ├─ Xfer             @register  (ms.xfer.ts)           "Xfer <to> <from> [n]"; paceNJobs(Fedex, n (args[3], default 2)) from the <from> ("home", args[2]) room's spawns, carrying
                                                              energy from its storage to <to>; windDown() once the home storage is under 50k energy (0 with
                                                              memory.takeitall, set by `takeitall = true`) or <to>'s storage is over 75% full
         ├─ PaveAll          @register  (ms.paveall.ts)        "PaveAll <room>"; paceNJobs(Paver, n, 1400) while Game.constructionSites has any of ours in the
                                                              room (works without vision), n = 2 while the room's traffic plan has 20+ road tiles unbuilt (unbuiltRoads, needs vision; status `unbuilt:<n> pavers:<n>`; 27 Oct 2026), else 1, and none while armed hostiles are in the room; guard(): paceJobs(Guard, max(1500 - thostiles, 350)) once armed hostiles have been in the room 100 ticks (Farm.suppressGuard's rule; status `hostiles:<n>/<t>t`; 27 Oct 2026); windDown() once none are left for 60 ticks (1500 while the plan still has unbuilt road tiles in view: sites come and go between the 10-tick placement passes once two pavers outbuild them, and windDown purges eggs; status `nosites:<t>`; 27 Oct 2026); requested by Remote and Startup;
                                                              50 ticks (kDonateIdle) after the sites ran out (memory.idleSince, status `idle:`), every paver with
                                                              more than 100 TTL (kDonateTTL) is donated (Mission.donateCreep) to the adjacent room's PaveAll
                                                              (describeExits) that is active (not winding down, with sites) with the most sites, if any;
                                                              sites back while winding down -> revive(): windDown, tombs and idleSince cleared, pace timer kept
         └─ Startup          @register  (ms.startup.ts)        "Startup <room>"; claims and boots a room: nJobs(Scout, 1) while the room is invisible;
                                                              (Nov 2026) `recruit = '<power creep>'` (persisted, null releases): runRecruit() every tick stamps the creep (MyPowerCreep.recruit; ms.furiosa.ts stands back while the stamp is under 3 ticks old) and runs MyPowerCreep.questFedex(room, home, {hold}) while the room is ours and the home storage holds 50k+ (or she still carries energy); renew at home under 1500 TTL, anywhere under 300; status `recruit:<name>[<doing>; trips:<n> hauled:<n>]`; (Nov 2026) `operator = '<power creep>'` (persisted, null releases; a different creep from `recruit`, which wins when both name the same one): once the room is ours runOperator() stamps the creep (MyPowerCreep.recruit, before it is spawned, so its own service stands back), brings it out at the home room's power spawn while unspawned and off its spawn cooldown (MyPowerCreep.spawnIn; no service of its own needed) and runs MyPowerCreep.questNewroom(room, {home, hold, gate}) (newroomquest.ts): renew trip to the home power spawn (else its own home's) once TTL < route rooms x 50 + 300, renewing up to 4000 while standing there, never held at home; on the road, out or home, it waits off the border tile in the room before one the mission's gate names (routewatch.gated, as the fedexes; the renew trip only while TTL stays 100 over the bare walk); at home energy aboard into the storage and ops topped up to 400 when under 200 and the home storage or terminal holds 2000+, then wait while the route is held, else walk to the room; GENERATE_OPS on any tick no other power was used (under 500 ops aboard, store room, powers allowed); in the room a committed task (memory.startq.task, dropped when its target is gone or unreachable, it cannot complete, or after 200 ticks) from the ladder enable (enableRoom on our controller) > regen (PWR_REGEN_SOURCE on the mined source, one whose miners' WORK x 2 beats its natural 10 a tick and, while no regen runs on it, is drawn down at that pace, whose effect lapses soonest, once it has no more than the planned walk + 10 left and the cooldown is over by then; pre-empts any lower task) > spawn (PWR_OPERATE_SPAWN, 100 ops, on a spawn with spawnLoad >= 0.5 or 30+ spawning ticks left, effect under walk + 10) > extn (PWR_OPERATE_EXTENSION from the nearest of the storage, terminal and containers holding the fill, once the extensions miss half of one cast's fill) > haul (one cycle: nearest pile / tombstone / ruin / source container, else the storage or terminal while something needs energy, into spawn and extensions, towers with 200 room, sink containers with 200 room, the storage; energy loads leave room for 500 ops, a pile larger than that is left) > idle (5 ticks within 3 of the storage); a task that ends on an intent ends the tick (the room shows the result only a tick later, and the same rung would be taken again); no reaction to hostiles (no shield); undriven once the mission winds down or the room is lost; status `operator:<name>[<task>: <doing>; enable:n regen:n spawn:n extn:n ops:n hauled:n]`;
                                                              (Nov 2026) routewatch.ts (shared with Swipe): watchRoute(routeRooms()) every tick over the Rewalker route home -> room, ends excluded; a toxic per guarded room; while `hold` (a guard with no toxic standing in its room) no Pioneer, Harvester or Fedex egg is laid and a Fedex in the home room loads and waits at the storage; a Fedex or Pioneer on the road waits in the room before a route room with a sighting under 100 ticks old, unless a toxic has every guard there 10+ tiles from the crossing and 3 nearer itself than the crossing (`decoyed`), and never in a room the guard's player owns or reserves (`Mission.gated` -> `routewatch.gated`, `JobCreep.gate`/`gateWait`; the radar is asked for that room at normal priority); `pioneers = n` (persisted) replaces kPioneers; `pioneerRCL = n` (persisted, 0 clears) replaces kDoneRCL as the RCL below which pioneers are laid; status `route:<rooms> GUARDED:<room> by <player> holding|baited`;
                                                              (Nov 2026) once ours: clearLeftovers() destroys the last owner's structures, 10 per 20 ticks (FIND_HOSTILE_STRUCTURES; status `razed:<n>`); sourceMetas() = asrc/bsrc/spawnsrc metas, a spawnsrc only until its spawn stands;
                                                              `fedexes = n` (persisted) fixes the fedex head count in both feedRoom phases; (13 Nov 2026) feedRoom lays none once the room has a working terminal of ours, `fedexes` set or not (fedTerminal: unspawned fedex eggs purged, the living fedexes haul on, status `fedexes:<n>/0(terminal)`; it matters for a mission kept running by `boost`, which shipments, the share pass and a recruited power creep feed without spawn time; `Xfer` sends fedexes by hand); keepHomeEnergy(): energybuy.buyEnergy(home, homeFloor) every tick, default floor 200k of storage + terminal energy, `homeFloor = 0` never buys (status `home:<energy>/<floor> bid:.. dealt:.. last:[..]`);
                                                              nJobs(Claimer, 1, 600) while the controller is not ours and owned rooms < GCL, and meanwhile
                                                              paceNJobs(Pioneer, 2) and feedRoom() if nobody owns or reserves the room and it has saved metas (`canPioneerEarly`;
                                                              ActiveStrat places the road/container sites, status shows `early`), and nJobs(Guard, 1) while an
                                                              enemy creep (room.enemies, armed or not) is in the unowned room;
                                                              while ours and below RCL4, paceNJobs(Pioneer, 2) (hardcoded kPioneers per lifetime); while ours, feedRoom(): with a storage of ours in the room, paceNJobs(Fedex, 2) (Xfer's kDefaultCount) while the home storage holds more energy than it (XferStartup's rule); without one, paceNJobs(Fedex, n) while the home storage holds 50k+ energy (Xfer's kHomeFloor); both only while no armed hostile is in the room: n = the non-source containers (`fillConts()`, container mode != "src") holding under 500 energy (kHungryCont, `hungryConts()`) once the room has such a container, else the pioneers standing in the room (`pioneersHere()`); the fedexes fill the containers (JobCreep.unloadStore, which skips source containers since 20 Oct 2026), and hand their loads to the pioneers while the room has no store with room, Fedex.donate; status shows `pioneers:<n> hungry:<n>/<conts> [storage:<dest>/<home>] fedexes:<n>`) and nJobs(Guard, 1) while the room has no tower,
                                                              spawned outside the room; while ours and below RCL3 (kHarvesterRCL), nJobs(Harvester, one per
                                                              asrc/bsrc meta of the room: `sourceMetas()`, none until genesis has planned) from the home room,
                                                              drop-mining on the planned container tiles; at RCL3 no more are laid and the living ones work on; at RCL4 no more pioneers, but the fedexes go on until the room has a terminal of ours (20 Oct 2026), then windDown(): the living creeps live
                                                              out their lives, then the mission kills and deschedules itself, unless `boost` (below) or `keep` is set, when it runs on until wound down by hand.
                                                              (14 Nov 2026) `keep = true` (persisted, null/false = off, status ` keep`): no automatic wind-down, whatever `boost` says; the pioneers still stop at pioneerRCL. Every tick while ours, running and below RCL8: askUpgrader(room, name) (job.upgrader.ts: Memory.rooms[room].upgraderAsk = {by, until: now + 50}), so the room's Hub lays at least one Upgrader whatever the storage holds; windDown() and an evolve into anything but a Startup of the same room withdraw it, an evolve into one carries `keep`.
                                                              (13 Nov 2026) the boost pad: `boost = 'XGH2O'` (persisted, null = off; must be a boost), `boostRoles = [...]` (upgrader, pioneer, ctrl:
                                                              all three by default, null restores; a ctrl only while its Hub asks too, Hub.ctrlBoost: RCL7 and under), `creditFloor = n`
                                                              (default 1e9). runBoostPad() every tick while ours and running: writes Memory.rooms[room].optboost (optboost.ts setBoostConfig) and
                                                              runPad() (the pad's boost lab claimed for the boost, lab.boost, every tick; labs.managed set so runLabs never autoReacts there);
                                                              once the room has an active terminal of ours: marketPlan startup (the trader leaves the room alone),
                                                              Balance share declaration `startup` for the room and `standard` for the home when it has none, a `labDemand` every 100 ticks for the boost on the home room's LabPlan (14 Nov 2026; quota = this room's `stock` of it; made only where a `LabPlan <home>` is scheduled, the share pass carries it over; withdrawn by dropBoostPad), and energybuy.buyPlanStock(room,
                                                              creditFloor, optboost.padStock): energy and the boost bought into the room's terminal up to their rule's `stock` (a bid one 1% step
                                                              over the best other bid and deals within the cap 0.925 x fair buy). windDown() and an evolve into anything but a Startup of the same
                                                              room clear the config, the plan and the room's share declaration (an evolve into a Startup of the same room carries the four fields and `keep`).
                                                              status adds ` boost:<res>[<roles> lab:<mineral>/<energy>e boosted:n] plan:<plan> buy <res>[..]`. Distinct from
                                                              the `Startup` job class (separate registries).
                                                              "Startup <room> [home]": while not ours and GCL is full (owned rooms >= gcl.level) no
                                                              claimer; instead `planRoad`: PathFinder controller -> home spawn (home = args[2], else the
                                                              nearest outside spawn's room) on a `RoadPlanner` (roadplan.ts: the shared road weights
                                                              8/12/24, harvest spots and keeper lairs dear, rooms other players own impassable), kept in
                                                              memory.road as a Rewalker `Path`, replanned every 500 ticks and drawn (yellow dashed) while
                                                              the mission room has >= 2 of our construction sites; `replanRoad()` drops it; status adds `gcl:` and `road:<tiles> via:<rooms>`.
                                                              While GCL is full and the room is free (no owner, no reservation) it sets the room's prebuild level
                                                              (MetaManager.setPrebuild(kTrafficLevel), ManagerMem.prebuild, status `prebuild:3`): ActiveStrat then
                                                              places and the pavers keep every planned road up to that level, not just the level-0 stub, so the
                                                              genesis roads go in ahead of the claim; cleared when GCL has room, someone else holds the controller,
                                                              the room is ours, or at windDown. While prebuilding, paceJobs(Reserver, reserveHoldPace(room)) holds the
                                                              reservation exactly as Remote does (job.reserver.ts: 225 ticks, 450 above 450 ticks held, none above
                                                              1000, at least 500/controller spots; none with armed hostiles). Our own reservation no longer blocks
                                                              `canPioneerEarly` or the prebuild (a foreign one still does).
                                                              Only the head of the path, the tiles within 3 (kRoadRange) of the controller, becomes road
                                                              (since 26 Sept 2026; sources and the way home are the genesis metas' business): one traffic
                                                              entry in a `Meta_rroad` named `rroad_<room>_startup` in the mission room (tracked in
                                                              memory.roadMetas, status `metas:<rooms>`), from the stub's far end to the controller (level 0,
                                                              unlike a remote's swamp-only leg: pioneers upgrade it); the room's MetaManager plans the road and ActiveStrat/ClaimedStrat
                                                              place the sites; a changed replan replaces it in place, windDown() and `removeRoad()` delete it
                                                              and the room's traffic replan removes our road sites left on dropped tiles. The mission room
                                                              gets "PaveAll <room>" while unowned with our sites in view
                                                              (`schedulePavers`, as Remote). The plan lays every room's other metas over the
                                                              Rewalker matrix (`metaCosts`: planned structures and spots impassable, planned roads,
                                                              the traffic plan's included, cost 1) so it never crosses the base plan; `replanRoad()`
                                                              redoes it at once, owned room or not. Our road metas do not make `canPioneerEarly` true. An invader
                                                              core in the mission room draws paceJobs(Wolf, 1500) (`suppressInvaderCore`, status `core!`).
                                                              With GCL full and a foreign reservation on the controller (status `reserved:<user>/<ticks>`),
                                                              `reserve()` paces Reservers as Farm does (one per controller spot per CLAIM lifetime, none
                                                              while the live reservers' CLAIM x ttl covers it or armed hostiles are in the room).
MyCreep                      wrapper object per creep *name* (mycreep.ts); not a prototype extension
 └─ JobCreep                 knows its Mission; Rewalker movement helpers (job.creep.ts)
     ├─ Startup  @register   body table keyed by energyCapacity      (job.startup.ts)
     │   └─ Pioneer @register (job.pioneer.ts) startup for another room, laid by the Startup mission: same body table capped at 6
     │                       WORK/CARRY pairs, spawned via the "remote" strategy (nearest spawns outside the mission room), and
     │                       init() sets memory.home to the mission room so roleBootstrap works there (rolePioneer in role.bootstrap.ts)
     │       └─ Graffiti @register (job.graffiti.ts) the Kraken mission's wall painter: a Pioneer with the fixed body WORK, CARRY, MOVE, MOVE
     │                       (readySpawn: the mission's home room, else the nearest spawns, with 250 energy on hand); roleGraffiti/afterGraffiti
     │                       in role.bootstrap.ts are roleBootstrap/afterBootstrap
     ├─ Reboot   @register   priority 10, body from energyAvailable   (job.reboot.ts)
     ├─ Scout    @register   [MOVE] from the "home" room if any, walks to the mission room (job.scout.ts); there, shadows the
     │                       armed hostiles (not keepers): 5 from any with RANGED_ATTACK, 3 from melee-only; idleFlee when
     │                       inside, else closes on the one with least slack (distance - range) and holds at 0; with no
     │                       hostiles, walks onto the nearest foreign construction site to stomp it (not under ramparts or
     │                       obstacles, not while the owner's controller is in safe mode)
     ├─ Paver    @register   (job.paver.ts) port of role.paver.ts; body 'farmer' via the "close" spawn strategy, only once that room holds >= 550 energy; shield(): while its legacy build task (memory.task) is on a road/container site and an enemy creep (not a keeper) is within 4 of it, stands on that site (reached with moveChase) so the enemy cannot remove it, unless one of our creeps is on it already (after armed hostiles are fled, before the task resumes); an empty paver drops its build task first; three modes in memory.pmode:
     │                       work (walk to the mission room, taskBuildAny, then taskRepairOrdered on roads/containers; empty -> gather or forage),
     │                       gather (mission room is not SK and has a source: taskRechargeHarvest there until full), forage (SK room or no source:
     │                       walk the Rewalker route toward memory.home taking the nearest piles >= 50, tombstones, ruins, our stores or a
     │                       non-SK source in each room, nothing within 5 of a lair; taskRechargeHarvest at home as last resort; full -> work);
     │                       after(): idleNom + idleBuild|idleRepairAny; spawned by PaveAll
     ├─ Harvester @register  (job.harvester.ts) per-tick logic in init() via decide()/perTick, start() "wait" (14 Oct 2026); Outside the mission room it holds where it stands while an armed non-keeper creep is in sight there (JobCreep.holdOutside, 2 Dec 2026), and inside it leaves for home round that creep (JobCreep.evacuate: averse flee step in reach, else an averse walk home); port of role.harvester.ts for Remote (and Startup below RCL3); donatable() 0 (takes nothing off a passing trucker); 6W/1C/3M from "home" (falls back to the nearest spawns) (floor 3W/1C/2M); claims a source meta Inside with an armed creep it evacuates, and when that creep would reach the way home first it leaves by the nearest other exit it reaches first (`JobCreep.evacExit`, 2 Dec 2026; the Reserver too; no keeper or foreign-held room).
     │                       from the mission's `sourceMetas()` (HarvestMission: Remote's rsrc metas, Startup's asrc/bsrc metas; targetid() = the source, myspot = the container tile)
     │                       (memory.rsrc; if all are claimed it shadows the harvester with the fewest ticks to live), stands on the
     │                       container tile drop-mining; lays the container site itself when the spot has neither container nor site (the genesis asrc/bsrc meta holds its container back until the room has a spawn, Meta_asrc.findSite, and a full harvester on a bare spot stood idle: W28S8, 15 Oct 2026), builds it and repairs the container, withdrawing from it for that;
     │                       after() idles (nom/build/repair) only while inside the mission room
     ├─ Trucker  @register   (job.trucker.ts) port of role.trucker.ts for Remote; Outside the mission room it holds where it stands while an armed non-keeper creep is in sight there (JobCreep.holdOutside, 2 Dec 2026), and inside it leaves for home round that creep (JobCreep.evacuate: averse flee step in reach, else an averse walk home); 2 CARRY per MOVE (32 CARRY at most, fewer when Remote.truckCarry says one trucker a lifetime needs fewer: the planned sources' energy per lifetime (3000 a source at least) x the round trip (2 x legSteps + 10) / 1500 / 50, x 1.2 kTruckMargin; 5 Dec 2026) from the nearest spawns (closeSpawns, offroad
     │                       when empty); loads from a container in the remote room picked by pickCont(): the ones holding a full load (our free capacity), else those over 50, else any, and within that tier the cheapest walk (Rewalker.planWalk over all), cached in memory.contid while it stays in the best tier, and walked to from any room once the remote is in view, so a route that crosses another room is not undone by a walk to the room centre (sweeps dropped energy), once more than half full unloads
     │                       at home until empty (JobCreep.unloadHome); after() idleNom picks up adjacent energy
     ├─ Fedex    @register   (job.fedex.ts) extends Trucker for Xfer, XferStartup and Startup (one per pioneer in the room); CARRY, CARRY, MOVE x 17 (33 CARRY) sized to the home room's capacity, home spawns only; in the home room fills to full from the storage;
     │                       anywhere else any load latches deposit mode: unloadHome(mission room) (storage, terminal, containers); then (no store with room) @task donate(taker): the nearest creep of ours taking 50+ (MyCreep.donatable; the most-taking among the equally near, pickTaker) is walked to and fed until it takes no more, then the next, else taskTransferResources, else with no container at all holdNear (wait beside the nearest WORK creep; the pile once nobody is left or the mission winds down), else the controller pile;
     │                       init() does the retreat/flee every tick (the `fleeing` flag: start() and donate move nothing that tick); donate is the first method on the fixed @task (15 Oct 2026): memory.task2 = {name: "donate", id: 1, args: [the taker's id]} until it answers "start";
     │                       empty in the mission room with ttl under 2 x memory.tripLeg + 30 it recycles at a spawn there; while the mission winds down it delivers, then recycles
     ├─ Bulldozer @register  (job.bulldozer.ts) 1 WORK per MOVE (25W/25M at full energy, 2:1 until 14 Oct 2026); boosts XZH2O at home when a lab has it ready, waiting beside the claimed lab while the room's stores hold the boost for its bare parts and it has 1300+ ticks to live (`awaitBoost`); planWalk over mission.dozePositions() at range 1, @task doze(xy, room) dismantles the tile (rampart first; never a storage, terminal or factory of somebody else's holding anything, `lootStore`: only the rampart over it, so the swipers can withdraw)
     ├─ Declaimer @register  (job.declaimer.ts) MOVE x memory.size then CLAIM x memory.size (Declaimer.pool: spawn room, else home, else closeSpawns); walks to a free ctrlSpots tile and waits;
     │                       fireReason(): own power >= ticksToDowngrade, the squad's (declaimersNear) power >= it, ttl < 5, threat() (baitquest damageAt + active towers) > MOVE hits, no MOVE
     │                       left, every spot a declaimer; fire() sets intents.claim, attacks, and fires the others beside the controller (a set slot ends the chain); suicides once
     │                       upgradeBlocked > ttl or the controller has no owner
     ├─ Razer    @register   (job.razer.ts) the Bulldozer body (job.bulldozer dozerSpawn, spawns nearest home); in the Raze room @task dismantle the dozeableStruct with the cheapest walk
     │                       (planWalk over targets(); rampart on the tile first), then walks onto the foreign sites (job.scout stompable); idle `idleTicks` (kIdleTicks, 10) -> memory.decomm,
     │                       @task decomm = JobCreep.recycleAt(originSpawn()): the spawn that hatched it (memory.nest, else a home spawn) and recycleCreep, suicide with none; a foreign safe mode counts as nothing to do
     │   └─ Canopener @register (job.canopener.ts) fixed WORK, WORK, MOVE x 16 (32 WORK, 4000) from the home room with the full cost (JobCreep.readySpawn); targets() = the Loot mission's
     │                       coveredRamparts (the ramparts over its containers), stomp() nothing, idleTicks 1 (recycles the tick no covered container is left); fleeKeepers first
     ├─ Chaos    @register   (job.chaos.ts) fixed [4 MOVE, WORK, MOVE] (350) from the "close" spawns of the Nidoran mission room (closeSpawns: within a hop of the nearest, e.g. W27S5 and W25S7 for W23S4), the first free one with the energy; walks to that room and @task dismantles
     │                       chaosTargets (not ours, has hits, not wall/rampart/core/bank/lair/portal), the one furthest from its sibling chaos in the room (nearest to itself
     │                       among equals; nearest when alone); flees armed creeps (not keepers) within 5 until all are 7 away (idleFlee, up to 2 rooms but never into a
     │                       hostile-claimed room), which also interrupts the dismantle task, and holds 3 ticks (memory.fled) before heading back to the active room; under 100 hits or 100 TTL walks into the nearest owned room (memory.retreat) and stays; a foreign safe mode is nothing to do; after(): idleDismantle, in any room not ours or reserved by us
     │                       within 2 (linear) of the mission room, dismantles an adjacent chaosTarget (most hits first) when the melee/range (WORK) intents are free; a road being dismantled is also stepped onto (plain move) so a chaos never sits on an exit tile
     ├─ Konmari  @register   (job.konmari.ts) CARRY/MOVE pairs (energyDef, every CARRY first); loads worthless resources (catalyzed boosts and the stock-ruled resources the trader manages excepted, swipeworth.junkIn) from the home storage then terminal, walks towards the
     │                       Swipe target and drops 20 units per tick while outside the home room; empty -> home for more; nothing worthless left -> suicide
     ├─ Swiper   @register   (job.swiper.ts) body: spawn.ts combatCarrier sized to the energy on hand, capped at a tenth of the loot the mission last counted (Swipe.bodyBudget, memory.loot; 5 Dec 2026) (25 CARRY, 25 MOVE, 1,250 capacity at the cap); damage eats from the
     │                       front, CARRY first until two MOVE stand per CARRY, then that ratio holds, so a beaten swiper speeds up (7 Nov 2026; before that
     │                       25 CARRY then 25 MOVE, and psy372's ranger stripped every CARRY off two of them), from the spawns nearest home (JobCreep.homeName: mission
     │                       "home", else "spawn", else the nest's room, else a random spawn's, so "Once Swiper <room>" works), sized to energy on hand (max 50 parts);
     │                       loots the Swipe target through swipe.ts's questSwipe (shared with Furiosa) with targets by value (since 7 Nov 2026; by path before: the cheapest-path structure, its resources in random order, so a load was Z as often as X): the structure holding the most valuable resource (swipeworth.unitValue a unit; the nearest on a tie), re-picked every tick, that resource first
     │                       (nuker excluded; rampart-covered or unreachable ones skipped 1500 ticks via memory.swipe.skip) until full, or until the room is empty and it holds anything,
     │                       then unloads at home until empty (swipe.deliverHome: storage, terminal, else the home container with the most space, else dropped at the controller); after() nomNearby,
     │                       picking up only what is neither worthless nor outside the mission's worth (no energy under ignoreEnergy); empty at home while the mission reports
     │                       its route held (Swipe.guardedBy) it waits within 4 of the middle tile of the home exit toward the target (waitByExit) instead of leaving; with no
     │                       CARRY part left it suicides (ERR_FULL forever otherwise)
     ├─ JobCreep.unloadLatch/unloadHome  (job.creep.ts) shared by Trucker and Swiper: latched (memory.unload) until empty; walks
     │                       straight to the home storage, else terminal (ours, with space), else the home container with the most free
     │                       space (memory.dropid), then the next; every transfer passes what fits; null when home has no space
     └─ JobRole              bridge to legacy roles: start() calls creep.run()/after() (job.role.ts)
         ├─ Worker  @register              (job.worker.ts)  roleWorker; a worker the Hub marked (memory.wboost) takes XLH2O at a lab in its first 200 ticks; Hub.workerPlan sets the head count (CLAUDE.md Hub row)
         ├─ Ctrl    @register              (job.ctrl.ts)   pure job (no role.ctrl.ts, no boosts): ctrl spot, fill from an adjacent store to one upgrade's worth (empty: carry nudge so the withdraw feeds the same tick's upgrade), upgrade; ecap rules; spawns only with the room full (energyAvailable >= min(capacity, 5000))
         ├─ Hub     @register              (job.hub.ts)    needs storage + meta 'hub' spot
         ├─ Hauler  @register  priority 9  (job.hauler.ts) energy = min(2500, ecap/2)
         ├─ CtrlHauler @register priority -1 (job.ctrlhauler.ts) storage -> Meta_ctrl container shuttle; body 'hauler' (<= 1500 energy, local);
         │                                                 want(mission) = 1 only while storage energy >= 100k, the ctrl container exists, is not retired (its meta's retire level, RCL8, with the ctrl link built) and is empty,
         │                                                 and the mission's ctrl creep is empty (else 0); with the container gone or retired a living one hands its load back to the storage and recycles; after() idleNom
         ├─ Spawnminer @register           (job.spawnminer.ts) the WORK/CARRY miner of a Meta_spawnsrc (metaboot.ts), no MOVE: the meta's spawn hatches it onto the meta's spot (spawnDirections) beside the source, the spawn, the tower and the meta's extensions;
         │                                                 body by energy (2W 2C at 300, 5W 1C at 550, 6W 4C from 800); renews itself at the spawn; fills spawn, extensions, tower (one transfer a tick); harvests, the overflow landing in the container under it; builds that container and our sites beside it;
         │                                                 Hub calls Spawnminer.keep(mission, room) every tick: an egg while there is no miner (unless a harvester of ours on the spot out-mines what the room affords), one more when the capacity affords a bigger body (the egg waits for the whole body);
         │                                                 on the last tick of a miner's spawning the spawn recycles whoever of ours stands on the spot (the smaller miner, a Startup harvester)
         ├─ Hubminer @register             (job.hubminer.ts) ordinary mineral miner, the job-layer replacement for role.mineral.ts; Hub/Thorhub lay nJobs(Hubminer, Hubminer.want(room)):
         │                                                 1 while the room's Meta_min extractor stands (ours) on a non-thorium mineral with mineralAmount > 0 and storage + terminal hold under 100k of it; stands on the meta's 'mineral'
         │                                                 spot (the container tile) and drop-mines into the container, skipping any tick the container's free space is under one
         │                                                 harvest (info.mineral); the mineral is the one under the meta's extractor, type-checked every tick, never the room's first mineral;
         │                                                 body 2 WORK per MOVE up to 32/16 (4000) sized to room capacity, from the room's own spawns only and only with the full cost in
         │                                                 hand; mined out it recycles at the nearest spawn
         ├─ Shovel @register               (job.shovel.ts) the factory's loader; CARRY x 20 + MOVE (1050; fewer CARRY in a smaller room) from the room's own spawns with
         │                                                 the whole body's energy in the room, the spawn beside the spot hatching it onto it; Hub/Thorhub lay
         │                                                 nJobs(Shovel, Shovel.want(room)): 1 while the hub meta has a `shovel` spot and the room's FactoryPlan had work within
         │                                                 200 ticks; on the spot, one action a tick: in hand -> the factory when it is short of that component, else
         │                                                 terminal/storage (outDest); empty -> one hand of the first component under its load (a full hand short, or under
         │                                                 `low`) from the fuller of storage and terminal, else one hand of the first `out` resource from the factory;
         │                                                 renews at the spawn beside it; recycles there after 300 idle ticks
         ├─ Hubminecart @register          (job.hubminecart.ts) Chemist subclass: the cart behind the Hubminer; [CARRY, CARRY, MOVE] x 3 (450) from the room's own spawns;
         │                                                 Hub/Thorhub lay nJobs(Hubminecart, Hubminecart.want(room)): 1 while the Meta_min container holds anything, 2 past half full;
         │                                                 empty: withdraw from that container; loaded: Chemist.deliver (a lab wanting it, else terminal, else storage); empty under
         │                                                 50 TTL, or with container and mineral both empty, it recycles at the nearest spawn
         ├─ Chemist @register              (job.chemist.ts) pure Task2 port of role.chemist.ts (overrides start()); Hub mission only, Chemist.want(room) = 1 with a terminal, a lab and work (Chemist.work, every 10 ticks: a boost claim, a lab to drain, a product lab to reap, a reaction whose inputs are both stocked at 5+ with an input lab to fill, ghodium for the nuker, 100+ stray non-energy in piles/tombstones/ruins, a startup room's terminal energy over its band), held 300 ticks after the last work seen, else 0;
         │                                                 body 'chemist' (10C/5M, local). Empty: @task drain a lab whose mineralDrain() says so, energy for a claimed boost lab under 1000 (1 Nov 2026), fetch a lab's planType (labWant: up to 800, 2400 boosting; claimed boost labs first, emptiest first, then reaction labs emptiest first)
         │                                                 from terminal then storage, fetch lab energy from the richer depot (> 5k), fetch G for the nuker, @task gather stray non-energy (nearest pile/tombstone/ruin/container; sets memory.stray), in a room off the standard market plan carry the terminal's energy over its band to the storage (terminal.energyBand: over 15k, down to 10k; as a gathered load), reap the fullest reaction lab holding 50+ of the room's current product (14 Nov 2026; memory.ripe holds the pick until it is emptied); loaded: @task fill the lab/nuker wanting it, else stash in terminal/storage (storage first for a gathered load)
         ├─ Upgrader @register priority -1, 0 once the egg is 300 ticks old, and then holding the pool from lower eggs while it fills (kStarved, spawnHold, 2 Dec 2026) (job.upgrader.ts) port of role.upgrader.ts; surplus sink: taskRecharge then goUpgradeController,
         │                                                 after() idleNom + idleRecharge; body 'upgrader' (2W/1C per level) via "local";
         │                                                 Upgrader.want(room) = 0 at RCL8, without storage, or below 100k, else storage energy / 100k (linear, fractional: 150k = 1.5);
         │                                                 askUpgrader(room, by[, false]) / upgraderAsker(room): another mission's ask for one whatever the storage holds (Hub.nUpgraders, 50-tick TTL);
         │                                                 laid only from a full pool (energyAvailable >= min(capacity, 4000)) at priority -1; recharges from storage, containers, links and piles, never spawns or extensions
         ├─ Farmer  @register              (job.farmer.ts) port of role.farmer.ts; Task2 start() calls legacy task* helpers
         ├─ Wolf    @register              (job.wolf.ts)   port of role.wolf.ts; Task2 @task fight/retreat, body 'wolf' via "close" (an egg with memory.size: that many ATTACK + MOVE, priority 7, waiting for a pool that holds it, JobRole.sizedSpawn; defense.ts); fight() closes on its target, creep or structure, with moveChase;
         │                                                 pickTarget(): armed hostiles, then an invader core, then any enemy creep (never Source Keepers), from the mission room first while it is in view
         │                                                 (from anywhere) and only then from the room the wolf is in; a target in another room is walked to with moveChase (a creep is tracked so
         │                                                 pursue() follows it if it leaves); with no target it pursues lastTarget (the creep it last fought: to it while visible, else to where it was last
         │                                                 seen and over the exit it left by), then walks to the mission room and holds near the centre
         ├─ Guard   @register              (job.guard.ts)  port of role.guard.ts; Task2 @task hunt/duel/healCreep/retreat, kites melees via idleFlee; an egg with memory.size gets the 'guard' body at that level (size RANGED_ATTACK; JobRole.sizedSpawn; defense.ts);
         │                                                 picks its fight in the arena (the mission room while visible from anywhere, else its own room; Source Keepers are never targets, arenaEnemies/arenaMelees/potshots, so SkFarm's guards work in a keeper room): without vision it walks to the room first, with vision it heads straight for its target from wherever it is and only walks to the room when nothing there needs it;
         │                                                 engage() shoots and closes to range 2 (3 on a melee target, since kite backs off at 2; 2 while that melee is fatigued, for the 10 damage instead of 4); an unarmed target (no active ATTACK or RANGED_ATTACK) is chased with moveChase instead, to range 1 and then a step at it every tick; pickEnemy(): the closest enemy, but civilians are left out (and a hunted civilian dropped) while a disarmed fighter is present (not hostile, body built with ATTACK, RANGED_ATTACK or HEAL); order with no melee about: armed enemies and disarmed fighters, then healing a hurt friendly (healCreep, dropped when a fighter shows up; pickHurt and after() heal our fighters with ATTACK or RANGED_ATTACK parts before civilians, heal.ts healPick), then civilians (dropped for a hurt friendly);
         │                                                 with nothing to do hold() drifts to within 3 of the room centre (RoomIntel.centerPos), but only after 3 idle ticks
         │                                                 (memory.gidle) so a friendly flickering on an exit draws it over instead of resetting it;
         │                                                 body 'guard' via "remote": room capacity >= 550, energyDef scales T/RA pairs to energy available (spawning.md)
         ├─ Micro @register                (job.micro.ts)  [RANGED_ATTACK, MOVE] from the nearest spawn; suppress.ts suppressMicro (Farm, Remote, Hub, Thorhub): paceNJobs(Micro, 1) once tenemies >= 50 with no hostiles; targets only enemies without RANGED_ATTACK; remembers its latest target (EnemyCreep) and, with it out of sight for under 100 ticks, waits beside the tile it was last seen on in this room (lurk) before drifting back to the room centre (hold), so a scout bouncing on an exit gets shot on its next bounce
         ├─ Skhunter @register             (job.skhunter.ts) init(): swing() (the melee/heal intents) then the per-tick logic in decide()/perTick, start() "wait" (14 Oct 2026); Source Keeper hunter for the SK farm (ms.skfarm, to come); fixed body 25 MOVE, 20 ATTACK, 5 HEAL (4100; heals at the tail so they survive a keeper fight) from the
         │                                                 mission's home room, else the spawns nearest the mission room, only one with the energy now; init() every tick before the tasks: attack an
         │                                                 adjacent enemy, else self-heal while hurt or an enemy is within 3, else idleHeal; then flee (idleFlee to 5) while a ranged non-keeper hostile is within 4, hunt or not; else stalk the keeper with the most hits at range 4 until
         │                                                 full (a self-heal issued this tick with heal power >= hurts counts), then @task hunt it beside it until it is dead; no keeper alive: the
         │                                                 lair with the fewest ticksToSpawn, range 4 until full, then beside it. Test with `Once Skhunter W25S6`
         ├─ Skharvester @register          (job.skharvester.ts) Harvester subclass for the SK farm: fixed body 4 MOVE, 8 WORK, 1 CARRY (1050) from the Harvester's spawn pick; claims SkFarm's rsrc metas (sourceMetas), walks with memory.rewalksk; flee() first
         │                                                 each tick: fleeKeepers (exported, shared with Sktrucker: a keeper within 5 -> idleFlee to 6, a keeper at 6 -> hold still so it does not bounce between 5 and 6, a lair within 5 with ticksToSpawn < 4 -> flee to 6), then the Harvester's retreat and
         │                                                 a flee from non-keeper hostiles; the container site, mining, building, repair and the
         │                                                 container top-up are Harvester.work/after. Laid by SkFarm: paceNJobs(Skharvester, 3, 1450)
         ├─ Sktrucker @register            (job.sktrucker.ts) per-tick logic in init() via decide()/perTick, start() "wait" (14 Oct 2026); SK farm hauler: combatCarrier of 25 pairs (2500) from the home room (else nearest), full cost in hand; SkFarm paces
         │                                                 paceNJobs(Sktrucker, n, 1450) with n = farm containers holding >= 500 energy, not while the room is threatened (an armed non-keeper enemy; the trucker eggs already laid are purged then; 12 Nov 2026); walks with memory.rewalksk; each tick: an armed non-keeper enemy seen in the mission room (threatened, as the Prospector; 12 Nov 2026) -> the retreat: keeper layer on (avoidKeepers), dodgeKeepers only (fleeKeepers' hold at 6 from a keeper kept a loaded trucker standing 3 from an Invader ranger in W4N4), a load carried home through the unload latch, empty wait at home; else fleeKeepers
         │                                                 (shared with Skharvester: keepers within 5 fled to 6, hold at 6), then full or under 50 TTL with a load -> unloadHome (latched), under 50 TTL empty -> wait at home,
         │                                                 else withdraw from the farm container with the most energy (none: wait within 3 of the room centre); after(): idleNom outside home.
         │                                                 Overridable pieces for Looter: containers, loadOf, fetch, flee, retire, retireTTL, threatened (false: a beaten stronghold's defenders stay)
         │   └─ Looter  @register            (job.looter.ts) a Sktrucker for the Loot mission: containers = Loot.openContainers, loadOf = everything held, fetch withdraws the largest
         │                                                 stack, flee = dodgeKeepers only (invaders ignored), retireTTL 100, retire = home then JobCreep.recycleAt(originSpawn())
         ├─ Usurper  @register             (job.usurper.ts) [MOVE x5, CLAIM] (850) from the StealReactor home (JobCreep.readySpawn); memory.usurp "claim": walk to the core, beside
         │                                                 the reactor claimReactor until it reads my (report logs each code); "die": memory.grave = the first Kind.SourceKeeper
         │                                                 exit room, memory.rewalksk on (walk drops the keeper layer), walk there and up to the nearest keeper; none: wait at the centre
         ├─ Prospector @register           (job.prospector.ts) mineral miner: [WORK, CARRY, MOVE, MOVE] units up to the home room's capacity (max 12), WORK first, CARRY, MOVEs
         │                                                 last (damage costs mining before speed; never slowed loaded), from the home room's spawns with the whole cost in hand; donatable 0;
         │                                                 memory.rewalksk and fleeKeepers (shared with Skharvester) when the mission room is a keeper room (intel.roomKind); goes home to unload
         │                                                 when every WORK is broken (then recycles) or an armed non-keeper enemy is in the mission room; full, or under 100 TTL with a load ->
         │                                                 unloadHome (latched); empty at home under 200 TTL -> recycle at the nearest spawn; else stands on the mission's mineralSpot()
         │                                                 (ProspectMission; beside the mineral without one) and harvests the room's non-thorium mineral (ERR_TIRED = extractor cooldown, ignored).
         │                                                 Laid by SkFarm.prospect() and Reactor.prospect(): paceNJobs(Prospector, 1, 1450) while wantProspector(room, home) (exported: no armed
         │                                                 non-keeper enemy, mineral left, a keeper tombstone within 5 of the mineral when the room has lairs, home under kMineralStock 50k of it)
         ├─ Skvulture @register            (job.skvulture.ts) per-tick logic in init() via decide()/perTick, start() "wait" (first init port, 14 Oct 2026); SK-room scavenger for the SK farm; combatCarrier of 17 pairs (1700) from the home room (else the nearest spawns), only with the
         │                                                 full cost in hand; walks with memory.rewalksk while looting and with the keeper layer back on (cached path dropped) when carrying home or retiring (avoidKeepers); every walk averse
         │                                                 (15 Nov 2026, kSkvultureAverse: Rewalker WalkOptions.averse with keepers counted, see movement.md). Each tick: averseStep (averse.ts): within 4 of a keeper or
         │                                                 ranged hostile (2 of a melee one) flee to 6 (4) and nothing else, within 5 (3) the stored walk is dropped (until 15 Nov 2026: idleFlee to 5 from anything within 4); full, or under 100 TTL with a
         │                                                 load, carry it home (unloadHome, latched by memory.unload; dropAt the controller when home has no store); under 100 TTL and empty, wait
         │                                                 in the home room; else loot the locked target (memory.vid + vkind pile|tomb: pickup beside a pile; from a tombstone withdraw one resource a tick, the largest boost compound first, then energy; only energy and BOOSTS compounds, never thorium or raw minerals), re-picked only when
         │                                                 the id goes bad (gone or nothing lootable) as the largest of the mission room's energy piles (by energy) and tombstones with loot (by lootable store); a locked target no averse walk can end
         │                                                 beside (inside a live keeper's rings) gives way to the largest viable one, and with none it stays locked while the vulture waits out of every ring (averseHold);
         │                                                 a target the walk finds no way to is skipped 20 ticks; else follow the mission's Skhunter
         │                                                 within 2 (a hunter inside a keeper's rings: wait out of them), else sit within 3 of the room centre; outside home, after() idleNoms energy within reach. laid by SkFarm (paceNJobs(Skvulture, 1, 1450))
         ├─ Vulture @register              (job.vulture.ts) remote-room scavenger (15 Nov 2026), laid by Farm.scavenge (Farm, GrowFarm, Remote, ClaimedRemote); per-tick logic in init() via decide()/perTick;
         │                                                 combatCarrier of memory.size pairs (25 max) from the mission's spawn room, else the nearest spawns that afford it, else the largest room's size;
         │                                                 every walk averse (kVultureAverse: keepers not counted). Each tick: averseStep (flee within 4/2 to 6/4; within 5/3 drop the target and pick
         │                                                 again on a fresh plan, at most 2 searches a kind); memory.vdone: carry the load home, then recycleAt the origin spawn; under 2 trips + 50 TTL: done;
         │                                                 full: unloadHome (latched; dropAt the controller without a store), memory.vtrips counts the loads; else the locked target (memory.vid/vkind) while
         │                                                 it holds anything and is averse-viable, else a pick: energy piles (beside sources too) by planWalk (nearest by path), a pile under its step count
         │                                                 dropped and planned again (5 searches max); then the tombstone with anything that decays first (by planWalk while hostiles are in the room);
         │                                                 beside it pickup, or withdraw a tombstone's largest stack; a target with no walk to it is skipped 20 ticks. Nothing to take: with a load
         │                                                 and nothing left in the room (not merely out of reach), done; else wait in the room out of every ring (averseHold), 50 ticks (memory.vwait), then done;
         │                                                 home after a trip with the room in sight and empty: done. A pick that found loot but no walk is retried every 5 ticks. after(): swamp hop, else idleNom outside home
         ├─ Pup @register                  (job.pup.ts)    the smallest Wolf, [ATTACK, MOVE] from the nearest spawn; suppress.ts suppressPup (same missions): with no hostiles in the room and tenemies >= 50, while the micros, pups, coyotes and wolves (eggs included) deal less than the enemies' hits / 500 + their heal power (boosts counted) a tick, one egg per 100 ticks: a pup, then a Coyote (job.coyote.ts: Wolf with memory.size ATTACK + MOVE pairs) with size = ceil(shortfall / 3 / ATTACK_POWER), then a second sized to the whole remaining shortfall (sizes capped by the largest spawn room; three at most); armed hostiles are left to the guard and wolf ramp
         ├─ Wickone @register              (job.wickone.ts) AssaultOne's fighter (12 Nov 2026): Wicktwo on 2 TOUGH, 25 MOVE, 18 RANGED_ATTACK, 5 HEAL (5220): one tower's 600 lands
         │                                                 as 180 on the two XGHO2 TOUGH, under the 240 the five XLHO2 heals restore. Nothing else of its own.
         ├─ Wickthree @register            (job.wickthree.ts) AssaultThree's fighter (1 Nov 2026): Wicktwo on 6 TOUGH, 10 MOVE, 21 RANGED_ATTACK, 13 HEAL (6960; the 50-part cap, so
         │                                                 not the 22 RANGED_ATTACK asked for) with static boosts() = XZHO2 on the MOVE first (nearSpawn) then Wicktwo's, and
         │                                                 spawnNearLabs = true. Nothing else of its own.
         ├─ Wicktwo @register              (job.wicktwo.ts) [boosts: with none on yet it takes none until every wanted one is ready in its lab (mineral and energy), renewing at a spawn of the room meanwhile (renewWait; renewCreep strips boosts, so a boosted wick never renews; a boost with no lab to claim falls back to taking them as they come), 12 Nov 2026] AssaultTwo's fighter and the wick family's base (31 Oct 2026): fixed 4 TOUGH, 25 MOVE, 12 RANGED_ATTACK, 9 HEAL (5340) from the home room (readySpawn;
         │                                                 with the subclass's spawnNearLabs a home spawn with a lab within 2 when any has, and spawnDirections() (read by spawn.ts
         │                                                 runSpawns) steps the hatchling out beside the lab holding or claimed for its first boost),
         │                                                 priority 3. start(): escape() first: in a foreign room in safe mode (every action of ours but moving is blocked there,
         │                                                 healing included) with a hostile tower, a PathFinder step toward the nearest exit over the Rewalker matrix; then at home with a wanted boost missing (XGHO2 on TOUGH, XLHO2 on HEAL, XKHO2 on RANGED_ATTACK when the mission's
         │                                                 boostRanged is on; the subclass's static boosts(ranged) in the order taken) -> boost(): a MOVE boost heading the missing list is
         │                                                 asked for alone (requestBoost(boost, nearSpawn): struct.lab.ts picks the free lab nearest a spawn) until it is on; else
         │                                                 room.requestBoost for each missing one every tick and boostCreep at a lab holding enough mineral
         │                                                 and energy for the bare parts, waiting beside the first lab otherwise; mission.recycling -> recycleAt(originSpawn); mode attack
         │                                                 (and not manual) -> attack(): walk into the target room; there, the mission's targets() clear the own-target ids; a working melee
         │                                                 within 2 is fled to 3 (idleFlee); the walk goes to targets()[0] (range 1; beside a structure target reposition(): of the tiles
         │                                                 within 1 of it we could stand on (standable: inside the edge, no wall, no obstacle or hostile rampart, no other creep) the one
         │                                                 with the highest massDamage(pos), moved to when it is equal to or higher than from here, nearest of equals; equal tiles may
         │                                                 be traded tick by tick, by design) else ownTarget(): the kept creep (creepId) while in the
         │                                                 room, else the militant with the least hits + rampart hits (coverHits), else the kept structure (structId), else the structure
         │                                                 with the least hits (structures(): not ours, hits > 0, no road/controller/lair/portal/power bank/core; containers only once nothing
         │                                                 else stands); nothing -> hold within 3 of the mission flag; any other mode -> stage(): engage a militant in the staging room,
         │                                                 else wait within 5 of the staging flag. after(): fire() the ladder (listed target in range 3; else nearest militant not under a
         │                                                 rampart over 10k, active first; an adjacent focus is mass-attacked when massDamage() >= a shot; else mass when it beats a shot
         │                                                 at the weakest structure in range, else that shot; outside the target room militants only; while a hostile tower stands the
         │                                                 spawns are spared: never the focus or the weakest, and no mass attack with a spawn within 3, since the trial rooms popped safe
         │                                                 mode the tick their spawn was hit), then healSelf while a tower with
         │                                                 energy is in the room and we are whole, else heal.ts healIdle with overheal while an enemy creep is within 3.
         │   └─ Ballerina @register        (job.ballerina.ts) Wicktwo on the Crow body with wantedBoosts() = []: laid by AssaultTwo once the target is tower-free.
         │   └─ Coredrillone @register     (job.coredrillone.ts) InvaderCoreOne's fighter (12 Nov 2026): Coredrillthree on 4 TOUGH, 25 MOVE, 15 RANGED_ATTACK, 6 HEAL (5040) with
         │                                                 XGHO2, XLHO2 and XKHO2 (600 a shot; one tower's 600 lands as 180, under the 288 healed), no MOVE boost and no spawn beside the
         │                                                 labs. Two drills on the Wickone body (2 TOUGH, 5 HEAL) died on the spot: the pre-heal went by the tower's energy, the core refilled
         │                                                 the empty tower and it fired the same tick, and one unhealed shot broke the TOUGH for good; the wicks and drills now pre-heal
         │                                                 while a tower stands at all, and four TOUGH hold a second shot (13 Nov 2026). afterCore() decides every tick: the mission lists a target -> wreck() (memory.retire = false), else recycleAt(originSpawn).
         │   └─ Coredrillthree @register   (job.coredrillthree.ts) InvaderCoreThree's fighter (5 Nov 2026): Wickthree with every boost (wantedBoosts() = boosts(true)). start(): core gone ->
         │                                                 afterCore(): memory.retire decided once (ticksToLive > 500): recycleAt(originSpawn), else wreck(): beside the mission's first
         │                                                 target, else the nearest rampart (goal, a TStruct), Wicktwo.reposition around it; bare at home -> boost(); else onto the
         │                                                 mission's spot (movePos range 0). after(): fireDrill(): an armed enemy beside us not under a rampart over 10k -> mass attack;
         │                                                 the core within 3 -> rangedAttack (lands on its rampart first); wrecking -> mass attack while massDamage() > 0; else
         │                                                 idleRanged(): the nearest enemy creep within 3, armed first. Heals as the wick (self every tick only while the core stands).
         ├─ Corecleaner @register          (job.corecleaner.ts) InvaderCoreThree's dismantler (5 Nov 2026): fixed 25 WORK, 25 MOVE (3750, 1250 hits a tick) from the home room (readySpawn),
         │                                                 priority 3. Core standing -> approach(): the walk to the spot is planned at range 1 and walked at range 40 (Rewalker.walkingTo:
         │                                                 a stored walk to the same destination is never replanned for a new range; a walk with no steps left is planned again at 1), so it
         │                                                 stops one tile inside the core's room on the path that leads in; with no drill in the room, or once a tower has hit it (the room's event log; memory.backoff), it backs out toward home; a tile in a keeper's reach is walked on from.
         │                                                 Core gone -> clean(): the mission's targets() in order; none: the rampart beside it with the fewest hits; none beside:
         │                                                 Rewalker.planWalk over every rampart; no ramparts: the towers; nothing: suicide. target is a TStruct; never a container.
         ├─ Coresweeper @register          (job.coresweeper.ts) InvaderCoreThree's hauler (5 Nov 2026): CARRY, MOVE x 25 (2500) from the home room (readySpawn). pick(): of the mission's
         │                                                 openLoot() the resource with the highest swipeworth.unitValue, the nearer holder on a tie; energy only once nothing else is
         │                                                 left (the mission's lootLeft() false; then only by a sweeper already in the room) or within coreDist + 50 ticks of life; one withdraw or pickup a tick. Full, or loaded under coreDist +
         │                                                 15 ticks: unloadHome (dropAt the controller with no store), latched. Empty at home under 2 x coreDist, or empty anywhere
         │                                                 under coreDist + 15: suicide. Nothing open: with a load and accessEta() > coreDist, home with it; else wait within 2 of the spot. No loot left: unload, then recycleAt(originSpawn).
         │   └─ Crow @register             (job.crow.ts)   Capture's fighter: fixed 25 MOVE, 24 RANGED_ATTACK, 1 HEAL (5100, Crow.power = 240) from the home room's spawns only (the daemon
         │                                                 waits for the energy); decide(): retreat (to the staging flag, range 2, not home) when hurt as Guard, else in staging mode stage():
         │                                                 walk to within 2 of the staging flag (the staging room without one) and wait, chasing nothing (shots and heals within reach are
         │                                                 Guard.after's opportunistic pass; potshots() leaves Source Keepers out, the staging room being a keeper room);
         │                                                 in attack mode Guard.decide with hold() at range 3 of the mission flag in the target room instead of the room centre
         │   └─ Mini @register             (job.mini.ts)   Guard on the fixed 'mini' body [RANGED_ATTACK, MOVE, MOVE, HEAL], still via "close"
         │   └─ Raven @register            (job.raven.ts)  Guard with no HEAL, RaidPolice's backup: memory.size RANGED_ATTACK + MOVE pairs, TOUGH from spare capacity; heals nobody, retreats to the mission's healer in the room, else home
         │   └─ Toxic @register            (job.toxic.ts)  bait-and-trap skirmisher on the 'mini' body via "close", spawned by Once, or by Swipe for a guarded route
         │                                                 room (the egg's memory.troom names the room to fight in, targetRoom; else the mission's); mode machine in
         │                                                 memory.tmode: travel (start) -> bait (hold range 5 from the nearest hostile, idleFlee when
         │                                                 closer; memory.tstill counts ticks at full health with no flee or damage while the nearest hostile
         │                                                 holds its tile (memory.tfoe), 10 closes to 4, 20 to 3) -> trap (within 2 of an exit with a hostile within 5: stand on the tile just inside
         │                                                 the nearest exit and shoot; back to bait past range 7) ; heal once every RANGED_ATTACK is gone (out by the nearest exit, then idleFlee to
         │                                                 range 5 from every exit tile and hostile, sit until full, then travel); harass with no hostiles (engage assaulters, heal friendlies,
         │                                                 hold within 5 of the room centre (RoomIntel.centerPos, cached in Memory.rooms[x].intel.center). Guard.after() fires
         │                                                 and heals opportunistically in every mode
         ├─ Reserver @register             (job.reserver.ts) port of role.reserver.ts; @task reserve, body 'reserver' via "close"
         ├─ Upkeep   @register             (job.upkeep.ts) JobCreep, not JobRole: ClaimedRemote's controller keeper, WORK, CARRY, MOVE, MOVE from the
         │                                                 mission's spawn room, else home, else nearest; harvest until full, upgrade until empty
         │                                                 (memory.upspend); a dry room: spend what is aboard, else a container, else wait at the source
         ├─ Claimer  @register             (job.claimer.ts) port of role.claimer.ts for Startup; body 'claimer' ([MOVE, CLAIM]) via "remote";
         │                                                 @task claim: claimController, or attackController when someone else owns it; idles once `my`
         ├─ Immortan @register             (job.immortan.ts) Season 11 reactor reserver; body 'immortan' ([MOVE x5, CARRY, CLAIM], full speed on swamps) via "close", walks to the sector core,
         │                                                  @task reserve calls creep.claimReactor(reactor) at range 1 (needs a CLAIM part) whenever it is not ours, or every tick
         │                                                  while a hostile creep with a live CLAIM part is in the room; logs each new return code;
         │                                                  steps off a tile holding >= 10 thorium to a clean one beside the reactor; with the CARRY part
         │                                                  feeds any thorium aboard to the reactor while it holds < 980 and tops up to 9 from a tombstone or
         │                                                  ruin within reach while carrying less; a pile (pickup takes up to 50) only if it fits under 9,
         │                                                  or when empty with the reactor at <= 900 so the lot goes straight in
         ├─ Warboy   @register             (job.warboy.ts) Season 11 thorium runner; fixed RCL6 body 9 WORK / 9 CARRY / 18 MOVE (2250 energy, 450 carry) from a "home" spawn with that much energy;
         │                                                init() every tick first: a ranged non-keeper hostile within 4 -> idleFlee to 5, the running task dropped for the tick (start() re-picks it next tick); Warrunner inherits it;
         │                                                gathers until full, or ticksToLive < 3 x (planned walk to the reactor + 50), or the visible reactor's fuel has fallen to that walk time (within 25 ticks; further below it cannot land in time so it keeps filling), the walk PathFinder-planned from the harvest tile (memoized per tile) and 3 the aging rate of a loaded creep: @task scavenge dropped/tombstone/ruin thorium in its room first,
         │                                                then @task harvest (home thorium mineral); then deliver (transfers whatever fits each tick, only while reactor.my, waits otherwise)
         │                                                and back to gathering; a partial load is delivered when nothing is left to gather; never suicides
         │   └─ Warrunner @register        (job.warrunner.ts) Warboy without WORK: [CARRY, MOVE] x 9 alternating (900 energy, the same 450 load; damage costs capacity and speed together) from a "home" spawn; @task load withdraws
         │                                                what fits from the home terminal (planTravel from beside it), but only once our visible reactor will have room for the full load at landing (store - planned walk + 450 <= 1000), idling within 2 of the terminal until then (at home and too old for the loaded walk, @task retire puts any thorium back in the terminal and recycles at the nearest spawn), then Warboy's deliver/scavenge/leave-early rules;
         │                                                a partial load goes when the terminal runs dry; empty with an empty terminal it waits within 2 of the terminal
         ├─ Cleanup   @register            (job.cleanup.ts)  Thormine teardown sweeper, `cleanupBody(energyAvailable)` = energyDef CARRY,CARRY,MOVE interleaved up to 50 parts from the mission room's spawn (waits for >= 300 energy, so never under 2 groups); moves energy into the
         │                                                terminal from the first non-empty tier: dropped -> tombstones/ruins -> storage/container/link -> towers (only while the room's
         │                                                spawn energy < 300) -> extensions (never the spawn: its 1/tick trickle would keep the sweep going for ever); nothing left: recycleCreep at
         │                                                the spawn when the refund (body cost x life left) is >= 300, else suicide (a dropped refund pile would restart the sweep). looseEnergy(room) (same tiers) is what the mission sizes and ends the phase by
         ├─ Thoreater @register            (job.thoreater.ts) Season 11 thorium miner for Thormine; energyDef body 2 WORK : 1 CARRY, one MOVE per two parts, from a spawn in the
         │                                                mission room with >= 650 energy (RCL6: 14 WORK / 7 CARRY / 11 MOVE); @task harvest the room's thorium mineral only while
         │                                                the next intent (active WORK x HARVEST_MINERAL_POWER) fits in the store, whatever fills it (energy handed over by another creep included), so nothing
         │                                                spills on the tile; @task deposit the whole store (thorium first, until empty) into the
         │                                                room terminal when full for the next intent, when anything but thorium is aboard, or ticksToLive < 3 x (PathFinder walk from the harvest tile to the terminal + 20),
         │                                                3 the aging of a creep carrying 100+ thorium; the walk is memoized per tile in memory.travel;
         │                                                too old for another loaded walk and empty it waits within 2 of the terminal; mineral mined out (mineralAmount 0)
         │                                                and store empty: @task recycle at the nearest spawn in the room (suicide with none); after(): idleNomType(thorium) while it fits
         └─ Srcer   @registerAs("asrc"), @registerAs("bsrc")  priority 8, body 'srcer' (job.srcer.ts)
```

## RaidPolice (`src/ms.raidpolice.ts`, `src/objecthack.ts`, `src/roomhack.ts`)

`RaidPolice <home>` (6 Dec 2026) defends every live `Farm`, `GrowFarm`,
`Remote` and `ClaimedRemote` homed at `<home>` (not the home room itself)
with one guard force that moves between them. While it runs, those
missions' `defend()` stands down (`Farm.policed`, `defense.standDown`:
an event under way ends and its unhatched eggs go) and `Remote` lays no
decoy scout; their micro, pup and invader-core wolf stay.

**How raids come.** The public backend (`screeps/backend-local`
`lib/cronjobs.js` `genInvaders`, a cron every 5 minutes of wall time) raids
a room when its sources' `invaderHarvested` sum (the engine adds every
harvest, `processor/intents/creeps/harvest.js`) reaches the room's
`invaderGoal` and no Invader is in it, with a stronghold in the sector; the
raid comes in at a random exit not into a room a player owns or reserves;
then the counters go to 0 and a new goal is drawn, 100k x 0.7-1.3 (one time
in 10 doubled or zeroed). A room under RCL4 or unowned gets the small
bodies: one smallMelee (2 TOUGH, 5 MOVE, RANGED_ATTACK, WORK, ATTACK,
1,000 hits) 90% of the time, else 2-5 of smallMelee/smallRanged (2 TOUGH,
5 MOVE, 3 RANGED_ATTACK)/smallHealer (5 MOVE, 5 HEAL), each boosted (KO,
UH, ZH, LO, GO) half the time. Measured on shardSeason (Dec 2026): two-source
remotes raided every ~5.4k ticks, one-source every ~11k, goals 78k-116k.

**Reading the counters.** Neither field is in the game API.
`objecthack.invaderHarvested(sourceId)` and `roomhack.invaderGoal(room)`
use `markethack`'s trick: a getter on `Object.prototype` under a private
Symbol fires when the engine looks the Symbol up on one of its raw tables.
`Source.prototype.energy` (every `defineGameObjectProperties` getter) does
`runtimeData.roomObjects[this.id]`; `StructureNuker.prototype.launchNuke`
does `runtimeData.rooms[this.room.name]` before any other check. Each
module installs its getter once at load; a call arms it with the id or room
name, triggers the engine on a fake object, and the getter reads that one
field, keeps the number and throws, which stops the engine function (no
intent is ever set). Nothing keeps the table or an object from it, not even
for the tick: stored raw tables have caused long garbage collections. Both
throw when the getter did not fire, when the id or room is not in the table
(out of sight), or when the field is not a number.

**Prediction.** Every 5 ticks each covered room in sight is read
(`memory.watch[room]`: `h` the harvested sum, `t` the tick, `goal`,
`rate` a 600-tick moving average of the harvest a tick seeded with the regen rate, `reset` the last
tick the sum dropped, `err` why the read failed); a room out of sight keeps
its last reading. ETA = (goal - h) / rate - (now - t), the rate never under
a quarter of the sources' regen nor over it. The raid comes at the
backend's next cron after that, up to ~110 ticks later at 2.7 s a tick.

**Target** (`memory.target`, the mission's `roomName`): the current one
while an armed non-keeper creep is in it (blind: `armedAt` within 200);
else the covered room with one, nearest by route (Invaders and players'
harassers alike); else, once the current one has been clear 20 ticks (at
once when another room's raid is due within the walk there + 100), the
room raided next, the current one kept while its own ETA is within 300 of
that (rooms over 600 ticks past their ETA rank last: something we do not
see holds them back). A room whose read throws has no prediction; with no
predictions the police answer armed creeps only.

**Creeps** (only for a need):
- predicted raid in the target: lead = a guard's spawn time + 50 a room of
  route from home + 25 + 100 spare. A scout (vision, and the decoy of
  `Scout.shadow`) at ETA <= lead + 100, then guards for 60 dps (one boosted
  smallMelee: 80 x 0.75) at ETA <= lead; nothing once the ETA is over 600
  ticks past due;
- armed creeps in the target: guards for `defense.needAt(threat, 1)` at
  once (the last need seen while blind), and a scout when it has none
  (vision, and the decoy Remote no longer lays while policed).

Guards are `Guard` eggs with `memory.size` (sized spawn from home), the
remainder's level, 3 at least and the home's largest at most. Only the
first fighter is a guard (it heals): what it leaves short is answered by
`Raven` eggs (`job.raven.ts`, the guard's logic on a body with no HEAL: a
level is one RANGED_ATTACK and one MOVE, 200 energy, with TOUGH from what
the room's capacity has left), sized the same way, 4 fighters at most. A
home of 800 capacity so answers one Invader with a level 1 guard and a
level 4 raven (50 damage a tick for 1,360 energy), where four level 1
guards (40) did not and nothing was laid. With the raid in sight and the ready guards short of the need while
more are coming they leave and wait at the border (`memory.gather`,
`JobCreep.gatherHold`); when one guard and three ravens of the largest could not answer, nothing is
laid and they wait outside for 1500 ticks or until the room is clear
(`memory.hold`). Without a need
the unhatched guard eggs go; living guards walk on to the next target and
wait there. `defense.ts` never recruits a RaidPolice guard.

`status()`: `target:<room> (why) guards:n dps:ready+pending [hold] [gathering]`
and per covered room `harvested/goal rate eta [ARMED]` or why it has no
prediction.

## Bait (`src/ms.bait.ts`, `src/baitquest.ts`)

`Bait <room> <home> <power creep>` has a power creep with PWR_SHIELD
(PWR_FORTIFY and PWR_GENERATE_OPS used when it has them) draw the fire of
`<room>`'s armed hostiles. The mission lays no eggs: it stamps the creep
every tick (`MyPowerCreep.recruit`, so `Furiosa` and other missions stand
back), spawns it at `<home>`'s power spawn while unspawned and runs the
quest. Its header in `baitquest.ts` is the full rule set; in short:

- Targets: hostile creeps in the room with an active ATTACK or
  RANGED_ATTACK part, not keepers, not allies. Reach 3 (ranged) or 1
  (melee only); the bait range is one more.
- Before power is enabled she has no shield: from the room next door she
  does not go in while a target is seen there (`entryHold`), and in the
  room she walks back out when one shows up before she stands beside the
  controller.
- In the room: enable power at the controller first; with no target, wait
  on a free tile near the centre (no road, off the edges, not beside the
  controller, a source or the mineral); with targets out of reach, walk to
  the nearest tile at the bait range of the nearest target that no target
  reaches; within 2 of the nearest target's reach and shields known to be
  free (`baitq.free`), PWR_SHIELD at once and wait in it (the early shield:
  cast only once reached, the rampart stands a tick late and that shot is
  hers); reached and unshielded, PWR_SHIELD (else step out of reach);
  shielded, hop to a neighbouring tile just out of every target's reach
  each time the shield power is ready (toward the target until 12 Nov 2026:
  that walked a ranger keeping its range back to the room's edge) and the
  exposure when they close in again (one tick, budgeted two) keeps her
  over the floor; pinned (no tile out of reach beside her that a shield can
  stand on: a target at its full reach, the room's edge behind her) and
  the shield on its last tick, a sidestep to a neighbouring tile that has
  one, no worse under fire (the shot it costs is the one a shield renewed
  in place costs; she lost 170 hits per shield standing at W5N3's 23,2);
  else PWR_FORTIFY a damaged shield. GENERATE_OPS when no
  other power went out.
- The engine charges PWR_SHIELD no energy (POWER_INFO lists 100); the quest
  carries 300 energy and 300 ops until its first shield proves it free
  (`baitq.free`), then 500 ops and no energy.
- Trips: renew (newroomquest's `renewBelow` budget, at `<home>`, or at a
  power bank nearer than home, see "Renewing at a power bank"; never a
  bank while a heal or reload trip or a pause has her going home); heal
  under the floor (half her hits, or the targets' damage for ten ticks plus
  0.6 of a tick for each tile to the exit toward home, what the leapfrog
  out was measured to cost, so she can leave under fire; counted to the
  nearest exit until 13 Nov 2026, when a trip latched at 3940 hits 34 tiles
  from the home-side exit was down to 1900 with ten tiles to go) at
  `<home>` under its towers until 95%; reload when under one shield's
  energy while shields cost energy (at `<home>` when out of ops too, else
  at the nearest room of ours holding 300). Out of ops alone she stays
  (since 12 Nov 2026): the shield holds unfortified, GENERATE_OPS pays for
  a fortify per 5 ops, and the ops load is taken whenever a renew or heal
  trip has her home. Leaving with a target close (within 2 of its
  reach) she leapfrogs out (`leaveUnderFire`): in her shield until the
  shield power is ready, then a hop along a path to the exit toward
  home (planned once in the room with the tiles in the targets' reach dear, then kept: a fresh search each hop changed sides of a wall as the ranger followed, and she hopped back and forth; redone only when its next step is in reach and it is 50 ticks old), and the
  next shield there; while that step is in reach, only on the shield's
  last tick and where the fire is no worse. Until 13 Nov 2026 she re-shielded where she
  stood while under twice her floor, which mid-room is always: a heal trip
  held her at W5N3's 22,22 for 470 ticks, a shot per shield.
- The route watch (`routewatch.ts`, `Startup` and `Swipe`) reads the
  quest's stamps: `baitq.at` (the quest ran for the room: no toxic is laid
  for it) and `baitq.on` (she is in the room, powers working, no trip or
  pause: she counts as its decoy, so the hold lifts and the gate opens
  while every guard is 10 or more from the civilians' crossing and nearer
  her than the crossing by 3). On a trip home the hold is back.
- `pause()` = go home and wait there; `resume()` lifts it (and a
  wind-down). `windDown()` walks the creep home, drops the stamp and kills
  the mission. `status()`: the quest's status, hits, ttl and the totals
  (shields, fortifies, hops, ops, damage taken, ticks baited, trips).

## Kraken (`src/ms.kraken.ts`, `src/metakraken.ts`)

`Kraken <room> [home]` builds the figure `team.ts` `teamKraken` only ever
drew, out of constructed walls. The mission's flag (named `Kraken`, else
`Kraken1`, ...: `pickFlagName` adopts a flag of that name in the room that
no other Kraken mission claims, whether its flag exists yet or not; any
colour but genesis orange, service purple, team blue and child grey, which
FlagService removes from a flag with no parent) marks the top left corner
of the 19 x 22 mask.

- `plan()`: the first time, and whenever the flag stands on another tile
  than the meta's anchor, `Meta_kraken.make` plans a wall (level 2: walls
  need RCL2) on every mask tile except terrain walls, tiles within 1 of the
  room's edge, tiles within 1 of a source, mineral or the controller, and
  tiles another planned meta claims (roads included). Needs the room in
  view. The old plan's wall tiles the new one does not use go on
  `memory.raze`.
- `raze()`: 10 old tiles a tick, our wall site removed and the wall
  destroyed (the room must be ours and free of hostile creeps, since
  `destroy()` answers `ERR_BUSY` while one stands there; a tile refused
  that way is tried again); a tile another meta plans a wall on is
  skipped.
- The walls are sited by the room's own upkeep (`MetaManager.run`, three
  sites at a time, walls ahead of containers and roads in its order) and
  kept at 1000 hits (`Meta_kraken.maxHits` = `MAXHITS.Mid`). The meta has
  priority -1, the lowest in the room. `Meta_kraken.findSite` remembers a
  pass that found nothing to place for 100 ticks, so a finished figure
  costs no lookups, and never answers a blocker, so the upkeep destroys
  nothing for a wall.
- `staff()`: `nJobs(Graffiti, 1)` while the room is ours at RCL2+, holds no
  armed hostile, and `left()` (planned walls missing or under 1000 hits,
  counted every 20 ticks; a wall-less tile under another structure, which
  `findSite` never sites, is not counted, nor is a sealed wall) is not zero.
- `seal()`: which planned wall tiles no creep can get within build range
  (3) of, by a flood from the room's exits over terrain and obstacle
  structures (`entrances.ts` `walkableFromExits`), redone when the room's
  structure count changes and every 500 ticks. The figure's inside opens
  only through the gaps of its top row; in W4N1 the terrain bay above the
  flag's 14,4 closes those, so once the shell stood 34 walls in the middle
  of the head were out of reach, 28 of them under 1000 hits (15 at the 1
  hit a new wall has). The meta is told (`Meta_kraken.setSealed`, on the
  heap), answers `MAXHITS.Skip` for them so no repairer picks one, and the
  mission counts them in `sealed`, not `left`. Until this (12 Nov 2026) the
  graffiti was kept alive for them for good and, the repair pick choosing
  the worst walls first, never mended the reachable ones either.
- A flag removed or taken out of the room changes nothing. `windDown()`
  removes the meta and its sites; the walls stay. `show = true` (persisted)
  draws the plan every tick.

`status()`: `flag:Kraken@14,4 walls:192/215 terrain:23 edge:0 kept:0 claimed:0 left:n`,
plus `sealed:n` (walls short of their hits that nobody can reach), `raze:n` while clearing and `rcl:1<2` / `room-not-ours` while it waits.

## Registration and lookup

- `process.register(klass)` stores `klass` in a module-level `Map` under
  `klass.name`. `Service.spawn("GlobalRespawn")` looks up the first word of the
  command; if missing it tries `require("ms." + name)` (`getOrImport`).
- `mycreep.register(klass)` stores under `klass.name.toLowerCase()`;
  `registerAs("asrc")` stores under an explicit name. A creep's role is
  `_.words(name)[0].toLowerCase()`, so creep `asrc3` resolves to `Srcer` and
  `startup0` to `Startup`.
- `getMyCreep(name)` caches wrapper instances in a `Map`; `unget(name)` drops
  one when the creep dies. Unknown roles fall back to a bare `MyCreep` and log
  `Missing Role!`.

## Scheduling a mission

```js
// From the game console. scheduleService is a global wrapper around Service.schedule
// (main.ts) and works; require('process').Service.schedule(...) is the long form.
scheduleService('GlobalRespawn')
scheduleService('Hub W25S7')         // args[1]=owned room; GlobalRespawn without startups, from the room's own spawns
scheduleService('Swipe W5N8 W6N8')   // args[1]=target, args[2]=home
scheduleService('Farm W5N8 W6N8')    // args[1]=farm room, args[2]=home (drop) room
scheduleService('Farm W5N8 W6N8 W7N8')  // optional args[3]=the only room its creeps spawn from (no fallback; eggs wait)
scheduleService('Reactor W6N8')      // args[1]=home room; mission works on that sector's core (W5N5)
scheduleService('Reactor W6N8 2')    // optional args[2]=cap on warboys
scheduleService('ReactorDepot W25S7')  // args[1]=home room; Reactor fed by warrunners from the home terminal once it holds one warrunner load (450) of thorium, until empty; held (nothing laid) while off
scheduleService('ReactorDepot W25S7 2')  // optional args[2]=cap on warrunners
getService('ReactorDepot W25S7').pause()  // Reactor and subclasses: lay nothing at all, purge eggs, shepherd the living; Memory.missions[x].held survives resets
getService('ReactorDepot W25S7').resume() // clears the hold; status() shows `held` while paused
getService('Capture W25S5').pause()      // no crow or scout eggs, purge eggs, keep flags and crows; resume() undoes it (ReactorDepot did both for its core as thorium ran out and returned, until 1 Nov 2026) this way (`paused:<n>` is the invader-core pause)
scheduleService('Thormine W26S8')    // args[1]=owned room with thorium, extractor and terminal; miners fill the terminal, terminal ships to W25S7
scheduleService('Thormine W26S8 W22S7')  // optional args[2]=room to ship the thorium to instead
scheduleService('Remote W5N8 W6N8')  // args[1]=remote room, args[2]=home; scout + held reservation (phase 1)
scheduleService('Remote W5N8 W6N8 W7N8')  // optional args[3]=the only room its creeps spawn from (as Farm; idles `spawn-not-ready` while it has no spawn)
scheduleService('PaveAll W5N8')      // a paver every 1400 ticks (two while 20+ planned road tiles are unbuilt) until the room has none of our sites (Remote/Startup schedule these)
scheduleService('SkFarm W25S6 W25S7')  // args[1]=keeper room, args[2]=home (spawns); one Skhunter and one Skvulture, each one egg per 1450 ticks
scheduleService('Capture W25S5')     // args[1]=target room; home (RCL7+, nearest) and staging (next room back) are picked on the first run; Capture/staging_Capture flags mark the target centre and the staging spot
scheduleService('Raze W27S4 W27S5')  // args[1]=room to clear, args[2]=home (spawns nearest it); one Razer, winds down when it decommissions
scheduleService('StealReactor W15S5')  // args[1]=a sector's core; one Usurper at a time walks from the nearest spawning room to claim its reactor, no matter what
scheduleService('CoreMiner W5N5 W3N4')  // args[1]=sector centre room, args[2]=home; scout + one prospector on the mineral while the room has no hostile creep or invader core; status() shows the mineral, clear/HOSTILE and home's stock
scheduleService('Loot W24S6 W25S7')  // args[1]=beaten stronghold room, args[2]=home (spawns); canopeners open the containers, a looter empties them, winds down when all are empty
scheduleService('InvaderCore W4N6 W3N4')  // args[1]=stronghold room, args[2]=home (spawns and labs; the nearest spawning room when left out); evolves into InvaderCoreThree for a level 3 core
scheduleService('Nidoran W23S4')     // args[1]=seed room (its reserver/owner is the target player unless args[2] names one); paired Chaos dismantlers rotate through the player's reserved rooms within 2 hops
scheduleService('Once Scout W5N8')   // args[1]=job class, args[2]=room; one creep, then winds down
scheduleService('Once Toxic W25S5 3')  // optional args[3]=count: that many creeps one after another (memory.laid), then winds down
scheduleService('Xfer W27S4 W29S4')    // args[1]=room to fill, args[2]=room to take energy from (home), optional args[3]=fedexes (default 2); getService(...).takeitall = true drains the storage to 0
scheduleService('XferStartup W24S7 W26S8')   // same arguments; lays fedexes only while W24S7's storage holds less energy than W26S8's (nothing without a storage there), winds down once W24S7 has a terminal
scheduleService('Always Mini W28S4')   // args[1]=job class, args[2]=room; one creep per lifetime for good (optional args[3]=per lifetime); windDown() stops it
scheduleService('LabPlan E6N7')      // args[1]=room; the labs' product chooser; getService('LabPlan E6N7').split('GO', 500) splits GO down to 500 first (split(null) cancels)
scheduleService('LabCentral')        // no args; one lab task a room toward goal (default 'GH2O') from the pooled stock, and the share declarations that feed it; needs Balance; Hub's ctrlBoosts = 'GH2O' lets the focus room's ctrl use it
scheduleService('Trader')            // no args; market trader: paper fills per band variant (vg15, vg10) in Memory.trader.sim; getService('Trader').live('vg15', 1.2e9) deals that variant for real (floor halts it; resume(); live(null) stops); traderReport(), traderReport('live', 25), traderWatch(), reset(); rules via stockRules()/stockRule(); the pricer's suspects()/blacklist() apply
scheduleService('Furiosa')           // power creep Furiosa; picks a home power spawn room into Memory.furiosa.home
scheduleService('McDuck')            // power creep McDuck (PowerCreepService); a McDuck flag pins the home, an operate_McDuck flag runs the operate quest in its room
scheduleService('FactoryPlan W3N4')  // args[1]=room; the factory's product chooser, orders for the Hub's shovel
scheduleService('LabPlan E6N7')      // args[1]=room; the labs' product chooser; getService('LabPlan E6N7').split('GO', 500) splits GO down to 500 first (split(null) cancels), .splits = false forbids the automatic splits
scheduleService('Balance'); getService('Balance').addRooms('W26S8', 'W25S7')  // no args; rooms via addRoom/addRooms/removeRoom (Memory.balance.rooms); thorium to W25S7 (setThoriumRoom), RCL<8 minerals to the nearest RCL8 room, base minerals to a 10k floor among RCL8 rooms, then the fullest terminal sends half the energy gap to the emptiest when the gap is >= 5k (not while a concentration focus stands: focus(), concentrate = false); stocks() for the base minerals per RCL8 room
```

`schedule` = `spawn` + push the command onto `Memory.scheduler.services`, which
`Service.boot()` replays on every global reset. Both are idempotent: a command
that is already live returns the existing instance and is not pushed twice
(`boot()` also dedupes the list). That is why `GlobalRespawn` is
alive with no constructor call anywhere in the code. `Service.getType(cmd)`
returns the live instance. `kill()` removes the name from
`Memory.scheduler.services` and the services map and sets `dead`, so `runAll`
drops it from the run table on the next tick. Living creeps are then never run
again (nothing outside the mission calls `mycreep.run()`), and eggs left in
`Memory.creeps` still spawn. Prefer `windDown()` for a clean exit.

## Evolving a mission into another command

```js
getService('Farm W25S8 W26S8').evolve('Farm W25S8 W25S7')
```

`Mission.evolve(cmd)` schedules `cmd` (idempotent; a live instance is reused),
`donateAll`s its eggs, hatches and creeps to it (`donateRole` per role) (each creep's
`memory.mission` is repointed), merges the `paceCreeps` timers (`memory.when`),
then `kill()`s the old mission and deletes `Memory.missions[old]`. Nothing is
purged, so no creep is lost. Only the base `MissionMemory` moves: a subclass
with extra state should override `evolve`; `Remote.evolve` calls
`removeMetas()` first so the old plan and its sites go, and the new Remote
replans against its own home on its next visible run. The target may be a different mission class; the creeps keep their
jobs and simply resolve `this.mission` to the new instance. `GrowFarm` calls
it on itself (into a `Remote` on the same arguments) when its home room grows.

## Winding down a mission

```js
require('process').Service.getType('Swipe W5N8 W6N8').windDown()
```

`windDown()` sets `Memory.missions[name].windDown`, which survives resets.
While it is set `Mission.run()` skips the normal path and runs `runWindDown()`:

1. `purgeEggs`: every egg that is not yet spawning is deleted from
   `Memory.creeps` (so the `SpawnDaemon` never sees it); one already spawning
   is moved to `hatch`.
2. `spawnHatches` and `runCreeps` continue as usual, so living creeps keep
   working until they die of age.
3. `watchTombs` records, per living creep, the tick its tombstone would decay
   (`body.length * TOMBSTONE_DECAY_PER_PART`) in `Memory.missions[name].tombs`;
   `expireTombs` drops entries once that tick passes, or once a visible
   tombstone for that creep has decayed.
4. When `eggs`, `hatch`, `creeps` and `tombs` are all empty the mission calls
   `kill()`, deletes `Memory.missions[name]`, and returns `"kill"`.

`Process.status()` returns the one-line summary `lsProcess()`/`statusServices()`
show via `Process.toString()` = `name [status()]` (`process|daemon|scheduled|transient`, `row:<priority>`, `dead`). `Mission.status()` appends `windDown` and
`tombs:` while winding down, then `eggs: hatch: creeps:` counts. A subclass
that wants more should call `super.status()` and append to the result.

The three shipped missions check `this.windingDown` first thing in `run()` and
skip straight to `super.run()`, so they lay no eggs while winding down. A new
`Mission` subclass should do the same.

## Mission lifecycle

`Memory.missions[name] = { eggs: string[], hatch: string[], creeps: string[] }`

1. **Lay** (`layEgg(role)`): pick a free name via `findName(role)` (`role` plus the
   lowest free integer), push to `eggs`, and create
   `Memory.creeps[name] = { laid, cpu: 0, mission, home: "egg", birth, nest: "egg" }`.
2. **Spawn** (`SpawnDaemon.runSpawns` in `spawn.ts`, `late` row): collect all
   `Memory.creeps` with `nest === "egg"`, sort by `MyCreep.priority` desc then
   age (500-tick buckets), skip hibernating eggs, call `mycreep.spawn(spawns)`
   for `[spawn, body]`, and `spawnCreep` when the room can afford it. Energy
   already committed to earlier eggs in the same room is subtracted. On success
   `nest = spawn.name`, `home = room.name`. `energyStructures` comes from
   `room.strat.spawnEnergy()` (metastruct ordering).
3. **Hatch** (`hatchEggs`): once `Game.creeps[name]` exists the name moves from
   `eggs` to `hatch`. Eggs whose `nest` was mutated are reset with a "Stuck egg"
   log. `mycreep.eggRun()` runs each tick while waiting (no-op for jobs).
4. **Born** (`spawnHatches`): when `!spawning`, the name moves to `creeps`.
5. **Run** (`runCreeps`): `mycreep.run()` every tick. Returns `false` when the
   creep is gone; then `Memory.creeps[name]` is deleted and the wrapper dropped.

### Population helpers on `Mission`

- `nCreeps(role, n, life=1500)`: keep total remaining TTL (creeps + hatches +
  eggs) above `(n-1)*life` plus spawn lag. With `n=1` the replacement is laid as
  the last creep dies. Never more than one unhatched egg per role at a time
  (`hasEgg`), so `n=2` from nothing lays the second egg only after the first
  hatches.
- `nJobs(ctor, n, life=1500)`: `nCreeps(ctor.name.toLowerCase(), n, life)`.
- `donate(ctor, other)` / `donateRole(role, other)` / `donateAll(other)`: move
  one role's, or every role's, eggs, hatches and creeps to mission `other`,
  repointing each creep's `memory.mission`; return the moved names.
- `paceNJobs(ctor, n, life=1500)` / `paceNCreeps(role, n, life)`: `n` of the
  role at a time, paced. The rate is `life / (n+1)` (Oct 2026; was `life / n`)
  so a replacement is laid before the oldest dies, and the head count is
  capped as `nCreeps` caps it: nothing is laid while creeps + hatches + eggs
  of the role already number `n`, so an early death is replaced at the next
  rate tick and nothing is doubled. Below 1 it is the duty cycle `nCreeps`
  uses (`paceCreeps(role, life / n)`, no cap); `n <= 0` lays nothing (`Farm`
  farmers, `Startup` pioneers).
- `paceCreeps(role, rate)` / `paceJobs(ctor, rate)`: port of `team.ts
  paceRole`. Lays at most one egg per `rate` ticks (tracked in
  `memory.when[role]`), never while one is unhatched, and does not replace a
  creep that dies early. Rates below `kMinPaceRate` (100) are clamped up to
  it; non-positive or non-finite rates lay nothing. Use it for spawning that
  should stop the moment the trigger goes away (`Farm.suppressInvaderCore`,
  `Farm.reserve`) or when the target is a rate rather than a head count
  (`Farm` farmers: `1500 / nFarmers`).
- `nCreeps`/`nJobs` accept fractional `n` (TTL-based; 1.5 averages 1.5 creeps).
  Below 1 they delegate to `paceCreeps(role, life / n)`, a duty cycle. `n <= 0`
  lays nothing.
- `hasEgg(role)`, `hasRole(role)`, `roleCreeps/roleHatches/roleEggs(role)`.
- `getRoomName(alias)`: `""` = mission room, a room-name string passes through;
  subclasses add aliases (`Swipe` maps `"home"` to `args[2]`; `Farm` maps
  `"spawn"` to its optional `args[3]`). A non-null `"spawn"` pins every
  `JobRole.stratSpawn` job and `Scout` of the mission to that room's spawns.
- The three rooms (Oct 2026): every mission has a target (`roomName`), a
  home and a spawn room. `homeRoomName` is `getRoomName("home")` else the
  target; `spawnRoomName` is `getRoomName("spawn")` else the home;
  `hasHomeRoom`/`hasSpawnRoom` say whether the mission named one. Jobs
  that pin only when told to call `JobCreep.spawnRoomSpawns(spawns)`: the
  spawn room's spawns when named, else null and their own distance pick
  (`Bulldozer.spawn` -> `dozerSpawn(pinned || spawns, home, !!pinned)`).

## GlobalRespawn (`src/ms.globalrespawn.ts`)

Room = `Game.spawns.Home.room`, or the first spawn's room when no spawn is named `Home`, or with no spawn at all the first room of ours (so the creeps that can rebuild a lost spawn are still run); throws only with neither. Scheduled by main.ts `autoBootstrap` on a fresh world. Each tick:

```
if no creeps at all:              nJobs(Reboot, 1)        # emergency: body sized from energyAvailable
nCreeps('startup', max(1, 6-rcl)) # 5 at RCL1 down to 1 at RCL5+; none once a storage stands (2 Dec 2026)
  || srcers('asrc') || srcers('bsrc')   # from the first tick where the meta is planned: WORK WORK MOVE at 300 capacity, drop-mining; a bigger one is laid when the capacity allows one more WORK than the one alive (pool full), and the small one suicides when it has hatched (1 Dec 2026)
  || (haulable(room) && nCreeps('hauler', storage ? 2 : 4))   # a storage, or a container with energy (1 Dec 2026); built from the whole capacity under 800, and with the pool full and no store they carry to the ctrl creep (role.hauler.ts feedCtrl)
from RCL2: a worker once capacity is 550, a ctrl once haulable(room); if storage: nJobs(Hub, 1)
nJobs(Upgrader, Upgrader.want(room))   # 0 at RCL8 / no storage / < 100k, else storage energy / 100k (150k = 1.5); laid last (priority -1)
super.run(); return "critical"
```

The `||` chain lays at most one of startup/bsrc/asrc/hauler per tick. `asrc`/
`bsrc` need `Meta_asrc`/`Meta_bsrc` metastructures to find their source
([metastruct.md](metastruct.md)); `Hub.spawn` returns no spawn until a `hub`
spot exists.

## Hub (`src/ms.hub.ts`)

`"Hub <room>"`, the same loop for any other owned room, minus the startup line:

```
if room invisible or controller not ours: paced log; super.run(); return "normal"
if no creeps at all:              nJobs(Reboot, 1)
(ecap >= 550 ? nCreeps('bsrc',1) || nCreeps('asrc',1) : youngSrcer('asrc') || youngSrcer('bsrc')) || nCreeps('hauler', nHaulers()); upsizeSrcer per role (4 Dec 2026: small drop miners under 550, replaced as the capacity grows)
  # nHaulers = min(3, 1 + floor(max(0, dropped energy - 1000) / 2000)); constants at the top of ms.hub.ts
nJobs(Worker, 1); nJobs(Ctrl, 1); if storage: nJobs(Hub, 1)
nJobs(Upgrader, Upgrader.want(room)); nJobs(CtrlHauler, CtrlHauler.want(mission))
nJobs(Upgrader, Upgrader.want(room))   # 0 at RCL8 / no storage / < 100k, else storage energy / 100k (150k = 1.5); laid last (priority -1)
super.run(); return "critical"
```

Every job spawns "local" (nearest spawns by route distance), so the room's own
spawn once it has one; `Reboot.spawn` prefers the mission room's spawns for the
same reason. Before the room has a spawn the `Startup` mission's pioneers carry
it, so both missions can run side by side until `Startup` winds down at RCL4.
The mission class is `Hub` in the process registry and the job class is `Hub`
in the creep registry; `nJobs(HubJob, 1)` still lays `hub<n>` eggs because
`nJobs` uses the constructor's runtime name. `status()` appends `rcl:<level>`,
the dropped energy and the current hauler target.

## Boost pad (`src/optboost.ts`, 13 Nov 2026)

A room booted without a hub (W5N1 first) boosts its upgrading creeps at a
pad: the boot meta `Meta_boost` (`metaboot.ts`, placed with
`placeBoost(genesis)`; [metastruct.md](metastruct.md)) plans one lab, the
terminal, the second tower and roads. A boost stays on until the creep dies:
a boosted creep is never renewed and nothing unboosts
([boost-mechanics.md](boost-mechanics.md)).
`Startup`'s `boost` switch writes the room's config,
`Memory.rooms[x].optboost = { res, roles, n? }`; a room without one
behaves as before (every function below returns at once).

- `runPad(room)` (Startup, every tick): `labs.managed = true` (runLabs never
  calls autoReactAll; a one- or two-lab room never reacts anyway), the boost
  lab claimed for `res` (`lab.boost`, 15-tick claim, so the Chemist fills it
  to 2400 of the mineral from the terminal, else the storage, and keeps its
  energy over 1000).
- `optBoostTake(job, role)`: a creep of a configured role in the room with
  no boost on it and more than 1400 ticks to live (`kBoostTTL`) walks to the
  boost lab and is boosted when the lab holds `LAB_BOOST_MINERAL` and
  `LAB_BOOST_ENERGY` for every part the boost applies to (WORK for XGH2O);
  otherwise it just works (no waiting on a fill). `memory.obgo` keeps the
  trip going once started while the lab still holds enough.
- `optBoost(job, role, take = true)` = `optBoostTake` with `take`, else
  nothing (a started trip dropped): `Upgrader` and `Ctrl` call it first
  thing. `Ctrl` passes `take` = its mission's `ctrlBoost(room)` (`Hub`:
  RCL7 and under; `Thorhub`: never; a mission without the method,
  `GlobalRespawn`, `Once`: never), so the config's `ctrl` only permits and
  the mission decides.
  `Pioneer` runs its renew, then `optBoostTake`. A creep with any boosted
  part is never renewed (`Pioneer.renewing` and `idleImmortal` refuse it):
  a boosted pioneer takes neither the arrival renew nor the one under 250
  ticks to live (`kRenewBelow`) and works on to its end, so one boosted
  after its arrival renew lives that one boosted life and dies. A renew
  cut short (the spawn's own work comes first once the pioneer is back
  over 250) leaves it
  under `kBoostTTL` and unboosted; while the boost waits for it
  (`optBoostWaits`: role configured, no boost, the lab stocked for its
  parts) `Pioneer.renewing` takes the renew up again `kRetry` (100) ticks
  later instead of waiting for the next low (13 Nov 2026).
- In a pad room the labs are no energy source: `taskRecharge` (creep.carry.ts)
  and `Ctrl.pickSource` skip them.
- Energy bought or shared lands in the terminal, and the room has no hub
  creep: on the startup plan the terminal's energy band is 10k / 15k
  (`terminal.energyBand`, struct.terminal.ts) instead of 50k / 60k, so
  haulers do not park energy in it, the Chemist carries what is over the
  band to the storage, and recharging creeps leave the terminal its last
  10k for the cost of its deals and sends.

## MyCreep.run() and Task2

```
run():  if creep gone -> return false
        init() -> false drops memory.task2         # per-tick hook; false = the task in flight is wrong now
        up to 3 times: ret = runTask()            # replays memory.task2 {name, args, id?}
                       if ret === "start": delete task2; ret = start()
                       loop while ret in {"again","start"}
        after(); return true
```

`Task2Ret = "again" | "start" | "wait" | false`. `init()` runs every tick
before the task resumes: per-tick guards and intents live there (a flee, a
swing at an adjacent enemy, mode tracking), and a job without task locks can
keep all its per-tick logic there with `start()` returning `"wait"`, run
through `perTick(step)` so a step that answers `"again"`/`"start"` (a walk
that arrives) gets its next pass the same tick, as `start()` would (3 passes
at most, `kPasses`; `run()` itself goes through `perTick` too); Skvulture was the first moved this way (`decide()`, as Crow names it), then Skhunter (`swing()` for the intents, then `decide()`), Sktrucker (Looter with it) and Harvester (Skharvester with it); Fedex `donate` is the first method on the fixed `@task` (15 Oct 2026), its retreat and flee in `init()` with a `fleeing` flag the task honours. It
returns `false` (honoured since 14 Oct 2026) to drop the task in flight when
the situation changed, so `start()` decides afresh this tick; a flee is not
that (the task should resume afterwards, see Warboy's `fleeing` flag). A
method decorated with `@task` (mycreep.ts) records its name and JSON-cloned
args in `memory.task2` on first call so the next tick resumes it without
re-deciding. The first argument
that is a game object (has a string `id`) is stored as its id with `task.id`
set to its 1-based position; `runTask` swaps `Game.getObjectById(...)` back in
and returns `"start"` when the object is gone. Users: `Swiper.dropRange`,
`Wolf.fight`, `Wolf.retreat`, `Reserver.reserve`.

Default `start()` (MyCreep and JobRole) is `this.c.run(); this.c.after();
return "wait"`, which hands control to the legacy prototype role dispatch
([creep-roles.md](creep-roles.md)). This bridge is what lets the 2017 role
mixins run under the 2022 mission system.

After `after()`, `run()` calls `sharePull()` for a job whose `pullsShare()`
is true (Worker, Upgrader, Ctrl; Dec 2026): on a tick it worked, at most
half full, it takes a third of the gap (both counted at `nextEnergy`:
the store less this tick's work and transfer intents) from the adjacent creep whose `shareable` is true and that
holds over 12 x the giver's WORK parts more energy, as that creep's
transfer. `shareable` is false on MyCreep; Worker, Upgrader, Srcer,
Spawnminer, Harvester (Skharvester with it) and Paver answer true while
their transfer slot is free. Details in [creep-roles.md](creep-roles.md),
"Energy sharing".

## Adding a new job

1. Create `src/job.foo.ts` with `@register export class Foo extends JobRole` (or
   `JobCreep` for fully new behaviour).
2. Implement `spawn(spawns): [StructureSpawn|null, BodyPartConstant[]]`. For a
   `JobRole`, `this.localSpawn(spawns, eggMem)` runs `spawnold.buildBody` with
   `eggMem.body` defaulting to the role name; that name must be a `case` in
   `buildBody` ([spawning.md](spawning.md)).
3. Either rely on an existing `roleFoo()` prototype method, or override
   `start()` with Task2 logic.
4. Import the module from `main.ts` (or from the mission that uses it) so the
   decorator runs; then call `this.nJobs(Foo, n)` from a mission.

## Renewing at a power bank (`renewbank.ts`, 13 Nov 2026)

`PowerCreep.renew` takes a power bank as well as a power spawn. Banks stand
in highway rooms, which are often nearer the room a power creep works in
than its power spawn (W5N0 is next door to W5N1; W3N4's power spawn is five
rooms off, through psy372's W5N3). Everything that sends a power creep to
renew asks `MyPowerCreep.renewDue(spawnRoom, below)` (`below` = its own
ticks-to-live threshold for the trip to the power spawn) and then calls
`runRenew(spawnRoom)`: the newroom quest (operator), the bait quest, the
`Furiosa` service and `Startup`'s recruit.

- **Window.** The search runs from `below + 2 x route rooms x 50 + 150`
  ticks to live, every tick, the walk home included.
- **Candidates.** The highway rooms within the trip's route distance of
  the room she is in (linear, at most 8), never the power spawn's room.
- **Intel first.** A candidate whose intel holds a bank (`intel.power`:
  tile, amount, decay tick, hits) counts when its route distance is under
  the trip's (a bank as far as home is no shorter a trip, and home has
  towers and ops), it had full hits when seen (one being cracked is gone
  soon, with armed creeps round it), it outlasts her arrival by 100 ticks
  and she can still afford it (below). Nearest wins. A winner seen over 100
  ticks ago is observed again first (`theRadar.observeNow`).
- **Then the radar.** With no bank in the intel, one candidate a tick, the
  one seen longest ago and over 100 ticks ago, is asked for
  (`theRadar.observe`); the next search reads what the observer saw.
- **Budget.** A bank can be gone on arrival, and the power spawn must then
  still be in reach: she sets out once ticks to live are under `(rooms to
  the bank + rooms from the bank to the power spawn) x 50 + 300` and
  commits (`Memory.powerCreeps[name].rbank = {room, xy, exp, home}`). The
  price is a renew some hundred ticks earlier than the trip home.
- **On the way.** The bank's room is observed every 10 ticks. The bank
  gone, an armed creep in its room before she is in it, or its decay tick
  passed: the commitment is dropped (logged) and the caller's own
  threshold decides again. The quests end a trip that was for a bank
  (`startq.rb` / `baitq.rb`) unless the walk home is due by then.
- **Vetoes.** The operator with under 100 ops aboard while the home stores
  hold ops renews at home (the only place she gets more than she
  generates); the bait with a heal or reload trip on, or paused, too.
- `idleRenew` renews at a bank she happens to stand beside as well.
- Console: `bankReport(here, spawnRoom)` on the `renewbank` module lists
  the banks known, the ticks to live she would set out under for each,
  and how many highway rooms are stale.
