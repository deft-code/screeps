import { MetaStructure, MetaManager, MetaMem, MAXHITS, addMemStruct, registerMeta, roomLevel } from "metastruct";
import { coordsToXY, toXY } from "Rewalker";

// The kraken: wall graffiti, the mask of team.ts teamKraken (which only
// drew it) as a meta, planned by the Kraken mission (ms.kraken.ts) rather
// than by a genesis flag. Every '#' is a constructed wall, the meta's
// anchor is the mask's top left corner. The figure is drawn so that any
// wall can be built before any other and every one stays within reach of a
// builder outside it, so the tiles carry no order.

// Genesis flags cannot re-plan mission metas; planMeta() gets null.
function noPlan() { return null; }

export const kKrakenMask = [
    ' ####   ###   ####',
    '##  #  #####  #  ##',
    '#  ## ####### ##  #',
    '# ##  #######  ## #',
    '#    #########    #',
    '#### ######### ####',
    '   #   #####   #',
    '   #############',
    '##    # ### #    ##',
    '#  ####  #  ###   #',
    '# ##  #######  ## #',
    '###   #######   ###',
    '     ## # # ##',
    '#### #  # #  # ####',
    '#    #  # #  #    #',
    '##  ## ## ## ##  ##',
    ' ####  #   #  ####',
    '      ##   ##',
    '    ###     ###',
    '    #   # #   #',
    '    ##  # #  ##',
    '     #### ####',
];

// Walls need RCL2 (CONTROLLER_STRUCTURES.constructedWall is 0 at RCL1), so
// they are planned at that level: below it the upkeep offers none.
export const kKrakenLevel = 2;
// What a kraken wall is repaired to, in hits: Meta_kraken.maxHits answers
// MAXHITS.Mid, which translateMaxHits turns into MAXHITS.Scale (1000) hits.
// A picture, not a defence.
export const kKrakenHits = MAXHITS.Scale;
// A complete kraken is looked over again this often (Meta_kraken.findSite).
const kDonePace = 100;

// A plan and why mask tiles got no wall.
export interface KrakenPlan {
    meta: Meta_kraken
    // Mask tiles in all, and those left out: terrain walls, tiles off the
    // buildable part of the room, tiles beside something to keep clear,
    // tiles another meta plans on.
    tiles: number
    terrain: number
    edge: number
    kept: number
    claimed: number
}

@registerMeta
export class Meta_kraken extends MetaStructure {
    static plan = noPlan;

    // Plan the mask with its top left corner on `corner`. Left out, and
    // counted in the result: terrain walls (the figure is expected to run
    // over them), tiles within 1 of the room's edge (nothing but a road is
    // built beside an exit), tiles within 1 of a position in `keepClear`
    // (the mission passes the sources, the minerals and the controller, so
    // moving the flag never walls one in) and tiles another planned meta
    // claims, roads included: the kraken has the lowest priority in the
    // room and never has the upkeep destroy something for a wall.
    static make(man: MetaManager, name: string, corner: RoomPosition, keepClear: RoomPosition[]): KrakenPlan {
        const mem: MetaMem = {
            name,
            xy: toXY(corner),
            color: COLOR_WHITE,
            priority: -1,
            structs: {},
            points: {},
        };
        const terrain = Game.map.getRoomTerrain(man.name);
        const plan: KrakenPlan = { meta: null as unknown as Meta_kraken, tiles: 0, terrain: 0, edge: 0, kept: 0, claimed: 0 };
        for (let dy = 0; dy < kKrakenMask.length; dy++) {
            const row = kKrakenMask[dy];
            for (let dx = 0; dx < row.length; dx++) {
                if (row[dx] !== '#') continue;
                plan.tiles++;
                const x = corner.x + dx;
                const y = corner.y + dy;
                if (x < 2 || x > 47 || y < 2 || y > 47) { plan.edge++; continue; }
                if (terrain.get(x, y) & TERRAIN_MASK_WALL) { plan.terrain++; continue; }
                if (_.any(keepClear, p => p.inRangeTo(x, y, 1))) { plan.kept++; continue; }
                const xy = coordsToXY(x, y);
                if (man.claimants(xy, name).length) { plan.claimed++; continue; }
                addMemStruct(mem, STRUCTURE_WALL, kKrakenLevel, xy);
            }
        }
        plan.meta = new this(mem, man);
        return plan;
    }

    // Wall tiles no creep can get within repair range of any more (the
    // figure's inside opens only upward, and terrain above it or the walls
    // themselves can close that): found by the mission (Kraken.seal) and
    // kept on the heap, so it is found again after a global reset.
    private sealed = new Set<number>();

    isSealed(xy: number): boolean {
        return this.sealed.has(xy);
    }

    // Answers whether the set changed (the caller then drops the manager's
    // maxHits cache, which holds the old answers).
    setSealed(xys: number[]): boolean {
        const same = xys.length === this.sealed.size && _.all(xys, xy => this.sealed.has(xy));
        if (!same) this.sealed = new Set(xys);
        return !same;
    }

    // Every kraken wall is kept at kKrakenHits, whatever the room's level;
    // a sealed one at whatever it has (Skip: nobody is sent to repair what
    // cannot be reached).
    maxHits(stype: BuildableStructureConstant, xy: number, rcl: number): MAXHITS {
        if (stype !== STRUCTURE_WALL || !this.hasAny(STRUCTURE_WALL, xy)) return MAXHITS.Unknown;
        return this.sealed.has(xy) ? MAXHITS.Skip : MAXHITS.Mid;
    }

    // The upkeep asks for a wall site every tick, and the base answer looks
    // at each tile in turn until one is free: two hundred lookups a tick
    // once the figure stands. A pass that finds nothing to place is
    // remembered for kDonePace ticks (on the heap: a new plan is a new
    // object). Never answers a blocker: makeSite destroys what it is given,
    // and a picture is not worth an unplanned road, container or foreign
    // structure; a blocked tile just stays without its wall.
    private doneUntil = 0;
    findSite(stype: BuildableStructureConstant, room: Room, max: number = Number(roomLevel(room))): [RoomPosition | null, Structure | ConstructionSite | null] {
        if (stype !== STRUCTURE_WALL) return [null, null];
        if (Game.time < this.doneUntil) return [null, null];
        const [free] = super.findSite(stype, room, max);
        if (!free && max >= kKrakenLevel) this.doneUntil = Game.time + kDonePace;
        return [free, null];
    }
}
