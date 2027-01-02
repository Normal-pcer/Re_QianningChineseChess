var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
import { AttributeModifier } from "./attributeProvider.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { registerTickActionFactory, StatusEffect, TickActionStrategy } from "./effect.js";
import { showHealNumber } from "./healVisuals.js";
import { round } from "./round.js";
import { TypeRegistry } from "./serialize.js";
/**
 * 剧毒药水的扣血下限：无论叠了多少层毒，至多把目标生命值压到生命值上限的 5%。
 * 与卡面描述「至多使生命值降低到 5%」保持一致，因此毒伤永远不会致死。
 */
const POTION_HEALTH_FLOOR_RATIO = 0.05;
/**
 * 一个便利基类，用于创建一些相似的状态效果。
 * 可以看作工厂类。
 */
export class StatusEffectTemplate {
    name;
    id;
    negative = false;
    /**
     * 单击效果时显示的完整描述。
     * 默认返回 null，表示不展示额外文本框；需要长文本时覆盖此方法。
     */
    getFullDescription(level) {
        return null;
    }
    createTickAction(level) {
        return null;
    }
    constructor(name, id) {
        this.name = name;
        this.id = id;
    }
    isNegative() {
        return this.negative;
    }
    /**
     * 创建一个状态效果实例。
     * @param level 状态效果等级。
     * @param expire 状态效果过期时间。
     * @param expireOffset 状态效果过期时间偏移量。
     *
     * expire 和 expireOffset 的具体含义，见 StatusEffect 类的文档。
     */
    apply(target, level, expire = Infinity, expireOffset = -1) {
        let realExpire = expireOffset !== null ? expireOffset + round + expire : expire;
        let modifiers = this.onApply(target, level, realExpire);
        let effect = new StatusEffect(this.name, this.id, this.getDescription(level), modifiers, level, expire, -1, this.getFullDescription(level));
        let tickAction = this.createTickAction(level);
        if (tickAction !== null) {
            effect.setTickAction(tickAction);
        }
        if (this.isNegative()) {
            effect.setNegative();
        }
        target.pushEffects(effect);
    }
}
export class StrengthEffectTemplate extends StatusEffectTemplate {
    constructor() {
        super("力量", "strength");
    }
    getDescription(level) {
        return `攻击力提升 ${Math.round(5 + level * 10)}%`;
    }
    onApply(target, level, expire) {
        let modifier = new AttributeModifier((5 + level * 10) / 100, expire, null);
        target.attackDamage.area(1).modify(modifier);
        return [modifier];
    }
}
export class WeaknessEffectTemplate extends StatusEffectTemplate {
    negative = true;
    constructor() {
        super("虚弱", "weakness");
    }
    getDescription(level) {
        return `攻击力降低 ${Math.round(20 + level * 20)}%，防御力降低 ${Math.round(25 + level * 25)}%`;
    }
    onApply(target, level, expire) {
        const attackModifier = new AttributeModifier(-(20 + level * 20) / 100, expire, null);
        const defenseModifier = new AttributeModifier(-(25 + level * 25) / 100, expire, null);
        target.attackDamage.area(1).modify(attackModifier);
        target.defense.area(1).modify(defenseModifier);
        return [attackModifier, defenseModifier];
    }
}
let RegenerationTickAction = class RegenerationTickAction extends TickActionStrategy {
    level;
    constructor(level) {
        super();
        this.level = level;
    }
    action(target) {
        let limit = target.maxHealth.result;
        let heal = limit * (0.025 * this.level) + 60 * this.level;
        const before = target.health;
        target.health = Math.min(target.health + heal, limit);
        if (!target.dead && target.health > before) {
            showHealNumber(target, target.health - before);
        }
    }
    serializeData() {
        return { kind: "RegenerationTickAction", level: this.level };
    }
};
RegenerationTickAction = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Number])
], RegenerationTickAction);
export { RegenerationTickAction };
export class RegenerationEffectTemplate extends StatusEffectTemplate {
    constructor() {
        super("生命恢复", "regeneration");
    }
    getDescription(level) {
        return `每一轮回复 ${2.5 * level}% 生命值上限 + ${60 * level} 点生命值。`;
    }
    onApply(target, level, expire) {
        return [];
    }
    createTickAction(level) {
        return new RegenerationTickAction(level);
    }
}
let PotionTickAction = class PotionTickAction extends TickActionStrategy {
    level;
    constructor(level) {
        super();
        this.level = level;
    }
    action(target) {
        let limit = target.maxHealth.result;
        if (target.health <= 0)
            return;
        // 剧毒不致死：已经在下限以下就不再结算，免得刷出 0 点伤害
        if (target.health <= limit * POTION_HEALTH_FLOOR_RATIO)
            return;
        let damageAmount = (2 * this.level + 1) / 100 * limit + 40 * this.level;
        let damageObject = new Damage(DamageType.Magic, damageAmount, null, target);
        damageObject.withHealthFloor(POTION_HEALTH_FLOOR_RATIO);
        damageObject.apply();
    }
    serializeData() {
        return { kind: "PotionTickAction", level: this.level };
    }
};
PotionTickAction = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Number])
], PotionTickAction);
registerTickActionFactory("RegenerationTickAction", (data) => new RegenerationTickAction(Number(data.level)));
registerTickActionFactory("PotionTickAction", (data) => new PotionTickAction(Number(data.level)));
export class PotionEffectTemplate extends StatusEffectTemplate {
    negative = true;
    constructor() {
        super("剧毒", "potion");
    }
    getDescription(level) {
        return `每轮造成 ${2 * level + 1}% 生命值上限 + ${40 * level} 的魔法伤害，至多使生命值降低到 ${POTION_HEALTH_FLOOR_RATIO * 100}%。`;
    }
    onApply(target, level, expire) {
        return [];
    }
    createTickAction(level) {
        return new PotionTickAction(level);
    }
}
//# sourceMappingURL=effectTemplate.js.map