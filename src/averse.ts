// Combat aversion, the creep side (15 Nov 2026). The Rewalker half is
// WalkOptions.averse (Rewalker.ts, "combat aversion"): an averse walk plans
// on a matrix that closes the tiles a threat hits and prices the rings
// round them. This module is what a job calls every tick, ahead of its own
// decisions, so the creep never walks into reach of an armed hostile:
//
//   averseStep(me, spec)   within `flee` of a threat (ranged 4, melee 2):
//                          drop the stored walk and take one step of a
//                          PathFinder flee to `fleeTo` (6, 4) on the stiff
//                          matrices: "flee", the move is taken (the job may
//                          still pick up or withdraw, but must not walk).
//                          Within `replan` (5, 3): drop the stored walk:
//                          "replan", the job picks its target again (a
//                          planWalk on this tick's averse matrix). Else null.
//   averseHold(me, spec)   for a job whose target is not viable (inside a
//                          ring): step out of every ring (one past `soft`,
//                          7 and 5) and wait there. True when it moved or
//                          tried to; false when already outside.
//   averseViable(pos, ...) whether an averse walk can end within range of
//                          pos now (Rewalker.averseViable).
//
// A job opts in with walkOptions() returning { averse: spec }, so every walk
// it takes (moveTarget, moveRoom, unloadHome, recycleAt) plans averse, and
// calls averseStep first thing in its per-tick logic. Vulture
// (job.vulture.ts) and Skvulture (job.skvulture.ts) do.
//
// averseReport(name) on the console: the creep's threats, band, matrix key
// and target.
import { AverseSpec, defaultRewalker } from "Rewalker";
import { getMyCreep } from "mycreep";
import type { MyCreep } from "mycreep";

const rewalker = defaultRewalker();

export type AverseAct = "flee" | "replan" | null;

// The creep's ignoreSK (memory.rewalksk folded in): the flee search plans
// on the same keeper layer as the creep's walks.
function ignoreSK(me: MyCreep): boolean {
    return !!me.walkOpts()?.ignoreSK;
}

// One step of a flee search (Rewalker.fleeWalk), the move recorded as the
// tick's move intent. Nothing when the move slot is taken or the creep is
// tired.
function fleeStep(me: MyCreep, spec: AverseSpec, out: boolean) {
    const c = me.c;
    delete c.memory._walk;
    if (!me.intents.canMove() || c.fatigue > 0) return;
    const ret = rewalker.fleeWalk(c, spec, ignoreSK(me), out);
    if (ret > 0) me.intents.setMove(ret as DirectionConstant);
    else me.dlog("averse flee", out ? "out" : "", "failed", ret);
}

export function averseStep(me: MyCreep, spec: AverseSpec): AverseAct {
    const c = me.c;
    if (!c) return null;
    if (rewalker.inThreatBand(c.pos, spec.keepers, "flee")) {
        fleeStep(me, spec, false);
        return "flee";
    }
    if (rewalker.inThreatBand(c.pos, spec.keepers, "replan")) {
        delete c.memory._walk;
        return "replan";
    }
    return null;
}

export function averseHold(me: MyCreep, spec: AverseSpec): boolean {
    const c = me.c;
    if (!c || !rewalker.inThreatBand(c.pos, spec.keepers, "soft")) return false;
    fleeStep(me, spec, true);
    return true;
}

export function averseViable(pos: RoomPosition, range: number, spec: AverseSpec): boolean {
    return rewalker.averseViable({ pos, range }, spec);
}

// Console: what an averse creep sees this tick. Read-only.
export function averseReport(name: string): string {
    const me = getMyCreep(name);
    const c = me?.c;
    if (!c) return `${name}: no creep`;
    const opts = me.walkOpts();
    const spec = opts?.averse;
    if (!spec) return `${name}: not averse`;
    const pos = c.pos;
    const threats = rewalker.threats(pos.roomName, spec.keepers);
    const near = _.sortBy(threats, t => pos.getRangeTo(t.creep))
        .slice(0, 3).map(t => `${t.creep.owner.username}:${t.ranged ? "R" : "M"}@${pos.getRangeTo(t.creep)}`);
    const band = (["block", "flee", "replan", "soft"] as const).find(b => rewalker.inThreatBand(pos, spec.keepers, b)) || "-";
    const mode = rewalker.inThreatBand(pos, spec.keepers, "block") ? "flee" : "avert";
    const key = rewalker.matrixKeyFor(pos.roomName, { ignoreSK: !!opts?.ignoreSK, averse: mode, keepers: spec.keepers });
    const mem = c.memory;
    const target = mem.vid ? Game.getObjectById(mem.vid) : null;
    const tgt = target ? `${mem.vkind}@${target.pos.x},${target.pos.y} viable:${averseViable(target.pos, 1, spec)}` : "none";
    const dest = rewalker.walkDest(c);
    const walk = dest ? `${dest.roomName}:${dest.x},${dest.y}/${rewalker.walkSteps(c)}` : "none";
    return `${name} ${pos} keepers:${spec.keepers} threats:${threats.length}[${near.join(" ")}] band:${band}` +
        ` key:${key} target:${tgt} walk:${walk}`;
}
