import { register } from "process";
import { PowerCreepService } from "ms.furiosa";

// The power creep Lilith's service (16 Nov 2026): PowerCreepService
// (ms.furiosa.ts) under her name. scheduleService('Lilith'). Her quests are
// the flags named "<quest><n>_Lilith": "newroom_Lilith" in a room being
// started (placed by that room's Startup mission for its `operator`, or by
// hand) has her run the newroom quest there.
@register
export class Lilith extends PowerCreepService { }
