var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var AreaGunActionStrategy_1;
import { AttributeModifier } from "./attributeProvider.js";
import { returnCardById } from "./cardLooting.js";
import { castCardToTarget, hideCardShowcase, screenPointOfPiece, } from "./cardShowcase.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { defaultQuasiMoveTargets, repelSuccessProbability } from "./defaultDamageBehaviors.js";
import { filterGrids, ray } from "./defaultMovingBehaviors.js";
import { StatusEffect } from "./effect.js";
import { PotionEffectTemplate, RegenerationEffectTemplate, StrengthEffectTemplate, WeaknessEffectTemplate, } from "./effectTemplate.js";
import { showHealNumber } from "./healVisuals.js";
import { recordTrajectoryAction } from "./ruleHooks.js";
import { damageFloatLimit, Piece, PieceType } from "./piece.js";
import { PieceActionStrategy, PieceAttackingStrategy, PieceMovingStrategy, } from "./pieceStrategy.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { getCurrentTeam, round } from "./round.js";
import { getCurrentSelection, ItemType, SelectionManager, setCurrentSelection, SingleSelection, } from "./selection.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { TriggerManager, DamageTrigger, registerTriggerCodec } from "./trigger.js";
import { Vector2 } from "./vector.js";
/**
 * 行为卡。
 * 在使用时调用 onApply() 方法。
 */
export class ActionCard extends Serializable {
    name;
    id;
    /** 卡面上显示的简化文字。 */
    description;
    /**
     * 选中卡牌、尚未选取目标时显示的完整效果描述。
     * 为 null 时不展示额外文本框——大多数卡牌都属于这种情况。
     */
    fullDescription;
    /** 稀有度，默认普通卡。 */
    rarity;
    /** 传奇卡的配色主题，普通卡为 "none"。 */
    theme;
    enabled = true;
    constructor(name, id, description, fullDescription = null, rarity = "common", theme = "none") {
        super();
        this.name = name;
        this.id = id;
        this.description = description;
        this.fullDescription = fullDescription;
        this.rarity = rarity;
        this.theme = theme;
    }
    apply() {
        this.onApply();
    }
    /** 供「追忆」轨迹复判：卡牌当前对给定目标（棋子或格点）是否满足目标条件（不检查手牌与存活，由调用方判）。 */
    canTarget(_target) {
        return true;
    }
    /** 供「追忆」轨迹重放：不经过选子器，直接对指定目标执行卡牌效果。 */
    applyTarget(_target) {
        this.onApply();
    }
}
let TestActionCard = class TestActionCard extends ActionCard {
    constructor() {
        super("测试卡牌", "test", "这是一个测试卡牌");
    }
    onApply() {
        console.log("使用测试卡牌");
    }
};
TestActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], TestActionCard);
export { TestActionCard };
/**
 * 进行一次单选棋子，然后进行接下来的操作。
 * pieceType 成员指定棋子类型，null 表示没有限制
 */
export class SelectorActionCard extends ActionCard {
    pieceType;
    constructor(name, id, description, pieceType = PieceType.None, fullDescription = null) {
        super(name, id, description, fullDescription);
        this.pieceType = pieceType;
    }
    /** 该棋子是否可以被本卡选中。子类可覆盖以追加阵营等限制。 */
    isValidTarget(piece) {
        return piece.type === this.pieceType || this.pieceType === PieceType.None;
    }
    canTarget(target) {
        return target instanceof Piece && !target.dead && this.isValidTarget(target);
    }
    applyTarget(target) {
        if (target instanceof Piece)
            this.final(target);
    }
    onApply() {
        // 进行一次选择
        let currentSelection = getCurrentSelection();
        // 新的选择
        let targetSelection = new SelectionManager(new SingleSelection([], ItemType.Piece, `请选择要应用「${this.name}」的棋子`, (item) => {
            if (item.data instanceof Piece) {
                return this.isValidTarget(item.data);
            }
            return false;
        }))
            .once() // 只能选择一次
            .oncancel((_) => {
            hideCardShowcase();
            returnCardById(this.id);
        })
            .replaceWithFinally(currentSelection) // 回到当前选择
            .final((result) => {
            let target = result[0]?.data;
            if (target instanceof Piece) {
                recordTrajectoryAction({
                    kind: "card",
                    cardId: this.id,
                    targetKind: "piece",
                    targetPieceId: target.id,
                });
                // 悬浮卡存在时先播放消散→粒子飞行，命中瞬间再结算；否则立即结算。
                castCardToTarget(this, screenPointOfPiece(target), () => {
                    this.final(target);
                });
            }
        });
        setCurrentSelection(targetSelection);
    }
}
let StrengthPotionActionCard = class StrengthPotionActionCard extends SelectorActionCard {
    constructor() {
        super("力量药水", "streangthPotion", "持续 3 回合-选中棋子的攻击力提升 15%");
    }
    final(target) {
        let factory = new StrengthEffectTemplate();
        factory.apply(target, 1, 3 * 2);
    }
};
StrengthPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], StrengthPotionActionCard);
export { StrengthPotionActionCard };
let HighGunAttackingStrategy = class HighGunAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece) {
        return ray(piece.position, new Vector2(1, 0), 2, 1).concat(ray(piece.position, new Vector2(-1, 0), 2, 1), ray(piece.position, new Vector2(0, 1), 2, 1), ray(piece.position, new Vector2(0, -1), 2, 1));
    }
};
HighGunAttackingStrategy = __decorate([
    TypeRegistry.register()
], HighGunAttackingStrategy);
let HighGunActionCardEndTrigger = class HighGunActionCardEndTrigger extends DamageTrigger {
    piece;
    effect;
    constructor(piece, effect) {
        super();
        this.piece = piece;
        this.effect = effect;
    }
    action(damage) {
        if (this.piece !== null && damage.source === this.piece && this.effect !== null) {
            this.effect.disable();
        }
    }
};
HighGunActionCardEndTrigger = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Object])
], HighGunActionCardEndTrigger);
export { HighGunActionCardEndTrigger };
/**
 * 高射炮。
 */
let HighGunActionCard = class HighGunActionCard extends SelectorActionCard {
    constructor() {
        super("高射炮", "highGun", "下一次攻击允许间隔至多两个棋子", PieceType.Gun);
    }
    final(piece) {
        let modifier = new AttributeModifier(new HighGunAttackingStrategy());
        piece.attackingTargetsCallback.area(0).modify(modifier);
        let effect = new StatusEffect("高射炮", "highGun", "下一次攻击允许间隔至多两个棋子", [modifier]);
        piece.pushEffects(effect);
        TriggerManager.addTrigger(new HighGunActionCardEndTrigger(piece, effect));
    }
};
HighGunActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], HighGunActionCard);
export { HighGunActionCard };
/**
 * “一马平川”状态下的马的移动、攻击策略
 */
let LimitlessHorseMovingStrategy = class LimitlessHorseMovingStrategy extends PieceMovingStrategy {
    getPosition(piece) {
        return filterGrids((pos) => piece.position.manhattanDistance(pos) == 3 &&
            piece.position.chebyshevDistance(pos) == 2);
    }
};
LimitlessHorseMovingStrategy = __decorate([
    TypeRegistry.register()
], LimitlessHorseMovingStrategy);
let LimitlessHorseAttackingStrategy = class LimitlessHorseAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece) {
        return filterGrids((pos) => piece.position.manhattanDistance(pos) == 3 &&
            piece.position.chebyshevDistance(pos) == 2);
    }
};
LimitlessHorseAttackingStrategy = __decorate([
    TypeRegistry.register()
], LimitlessHorseAttackingStrategy);
let LimitlessHorseActionCard = class LimitlessHorseActionCard extends SelectorActionCard {
    constructor() {
        super("一马平川", "limitlessHorse", "持续 3 回合 - 马的行动不再受「蹩马腿」限制", PieceType.Horse);
    }
    final(target) {
        let attackingModifier = new AttributeModifier(new LimitlessHorseAttackingStrategy(), 3 * 2);
        let movingModifier = new AttributeModifier(new LimitlessHorseMovingStrategy(), 3 * 2);
        let effect = new StatusEffect("一马平川", "limitlessHorse", "马的行动不再受「蹩马腿」限制", [attackingModifier, movingModifier]);
        target.pushEffects(effect);
        target.attackingTargetsCallback.area(0).modify(attackingModifier);
        target.movingDestinationsCallbackProvider.area(0).modify(movingModifier);
    }
};
LimitlessHorseActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], LimitlessHorseActionCard);
export { LimitlessHorseActionCard };
let WeaknessPotionActionCard = class WeaknessPotionActionCard extends SelectorActionCard {
    constructor() {
        super("虚弱药水", "weaknessPotion", "持续 3 回合 - 选中棋子的攻击力降低 20%");
    }
    final(target) {
        new WeaknessEffectTemplate().apply(target, 1, 3 * 2);
    }
};
WeaknessPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], WeaknessPotionActionCard);
export { WeaknessPotionActionCard };
let InstantHealthPotionActionCard = class InstantHealthPotionActionCard extends SelectorActionCard {
    constructor() {
        super("治疗药水", "instantHealthPotion", "选中棋子回复 600 点生命值");
    }
    final(target) {
        const before = target.health;
        target.health = Math.min(target.health + 600, target.maxHealth.result);
        if (target.health > before)
            showHealNumber(target, target.health - before);
        target.draw(); // 直接重绘棋子
    }
};
InstantHealthPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], InstantHealthPotionActionCard);
export { InstantHealthPotionActionCard };
let RegenerationPotionActionCard = class RegenerationPotionActionCard extends SelectorActionCard {
    constructor() {
        super("再生药水", "regenerationPotion", "持续 3 回合 - 选中棋子每回合回复 6% 生命值");
    }
    final(target) {
        new RegenerationEffectTemplate().apply(target, 1, 3 * 2);
    }
};
RegenerationPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], RegenerationPotionActionCard);
export { RegenerationPotionActionCard };
let PotionPotionActionCard = class PotionPotionActionCard extends SelectorActionCard {
    constructor() {
        super("剧毒药水", "potionPotion", "持续 3 回合 - 每轮造成 3% 生命值上限 + 40 的魔法伤害。至多使生命值降低到 5%。");
    }
    final(target) {
        new PotionEffectTemplate().apply(target, 1, 3 * 2);
    }
};
PotionPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], PotionPotionActionCard);
export { PotionPotionActionCard };
let PotionPotionEnhancedActionCard = class PotionPotionEnhancedActionCard extends SelectorActionCard {
    constructor() {
        super("剧毒药水（加强）", "potionPotionEnhanced", "持续 2 回合 - 每轮造成 5% 生命值上限 + 80 的魔法伤害。至多使生命值降低到 5%。");
    }
    final(target) {
        new PotionEffectTemplate().apply(target, 2, 2 * 2);
    }
};
PotionPotionEnhancedActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], PotionPotionEnhancedActionCard);
export { PotionPotionEnhancedActionCard };
let StrengthPotionEnhancedActionCard = class StrengthPotionEnhancedActionCard extends SelectorActionCard {
    constructor() {
        super("力量药水（加强）", "strengthPotionEnhanced", "持续 2 回合 - 选中棋子的攻击力提升 25%");
    }
    final(target) {
        new StrengthEffectTemplate().apply(target, 2, 2 * 2);
    }
};
StrengthPotionEnhancedActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], StrengthPotionEnhancedActionCard);
export { StrengthPotionEnhancedActionCard };
let StrengthPotionExtendedActionCard = class StrengthPotionExtendedActionCard extends SelectorActionCard {
    constructor() {
        super("力量药水（延长）", "strengthPotionExtended", "持续 5 回合 - 选中棋子的攻击力提升 15%");
    }
    final(target) {
        new StrengthEffectTemplate().apply(target, 1, 5 * 2);
    }
};
StrengthPotionExtendedActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], StrengthPotionExtendedActionCard);
export { StrengthPotionExtendedActionCard };
let SuperLaughingMovingStrategy = class SuperLaughingMovingStrategy extends PieceMovingStrategy {
    getPosition(piece) {
        return [];
    }
};
SuperLaughingMovingStrategy = __decorate([
    TypeRegistry.register()
], SuperLaughingMovingStrategy);
let SuperLaughingAttackingStrategy = class SuperLaughingAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece) {
        return [];
    }
};
SuperLaughingAttackingStrategy = __decorate([
    TypeRegistry.register()
], SuperLaughingAttackingStrategy);
let SuperLaughingActionCard = class SuperLaughingActionCard extends SelectorActionCard {
    constructor() {
        super("忍俊不禁", "superLaughing", "持续 2 回合 - 棋子不能主动移动和攻击。");
    }
    final(piece) {
        let movingModifier = new AttributeModifier(new SuperLaughingMovingStrategy(), 2 * 2);
        let attackingModifier = new AttributeModifier(new SuperLaughingAttackingStrategy(), 2 * 2);
        let effect = new StatusEffect("忍俊不禁", "superLaughing", "棋子不能主动移动和攻击。", [
            movingModifier,
            attackingModifier,
        ]).setNegative();
        piece.pushEffects(effect);
        piece.movingDestinationsCallbackProvider.area(0).modify(movingModifier);
        piece.attackingTargetsCallback.area(0).modify(attackingModifier);
    }
};
SuperLaughingActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], SuperLaughingActionCard);
export { SuperLaughingActionCard };
let WithBellAndTripodActionCard = class WithBellAndTripodActionCard extends SelectorActionCard {
    constructor() {
        super("戴钟之鼎", "withBellAndTripod", "持续 3 回合 - 选中棋子重量提升 6000%。");
    }
    final(piece) {
        let modifier = new AttributeModifier(60, 3 * 2);
        let effect = new StatusEffect("戴钟之鼎", "withBellAndTripod", "重量提升 6000%。", [
            modifier,
        ]);
        piece.weight.area(1).modify(modifier);
        piece.pushEffects(effect);
    }
};
WithBellAndTripodActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], WithBellAndTripodActionCard);
export { WithBellAndTripodActionCard };
/** 「决意流搏」的效果标识。 */
const DETERMINED_RESISTANCE_ID = "determinedResistance";
/** 每层「决意流搏」提供的暴击率加成。 */
const DETERMINED_RESISTANCE_STEP = 0.33;
/**
 * 「决意流搏」的层数增长与清除。
 * 每次造成非暴击伤害提升一级，造成暴击伤害时清除该棋子身上所有「决意流搏」增益。
 */
let DeterminedResistanceTrigger = class DeterminedResistanceTrigger extends DamageTrigger {
    piece;
    effect;
    modifier;
    constructor(piece, effect, modifier) {
        super();
        this.piece = piece;
        this.effect = effect;
        this.modifier = modifier;
    }
    action(damage) {
        if (this.piece === null ||
            this.effect === null ||
            this.modifier === null ||
            !this.effect.available)
            return;
        // 范围伤害使用虚拟棋子作为 source，这里统一取实际攻击者。
        const origin = damage.origin ?? damage.source;
        if (origin !== this.piece)
            return;
        if (damage.isCritical) {
            // 暴击：清除该棋子上所有「决意流搏」提供的增益。
            this.piece.statusEffects
                .filter((effect) => effect.id === DETERMINED_RESISTANCE_ID)
                .forEach((effect) => effect.disable());
        }
        else {
            // 非暴击：等级 +1，暴击率再加一层。持续时间不变。
            this.effect.setLevel((this.effect.level ?? 1) + 1);
            this.modifier.amount += DETERMINED_RESISTANCE_STEP;
        }
        this.piece.draw();
    }
};
DeterminedResistanceTrigger = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Object, Object])
], DeterminedResistanceTrigger);
export { DeterminedResistanceTrigger };
let DeterminedResistanceActionCard = class DeterminedResistanceActionCard extends SelectorActionCard {
    constructor() {
        super("决意流搏", DETERMINED_RESISTANCE_ID, "持续5回合 - 选中棋子暴击率提升 20%，并提供额外的暴击率加成。", PieceType.None, "持续 5 回合 - 选中棋子暴击率立即提升20%。持续时间内，每造成一次非暴击伤害，" +
            "额外提升33%暴击率；当造成暴击伤害，则清除所有「决意流搏」为这个棋子提供的增益。");
    }
    final(piece) {
        let modifier = new AttributeModifier(0.2, 5 * 2);
        // 重复施加：只刷新持续时间，等级与加成保持不变。
        const existing = piece.statusEffects.find((effect) => effect.id === DETERMINED_RESISTANCE_ID && effect.available);
        if (existing) {
            existing.expire = Math.max(existing.expire, modifier.expire);
            modifier.disable();
            piece.draw();
            return;
        }
        let effect = new StatusEffect("决意流搏", DETERMINED_RESISTANCE_ID, "暴击率提升 20%", [modifier], 1).setLevelDescriptionFactory(DETERMINED_RESISTANCE_ID, (level) => ({
            description: `暴击率提升 ${20 + 33 * (level - 1)}%`,
            fullDescription: `暴击率提升 ${20 + 33 * (level - 1)}%；持续时间内，每造成一次非暴击伤害，` +
                "本状态效果的等级提升一级；当造成暴击伤害，则清除本棋子的「决意流搏」效果。",
        }));
        piece.criticalRate.area(0).modify(modifier);
        piece.pushEffects(effect);
        TriggerManager.addTrigger(new DeterminedResistanceTrigger(piece, effect, modifier));
    }
};
DeterminedResistanceActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], DeterminedResistanceActionCard);
export { DeterminedResistanceActionCard };
let AreaGunActionStrategy = class AreaGunActionStrategy extends PieceActionStrategy {
    static { AreaGunActionStrategy_1 = this; }
    /** 范围伤害的伤害倍率。 */
    static spreadDamageScale = 0.4;
    /** 范围伤害使用的伤害类型。 */
    static spreadDamageType = DamageType.Ranged;
    static applyDamageToEnemyOnly(damageObject) {
        if (damageObject.target.team === damageObject.source?.team)
            return false;
        damageObject.apply();
        return true;
    }
    attack(thisPiece, targetCenter) {
        const spreadDamageScale = AreaGunActionStrategy_1.spreadDamageScale;
        const spreadDamageType = AreaGunActionStrategy_1.spreadDamageType;
        let centerPosition = targetCenter.position;
        let nearbyPositions = [
            centerPosition.add(new Vector2(0, 1)),
            centerPosition.add(new Vector2(0, -1)),
            centerPosition.add(new Vector2(1, 0)),
            centerPosition.add(new Vector2(-1, 0)),
        ];
        let targets = nearbyPositions
            .map((pos) => {
            return pos.owner;
        })
            .filter((piece) => piece != null);
        let centerDamageObject = thisPiece.SimulateAttack(targetCenter);
        centerDamageObject.origin = thisPiece;
        centerDamageObject.isAttack = true;
        // 模拟一个与中心棋子重合的虚拟棋子，直接使用中心棋子作为攻击源会识别成攻击队友
        let explosionCenter = Piece.virtualPiece(centerPosition);
        explosionCenter.team = thisPiece.team; // 正确标识队伍，而不是None
        let spreadDamageObjects = targets.map((target) => {
            let object = thisPiece.SimulateAttack(target);
            object.amount *= spreadDamageScale;
            object.type = spreadDamageType;
            object.source = explosionCenter;
            object.origin = thisPiece; // 范围伤害仍归属于实际攻击者
            return object;
        });
        // 先攻击外围，为击退腾出空间
        spreadDamageObjects.forEach(AreaGunActionStrategy_1.applyDamageToEnemyOnly);
        return AreaGunActionStrategy_1.applyDamageToEnemyOnly(centerDamageObject);
    }
};
AreaGunActionStrategy = AreaGunActionStrategy_1 = __decorate([
    TypeRegistry.register()
], AreaGunActionStrategy);
let AreaGunActionCardEndTrigger = class AreaGunActionCardEndTrigger extends DamageTrigger {
    piece;
    effect;
    constructor(piece, effect) {
        super();
        this.piece = piece;
        this.effect = effect;
    }
    action(damage) {
        if (this.piece !== null && damage.source === this.piece && this.effect !== null) {
            this.effect.disable(); // 禁用效果
        }
    }
};
AreaGunActionCardEndTrigger = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Object])
], AreaGunActionCardEndTrigger);
let AreaGunActionCard = class AreaGunActionCard extends SelectorActionCard {
    constructor() {
        super("威震四方", "areaGun", "一次性 - 选中的「炮」下次攻击造成范围伤害。");
    }
    final(piece) {
        let modifier = new AttributeModifier(new AreaGunActionStrategy());
        piece.attackActionCallbackProvider.area(0).modify(modifier);
        let effect = new StatusEffect("威震四方", "areaGun", "下一次攻击造成范围伤害", [modifier]);
        piece.pushEffects(effect);
        // 添加触发器，在主动攻击后移除效果，达到一次性使用。
        TriggerManager.addTrigger(new AreaGunActionCardEndTrigger(piece, effect));
    }
};
AreaGunActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], AreaGunActionCard);
export { AreaGunActionCard };
/* ------------------------------ 横冲直撞 ------------------------------ */
/** 「横冲直撞」的卡牌与状态效果 id。 */
const RAMPAGE_ID = "rampage";
/** 本卡生效期间棋子的重量倍率（车 20 → 100，远小于「戴钟之鼎」）。 */
const RAMPAGE_WEIGHT_MULTIPLIER = 5;
/** 链条上相邻两枚棋子允许的最大坐标差（2 = 中间空 1 格）；更远则阻断传递。 */
const RAMPAGE_MAX_LINK_DISTANCE = 2;
/** 链上友军受到的伤害倍率（与「渎死之人」浴火对友军相同）。 */
const RAMPAGE_FRIENDLY_DAMAGE_SCALE = 0.2;
/** 链上友军伤害的生命下限比例（与「渎死之人」相同，锁血 5%）。 */
const RAMPAGE_FRIENDLY_HEALTH_FLOOR = 0.05;
/** 横冲直撞卡面与状态效果文案（保留原始描述）。 */
const RAMPAGE_NAME = "横冲直撞";
const RAMPAGE_DESCRIPTION = "选中的「车」下一次攻击造成的伤害与击退效果可以在直线内传递。";
const RAMPAGE_FULL_DESCRIPTION = "详细：在本次攻击方向上的棋子将会尝试被推动，推动失败的概率取决于棋子重量。截至第一个推动失败的棋子（包含）均将进行结算，除了第一个被攻击的棋子以外，其他棋子所受伤害的有效攻击力相比上一级减半，并且暴击率减少100%。间隔≥2格的棋子也会阻断传递。";
function isOnBoardGrid(position) {
    return position.x >= 0 && position.x <= 8 && position.y >= 0 && position.y <= 9;
}
/** 攻击路径上的一次「尝试推动」：成功概率取决于攻击者与目标重量。 */
function rollRampagePush(attacker, target, index) {
    const chance = repelSuccessProbability(attacker.weight.result, target.weight.result);
    const roll = fixedRandom("rampagePush", round, attacker.id, target.id, index);
    return roll < chance;
}
let RampageActionStrategy = class RampageActionStrategy extends PieceActionStrategy {
    attack(thisPiece, targetCenter) {
        if (targetCenter.team === thisPiece.team)
            return false;
        // 攻击方向以结算前「车 → 主目标」为准；车的前压与目标位移都不能改变它。
        const direction = new Vector2(Math.sign(targetCenter.position.x - thisPiece.position.x), Math.sign(targetCenter.position.y - thisPiece.position.y));
        if (Math.abs(direction.x) + Math.abs(direction.y) !== 1)
            return false;
        const mainTargetPosition = Position.of(targetCenter.position);
        // 1. 沿直线收集候选棋子：坐标差 ≤2（中间最多空 1 格）才继续，否则阻断传递。
        const candidates = [targetCenter];
        let last = targetCenter;
        while (true) {
            let position = last.position.add(direction);
            let distance = 1;
            let next = null;
            while (isOnBoardGrid(position)) {
                const owner = position.owner;
                if (owner !== null) {
                    next = owner;
                    break;
                }
                position = position.add(direction);
                distance++;
            }
            if (next === null)
                break;
            if (distance > RAMPAGE_MAX_LINK_DISTANCE)
                break;
            candidates.push(next);
            last = next;
        }
        // 2. 由近到远逐枚做重量判定；第一枚失败者（含）仍会结算，但不再向后传。
        const chain = [];
        const pushPassed = [];
        for (let index = 0; index < candidates.length; index++) {
            const target = candidates[index];
            const passed = rollRampagePush(thisPiece, target, index);
            chain.push(target);
            pushPassed.push(passed);
            if (!passed)
                break;
        }
        // 3. 预构建伤害对象（伤害由远到近结算，主目标最后）。
        const virtualSource = Piece.virtualPiece(thisPiece.position);
        virtualSource.team = thisPiece.team;
        const stayPut = (piece) => piece.position;
        const stayTarget = (_piece, target) => target.position;
        const secondaryDamages = [];
        for (let index = 1; index < chain.length; index++) {
            const target = chain[index];
            const isFriendly = target.team === thisPiece.team;
            const float = fixedRandom("damageFloat", round, thisPiece.position.toString(), target.position.toString()) *
                damageFloatLimit *
                2 +
                (1 - damageFloatLimit);
            let amount = thisPiece.attackDamage.result * Math.pow(0.5, index) * float;
            if (isFriendly)
                amount *= RAMPAGE_FRIENDLY_DAMAGE_SCALE;
            const damage = new Damage(thisPiece.damageType, amount, virtualSource, target, false, // 暴击率减少 100%：后续棋子本次伤害必定不暴击
            stayPut, stayTarget);
            damage.isAttack = false;
            damage.origin = thisPiece;
            if (isFriendly)
                damage.withHealthFloor(RAMPAGE_FRIENDLY_HEALTH_FLOOR);
            secondaryDamages.push(damage);
        }
        const mainDamage = thisPiece.SimulateAttack(targetCenter);
        mainDamage.isAttack = true;
        mainDamage.origin = thisPiece;
        // 击退与前压改由链式结算统一处理（本次攻击推动至多 1 格）。
        mainDamage.repelTarget = stayTarget;
        mainDamage.quasiMoveTarget = stayPut;
        // 4. 伤害由远到近结算：先外围，主目标最后。
        for (let index = secondaryDamages.length - 1; index >= 0; index--) {
            const damage = secondaryDamages[index];
            if (damage.target.team === thisPiece.team && damage.realAmount <= 0)
                continue;
            damage.apply();
        }
        mainDamage.apply();
        // 5. 位移由远到近执行：重量判定通过、存活且正前方为空的棋子前进 1 格。
        for (let index = chain.length - 1; index >= 0; index--) {
            if (!pushPassed[index])
                continue;
            const target = chain[index];
            if (target.dead)
                continue;
            const destination = target.position.add(direction);
            if (!isOnBoardGrid(destination) || destination.owner !== null)
                continue;
            target.move(destination);
        }
        // 6. 车仍按原规则前压。主目标被击杀时，主伤害结算中车已经进入其原位置。
        if (!targetCenter.dead) {
            const virtualMarker = Piece.virtualPiece(mainTargetPosition);
            const destination = defaultQuasiMoveTargets[thisPiece.damageType](thisPiece, virtualMarker);
            thisPiece.move(destination);
        }
        return true;
    }
};
RampageActionStrategy = __decorate([
    TypeRegistry.register()
], RampageActionStrategy);
let RampageActionCardEndTrigger = class RampageActionCardEndTrigger extends DamageTrigger {
    piece;
    effect;
    constructor(piece, effect) {
        super();
        this.piece = piece;
        this.effect = effect;
    }
    action(damage) {
        if (this.piece !== null && damage.source === this.piece && this.effect !== null) {
            this.effect.disable();
        }
    }
};
RampageActionCardEndTrigger = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Object])
], RampageActionCardEndTrigger);
let RampageActionCard = class RampageActionCard extends SelectorActionCard {
    constructor() {
        super(RAMPAGE_NAME, RAMPAGE_ID, RAMPAGE_DESCRIPTION, PieceType.Chariot, RAMPAGE_FULL_DESCRIPTION);
    }
    isValidTarget(piece) {
        return piece.team === getCurrentTeam() && piece.type === PieceType.Chariot;
    }
    final(piece) {
        // 本卡生效期间：临时提升重量（权重乘区 +4，即 ×5）。
        let weightModifier = new AttributeModifier(RAMPAGE_WEIGHT_MULTIPLIER - 1);
        let attackModifier = new AttributeModifier(new RampageActionStrategy());
        piece.weight.area(1).modify(weightModifier);
        piece.attackActionCallbackProvider.area(0).modify(attackModifier);
        let effect = new StatusEffect(RAMPAGE_NAME, RAMPAGE_ID, RAMPAGE_DESCRIPTION, [attackModifier, weightModifier], null, null, null, RAMPAGE_FULL_DESCRIPTION);
        piece.pushEffects(effect);
        // 一次性：下一次主动攻击（主伤害）结算后移除效果及重量加成。
        TriggerManager.addTrigger(new RampageActionCardEndTrigger(piece, effect));
    }
};
RampageActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], RampageActionCard);
export { RampageActionCard };
/* ------------------------------ 卡牌注册表与触发器编解码 ------------------------------ */
const actionCardRegistry = new Map();
export function registerActionCardType(ctor, id) {
    actionCardRegistry.set(id, ctor);
}
export function createActionCard(id) {
    const Ctor = actionCardRegistry.get(id);
    if (!Ctor)
        throw new Error(`未知的卡牌 id：${id}`);
    return new Ctor();
}
const ACTION_CARD_TYPES = [
    [TestActionCard, "test"],
    [StrengthPotionActionCard, "streangthPotion"],
    [HighGunActionCard, "highGun"],
    [LimitlessHorseActionCard, "limitlessHorse"],
    [WeaknessPotionActionCard, "weaknessPotion"],
    [InstantHealthPotionActionCard, "instantHealthPotion"],
    [RegenerationPotionActionCard, "regenerationPotion"],
    [PotionPotionActionCard, "potionPotion"],
    [PotionPotionEnhancedActionCard, "potionPotionEnhanced"],
    [StrengthPotionEnhancedActionCard, "strengthPotionEnhanced"],
    [StrengthPotionExtendedActionCard, "strengthPotionExtended"],
    [SuperLaughingActionCard, "superLaughing"],
    [WithBellAndTripodActionCard, "withBellAndTripod"],
    [DeterminedResistanceActionCard, "determinedResistance"],
    [AreaGunActionCard, "areaGun"],
    [RampageActionCard, RAMPAGE_ID],
];
for (const [ctor, id] of ACTION_CARD_TYPES)
    registerActionCardType(ctor, id);
registerTriggerCodec(HighGunActionCardEndTrigger, {
    type: "highGunEnd",
    encode(trigger) {
        return {
            type: "highGunEnd",
            pieceId: trigger.piece?.id ?? null,
            effectId: trigger.effect?.id ?? null,
        };
    },
    decode(data, context) {
        const piece = context.getPiece(data.pieceId);
        if (data.pieceId !== null && piece === null) {
            throw new Error(`高射炮结束触发器引用了不存在的棋子 ${data.pieceId}`);
        }
        const effect = context.getEffect(data.pieceId, data.effectId ?? null);
        return new HighGunActionCardEndTrigger(piece, effect);
    },
});
registerTriggerCodec(AreaGunActionCardEndTrigger, {
    type: "areaGunEnd",
    encode(trigger) {
        return {
            type: "areaGunEnd",
            pieceId: trigger.piece?.id ?? null,
            effectId: trigger.effect?.id ?? null,
        };
    },
    decode(data, context) {
        const piece = context.getPiece(data.pieceId);
        if (data.pieceId !== null && piece === null) {
            throw new Error(`威震四方结束触发器引用了不存在的棋子 ${data.pieceId}`);
        }
        const effect = context.getEffect(data.pieceId, data.effectId ?? null);
        return new AreaGunActionCardEndTrigger(piece, effect);
    },
});
registerTriggerCodec(RampageActionCardEndTrigger, {
    type: "rampageEnd",
    encode(trigger) {
        return {
            type: "rampageEnd",
            pieceId: trigger.piece?.id ?? null,
            effectId: trigger.effect?.id ?? null,
        };
    },
    decode(data, context) {
        const piece = context.getPiece(data.pieceId);
        if (data.pieceId !== null && piece === null) {
            throw new Error(`横冲直撞结束触发器引用了不存在的棋子 ${data.pieceId}`);
        }
        const effect = context.getEffect(data.pieceId, data.effectId ?? null);
        return new RampageActionCardEndTrigger(piece, effect);
    },
});
registerTriggerCodec(DeterminedResistanceTrigger, {
    type: "determinedResistance",
    encode(trigger) {
        return {
            type: "determinedResistance",
            pieceId: trigger.piece?.id ?? null,
            effectId: trigger.effect?.id ?? null,
            modifierId: trigger.modifier?.id ?? null,
        };
    },
    decode(data, context) {
        const piece = context.getPiece(data.pieceId);
        if (data.pieceId !== null && piece === null) {
            throw new Error(`决意流搏触发器引用了不存在的棋子 ${data.pieceId}`);
        }
        const effect = context.getEffect(data.pieceId, data.effectId ?? null);
        const modifier = data.modifierId === null ? null : context.getModifier(data.modifierId);
        if (data.modifierId !== null && modifier === null) {
            throw new Error(`决意流搏触发器引用了不存在的修饰器 ${data.modifierId}`);
        }
        return new DeterminedResistanceTrigger(piece, effect, modifier);
    },
});
//# sourceMappingURL=actionCard.js.map