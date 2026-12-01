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

## Still slow

- An extension is 3,000 energy: 550 capacity (five of them) is 15,000,
  about 1,500 ticks at 9-12 a tick. The miners grow with each extension
  (3 WORK at 350, 4 at 450, 5 at 550).
- Seven to nine startups share that income; several walk to the same
  small pile. Their upkeep is about 0.2 energy a tick each.
- The farm (E5N7) waits for 550 capacity: the farmer body needs it.
