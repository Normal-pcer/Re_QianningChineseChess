import { world } from "./world.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { decodeExpire, decodeValue, encodeExpire, encodeValue, type EncodedValue } from "./snapshotValue.js";

abstract class MergeStrategy<T> extends Serializable {
    abstract merge(arg1: T, arg2: T): T;
}

@TypeRegistry.register()
class PlusMergeStategy extends MergeStrategy<number> {
    merge(arg1: number, arg2: number) {
        return arg1 + arg2;
    }
}

@TypeRegistry.register()
class OverrideMergeStategy extends MergeStrategy<any> {
    merge(arg1: any, arg2: any) {
        return arg2;
    }
}

export class AttributeProvider<T> {
    multiplicationAreas: MultiplicationArea<T>[];

    constructor(base: T) {
        this.multiplicationAreas = [];
        this.multiplicationAreas.push(new MultiplicationArea(base, "Base"));
    }

    get result() {
        return this.multiplicationAreas[0].result;
    }

    area(index: number) {
        return this.multiplicationAreas[0];
    }
}

/**
 * 数值属性提供器。
 * 如果 T 不是数字，则只有首个乘区会生效
 */
export class NumberAttributeProvider extends AttributeProvider<number> {
    constructor(base: number) {
        super(base);
        this.multiplicationAreas.push(new MultiplicationArea(1, "Improve"));
    }

    get result() {
        let result = 1;
        for (let area of this.multiplicationAreas) {
            result *= area.result;
        }
        return result;
    }

    area(index: number) {
        while (index >= this.multiplicationAreas.length) {
            let area = new MultiplicationArea<number>(1);
            this.multiplicationAreas.push(area);
        }
        return this.multiplicationAreas[index];
    }

    toExpression(round = true) {
        let base = this.area(0).result;
        let total = this.result;
        let improve = total - base;

        if (round) {
            base = Math.round(base);
            improve = Math.round(improve);
            total = Math.round(total);
        }
        if (improve == 0) return `${base}`;
        else if (improve > 0) return `${base} + ${improve} = ${total}`;
        else return `${base} - ${-improve} = ${total}`;
    }
}

export class MultiplicationArea<T> {
    base: T;
    modifiers: AttributeModifier<T>[] = [];
    description: string = "";

    constructor(base: T, description = "", modifiers: AttributeModifier<T>[] = []) {
        this.base = base;
        this.modifiers = modifiers;
        this.description = description;
    }

    modify(attributeModifier: AttributeModifier<T>) {
        this.modifiers.push(attributeModifier);
        return attributeModifier;
    }

    modified(...attributeModifiers: AttributeModifier<T>[]) {
        for (let modifier of attributeModifiers) {
            this.modifiers.push(modifier);
        }
        return this;
    }

    /**
     * 计算乘区结果。这是一个纯读取操作：不会删除数组里的修饰器。
     * 失效或过期的修饰器直接跳过；真正的清理交给 prune()。
     */
    get result() {
        let result = this.base;
        for (const modifier of this.modifiers) {
            if (!modifier.enabled) continue;
            if (modifier.expire < world.round) continue;
            result = modifier.operation.merge(result, modifier.amount);
        }
        return result;
    }

    /**
     * 清理已失效或已过期的修饰器。由规则层的显式清理阶段调用。
     */
    prune() {
        this.modifiers = this.modifiers.filter((modifier) => {
            if (!modifier.enabled) return !modifier.clearOnDisable;
            if (modifier.expire < world.round) return !modifier.clearOnExpire;
            return true;
        });
    }
}

export interface ModifierData {
    id: number;
    amount: EncodedValue;
    expire: number | null;
    operation: EncodedValue;
    enabled: boolean;
    clearOnExpire: boolean;
    clearOnDisable: boolean;
}

@TypeRegistry.register()
export class AttributeModifier<T> extends Serializable {
    amount: T;
    expire: number = Infinity;
    operation: MergeStrategy<T>;
    enabled: boolean = true;
    clearOnExpire: boolean = true;
    clearOnDisable: boolean = true;
    id: number = 0;

    /**
     * 如果operation为null，则会应用如下默认操作：
     * 1. 如果T是数字，则使用加法
     * 2. 如果T不是数字，则使用覆盖
     *
     * @param expireOffset -当为数字时，表示参数expire的偏移量，此时实际过期时间为当前时间之后再经过
     * ($expire-$expireOffset)回合；当为null时，表示参数expire直接作为过期回合号
     * @param numberModifier - 如果为true，则amount会被优先视为数字，否则视为普通值；如果amount不是数字，则该参数无效
     */
    constructor(
        amount: T,
        expire: number = Infinity,
        expireOffset: number | null = -1,
        operation: null | MergeStrategy<T> = null,
        numberModifier: boolean = true,
        clearOnExpire: boolean = true,
        clearOnDisable: boolean = true
    ) {
        super();
        this.amount = amount;
        if (operation === null) {
            if (typeof amount === "number" && numberModifier) {
                this.operation = new PlusMergeStategy() as any;
            } else {
                this.operation = new OverrideMergeStategy();
            }
        } else {
            this.operation = operation;
        }
        if (expireOffset === null) this.expire = expire;
        else this.expire = world.round + expire + expireOffset;
        this.clearOnExpire = clearOnExpire;
        this.clearOnDisable = clearOnDisable;
        this.enabled = true;

        registerAttributeModifier(this);
    }

    /**
     * 旧版通用反序列化钩子保留作兼容；新快照路径走 modifierFromData，
     * 不经过构造函数，也不会改写全局表以外的状态。
     */
    afterRevive() {
        if (this.expire === null || this.expire === undefined) this.expire = Infinity;
        if (this.id >= 0) world.modifiers[this.id] = this;
    }

    enable() {
        this.enabled = true;
    }

    disable() {
        this.enabled = false;
    }
}

/** 把修饰器登记进当前世界的修饰器表，并分配稳定 id。 */
export function registerAttributeModifier<T>(modifier: AttributeModifier<T>): AttributeModifier<T> {
    let id = world.nextModifierId;
    while (world.modifiers[id] !== undefined) id++;
    modifier.id = id;
    world.modifiers[id] = modifier;
    world.nextModifierId = id + 1;
    return modifier;
}

export function getAttributeModifierById(id: number) {
    return world.modifiers[id];
}

export type ModifierLookup = (id: number) => AttributeModifier<any>;

export interface ProviderData {
    areas: Array<{
        base: EncodedValue;
        description: string;
        modifiers: number[];
    }>;
}

export function modifierToData(modifier: AttributeModifier<any>): ModifierData {
    return {
        id: modifier.id,
        amount: encodeValue(modifier.amount),
        expire: encodeExpire(modifier.expire),
        operation: encodeValue(modifier.operation),
        enabled: modifier.enabled,
        clearOnExpire: modifier.clearOnExpire,
        clearOnDisable: modifier.clearOnDisable,
    };
}

/** 直接构造空壳再逐字段赋值，不触发构造函数的登记与过期时间推算。 */
export function modifierFromData(data: ModifierData): AttributeModifier<any> {
    const modifier = Object.create(AttributeModifier.prototype) as AttributeModifier<any>;
    modifier.id = data.id;
    modifier.amount = decodeValue(data.amount);
    modifier.expire = decodeExpire(data.expire);
    modifier.operation = decodeValue(data.operation);
    modifier.enabled = data.enabled;
    modifier.clearOnExpire = data.clearOnExpire;
    modifier.clearOnDisable = data.clearOnDisable;
    return modifier;
}

export function providerToData(provider: AttributeProvider<any>): ProviderData {
    return {
        areas: provider.multiplicationAreas.map((area) => ({
            base: encodeValue(area.base),
            description: area.description,
            modifiers: area.modifiers.map((modifier) => modifier.id),
        })),
    };
}

function areasFromData(data: ProviderData, lookup: ModifierLookup): MultiplicationArea<any>[] {
    return data.areas.map(
        (area) =>
            new MultiplicationArea<any>(
                decodeValue(area.base),
                area.description,
                area.modifiers.map((id) => lookup(id))
            )
    );
}

export function numberProviderFromData(
    data: ProviderData,
    lookup: ModifierLookup
): NumberAttributeProvider {
    const provider = Object.create(NumberAttributeProvider.prototype) as NumberAttributeProvider;
    provider.multiplicationAreas = areasFromData(data, lookup);
    return provider;
}

export function callbackProviderFromData<T>(
    data: ProviderData,
    lookup: ModifierLookup
): AttributeProvider<T> {
    const provider = Object.create(AttributeProvider.prototype) as AttributeProvider<T>;
    provider.multiplicationAreas = areasFromData(data, lookup);
    return provider;
}
