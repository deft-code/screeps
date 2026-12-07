// Reads a field of a room object that the game API does not expose:
// invaderHarvested, the energy harvested from a source since its room's last
// NPC Invader raid (screeps/engine processor/intents/creeps/harvest.js adds
// every harvest to it; the backend's genInvaders raids the room once its
// sources' sum reaches the room's invaderGoal, roomhack.ts, and sets it back
// to 0).
//
//   import { invaderHarvested } from "objecthack";
//   invaderHarvested(source.id)   // a number, or it throws
//
// How: every getter the engine builds with utils.defineGameObjectProperties
// (Source.prototype.energy among them) starts with
// runtimeData.roomObjects[this.id], the raw object table of the rooms in
// sight. Reading .energy on an object made from Source.prototype whose id is
// a private Symbol looks that Symbol up on the table; a getter installed on
// Object.prototype under it then runs with `this` = the table (the trick
// markethack.ts uses on the order book). The getter reads the one field of
// the one object asked for, keeps the number, and throws to stop the engine
// getter there.
//
// The table is engine state: nothing here keeps it, or any object in it,
// past the getter's own frame, not even for the rest of the tick (a stored
// raw table has cost us long garbage collections before). Only the number
// leaves. Callers get the value, never an object.
//
// Throws when the trick does not work on this server (the getter never
// fired, or what it found is not the object table) and when the id is not
// in the table (a room out of sight) or the object has no such field.

const hackKey = Symbol("objecthack");
// Thrown by the getter to abort the engine's getter; never escapes.
const kAbort = Object.freeze({ objecthack: "abort" });

// The request in flight (strings only), and its answer (primitives only).
let wantId: string | null = null;
let wantField = "";
let fired = false;
let found = false;
let hasField = false;
let value: number | undefined = undefined;

Object.defineProperty(Object.prototype, hackKey, {
    configurable: true,
    enumerable: false,
    get(this: { [id: string]: any }) {
        if (wantId === null) return undefined;
        fired = true;
        const o = this[wantId];
        // The object table maps an id to the object whose _id it is.
        if (o && typeof o === "object" && o._id === wantId) {
            found = true;
            const v = o[wantField];
            hasField = typeof v === "number";
            value = hasField ? v : undefined;
        }
        throw kAbort;
    },
});

function readField(id: string, field: string): number {
    wantId = id;
    wantField = field;
    fired = found = hasField = false;
    value = undefined;
    try {
        const probe = Object.create(Source.prototype, { id: { value: hackKey } });
        void probe.energy;
    } catch (_err) {
        // kAbort, or the engine's own throw for an id it does not hold.
    } finally {
        wantId = null;
    }
    if (!fired) throw new Error("objecthack: the object table capture did not fire");
    if (!found) throw new Error(`objecthack: no object ${id} in sight`);
    if (!hasField) throw new Error(`objecthack: object ${id} has no number ${field}`);
    const out = value!;
    value = undefined;
    return out;
}

// Energy harvested from source `id` since its room was last raided.
export function invaderHarvested(id: Id<Source>): number {
    return readField(id, "invaderHarvested");
}
