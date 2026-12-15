import { Serializable } from "./serialize.js";
import { world } from "./world.js";
export class Trigger extends Serializable {
    event;
    constructor(event) {
        super();
        this.event = event;
    }
}
export class TriggerManager {
    static get triggers() {
        return world.triggers;
    }
    static set triggers(value) {
        world.triggers = value;
    }
    static addTrigger(trigger) {
        world.triggers.push(trigger);
    }
    static trigger(event, ...args) {
        // 遍历副本：触发器执行过程中可能追加或移除触发器。
        for (let trigger of world.triggers.slice()) {
            if (trigger.event === event) {
                trigger.action(...args);
            }
        }
    }
    static setTriggers(triggers) {
        world.triggers = triggers;
    }
}
export class DamageTrigger extends Trigger {
    static event = "DamageTrigger";
    constructor() {
        super("DamageTrigger");
    }
}
const codecByCtor = new Map();
const codecByType = new Map();
export function registerTriggerCodec(ctor, codec) {
    codecByCtor.set(ctor, codec);
    codecByType.set(codec.type, codec);
}
export function triggerToData(trigger) {
    const codec = codecByCtor.get(trigger.constructor);
    if (!codec) {
        throw new Error(`触发器 ${trigger.constructor.name} 没有注册快照编码器`);
    }
    return codec.encode(trigger);
}
export function triggerFromData(data, context) {
    if (!data || typeof data.type !== "string") {
        throw new Error("触发器快照缺少 type 字段");
    }
    const codec = codecByType.get(data.type);
    if (!codec)
        throw new Error(`未知的触发器类型：${data.type}`);
    return codec.decode(data, context);
}
//# sourceMappingURL=trigger.js.map