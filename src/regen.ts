// Sources under PWR_REGEN_SOURCE (an operator's startup quest,
// startupquest.ts): what a regenerated source yields, so its miner can be
// sized to take it. A level 2 regen adds 100 energy every 15 ticks to the
// 10 a tick of a 3000 source: 16.7 a tick, which six WORK (12 a tick) leave
// a third of in the ground. In W5N1 (12 Nov 2026) the first regens gained
// about 2 energy a tick a source for that reason.

// A regen level seen on a source counts this long after its effect was last
// seen: an effect lapses for a few ticks between casts, and a body is sized
// on one tick.
const kRemember = 600;
const seen = new Map<string, { lvl: number, at: number }>();

// The PWR_REGEN_SOURCE level the source runs under (seen within kRemember
// ticks; the memo is on the heap, so after a global reset only a running
// effect counts), 0 for none.
export function regenLevel(src: Source): number {
    const effect = _.find(src.effects || [], e => e.effect === PWR_REGEN_SOURCE) as { level?: number } | undefined;
    if (effect?.level) {
        seen.set(src.id, { lvl: effect.level, at: Game.time });
        return effect.level;
    }
    const old = seen.get(src.id);
    if (!old) return 0;
    if (old.at + kRemember > Game.time) return old.lvl;
    seen.delete(src.id);
    return 0;
}

// Energy a tick the source yields under that regen level.
export function sourceIncome(src: Source, lvl = regenLevel(src)): number {
    const info = POWER_INFO[PWR_REGEN_SOURCE] as { effect: number[], period: number };
    const extra = lvl > 0 ? (info.effect[lvl - 1] || 0) / info.period : 0;
    return src.energyCapacity / ENERGY_REGEN_TIME + extra;
}

// WORK parts that take all of it.
export function sourceWork(src: Source, lvl = regenLevel(src)): number {
    return Math.ceil(sourceIncome(src, lvl) / HARVEST_POWER);
}
