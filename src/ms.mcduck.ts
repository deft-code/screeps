import { register } from "process";
import { PowerCreepService } from "ms.furiosa";

// The power creep McDuck's service (19 Nov 2026): PowerCreepService
// (ms.furiosa.ts) under his name. scheduleService('McDuck'); a flag named
// McDuck pins his home power spawn room, and the quest flag
// "operate_McDuck" in a room has him run the operate quest there
// (operatequest.ts): PWR_OPERATE_FACTORY for the room's FactoryPlan,
// PWR_OPERATE_LAB on the reacting labs, ops.
@register
export class McDuck extends PowerCreepService { }
