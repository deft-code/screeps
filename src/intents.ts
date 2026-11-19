// Intents: what a creep has told the engine this tick, one record per creep
// per tick (a Creep's `tick.intents`, a MyPowerCreep's IntentLog). The
// convention (CLAUDE.md): check the slot before deciding on an action, so
// the target picking is skipped as well as the intent, and set it after a
// successful one. The checks are the can*() predicates, the records the
// set*() methods; nothing here refuses anything, the engine's own
// last-intent-wins rule stands when a caller skips the check.
//
// Slots and what shares them:
//   move       the direction the creep tried to step (setMove); a pulled
//              creep's is toward its puller, with `pulled` the puller's name
//   pull       name of the creep we pull this tick
//   withdraw, transfer, pickup, drop   the target or resource
//   melee      the adjacent-only actions: attack, heal (canAttack / setAttack)
//   range      rangedAttack, rangedMassAttack, rangedHeal (canRange / setRange)
//   melee+range  the work actions, which the engine allows one of a tick and
//              none while attacking: harvest, build, repair, dismantle,
//              upgradeController (canWork / setWork)
//   say, power, upgrade   the odd ones; set(kind, what) / has(kind)
//   claim      the CLAIM actions: attackController, claimController,
//              reserveController (canClaim / setClaim). They conflict with
//              nothing; the slot is there so a Declaimer told to fire by
//              several of its squad attacks once (job.declaimer.ts)
//
// Not tracked, since they conflict with nothing and a double issue is
// harmless: generateSafeMode, spawn, renew, enableRoom, suicide, signController,
// notifyWhenAttacked, cancelOrder, rename, delete.

export type IntentKind = "move" | "pull" | "pulled" | "withdraw" | "transfer" | "pickup" | "drop"
    | "melee" | "range" | "say" | "power" | "upgrade" | "claim";

export class Intents {
    move?: DirectionConstant;
    pull?: string;
    pulled?: string;
    withdraw?: any;
    transfer?: any;
    pickup?: any;
    drop?: any;
    melee?: any;
    range?: any;
    say?: string;
    power?: PowerConstant;
    upgrade?: any;
    claim?: any;

    // --- checks: is the slot free this tick? ---------------------------------------

    canMove(): boolean { return !this.move; }
    canWithdraw(): boolean { return !this.withdraw; }
    canTransfer(): boolean { return !this.transfer; }
    canPickup(): boolean { return !this.pickup; }
    canDrop(): boolean { return !this.drop; }
    // attack or heal
    canAttack(): boolean { return !this.melee; }
    // rangedAttack, rangedMassAttack or rangedHeal
    canRange(): boolean { return !this.range; }
    // the work actions: both slots free
    canWork(): boolean { return !this.melee && !this.range; }
    // attackController, claimController or reserveController
    canClaim(): boolean { return !this.claim; }

    has(kind: IntentKind): boolean { return !!this[kind]; }

    // --- records: after the engine took the intent -------------------------------------

    // The direction stepped.
    setMove(dir: DirectionConstant) { this.move = dir; }
    // Pulled by `puller`: the step is toward it, from `from`.
    setPulled(puller: Creep, from: RoomPosition) {
        this.move = from.getDirectionTo(puller.pos);
        this.pulled = puller.name;
    }
    setPull(pulled: Creep) { this.pull = pulled.name; }
    setWithdraw(target: any) { this.withdraw = target; }
    setTransfer(target: any) { this.transfer = target; }
    setPickup(resource: any) { this.pickup = resource; }
    setDrop(resource: any) { this.drop = resource; }
    setAttack(target: any) { this.melee = target; }
    setRange(target: any) { this.range = target; }
    setWork(target: any) { this.melee = this.range = target; }
    setClaim(target: any) { this.claim = target; }

    set(kind: IntentKind, what: any) { (this as any)[kind] = what; }
}
