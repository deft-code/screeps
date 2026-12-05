
import { Mission } from "mission";
import { register, Priority } from "process";
import * as debug from "debug";
import { Scout } from "job.scout";
import { Swiper } from "job.swiper";
import { combatCarrier } from "spawn";
import { isRuin, storeOf, swipeTargets, SwipeTarget } from "swipe";
import { Konmari } from "job.konmari";
import { Toxic } from "job.toxic";
import { junkIn, minSwipePrice, Worth, worthSwiping } from "swipeworth";
import * as routewatch from "routewatch";
import { defaultRewalker } from "Rewalker";

// Ticks between sparkJoy looks, plus up to kSparkJoyJitter.
const kSparkJoyPace = 1000;
const kSparkJoyJitter = 100;
// Swipers kept out at once: at least kMinSwipers, up to kMaxSwipers while the
// loot would not be out within kClearTicks (wantSwipers).
const kMinSwipers = 2;
const kMaxSwipers = 8;
const kClearTicks = 20000;
// A swiper's load: the CARRY parts of a full-size combat carrier (spawn.ts).
const kSwiperLoad = combatCarrier(Infinity).filter(p => p === CARRY).length * CARRY_CAPACITY;
// A round trip: the route's rooms walked there and back at a tile a tick
// (one MOVE per CARRY, loaded, on plains), plus loading and unloading.
const kTilesPerRoom = 50;
const kTripOverhead = 60;
// A swiper body costs at most the loot over this (bodyBudget).
const kLootPerBodyEnergy = 10;

// Loot a room: "Swipe <target> <home>". A Scout while the target is not
// visible, then Swipers until the room has nothing left worth taking, then
// wind down.
//
// How many swipers (wantSwipers): enough to carry what is worth taking out
// within kClearTicks, or within half the time the ruins holding it have left,
// whichever is less, from the round-trip estimate and a 1,250-unit load;
// never under kMinSwipers or over kMaxSwipers. That many are kept out at a
// time (paceNJobs: one egg per 1500/(n+1) ticks while under n heads; nJobs
// kept ~2n-1, its n being a TTL sum, and 14 swipers ran W3N4's spawns at 97%
// on 7 Nov 2026). `swipers = n` on the mission fixes the count by hand
// (persisted; null returns to the estimate).
//
// How big (Swiper.spawn): the combat carrier the spawn room's energy on hand
// buys, capped at a tenth of the loot worth taking (bodyBudget, from the last
// wantSwipers count in `memory.loot`), so a small haul gets the two swipers
// in small bodies. One CARRY MOVE pair at least.
//
// The route (watchRoute): the Rewalker's route from home to the target, home
// excluded, is asked of the radar in the background every tick (served once
// 50 ticks stale), and every room of it in sight is checked for an armed
// creep of another player (ATTACK or RANGED_ATTACK; keepers and invaders are
// not players: the Rewalker prices keeper rooms, missions fight invaders).
// One found holds the mission (guardedBy, `GUARDED` in status): swiper eggs
// are purged and none laid, the swipers at home wait by the exit toward the
// route (job.swiper.ts), the ones out finish their trip. The room seen clear
// lifts the hold; a sighting nothing can refresh lapses after kGuardTTL; so
// does windDown(), whose swipers run through the guard until they die.
// Meanwhile one Toxic (job.toxic.ts, the bait-and-trap mini) is kept per
// guarded room (its egg's memory.troom; re-aimed if the guard moves): once
// one stands in every guarded room drawing its guard (`baited`), the hold
// lifts and the swipers run past. A guard with HEAL outlasts a bait
// (ms.reactor.ts), so against psy372's ranger the toxic is a decoy, not a
// kill.
// psy372's W5N3 ranger (17 RANGED_ATTACK 8 HEAL 25 MOVE, 170 a tick) stripped
// four W6N2 swipers of their CARRY on 7 Nov 2026; every route from W3N4 to
// W6N2 crosses W5N3 or a tower room, so there is nothing to reroute to.
//
// `ignoreEnergy = true` (persisted) takes energy off the worth list: its
// containers and energy-only ruins are not targets, the swipers do not pick
// energy up on the way, and the mission winds down once the other loot is
// gone instead of staying to contest the energy with whoever harvests the
// room (psy372's harvesters in W6N2, Nov 2026).
//
// `takeAll = true` (persisted) drops the price test: every resource is
// worth the trip, the most valuable still first (W4N2, 18 Nov 2026: O, U,
// ops and XZH2O among 210k units the price test would have left in a
// storage and terminal opened for the purpose).
//
// Every kSparkJoyPace (+ random kSparkJoyJitter) ticks sparkJoy() looks
// through the home room's storage and terminal for worthless resources (a
// negative buy-order price: nobody bids for them) and, finding any, lays one
// Konmari to carry them out and drop them (job.konmari.ts).
//
// Worth taking: see swipeworth.ts (energy always, unless ignored; else it
// must sell for twice what energy costs delivered to the home room).
@register
export class Swipe extends Mission {
    // This tick's estimate, for status.
    private lastWant = "";

    get ignoreEnergy(): boolean {
        return !!this.memory.noenergy;
    }

    set ignoreEnergy(on: boolean) {
        if (on) this.memory.noenergy = true;
        else delete this.memory.noenergy;
    }

    // Take everything the room holds, whatever it sells for (persisted).
    get takeAll(): boolean {
        return !!this.memory.takeall;
    }

    set takeAll(on: boolean) {
        if (on) this.memory.takeall = true;
        else delete this.memory.takeall;
    }

    // A fixed swiper count, or null for the estimate.
    get swipers(): number | null {
        return this.memory.swipers ?? null;
    }

    set swipers(n: number | null) {
        if (n && n > 0) this.memory.swipers = Math.floor(n);
        else delete this.memory.swipers;
    }

    // Ticks of a swiper's round trip between home and the target room.
    tripTicks(): number {
        const home = this.home;
        const route = home ? Game.map.findRoute(home, this.roomName) : ERR_NO_PATH;
        const rooms = route === ERR_NO_PATH ? Game.map.getRoomLinearDistance(home || this.roomName, this.roomName) : route.length;
        return 2 * rooms * kTilesPerRoom + kTripOverhead;
    }

    // Swipers for the loot in `targets` (see the header).
    wantSwipers(targets: SwipeTarget[], worth: Worth): number {
        let units = 0;
        let decay = Infinity;
        for (const t of targets) {
            const s = storeOf(t) as unknown as { [res: string]: number };
            for (const res of Object.keys(s)) if (s[res] > 0 && worth(res as ResourceConstant)) units += s[res];
            if (isRuin(t)) decay = Math.min(decay, t.ticksToDecay);
        }
        // Read by Swiper.spawn: a body costs no more than a tenth of this.
        this.memory.loot = units;
        const trips = Math.ceil(units / kSwiperLoad);
        const trip = this.tripTicks();
        const window = Math.min(kClearTicks, decay / 2);
        const fixed = this.swipers;
        const n = fixed ?? Math.min(kMaxSwipers, Math.max(kMinSwipers, Math.ceil(trips * trip / window)));
        this.lastWant = `loot:${units} trips:${trips} trip:${trip} decay:${decay === Infinity ? "-" : decay} swipers:${n}${fixed ? " (fixed)" : ""}`;
        return n;
    }

    // The rooms a swiper walks from home to the target, home excluded (ours,
    // with towers), the target included.
    routeRooms(): string[] {
        const home = this.home;
        if (!home) return [this.roomName];
        return defaultRewalker().getRoute(home, this.roomName).slice(1);
    }

    // Route watching is shared with Startup (routewatch.ts); see the header.
    watchRoute(rooms: string[]) {
        routewatch.watchRoute(this, rooms);
    }

    // The route rooms held by an armed player creep.
    get guardedRooms(): string[] {
        return routewatch.guardedRooms(this);
    }

    // "<room> by <player>, ..." for them, else null.
    get guardedBy(): string | null {
        return routewatch.guardedBy(this);
    }

    // Whether every guarded room has a toxic of the mission standing in it,
    // drawing its guard.
    get baited(): boolean {
        return routewatch.baited(this);
    }

    // What keeps the swipers at home (read by Swiper): the guards, until a
    // toxic stands in each of their rooms; null winding down, when the
    // swipers left are to run until they die rather than sit at home.
    get hold(): string | null {
        return routewatch.hold(this);
    }

    // One Toxic per guarded room (routewatch.toxic).
    toxic(rooms: string[]) {
        routewatch.toxic(this, rooms);
    }

    get roomName() {
        return this.args[1];
    }

    getRoomName(alias = ""){
        if(alias === "home") return this.args[2];
        return super.getRoomName(alias);
    }

    get home(): string | undefined {
        return this.getRoomName("home") || undefined;
    }

    minPrice(): number {
        return minSwipePrice(this.home);
    }

    // Energy a swiper body may cost (read by Swiper.spawn): a tenth of the
    // loot worth taking at the last count (wantSwipers), so two swipers sent
    // for 1,800 energy in extensions do not cost more than they bring
    // (E9N8, 5 Dec 2026); Infinity before the room has been seen.
    get bodyBudget(): number {
        const loot = this.memory.loot;
        return typeof loot === "number" ? loot / kLootPerBodyEnergy : Infinity;
    }

    // Read by Swiper.
    worth(res: ResourceConstant): boolean {
        if (res === RESOURCE_ENERGY && this.ignoreEnergy) return false;
        if (this.takeAll) return true;
        return worthSwiping(res, this.home);
    }

    // Does anything in the home stores fail to spark joy? Then one Konmari.
    sparkJoy() {
        if (Game.time < (this.memory.sparkjoy || 0)) return;
        this.memory.sparkjoy = Game.time + kSparkJoyPace + _.random(kSparkJoyJitter);
        const home = this.home ? Game.rooms[this.home] : undefined;
        if (!home) return;
        const junk: string[] = [];
        for (const store of [home.storage, home.terminal]) {
            if (!store || !store.my) continue;
            const s = store.store as unknown as { [res: string]: number };
            for (const res of junkIn(store.store)) junk.push(`${res}x${s[res]}`);
        }
        if (!junk.length) {
            debug.log(this.name, "sparkjoy: nothing worthless in", home.name);
            return;
        }
        const role = Konmari.name.toLowerCase();
        const busy = this.hasEgg(role) || this.hasRole(role);
        debug.log(this.name, "sparkjoy: worthless in", home.name, junk.join(" "), busy ? "(konmari already out)" : "- laying a konmari");
        if (!busy) this.layEgg(role);
    }

    run(): Priority {
        if (this.windingDown) return super.run();

        this.sparkJoy();
        this.watchRoute(this.routeRooms());

        debug.log("swipe mission! from", this.getRoomName(), "to", this.getRoomName("home"), this.room, "min price", this.minPrice());

        if(!this.room) {
            this.nJobs(Scout, 1);
        } else {
            const worth: Worth = res => this.worth(res);
            const targets = swipeTargets(this.room, {}, worth);
            if (!targets.length) {
                // Nothing left worth looting: stop laying, let the swipers finish and die.
                debug.log(this.name, this.roomName, "has nothing left worth", this.minPrice(), "a unit, winding down");
                this.windDown();
            } else {
                const want = this.wantSwipers(targets, worth);
                const guarded = this.guardedRooms;
                if (guarded.length) this.toxic(guarded);
                if (this.hold) {
                    if (this.hasEgg(Swiper.name.toLowerCase())) {
                        this.purgeEggs([Scout.name.toLowerCase(), Konmari.name.toLowerCase(), Toxic.name.toLowerCase()]);
                    }
                } else {
                    this.paceNJobs(Swiper, want);
                }
            }
        }
        super.run();
        return "normal";
    }

    status(): string {
        const guarded = this.guardedBy;
        return super.status() + ` minPrice:${Math.round(this.minPrice())}${this.ignoreEnergy ? " noenergy" : ""}${this.takeAll ? " takeAll" : ""}`
            + ` route:${this.routeRooms().join(">")}${guarded ? ` GUARDED:${guarded}${this.baited ? " baited" : " holding"}` : ""} ${this.lastWant}`;
    }
}
