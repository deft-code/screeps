import { JobRole } from "job.role";
import { register, Task2Ret } from "mycreep";
import { CreepRepair } from "creep.repair";

// Port of role.farmer.js (2017 flag-team era) to the 2022 mission/job system.
// Spawns near the mission (farm) room, or in the mission's designated "spawn"
// room when it has one, walks to the farm room, harvests until full, then
// walks to the mission's "home" room and deploys the energy there.
@register
export class Farmer extends JobRole {
    // Behind the home room's own eggs (1 Dec 2026): three farms laid 18
    // farmers at 350 energy in 700 ticks, each taken the moment the spawn
    // was free, and E6N7's ctrl and startup eggs, which need the whole
    // pool, waited 400+ ticks while the controller got nothing.
    priority = -1;

    spawn(spawns: StructureSpawn[]): [StructureSpawn | null, BodyPartConstant[]] {
        // body key "farmer" in spawnold.buildBody: 1 MOVE per [WORK, CARRY, CARRY], needs ecap >= 550.
        // Offroad creep: spawns fine from whatever spawns are nearest the mission room
        // (stratSpawn swaps in the mission's designated spawn room, if any).
        return this.closeSpawn(spawns, { body: "farmer" });
    }

    get farmName(): string {
        return this.mission.roomName;
    }

    get home(): Room | null {
        return Game.rooms[this.homeName] || null;
    }

    // Typed view of the legacy prototype mixins (CreepRepair is the top of the TS chain).
    get cc(): CreepRepair {
        return this.c as CreepRepair;
    }

    // Takes hand-outs on the farm, none at home: there it is unloading.
    donatable(): number {
        if (this.pos.roomName === this.homeName) return 0;
        return super.donatable();
    }

    at(roomName: string | null): boolean {
        return !!roomName && this.pos.roomName === roomName;
    }

    start(): Task2Ret {
        const c = this.cc;
        // An armed creep that is no keeper on the farm (JobCreep.evacuate,
        // holdOutside; 2 Dec 2026, an Invader in E7N6 with two farmers
        // mining beside it): one on the farm walks home round it, one at
        // home waits there once it has unloaded, and one on the road turns
        // back rather than stand in a room between (E6N6 is a keeper room).
        if (this.evacuate()) return "wait";
        if (!(this.at(this.homeName) && c.store.getUsedCapacity()) && this.holdOutside()) {
            if (!this.at(this.homeName)) this.moveRoom(this.homeName);
            return "wait";
        }
        const what = c.idleRetreat(WORK) ||
            c.fleeHostiles() ||
            c.idleEmergencyUpgrade() ||
            c.taskTask();
        if (what) return "wait";

        if (this.at(this.homeName)) {
            if (c.store.getUsedCapacity()) {
                this.deploy();
                return "wait";
            }
            return this.moveRoom(this.farmName);
        }

        if (this.at(this.farmName)) {
            if (this.farm()) return "wait";
            return this.moveRoom(this.homeName);
        }

        // In transit: full creeps head home, everything else heads to the farm.
        if (!c.store.getFreeCapacity()) {
            return this.moveRoom(this.homeName);
        }
        return this.moveRoom(this.farmName);
    }

    // role.farmer.js taskFarm + role.collector.js taskCollect
    farm() {
        const c = this.cc;
        if (!c.store.getFreeCapacity()) return false;
        return c.taskPickupAny() ||
            c.taskWithdrawAny() ||
            c.taskHarvestSpots();
    }

    deploy() {
        const c = this.cc;
        // Energy goes to the storage once one stands: the nearest store
        // (taskTransferEnergy) was the asrc container on the way in, which
        // four farmers filled to 2000 in 70 ticks, stalling the miner on it
        // until the haulers carried it on (E6N7, 3 Dec 2026).
        const storage = c.room.storage;
        const bank = storage?.my && c.store.energy &&
            storage.store.getFreeCapacity(RESOURCE_ENERGY) >= c.store.energy;
        return (bank && c.taskTransfer(storage, RESOURCE_ENERGY)) ||
            c.taskTransferResources() ||
            c.taskBuildOrdered() ||
            c.taskRepairOrdered() ||
            c.goUpgradeController(c.room.controller);
    }

    // role.farmer.js afterFarmer
    after() {
        if (!this.c) return;
        const c = this.cc;
        c.idleNom();
        c.idleBuild() || c.idleRepairAny() || c.idleUpgrade();
    }
}
