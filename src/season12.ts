// Season 12 (1 Dec 2026 - 1 Feb 2027): terminal nodes. Types for what
// @types/screeps lacks and the helpers the rest of the code asks the
// terminal network through. Rules, sources and what is still unknown:
// season12/rules.md and season12/api.md.
//
// Leaf module: import nothing from missions or jobs here. main.ts imports it
// right after reactor.ts, before any other game code, so the globals below
// exist (as undefined where the server has no nodes) when that code loads.
//
// What the engine does (screeps/engine 4.4.0, src/terminal-network.js):
// - every room has one StructureTerminalNode on a terrain wall tile with an
//   open tile beside it, 3 or more tiles from any source, mineral,
//   controller, keeper lair, deposit, power bank or portal
// - at the start of a tick the rooms with an ACTIVE node are grouped into
//   components joined across room sides. Two rooms are connected when they
//   are the same room, share a side, or each has a side neighbour whose
//   node is in one component. The two rooms' OWN nodes do not count.
// - a node repairs itself 400 hits a tick and stays active while damaged.
//   Destroyed, it leaves a ruin; once the ruin is gone a new node appears on
//   another wall tile with 400 hits, inactive until it is back at 2M hits
//   (5000 ticks).
// - StructureTerminal.send and Game.market.deal return ERR_NO_PATH between
//   rooms that are not connected; deal returns ERR_FULL from the 11th deal
//   of a tick on; Game.market.getAllOrders(filter, roomName) keeps only the
//   orders a terminal in roomName could deal this tick.

declare global {
    // Defined only where the server has terminal nodes (the Season 12
    // server; MMO later). The load-time loop below makes them `undefined`
    // elsewhere, so a bare reference never throws.
    const STRUCTURE_TERMINAL_NODE: "terminalNode" | undefined;
    const TERMINAL_NODE_HITS: number | undefined;
    const TERMINAL_NODE_REPAIR_PER_TICK: number | undefined;

    // A neutral Structure: no owner, `my` undefined, in FIND_STRUCTURES and
    // LOOK_STRUCTURES. attack, rangedAttack, towers and nukes damage it;
    // repair, dismantle and destroy() are refused. Not in @types/screeps'
    // StructureConstant union, so it does not extend Structure<T>.
    interface StructureTerminalNode extends RoomObject {
        readonly id: Id<StructureTerminalNode>
        readonly structureType: "terminalNode"
        readonly hits: number
        readonly hitsMax: number
        readonly room: Room
        // Whether the node relays transfers: false while it regrows.
        isActive(): boolean
    }

    interface GameMap {
        // Whether terminals in the two rooms can send or deal with each
        // other this tick. Needs neither vision nor a terminal. CPU: none.
        hasTerminalConnection?(roomName1: string, roomName2: string): boolean
    }

    interface Memory {
        season12?: {
            // NPC owner names added from the console (npcUser), on top of kNpcUsers.
            npc?: string[]
        }
    }

    interface Market {
        // With roomName: only the orders of room resources in rooms
        // connected to roomName this tick (orders in roomName itself always).
        getAllOrders(filter: OrderFilter | ((o: Order) => boolean) | undefined | null, roomName: string): Order[]
    }
}

for (const name of ["STRUCTURE_TERMINAL_NODE", "TERMINAL_NODE_HITS", "TERMINAL_NODE_REPAIR_PER_TICK"]) {
    if (!(name in global)) (global as any)[name] = undefined;
}

// The game's own creep owners. The raiders that come out of the Raider Nests
// are NPCs too, but their owner name is not published before the season
// starts: 'Raider' is a guess, and npcUser('<name>') on the console adds the
// real one without a push (Memory.season12.npc). An NPC's creeps are fought
// like anyone's; what the name changes is that they are not taken for a
// player's guard on a route (routewatch.ts) and a death to them does not
// mark the room as a murder room (Rewalker._checkMurder).
const kNpcUsers = ["Invader", "Source Keeper", "Raider", "Raiders"];

export function isNpcUser(username: string | undefined): boolean {
    if (!username) return false;
    return kNpcUsers.includes(username) || !!Memory.season12?.npc?.includes(username);
}

global.npcUser = (name?: string | null, on = true) => {
    const mem = Memory.season12 = Memory.season12 || {};
    const list = mem.npc = mem.npc || [];
    if (name) {
        _.pull(list, name);
        if (on) list.push(name);
    }
    return `npc owners: ${kNpcUsers.concat(list).join(", ")}`;
};

export const kNodeType = "terminalNode";
const kNodeHits = 2000000;
const kNodeRepair = 400;

// Whether this server has terminal nodes at all. Everything below answers
// "connected" and "no node" where it has none, so callers need no guard.
export function hasNodes(): boolean {
    return typeof Game.map.hasTerminalConnection === "function";
}

export function isNode(s: { structureType?: string } | null | undefined): s is StructureTerminalNode {
    return !!s && s.structureType === kNodeType;
}

let nodeTick = -1;
let nodeMemo = new Map<string, StructureTerminalNode | null>();

// The room's terminal node; null without vision, on a server without
// nodes, and for the ticks between a node's destruction and its respawn.
export function terminalNode(room: Room | null | undefined): StructureTerminalNode | null {
    if (!room || !hasNodes()) return null;
    if (nodeTick !== Game.time) {
        nodeTick = Game.time;
        nodeMemo = new Map();
    }
    let node = nodeMemo.get(room.name);
    if (node === undefined) {
        node = (room.find(FIND_STRUCTURES) as { structureType: string }[]).find(isNode) as StructureTerminalNode | undefined || null;
        nodeMemo.set(room.name, node);
    }
    return node;
}

// The ruin of a destroyed node; no new node appears while it lies there.
export function nodeRuin(room: Room | null | undefined): Ruin | null {
    if (!room || !hasNodes()) return null;
    return room.find(FIND_RUINS).find(r => isNode(r.structure as { structureType?: string })) || null;
}

// Ticks until the room's node relays again: 0 for an active node, the
// regrowth left for an inactive one, the ruin's decay plus a whole regrowth
// for a destroyed one. Null without vision.
export function nodeDownFor(room: Room | null | undefined): number | null {
    if (!room) return null;
    if (!hasNodes()) return 0;
    const node = terminalNode(room);
    const repair = TERMINAL_NODE_REPAIR_PER_TICK || kNodeRepair;
    if (node) {
        if (node.isActive()) return 0;
        return Math.ceil((node.hitsMax - node.hits) / repair);
    }
    const ruin = nodeRuin(room);
    return (ruin ? ruin.ticksToDecay : 0) + Math.ceil((TERMINAL_NODE_HITS || kNodeHits) / repair);
}

// Whether terminals in the two rooms can send or deal with each other this
// tick. True on a server without nodes.
export function terminalConnected(roomName1: string, roomName2: string): boolean {
    const map = Game.map;
    if (typeof map.hasTerminalConnection !== "function") return true;
    return map.hasTerminalConnection(roomName1, roomName2);
}

const kRoomName = /^([WE])(\d+)([NS])(\d+)$/;

// The rooms sharing a side with `roomName` (their nodes carry its
// transfers; the corner rooms do not). Names off the world's edge included.
export function sideRooms(roomName: string): string[] {
    const m = kRoomName.exec(roomName);
    if (!m) return [];
    let x = +m[2];
    let y = +m[4];
    if (m[1] === "W") x = -x - 1;
    if (m[3] === "N") y = -y - 1;
    const name = (rx: number, ry: number) =>
        (rx < 0 ? "W" + (-rx - 1) : "E" + rx) + (ry < 0 ? "N" + (-ry - 1) : "S" + ry);
    return [name(x, y - 1), name(x + 1, y), name(x, y + 1), name(x - 1, y)];
}

// The orders a terminal in `roomName` can deal this tick (every order on a
// server without nodes).
export function reachableOrders(roomName: string, filter?: OrderFilter | ((o: Order) => boolean)): Order[] {
    if (!hasNodes()) return Game.market.getAllOrders(filter);
    return Game.market.getAllOrders(filter, roomName);
}

// Console: season12() prints what the season's rules look like from here:
// the node of every visible room, which of our terminal rooms reach each
// other, and the market's orders by room with whether our first terminal
// reaches them. season12('E10N10') adds the orders of one room.
global.season12 = (orderRoom?: string) => {
    const lines: string[] = [];
    lines.push(`${Game.shard.name} t${Game.time} nodes:${hasNodes()} cpu:${Game.cpu.limit} bucket:${Game.cpu.bucket} credits:${Game.market.credits}`);
    const rooms = _.sortBy(_.values<Room>(Game.rooms), r => r.name);
    const nodes: string[] = [];
    for (const room of rooms) {
        const node = terminalNode(room);
        if (node) {
            const state = node.isActive() ? (node.hits < node.hitsMax ? `hit ${node.hits}` : "ok") : `DOWN ${nodeDownFor(room)}t`;
            nodes.push(`${room.name}@${node.pos.x},${node.pos.y}:${state}`);
        } else if (hasNodes()) {
            nodes.push(`${room.name}:DESTROYED ${nodeDownFor(room)}t`);
        }
    }
    lines.push(`nodes ${nodes.join(" ") || "none"}`);
    // Who else is in sight, and any structure type the game's own tables
    // do not list: how the raiders and their nests first show up.
    const owners: { [name: string]: number } = {};
    const odd: { [type: string]: string } = {};
    const kUnbuildable = ["controller", "keeperLair", "portal", "powerBank", "invaderCore", kNodeType];
    for (const room of rooms) {
        for (const c of room.find(FIND_HOSTILE_CREEPS)) {
            const name = c.owner.username + (isNpcUser(c.owner.username) ? "(npc)" : "");
            owners[name] = (owners[name] || 0) + 1;
        }
        for (const s of room.find(FIND_STRUCTURES) as { structureType: string, pos: RoomPosition }[]) {
            if (s.structureType in CONSTRUCTION_COST || kUnbuildable.includes(s.structureType)) continue;
            odd[s.structureType] = `${room.name}@${s.pos.x},${s.pos.y}`;
        }
    }
    lines.push(`other creeps in sight ${JSON.stringify(owners)}; unlisted structure types ${JSON.stringify(odd)}`);
    const terms = rooms.filter(r => r.terminal?.my).map(r => r.name);
    for (const a of terms) {
        const cut = terms.filter(b => b !== a && !terminalConnected(a, b));
        lines.push(`terminal ${a}: sides ${sideRooms(a).join(",")}${cut.length ? " CUT OFF from " + cut.join(",") : ""}`);
    }
    const home = terms[0] || rooms.filter(r => r.controller?.my).map(r => r.name)[0];
    const orders = Game.market.getAllOrders();
    const byRoom: { [room: string]: { buy: number, sell: number, res: { [res: string]: number } } } = {};
    for (const o of orders) {
        const key = o.roomName || "(account)";
        const e = byRoom[key] = byRoom[key] || { buy: 0, sell: 0, res: {} };
        if (o.type === ORDER_BUY) e.buy++; else e.sell++;
        e.res[o.resourceType] = (e.res[o.resourceType] || 0) + 1;
    }
    lines.push(`orders ${orders.length} in ${_.size(byRoom)} rooms${home ? ", reach from " + home : ""}`);
    for (const room of _.sortBy(Object.keys(byRoom), r => home && kRoomName.test(r) ? Game.map.getRoomLinearDistance(home, r) : 0).slice(0, 40)) {
        const e = byRoom[room];
        const reach = home && kRoomName.test(room) ? (terminalConnected(home, room) ? "ok" : "NO PATH") : "-";
        lines.push(`  ${room} buy:${e.buy} sell:${e.sell} ${reach} ${Object.keys(e.res).slice(0, 12).join(",")}`);
    }
    if (orderRoom) {
        for (const o of _.sortBy(orders.filter(o => o.roomName === orderRoom), o => o.resourceType)) {
            lines.push(`  ${o.type} ${o.resourceType} ${o.remainingAmount}/${o.amount} @${o.price} ${o.id}`);
        }
    }
    return lines.join("\n");
};
