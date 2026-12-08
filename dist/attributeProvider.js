var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
import { round } from "./round.js";
import { Serializable, TypeRegistry } from "./serialize.js";
let attributeModifierId = 0;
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
export const modifiers = {};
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
 * 属性提供器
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
class MultiplicationArea {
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
    get result() {
        let result = this.base;
        // 遍历副本：数组里可能同时存在已失效的修饰器，而下面会把它 splice 掉。
        // 直接对 this.modifiers 做 for...of 会因此打乱索引，漏算紧随其后的那一个修饰器。
        for (let modifier of this.modifiers.slice()) {
            if (!modifier.enabled) {
                if (modifier.clearOnDisable)
                    this.modifiers.splice(this.modifiers.indexOf(modifier), 1);
            }
            else if (modifier.expire < round) {
                if (modifier.clearOnExpire)
                    this.modifiers.splice(this.modifiers.indexOf(modifier), 1);
            }
            else {
                result = modifier.operation.merge(result, modifier.amount);
            }
        }
        return result;
    }
}
let AttributeModifier = class AttributeModifier extends Serializable {
    amount;
    expire = Infinity;
    operation;
    enabled = true;
    clearOnExpire = true;
    clearOnDisable = true;
    id;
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
            this.expire = round + expire + expireOffset;
        this.clearOnExpire = clearOnExpire;
        this.clearOnDisable = clearOnDisable;
        if (amount === undefined) {
            // 反序列化时用来占位的无参构造：真正的内容随后会被逐字段覆盖，
            // 这里不要占用全局 id，否则会在注册表里留下一堆空壳。
            this.id = -1;
            return;
        }
        while (modifiers[attributeModifierId] !== undefined) {
            attributeModifierId++;
        }
        this.id = attributeModifierId;
        modifiers[attributeModifierId] = this;
        attributeModifierId++;
    }
    /**
     * 反序列化之后把自身登记回全局表。
     * StatusEffect 通过 relatedModifierIds 查表拿修饰器，所以这一步是必须的。
     */
    afterRevive() {
        // Infinity 无法用 JSON 表示，序列化后会变成 null；恢复成「永不过期」。
        if (this.expire === null || this.expire === undefined)
            this.expire = Infinity;
        if (this.id >= 0)
            modifiers[this.id] = this;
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
export function getAttributeModifierById(id) {
    return modifiers[id];
}
//# sourceMappingURL=attributeProvider.js.map