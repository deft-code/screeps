import { workEnergyOf } from "intents";
import { CreepCarry } from "creep.carry";
import { injecter } from "roomobj";
import { TaskRet } from "Tasker";

@injecter(Creep)
export class CreepHarvest extends CreepCarry {
    goHarvest(src: Source | Deposit, move = true): TaskRet {
        const err = this.harvest(src);
        this.dlog(`goharvest ${err}`);
        if (err === OK) {
            this.intents.setWork(src, workEnergyOf(this, "harvest", src));
            return 'harvesting';
        }
        if (move && err === ERR_NOT_IN_RANGE) {
            return this.moveNear(src);
        }
        return false;
    }
}