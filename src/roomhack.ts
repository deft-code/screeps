// Reads a field of a room's own record that the game API does not expose:
// invaderGoal, the energy its sources must yield before the backend's
// genInvaders raids it (100k x 0.7-1.3, drawn anew after each raid; the
// harvested side is objecthack.ts invaderHarvested).
//
//   import { invaderGoal } from "roomhack";
//   invaderGoal("E5N7")   // a number, or it throws
//
// How: StructureNuker.prototype.launchNuke reads
// runtimeData.rooms[this.room.name], the raw room records of the rooms in
// sight, before any check that needs a real nuker. Called on an object made
// from StructureNuker.prototype whose `my` is true and whose room's name is
// a private Symbol, with a real RoomPosition, it looks that Symbol up on the
// room table; a getter installed on Object.prototype under it then runs
// with `this` = the table (the trick markethack.ts uses on the order book).
// The getter reads the one field of the one room asked for, keeps the
// number, and throws, so launchNuke goes no further and sets no intent.
//
// The table is engine state: nothing here keeps it, or any record in it,
// past the getter's own frame, not even for the rest of the tick (a stored
// raw table has cost us long garbage collections before). Only the number
// leaves. Callers get the value, never an object.
//
// Throws when the trick does not work on this server (the getter never
// fired, or what it found is not the room table) and when the room is not in
// the table (out of sight) or its record has no such field.

const hackKey = Symbol("roomhack");
// Thrown by the getter to abort launchNuke; never escapes.
const kAbort = Object.freeze({ roomhack: "abort" });

// The request in flight (strings only), and its answer (primitives only).
let wantRoom: string | null = null;
let wantField = "";
let fired = false;
let found = false;
let hasField = false;
let value: number | undefined = undefined;

Object.defineProperty(Object.prototype, hackKey, {
    configurable: true,
    enumerable: false,
    get(this: { [room: string]: any }) {
        if (wantRoom === null) return undefined;
        fired = true;
        const r = this[wantRoom];
        // The room table maps a room name to the record whose _id it is.
        if (r && typeof r === "object" && r._id === wantRoom) {
            found = true;
            const v = r[wantField];
            hasField = typeof v === "number";
            value = hasField ? v : undefined;
        }
        throw kAbort;
    },
});

function readField(roomName: string, field: string): number {
    wantRoom = roomName;
    wantField = field;
    fired = found = hasField = false;
    value = undefined;
    try {
        const probe = Object.create(StructureNuker.prototype, {
            my: { value: true },
            room: { value: { name: hackKey } },
        }) as StructureNuker;
        probe.launchNuke(new RoomPosition(25, 25, roomName));
    } catch (_err) {
        // kAbort, or an engine throw past a capture that did not fire.
    } finally {
        wantRoom = null;
    }
    if (!fired) throw new Error("roomhack: the room table capture did not fire");
    if (!found) throw new Error(`roomhack: no room ${roomName} in sight`);
    if (!hasField) throw new Error(`roomhack: room ${roomName} has no number ${field}`);
    const out = value!;
    value = undefined;
    return out;
}

// The energy room `roomName`'s sources must yield before its next raid.
export function invaderGoal(roomName: string): number {
    return readField(roomName, "invaderGoal");
}
