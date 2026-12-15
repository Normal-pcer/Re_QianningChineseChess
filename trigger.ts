import { Damage } from "./damage.js";
import { Serializable } from "./serialize.js";
import { world } from "./world.js";
import type { Piece } from "./piece.js";
import type { StatusEffect } from "./effect.js";
import type { AttributeModifier } from "./attributeProvider.js";

export abstract class Trigger extends Serializable {
    public event: string;
    abstract action(...args: any[]): void;

    constructor(event: string) {
        super();
        this.event = event;
    }
}

export class TriggerManager {
    static get triggers(): Trigger[] {
        return world.triggers;
    }
    static set triggers(value: Trigger[]) {
        world.triggers = value;
    }
    static addTrigger(trigger: Trigger) {
        world.triggers.push(trigger);
    }
    static trigger(event: string, ...args: any[]) {
        // 遍历副本：触发器执行过程中可能追加或移除触发器。
        for (let trigger of world.triggers.slice()) {
            if (trigger.event === event) {
                trigger.action(...args);
            }
        }
    }
    static setTriggers(triggers: Trigger[]) {
        world.triggers = triggers;
    }
}

export abstract class DamageTrigger extends Trigger {
    public static event: string = "DamageTrigger";
    constructor() {
        super("DamageTrigger");
    }
}

/* ------------------------------ 触发器的快照编解码 ------------------------------ */

export interface TriggerDecodeContext {
    getPiece(id: string): Piece | null;
    getEffect(pieceId: string, effectId: string | null): StatusEffect | null;
    getModifier(id: number): AttributeModifier<any> | null;
}

export interface TriggerCodec {
    type: string;
    /** 返回纯数据对象（必须包含 type 字段）。 */
    encode(trigger: Trigger): any;
    /** 用当前新世界里的棋子 / 效果 / 修饰器重建触发器。 */
    decode(data: any, context: TriggerDecodeContext): Trigger;
}

const codecByCtor = new Map<Function, TriggerCodec>();
const codecByType = new Map<string, TriggerCodec>();

export function registerTriggerCodec(ctor: Function, codec: TriggerCodec) {
    codecByCtor.set(ctor, codec);
    codecByType.set(codec.type, codec);
}

export function triggerToData(trigger: Trigger): any {
    const codec = codecByCtor.get(trigger.constructor);
    if (!codec) {
        throw new Error(`触发器 ${trigger.constructor.name} 没有注册快照编码器`);
    }
    return codec.encode(trigger);
}

export function triggerFromData(data: any, context: TriggerDecodeContext): Trigger {
    if (!data || typeof data.type !== "string") {
        throw new Error("触发器快照缺少 type 字段");
    }
    const codec = codecByType.get(data.type);
    if (!codec) throw new Error(`未知的触发器类型：${data.type}`);
    return codec.decode(data, context);
}
