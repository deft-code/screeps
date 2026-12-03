import { findSpawns, buildBody, BodyDef, levelBody, levelCost, maxLevel, spawnPool } from "spawnold";
import { Task2Ret } from "mycreep";
import { JobCreep } from "job.creep";

export class JobRole extends JobCreep {
    localSpawn(spawns: StructureSpawn[], eggMem: any) {
        return this.stratSpawn(spawns, "local", eggMem);
    }
    closeSpawn(spawns: StructureSpawn[], eggMem: any) {
        return this.stratSpawn(spawns, "close", eggMem);
    }
    remoteSpawn(spawns: StructureSpawn[], eggMem: any) {
        return this.stratSpawn(spawns, "remote", eggMem);
    }
    // A body of a fixed level of `def` (memory.size, set by defense.ts on a
    // guard or wolf egg): an idle spawn of the strategy's pool whose room
    // can hold all of it. The SpawnDaemon then keeps that room's energy for
    // it until the pool has the cost (runSpawns counts the body against the
    // room's energy whether it spawns or not), instead of a smaller body
    // hatching from what the pool holds now. While every such spawn is busy
    // it waits; with no room of the pool able (defense.ts sizes to the
    // pool's largest capacity, so only when that shrank), the largest idle
    // one builds the level its capacity allows.
    sizedSpawn(spawns: StructureSpawn[], spawnStrat: string, def: BodyDef, level: number): [StructureSpawn | null, BodyPartConstant[]] {
        const spawnRoom = this.mission.getRoomName("spawn");
        const pool = spawnPool(spawns, this.mission.roomName, { spawn: spawnRoom || spawnStrat, body: this.role });
        const cost = levelCost(def, level);
        const able = pool.filter(s => s.room.energyCapacityAvailable >= cost);
        if (able.length) {
            const idle = _.find(able, s => !s.spawning);
            return idle ? [idle, levelBody(def, level)] : [null, []];
        }
        const idle = pool.filter(s => !s.spawning);
        if (!idle.length) return [null, []];
        const best = _.max(idle, s => s.room.energyCapacityAvailable);
        const fit = maxLevel(def, best.room.energyCapacityAvailable);
        return fit >= 1 ? [best, levelBody(def, fit)] : [null, []];
    }
    private stratSpawn(spawns: StructureSpawn[], spawnStrat: string, eggMem: any) {
        const stratEggMem: any = _.defaults({}, eggMem, { spawn: spawnStrat, body: this.role });
        // A mission may pin its creeps to one room (Farm's args[3]); findSpawns
        // takes a room name in place of a strategy.
        const spawnRoom = this.mission.getRoomName("spawn");
        if (spawnRoom) stratEggMem.spawn = spawnRoom;
        //this.log("stratEggMem:", JSON.stringify(stratEggMem), "eggMem:", JSON.stringify(eggMem));
        const possibleSpawns = findSpawns(spawns, this.mission.roomName, stratEggMem) as StructureSpawn[];
        const maxRCL = Math.max(...possibleSpawns.map(s => s.room.controller!.level));
        return buildBody(possibleSpawns, stratEggMem, { maxRCL }) as [StructureSpawn | null, BodyPartConstant[]];
    }

    init(): boolean { return true }
    start(): Task2Ret {
        this.c.run();
        this.c.after();
        return "wait";
    }
    after() { }
}