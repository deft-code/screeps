// Energy concentration (Dec 2026): Balance picks one room of its list, the
// focus, and the other terminals send it their energy above their own
// reserve, so one room climbs to its next RCL instead of every room
// crawling. The focus is the RCL6 room closest to RCL7 (least controller
// progress left), else the RCL7 room closest to RCL8; an RCL8 room is never
// one (its controller takes 15 a tick at most).
//
// While the focus takes energy its supporters below RCL8 coast (Hub.coasting:
// one small ctrl, no upgraders or ctrlhaulers) and their hub creeps fill
// their terminals with the surplus to send. The focus is full (paused) once
// its storage holds enough to keep its upgraders at their most (its Hub's
// per-upgrader energy x kBankUpgraders; the storage alone, as the Hub counts
// its upgraders from it), and takes energy again one upgrader's worth under
// that. A supporter whose own surplus reaches
// kSupportBank while the focus is full stops coasting and upgrades its own
// controller: energy banked where nobody pours it is GCL lost.
//
// Balance (ms.balance.ts focusPass) decides all of it each tick it runs and
// writes Memory.balance.focus; this leaf module is how the Hub (ms.hub.ts)
// and the hub creep (role.hub.ts) read it. A record older than kFocusStale
// ticks is ignored, so a Balance that stops running hands each room back to
// its own `coast` setting.

// Upgraders at most in a room run on a `reserve` (Hub's head count), and
// the multiple of its per-upgrader energy at which the focus is full.
export const kBankUpgraders = 5;
// Surplus over its keep from which a supporter, the focus full, stops
// coasting and upgrades itself.
export const kSupportBank = 100000;
// A Balance record older than this is not obeyed.
const kFocusStale = 50;

export interface FocusMem {
    // Tick the record was written.
    at: number
    // The focus room, its storage energy, the storage energy at which
    // it is full, the energy under which it takes energy again, and whether
    // it is full now.
    room: string
    stock: number
    full: number
    resume: number
    paused: boolean
    // Each supporter: the energy it keeps (storage + terminal), its surplus
    // over that, whether it coasts (null at RCL8: its Hub's own `coast`),
    // and the terminal energy its hub creep fills to (0: no fill).
    support: { [room: string]: { keep: number, surplus: number, coast: boolean | null, fill: number } }
}

function live(): FocusMem | null {
    const f = Memory.balance?.focus;
    if (!f || Game.time - f.at > kFocusStale) return null;
    return f;
}

// The room energy is concentrated on now, or null.
export function focusRoom(): string | null {
    return live()?.room || null;
}

// Whether the room coasts under the concentration: false for the focus,
// the supporter's flag for a supporter, null for a room outside it (its
// Hub's own `coast` applies).
export function focusCoast(roomName: string): boolean | null {
    const f = live();
    if (!f) return null;
    if (f.room === roomName) return false;
    return f.support[roomName]?.coast ?? null;
}

// Terminal energy a supporter's hub creep fills its terminal to from the
// storage, or undefined (the storage/terminal ratios apply).
export function focusFill(roomName: string): number | undefined {
    const s = live()?.support[roomName];
    return s && s.fill > 0 ? s.fill : undefined;
}

// Status word for a room's Hub: focus, focus(full), support, support(own), or "".
export function focusRole(roomName: string): string {
    const f = live();
    if (!f) return "";
    if (f.room === roomName) return f.paused ? "focus(full)" : "focus";
    const s = f.support[roomName];
    if (!s) return "";
    return s.coast === false ? "support(own)" : "support";
}
