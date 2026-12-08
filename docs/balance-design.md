# Terminal balancing and the lab idle ladder

Status: implemented 27 Oct 2026 (`ms.balance.ts`, `labplan.ts`); this doc is
the plan it was built from and the decisions taken. Monitoring notes at the
end.

## Goals

1. One service (`Balance`) moves both energy and minerals between every
   terminal we own, with no console-chosen "mineral room".
2. The RCL8 rooms (three of them in Season 11) each hold at least
   `kBaseFloor` (10k) of every base mineral (H, O, U, L, K, Z, X), fed by
   whichever RCL8 room holds the most of it.
3. Rooms below RCL8 (no labs) keep sending what they mine or loot to the
   nearest RCL8 room.
4. Thorium from every terminal goes to one room (the reactor depot's home),
   whatever else the rules say.
5. Every RCL8 room runs a `LabPlan` building XLHO2 and XGHO2 to 20k, and
   when its plan has nothing to make, an idle ladder keeps the labs busy on
   whatever is in stock.

## Balance: the rules, in order, per terminal off cooldown

Each tick every listed terminal that is off cooldown (and did not send this
tick) tries the first rule that applies; one send per terminal per cooldown.

1. **Thorium override.** Not the thorium room, holding 100+ thorium: send
   all of it to the thorium room (`Memory.balance.thorium` when set by
   `setThoriumRoom(room)`, else the home of the scheduled `ReactorDepot`,
   else `kThoriumRoom` W25S7). The Thormines ship their own thorium there
   too; a collision is one send, not two. The hub creep's terminal drain
   leaves thorium alone (`role.hub.ts`), since the depot reads it from the
   terminal only.
2. **Feeder rooms (RCL < 8).** Send one non-energy, non-thorium resource to
   the nearest RCL8 terminal in the list (`Game.map.getRoomLinearDistance`,
   first listed on a tie): the first resource the feeder holds 100+ of in its
   terminal and more of (terminal + storage, `Balance.stock`) than the
   destination room does, at most the gap. The gap keeps a Thorhub's own
   mineral (W29S7's U, 95k) from being pumped out forever while its hubminer
   keeps digging: the two rooms level instead.
3. **RCL8 sharing.** For each base mineral in turn: the RCL8 room holding
   the most of it (stock) is the donor; if it has more than `kBaseFloor` to
   spare (stock minus the floor, 100+) and 100+ in its terminal, it sends
   the RCL8 room holding the least, if that is under the floor,
   `min(terminal stock, spare, floor - receiver stock)`. Only the top holder
   donates, so two rooms never top up the same receiver in one tick.
4. **RCL8 boost levelling** (31 Oct 2026). Tried only when rule 3 found
   nothing. For each catalyzed boost (the ten tier-3 compounds, `kBoosts`)
   in turn: the RCL8 room holding the most of it (stock) is the donor; if
   its stock is at least twice the lowest RCL8 holder's and at least 300
   more, and it has 100+ in its terminal, it sends that holder a third of
   the difference (at most its terminal stock). The 300 gap makes the third
   at least the 100 a terminal can send; the ratio stops two near-equal
   rooms trading the lead back and forth; the third closes in over several
   cooldowns rather than swapping the lead in one send.

Shared by every rule (`ship`): the amount is capped by the destination's
free capacity and by what the sender's energy pays the fee on; under 100 it
is not sent; a partial send that would leave under 100 behind (a remainder
that could never ship by itself) becomes the whole lot when that fits and
the fee covers it, else the terminal holds until it can.

Then the **energy levelling** runs once: the fullest terminal off cooldown
that did not send this tick sends half the gap to the emptiest listed
terminal (on cooldown or not) when the gap is 5k+, as before. Until 27 Oct
2026 it waited for every terminal to be off cooldown, which the mineral
traffic would now starve.

## Energy concentration (7 Dec 2026)

`focus.ts`, `Balance.focusPass`. Spreading energy over every room gets
every room to its next RCL late; concentrating it gets one there early (an
RCL7 room's factory, Season 12's score), and the total upgraded, which is
GCL, is the same as long as the room receiving it can pour it into its
controller. The risk is the opposite: supporters coasting while the focus
banks what it cannot spend, so GCL falls. The rules below are built
around that.

- **Focus.** Among the listed terminals: the RCL6 room with the least
  controller progress left, else the RCL7 room with the least. Never an
  RCL8 room (15 a tick). No focus, or no other listed terminal the node
  network joins to it, and the concentration is off for the tick
  (`Memory.balance.focus` dropped, the levelling runs).
- **Supporters.** Every other listed terminal joined to the focus
  (`terminalConnected`). Each keeps its Hub's `reserve` (else kEnergyPer,
  100k) in storage + terminal, and at least Xfer's kHomeFloor (50k) +
  25k while a Startup, Xfer or XferStartup takes fedexes from its storage
  (a Startup with no home argument asked for its `homeName`). Over that is
  its surplus: from 5k up its hub creep fills the terminal to 10k + the
  surplus (50k at most; `focusFill`, the same rung as the creep's
  `fillTerminal`) and the terminal sends the focus the surplus, keeping 10k
  for its own fees and sales, the transfer fee paid out of the rest, never
  past the focus's full mark.
- **Full.** The focus is full once its storage holds its Hub's
  per-upgrader energy x kBankUpgraders (5): the most upgraders the Hub runs
  on a `reserve`, so more energy pours no faster. The storage alone, as
  `Upgrader.want` counts. Full, it takes nothing until its storage is one
  upgrader's worth under the mark (hysteresis).
- **Coasting.** The focus never coasts, whatever its own `coast` says. A
  supporter below RCL8 coasts while the focus takes energy, and while the
  focus is full until its own surplus reaches kSupportBank (100k): then it
  upgrades its own controller with what it banked (a short pause costs
  nothing, a long one would cost GCL). An RCL8 supporter keeps its own
  `coast`. The Hub reads this through `focusCoast` over its `coast`; a
  record older than 50 ticks (Balance not running) is ignored, and every
  Hub is back on its own `coast`.
- `concentrate = false` (persisted) turns it off; `focus()` prints the
  focus, its storage against the full mark and each supporter's keep,
  surplus, coasting and fill; `status()` and each Hub's `status()` show the
  role.

Watch GCL (`Game.gcl.progress`) per hour against the hours before: a fall
means the focus is full with supporters coasting (it should not last past
kSupportBank of their surplus), or the focus's spawn cannot lay its
upgraders.

## The share pass (13 Nov 2026)

Last in `run()`, over a second, independent set of terminals: the rooms
opted in to sharing (`Memory.balance.share[room]`, a declaration each). A
room only opted in is touched by this pass alone; rules 1-4 and the energy
levelling still see only `Memory.balance.rooms`.

A declaration says what a terminal wants kept (resource -> amount; the
stock counted is terminal + storage, plus a boost pad's lab for the room's
boost, `optboost.ts padStock`) and what it gives (`all`: anything above its
want, 0 for what it does not want; `{except: [...]}`; a list). Presets are
resolved from the market plans (`stockrules.ts` `ruleForPlan`, console
overrides included) every 100 ticks:

- `startup`: wants each resource the startup plan lists (energy, XGH2O) at
  its `stock` boundary, gives everything else it holds;
- `standard`: wants every ruled resource's `stock` (energy 50k, base
  minerals 6k, the used tier-3 boosts 3k, compounds 1k; the unused tier-3
  boosts have no `stock` and are wanted at 0), gives what it holds above.

Per terminal off cooldown that did not send this tick: the first resource
in its terminal (100+) that it gives and holds a surplus of; the opted-in
terminal furthest under its want of it (100+ short) gets min(deficit,
surplus), through `ship()` (energy: `affordable`, its fee paid from the
same store). One send per terminal. The last 20 sends are kept in
`Memory.balance.shared`.

`Startup` with `boost` set opts its room in (`startup`) once the room has a
terminal and its home (`standard`) when the home has no declaration yet;
winding down drops the room's declaration and leaves the home's. Nothing
moves unless `Balance` is scheduled.

Console: `getService('Balance').share(room, preset | decl)` (default preset:
the room's market plan), `unshare(room)`, `shares()` (each declaration
resolved, with stock/want per resource, and the last sends).

## LabPlan: every RCL8 room, plus the idle ladder

In Season 11 every RCL8 room ran a `LabPlan`, all on the default
plan (XLHO2 20k, XGHO2 20k; since 31 Oct 2026 XLHO2 10k, XGHO2 10k, XZHO2
1k, XKHO2 2k, a static ladder that new targets are appended to). The chooser
is unchanged for the plan: the first entry under quota whose chain has a
makeable step.

Since 13 Nov 2026 that hardcoded plan is gone as the default. A room's plan
is its console-edited one (`Memory.labplan[room].plan`, written by the
first `add`/`remove`/`setQuota`) when there is one, else derived from the
room's market plan every time it is read (`defaultPlan`): every lab product
whose rule has a `stock` boundary, quota = that boundary; XLHO2, XGHO2,
XZHO2, XKHO2 first in that order, then the rest by tier (tier 3, tier 2,
tier 1, G) and name. On the standard rules that is the seven used tier-3
products and G at 3000 and every compound at 1000. `reset()` returns to the
derived plan; `status()` says `plan[default (market plan)]` or
`plan[console]`. Rooms planned before then had the old default copied into
memory and keep it as a console plan until `reset()`. A room whose market
plan lists no lab product (startup) and has no console plan is left alone:
LabPlan neither sets `labs.managed` nor touches its labs.

When no entry has one (plan done, or blocked on stock), `idle()` climbs:

1. **Catalyze.** X and any tier-2 compound (UH2O, UHO2, KH2O, KHO2, LH2O,
   LHO2, ZH2O, ZHO2, GH2O, GHO2) both at 300+: make the catalyzed product of
   the tier-2 with the largest stock.
2. **Hydrate.** OH and any tier-1 compound (UH, UO, KH, KO, LH, LO, ZH, ZO,
   GH, GO) both at 300+: make the tier-2 of the tier-1 with the largest
   stock.
3. **OH.** O and H both at 300+ and OH under 2000: make OH.
4. **G.** ZK and UL both at 300+: make G.
5. Nothing: the labs are cleared and the Chemist drains them.

An idle choice has no quota and no hold: it is replaced the moment the
ladder answers differently, except that a running idle product whose
inputs are still at 300+ is kept while its rung is still the top one that
applies (so the labs do not hop between two tier-2s every 100 ticks).
Steps 2 and 3 alternate by design: 2 eats OH, 3 refills it to 2000.
`Memory.labplan[room].idle` marks an idle choice; `status()` shows the rung
in the reason, e.g. `labs:XZHO2 (idle: catalyzing ZHO2)`.

## Decisions taken

- The single "mineral room" (`setMineralRoom`, `Memory.balance.minerals`)
  is gone; the key is deleted on sight. The RCL8 floor and the feeder rule
  cover what it did.
- Only base minerals are shared among RCL8 rooms by the floor rule.
  Intermediate compounds stay where they were made; each room makes its
  own from the shared bases. The finished boosts are levelled (rule 4,
  since 31 Oct 2026) so a room that finished its plan first does not sit
  on all of a boost while a peer has none.
- The donor keeps the floor itself, so a scarce mineral (L: 13k in all, Oct
  2026) is shared only down to 10k in the donor. Sharing it evenly instead
  would leave every room under the 300 a reaction needs.
- Feeder sends keep the gap rule from 14 Oct 2026 rather than sending
  everything, for the hubminer reason above.
- The idle ladder runs whenever the plan has nothing makeable, not only
  when every quota is met: a plan blocked on a missing base mineral should
  not idle the labs.
- Catalysis picks the tier-2 with the largest stock, not plan order: the
  plan's own products are already at quota by then, and the largest stock
  keeps the labs on one product longest.
- Tier lists are explicit constants rather than derived from `Reactions`,
  so a reading of the ladder needs no table walk.

## Validation

- `getService('Balance').status()` lists every terminal with its RCL and
  the thorium room; `getService('Balance').stocks()` prints the base
  mineral stock per RCL8 room (the floor check at a glance);
  `getService('Balance').boosts()` the same for the catalyzed boosts (the
  levelling check). Rule 4's sends log as `levelling <boost>`.
- `getService('LabPlan X').status()` per RCL8 room: `labs:<product>` and the
  reason; `idle:` reasons name the rung.
- Watch the sends in the console log (`Balance sent ...`) and that W25S7's
  terminal drops back under the hub's 180k overfull mark as it donates.

## Open points

- Step 4 uses only ZK and UL already in stock; it does not make them from
  Z, K, U, L. The explicit plan does (for XGHO2's G).
- A feeder room's nearest RCL8 room is by linear distance only; the fee is
  the same for the tie cases we have (W29S7 to W26S8 or W27S4).
- The RCL8 floor never pulls a base mineral out of a feeder room directly;
  it reaches the RCL8 rooms through the feeder's nearest hub first.
