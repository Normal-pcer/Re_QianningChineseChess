var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
import { world } from "./world.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { decodeExpire, decodeValue, encodeExpire, encodeValue } from "./snapshotValue.js";
class MergeStrategy extends Serializable {
}
let PlusMergeStategy = class PlusMergeStategy extends MergeStrategy {
    merge(arg1, arg2) {
        return arg1 + arg2;
    }
};
PlusMergeStategy = __decorate([
    TypeRegistry.register()
], PlusMergeStategy);
let OverrideMergeStategy = class OverrideMergeStategy extends MergeStrategy {
    merge(arg1, arg2) {
        return arg2;
    }
};
OverrideMergeStategy = __decorate([
    TypeRegistry.register()
], OverrideMergeStategy);
export class AttributeProvider {
    multiplicationAreas;
    constructor(base) {
        this.multiplicationAreas = [];
        this.multiplicationAreas.push(new MultiplicationArea(base, "Base"));
    }
    get result() {
        return this.multiplicationAreas[0].result;
    }
    area(index) {
        return this.multiplicationAreas[0];
    }
}
/**
 * 数值属性提供器。
 * 如果 T 不是数字，则只有首个乘区会生效
 */
export class NumberAttributeProvider extends AttributeProvider {
    constructor(base) {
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
    area(index) {
        while (index >= this.multiplicationAreas.length) {
            let area = new MultiplicationArea(1);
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
        if (improve == 0)
            return `${base}`;
        else if (improve > 0)
            return `${base} + ${improve} = ${total}`;
        else
            return `${base} - ${-improve} = ${total}`;
    }
}
export class MultiplicationArea {
    base;
    modifiers = [];
    description = "";
    constructor(base, description = "", modifiers = []) {
        this.base = base;
        this.modifiers = modifiers;
        this.description = description;
    }
    modify(attributeModifier) {
        this.modifiers.push(attributeModifier);
        return attributeModifier;
    }
    modified(...attributeModifiers) {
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
            if (!modifier.enabled)
                continue;
            if (modifier.expire < world.round)
                continue;
            result = modifier.operation.merge(result, modifier.amount);
        }
        return result;
    }
    /**
     * 清理已失效或已过期的修饰器。由规则层的显式清理阶段调用。
     */
    prune() {
        this.modifiers = this.modifiers.filter((modifier) => {
            if (!modifier.enabled)
                return !modifier.clearOnDisable;
            if (modifier.expire < world.round)
                return !modifier.clearOnExpire;
            return true;
        });
    }
}
let AttributeModifier = class AttributeModifier extends Serializable {
    amount;
    expire = Infinity;
    operation;
    enabled = true;
    clearOnExpire = true;
    clearOnDisable = true;
    id = 0;
    /**
     * 如果operation为null，则会应用如下默认操作：
     * 1. 如果T是数字，则使用加法
     * 2. 如果T不是数字，则使用覆盖
     *
     * @param expireOffset -当为数字时，表示参数expire的偏移量，此时实际过期时间为当前时间之后再经过
     * ($expire-$expireOffset)回合；当为null时，表示参数expire直接作为过期回合号
     * @param numberModifier - 如果为true，则amount会被优先视为数字，否则视为普通值；如果amount不是数字，则该参数无效
     */
    constructor(amount, expire = Infinity, expireOffset = -1, operation = null, numberModifier = true, clearOnExpire = true, clearOnDisable = true) {
        super();
        this.amount = amount;
        if (operation === null) {
            if (typeof amount === "number" && numberModifier) {
                this.operation = new PlusMergeStategy();
            }
            else {
                this.operation = new OverrideMergeStategy();
            }
        }
        else {
            this.operation = operation;
        }
        if (expireOffset === null)
            this.expire = expire;
        else
            this.expire = world.round + expire + expireOffset;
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
        if (this.expire === null || this.expire === undefined)
            this.expire = Infinity;
        if (this.id >= 0)
            world.modifiers[this.id] = this;
    }
    enable() {
        this.enabled = true;
    }
    disable() {
        this.enabled = false;
    }
};
AttributeModifier = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Number, Object, Object, Boolean, Boolean, Boolean])
], AttributeModifier);
export { AttributeModifier };
/** 把修饰器登记进当前世界的修饰器表，并分配稳定 id。 */
export function registerAttributeModifier(modifier) {
    let id = world.nextModifierId;
    while (world.modifiers[id] !== undefined)
        id++;
    modifier.id = id;
    world.modifiers[id] = modifier;
    world.nextModifierId = id + 1;
    return modifier;
}
export function getAttributeModifierById(id) {
    return world.modifiers[id];
}
export function modifierToData(modifier) {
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
export function modifierFromData(data) {
    const modifier = Object.create(AttributeModifier.prototype);
    modifier.id = data.id;
    modifier.amount = decodeValue(data.amount);
    modifier.expire = decodeExpire(data.expire);
    modifier.operation = decodeValue(data.operation);
    modifier.enabled = data.enabled;
    modifier.clearOnExpire = data.clearOnExpire;
    modifier.clearOnDisable = data.clearOnDisable;
    return modifier;
}
export function providerToData(provider) {
    return {
        areas: provider.multiplicationAreas.map((area) => ({
            base: encodeValue(area.base),
            description: area.description,
            modifiers: area.modifiers.map((modifier) => modifier.id),
        })),
    };
}
function areasFromData(data, lookup) {
    return data.areas.map((area) => new MultiplicationArea(decodeValue(area.base), area.description, area.modifiers.map((id) => lookup(id))));
}
export function numberProviderFromData(data, lookup) {
    const provider = Object.create(NumberAttributeProvider.prototype);
    provider.multiplicationAreas = areasFromData(data, lookup);
    return provider;
}
export function callbackProviderFromData(data, lookup) {
    const provider = Object.create(AttributeProvider.prototype);
    provider.multiplicationAreas = areasFromData(data, lookup);
    return provider;
}
//# sourceMappingURL=attributeProvider.js.map