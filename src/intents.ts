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
// Energy: a work intent records the energy it will take from the store
// at the end of the tick (workEnergy; negative for a harvest, which adds),
// a transfer the energy it will move out (transferEnergy, 0 for another
// resource): MyCreep.nextEnergy reads them. workEnergyOf and
// transferEnergyOf work the amounts out as the engine's processors do.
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
    // Energy the work intent takes from the store (a harvest: minus what
    // it adds).
    workEnergy?: number;
    // Energy the transfer intent moves out.
    transferEnergy?: number;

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
    // `energy`: what the transfer moves out (transferEnergyOf).
    setTransfer(target: any, energy = 0) { this.transfer = target; this.transferEnergy = energy; }
    setPickup(resource: any) { this.pickup = resource; }
    setDrop(resource: any) { this.drop = resource; }
    setAttack(target: any) { this.melee = target; }
    setRange(target: any) { this.range = target; }
    // `energy`: what the work takes from the store (workEnergyOf); 0 for the
    // ones that neither take nor add energy (heal, dismantle, a mineral).
    setWork(target: any, energy = 0) { this.melee = this.range = target; this.workEnergy = energy; }
    setClaim(target: any) { this.claim = target; }

    set(kind: IntentKind, what: any) { (this as any)[kind] = what; }
}

export type EnergyWork = "build" | "repair" | "upgrade" | "harvest";

// The energy `c`'s work intent on `target` takes from its store at the end
// of the tick, as the engine's processors count it (WORK parts with hits;
// a boost raises the effect, not the cost): a build BUILD_POWER per part
// up to the site's progress left, a repair REPAIR_POWER x REPAIR_COST per
// part up to the hits missing, an upgrade UPGRADE_CONTROLLER_POWER per
// part (CONTROLLER_MAX_UPGRADE_PER_TICK at RCL8); never more than it holds.
// A harvest of a source is negative: what it adds (boosts counted), the
// source's energy at most.
export function workEnergyOf(c: Creep, action: EnergyWork, target: any): number {
    const work = c.getActiveBodyparts(WORK);
    const held = c.store.energy;
    switch (action) {
        case "build":
            return Math.max(0, Math.min(work * BUILD_POWER, target.progressTotal - target.progress, held));
        case "repair":
            return Math.max(0, Math.min(work * REPAIR_POWER * REPAIR_COST,
                Math.ceil((target.hitsMax - target.hits) * REPAIR_COST), held));
        case "upgrade": {
            const n = target.level === 8 ? Math.min(work, CONTROLLER_MAX_UPGRADE_PER_TICK) : work;
            return Math.min(n * UPGRADE_CONTROLLER_POWER, held);
        }
        case "harvest": {
            if (!(target instanceof Source)) return 0;
            let power = 0;
            for (const p of c.body) {
                if (p.type !== WORK || p.hits <= 0) continue;
                const boost = p.boost ? (BOOSTS[WORK] as any)[p.boost]?.harvest : undefined;
                power += HARVEST_POWER * (boost || 1);
            }
            return -Math.min(Math.floor(power), target.energy);
        }
    }
}

// The energy a transfer of `amount` of `res` from `c` to `target` moves:
// 0 for another resource; with no amount, what the engine sends (all it
// holds, up to the target's free room).
export function transferEnergyOf(c: AnyCreep, target: any, res: ResourceConstant, amount?: number): number {
    if (res !== RESOURCE_ENERGY) return 0;
    if (amount) return amount;
    const free = target?.store?.getFreeCapacity(RESOURCE_ENERGY) || 0;
    return Math.min(c.store.energy, free);
}
