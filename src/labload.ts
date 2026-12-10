// Lab telemetry: how much of the time a room's reacting labs work, and
// why not when they do not.
//
// struct.lab.ts runLabs (forward and reverse) calls noteLab() once a tick
// for every outer lab (orderedLabs from index 2: the labs that run the
// reaction; the two central ones only hold reagents) with what the lab did:
//
//   busy     reacted this tick, or on cooldown from a reaction
//   boost    claimed for a boost (left out of the load)
//   noplan   the room has no reaction chosen (or the lab is planned for none)
//   nostock  a central lab is short and the room's stores hold none either
//   haul     a central lab is short while the stores hold the reagent
//            (reverse: the outer lab is short of the compound)
//   inwrong  a central lab holds another mineral (waits for a drain)
//   drain    the lab itself holds another mineral
//   full     no room for the product (reverse: a central lab is full)
//   cap      an autoReactAll room's 10k ceiling
//   stagger  could react, held back by runLabs' one or two a tick
//   err      the intent failed
//
// Load = busy / (all - boost) lab-ticks: 1 means every reacting lab went
// from one cooldown straight into the next. haul, inwrong, drain and full
// are the Chemist's to fix; `nochem` counts the lab-ticks of those with no
// chemist creep in the room. noteMade() counts the units reacted (or
// split, keyed `-GO`).
//
// Memory.labload[room]: the live kWindow-tick window `n` and a fifo `old`
// of the last kKeep closed ones (oldest first), integers only.
// labLoads() on the console prints the table.

const kWindow = 500;
const kKeep = 5;

export type LabWhy = "busy" | "boost" | "noplan" | "nostock" | "haul" | "inwrong" | "drain" | "full" | "cap" | "stagger" | "err";

interface Win {
    // Lab-ticks by reason.
    r: { [why: string]: number }
    // Units made, by product (`-GO`: units of GO split).
    m?: { [res: string]: number }
    // Lab-ticks waiting on the Chemist with none in the room.
    nochem?: number
}

interface LabLoadMem {
    epoch: number
    n: Win
    old: Win[]
}

declare global {
    interface Memory {
        labload?: { [room: string]: LabLoadMem }
    }
}

const kChemistWhy: LabWhy[] = ["haul", "inwrong", "drain", "full"];

function getMem(roomName: string): LabLoadMem {
    const all = Memory.labload = Memory.labload || {};
    const epoch = Math.floor(Game.time / kWindow);
    let mem = all[roomName];
    if (!mem) mem = all[roomName] = { epoch, n: { r: {} }, old: [] };
    if (mem.epoch !== epoch) {
        mem.old.push(mem.n);
        while (mem.old.length > kKeep) mem.old.shift();
        mem.n = { r: {} };
        mem.epoch = epoch;
    }
    return mem;
}

function hasChemist(room: Room): boolean {
    const tick = room.tick as { labChemist?: boolean };
    if (tick.labChemist === undefined) {
        tick.labChemist = _.any(room.find(FIND_MY_CREEPS), c => c.name.startsWith("chemist"));
    }
    return tick.labChemist;
}

// One outer lab's tick.
export function noteLab(room: Room, why: LabWhy) {
    const win = getMem(room.name).n;
    win.r[why] = (win.r[why] || 0) + 1;
    if (_.contains(kChemistWhy, why) && !hasChemist(room)) win.nochem = (win.nochem || 0) + 1;
}

// `n` units of `res` reacted (reverse: `-res`, n units of it split).
export function noteMade(room: Room, res: string, n: number) {
    const win = getMem(room.name).n;
    const m = win.m = win.m || {};
    m[res] = (m[res] || 0) + n;
}

// What the room's storage and terminal hold of `res`.
export function labStock(room: Room, res: ResourceConstant | null | undefined): number {
    if (!res) return 0;
    return (room.storage?.store[res] || 0) + (room.terminal?.store[res] || 0);
}

function sumWins(wins: Win[]): Win {
    const out: Win = { r: {}, m: {}, nochem: 0 };
    for (const w of wins) {
        for (const k in w.r) out.r[k] = (out.r[k] || 0) + w.r[k];
        for (const k in w.m || {}) out.m![k] = (out.m![k] || 0) + w.m![k];
        out.nochem! += w.nochem || 0;
    }
    return out;
}

// Lab-ticks that count toward the load: everything but boost claims.
function ticksOf(w: Win): number {
    return _.sum(w.r) - (w.r.boost || 0);
}

// busy / counted lab-ticks, or null with nothing counted.
function loadOf(w: Win): number | null {
    const t = ticksOf(w);
    return t ? (w.r.busy || 0) / t : null;
}

// Fraction of the room's reacting-lab ticks spent reacting or cooling
// down: the live window, and with `all` the kept windows too. Null when
// nothing was recorded.
export function labLoad(roomName: string, all = true): number | null {
    const mem = Memory.labload?.[roomName];
    if (!mem) return null;
    return loadOf(sumWins(all ? [...mem.old, mem.n] : [mem.n]));
}

const pct = (v: number | null) => v === null ? "-" : `${Math.round(v * 100)}%`;

function line(label: string, w: Win): string {
    const t = ticksOf(w);
    const whys = _.sortBy(_.filter(_.keys(w.r), k => k !== "busy" && k !== "boost"), k => -w.r[k])
        .map(k => `${k} ${pct(t ? w.r[k] / t : null)}`);
    const made = _.map(w.m || {}, (n, res) => `${res}:${n}`);
    return `${label}: load ${pct(loadOf(w))} of ${t} lab-ticks` +
        (whys.length ? ` | idle: ${whys.join(", ")}` : "") +
        (w.nochem ? ` | no chemist ${pct(t ? w.nochem / t : null)}` : "") +
        (w.r.boost ? ` | boost claims ${w.r.boost}` : "") +
        (made.length ? ` | made ${made.join(" ")}` : "");
}

// Console table (global labLoads() in main.ts). Per room: every kept
// window together, then each window, oldest first, the live one last.
// labLoads(true) drops the windows.
export function report(brief = false): string {
    const all = Memory.labload || {};
    const lines: string[] = [];
    for (const roomName of _.keys(all).sort()) {
        const mem = all[roomName];
        if (!Game.rooms[roomName]?.controller?.my) {
            delete all[roomName];
            continue;
        }
        const wins = [...mem.old, mem.n];
        lines.push(line(`${roomName} (${wins.length} x ${kWindow})`, sumWins(wins)));
        if (brief) continue;
        wins.forEach((w, i) => {
            const start = (mem.epoch - (wins.length - 1 - i)) * kWindow;
            lines.push(line(`  t${start}`, w));
        });
    }
    return lines.join("\n") || "no lab telemetry yet";
}
