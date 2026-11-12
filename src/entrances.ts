// The entrances of a room: each run of adjacent exit tiles along one edge,
// as the edge it is on and the inclusive range of tile numbers along it (x
// for top and bottom, y for left and right). A wall tile ends a run; the
// corners are always wall. Terrain only, so no vision is needed, and the
// answer is kept per room on the heap (terrain never changes).
//
// Shared by whatever reasons about a room's ways in: Meta_bubble
// (metabubble.ts) seals each one and gates the road through it.
export type EntranceDir = "top" | "bottom" | "left" | "right";

export interface Entrance {
    dir: EntranceDir
    from: number
    to: number
}

const kDirs: EntranceDir[] = ["top", "bottom", "left", "right"];
const memo = new Map<string, Entrance[]>();

// The x, y of tile `i` along an edge.
export function edgeXY(dir: EntranceDir, i: number): [number, number] {
    switch (dir) {
        case "top": return [i, 0];
        case "bottom": return [i, 49];
        case "left": return [0, i];
        case "right": return [49, i];
    }
}

export function edgeTile(dir: EntranceDir, i: number, roomName: string): RoomPosition {
    const [x, y] = edgeXY(dir, i);
    return new RoomPosition(x, y, roomName);
}

export function roomEntrances(roomName: string): Entrance[] {
    const hit = memo.get(roomName);
    if (hit) return hit;
    const t = Game.map.getRoomTerrain(roomName);
    const out: Entrance[] = [];
    for (const dir of kDirs) {
        let from = -1;
        for (let i = 0; i <= 50; i++) {
            let open = false;
            if (i < 50) {
                const [x, y] = edgeXY(dir, i);
                open = !(t.get(x, y) & TERRAIN_MASK_WALL);
            }
            if (open && from < 0) {
                from = i;
            } else if (!open && from >= 0) {
                out.push({ dir, from, to: i - 1 });
                from = -1;
            }
        }
    }
    memo.set(roomName, out);
    return out;
}

// The exit tiles of an entrance.
export function entranceTiles(e: Entrance, roomName: string): RoomPosition[] {
    const out: RoomPosition[] = [];
    for (let i = e.from; i <= e.to; i++) out.push(edgeTile(e.dir, i, roomName));
    return out;
}

// Its middle exit tile.
export function entranceMiddle(e: Entrance, roomName: string): RoomPosition {
    return edgeTile(e.dir, Math.floor((e.from + e.to) / 2), roomName);
}

// Every exit tile of the room, by terrain.
export function roomExitTiles(roomName: string): RoomPosition[] {
    return _.flatten(roomEntrances(roomName).map(e => entranceTiles(e, roomName)));
}

export function describeEntrance(e: Entrance): string {
    return `${e.dir} ${e.from}-${e.to}`;
}

// How far a tile is from the nearest room edge: 0 on an exit tile.
export function edgeRange(pos: RoomPosition): number {
    return Math.min(pos.x, pos.y, 49 - pos.x, 49 - pos.y);
}

// The tiles a creep walking in through any exit can stand on: a flood from
// the room's edge over every tile that is not terrain wall and holds no
// obstacle structure (a rampart that is neither ours nor public is one).
// Creeps and sites block nothing. One byte per tile at x * 50 + y, 1 =
// reached. Needs the room in view; about 2500 terrain reads, so call it at
// a pace (the Kraken mission asks which of its walls a builder can still
// get to, ms.kraken.ts).
export function walkableFromExits(room: Room): Uint8Array {
    const terrain = room.getTerrain();
    // While filling: 1 = cannot be stood on, 2 = reached.
    const tiles = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            if (terrain.get(x, y) & TERRAIN_MASK_WALL) tiles[x * 50 + y] = 1;
        }
    }
    for (const s of room.find(FIND_STRUCTURES)) {
        const closed = s.structureType === STRUCTURE_RAMPART
            ? !(s as StructureRampart).my && !(s as StructureRampart).isPublic
            : _.contains(OBSTACLE_OBJECT_TYPES, s.structureType);
        if (closed) tiles[s.pos.x * 50 + s.pos.y] = 1;
    }
    const stack: number[] = [];
    const reach = (x: number, y: number) => {
        const i = x * 50 + y;
        if (tiles[i]) return;
        tiles[i] = 2;
        stack.push(i);
    };
    for (let i = 0; i < 50; i++) {
        reach(i, 0);
        reach(i, 49);
        reach(0, i);
        reach(49, i);
    }
    while (stack.length) {
        const i = stack.pop()!;
        const x = Math.floor(i / 50);
        const y = i % 50;
        for (let nx = Math.max(0, x - 1); nx <= Math.min(49, x + 1); nx++) {
            for (let ny = Math.max(0, y - 1); ny <= Math.min(49, y + 1); ny++) reach(nx, ny);
        }
    }
    for (let i = 0; i < 2500; i++) tiles[i] = tiles[i] === 2 ? 1 : 0;
    return tiles;
}
