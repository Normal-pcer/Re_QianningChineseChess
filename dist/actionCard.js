var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var CavalryRaidActionStrategy_1;
import { AttributeModifier } from "./attributeProvider.js";
import { returnCardById } from "./cardLooting.js";
import { castCardToTarget, hideCardShowcase, screenPointOfPiece, } from "./cardShowcase.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { defaultQuasiMoveTargets, defaultRepelTargets, repelSuccessProbability, } from "./defaultDamageBehaviors.js";
import { DefaultMovingBehaviors, filterGrids, ray } from "./defaultMovingBehaviors.js";
import { registerTickActionFactory, StatusEffect, TickActionStrategy, } from "./effect.js";
import { PotionEffectTemplate, RegenerationEffectTemplate, RegenerationTickAction, StrengthEffectTemplate, WeaknessEffectTemplate, } from "./effectTemplate.js";
import { showHealNumber } from "./healVisuals.js";
import { recordTrajectoryAction, registerAfterPieceMoveHook, runAfterPieceMoveHooks, } from "./ruleHooks.js";
import { damageFloatLimit, Piece, PieceType, pieces } from "./piece.js";
import { PieceActionStrategy, PieceAttackingStrategy, PieceMovingStrategy, } from "./pieceStrategy.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { getCurrentTeam, nextRound, round } from "./round.js";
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
    canTarget(_target, _secondTarget) {
        return true;
    }
    /** 供「追忆」轨迹重放：不经过选子器，直接对指定目标执行卡牌效果。 */
    applyTarget(_target, _secondTarget) {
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
    isValidTarget(piece) {
        // 「一马平川」与「马踏连营」不可叠加在同一枚棋子上。
        return !hasActiveStatusEffect(piece, CAVALRY_RAID_ID) && super.isValidTarget(piece);
    }
    final(target) {
        // 已有「马踏连营」时不生效，避免两种效果叠加。
        if (hasActiveStatusEffect(target, CAVALRY_RAID_ID))
            return;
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
        super("虚弱药水", "weaknessPotion", "持续 5 回合 - 选中棋子的攻击力降低 40%，防御力降低 50%");
    }
    final(target) {
        new WeaknessEffectTemplate().apply(target, 1, 5 * 2);
    }
};
WeaknessPotionActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], WeaknessPotionActionCard);
export { WeaknessPotionActionCard };
let InstantHealthPotionActionCard = class InstantHealthPotionActionCard extends SelectorActionCard {
    constructor() {
        super("治疗药水", "instantHealthPotion", "选中棋子回复 800 点生命值");
    }
    final(target) {
        const before = target.health;
        target.health = Math.min(target.health + 800, target.maxHealth.result);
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
        super("再生药水", "regenerationPotion", "持续 3 回合 - 选中棋子每一轮回复 2.5% 生命值上限 + 60 点生命值");
    }
    final(target) {
        // 回复次数为持续回合数的两倍：3 回合覆盖 6 轮，施加当轮立即回复一次，之后每轮再回复一次，共 6 次。
        new RegenerationEffectTemplate().apply(target, 1, 3 * 2);
        new RegenerationTickAction(1).action(target);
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
/** 「千年宝鼎」状态效果 id（重量加成，持续 3 回合）。 */
export const THOUSAND_YEAR_TRIPOD_ID = "thousandYearTripod";
/** 「万年古钟」状态效果 id（按己方轮次叠防御，移动即失效）。 */
export const TEN_THOUSAND_YEAR_BELL_ID = "tenThousandYearBell";
/** 「万年古钟」每次未移动结算时提供的防御力。 */
export const TEN_THOUSAND_YEAR_BELL_DEFENSE_STEP = 300;
const BELL_TRIPOD_DESCRIPTION = "持续 3 回合 - 选中棋子重量提升 6000%；对己方棋子提供防御加成。";
const BELL_TRIPOD_FULL_DESCRIPTION = "为选中的棋子施加「千年宝鼎」「万年古钟」的状态效果。" +
    "「千年宝鼎」：持续 3 回合，选中棋子的重量提升 6000%；" +
    "「万年古钟」：每一个自己的轮次，如果棋子没有移动，提升300点防御力；" +
    "效果持续直到棋子由于任何原因发生移动（包括被击退、被驱逐等）。" +
    "如果选中了敌方棋子，则不施加「万年古钟」效果。";
const ANCIENT_BELL_DESCRIPTION = "每一个自己的轮次，如果棋子没有移动，提升300点防御力；" +
    "效果持续直到棋子由于任何原因发生移动（包括被击退、被驱逐等）。";
let TenThousandYearBellTickAction = class TenThousandYearBellTickAction extends TickActionStrategy {
    action(piece, effect) {
        if (effect === undefined || piece.dead)
            return;
        // 只在持有者自己阵营的轮次结算；能活到此刻说明自上轮检查以来未发生任何移动。
        if (getCurrentTeam() !== piece.team)
            return;
        const modifier = new AttributeModifier(TEN_THOUSAND_YEAR_BELL_DEFENSE_STEP, Infinity, null);
        piece.defense.area(0).modify(modifier);
        effect.addRelatedModifier(modifier);
        piece.draw();
    }
};
TenThousandYearBellTickAction = __decorate([
    TypeRegistry.register()
], TenThousandYearBellTickAction);
export { TenThousandYearBellTickAction };
registerTickActionFactory("TenThousandYearBellTickAction", () => new TenThousandYearBellTickAction());
/** 移除棋子身上的「万年古钟」及其累计的全部防御加成。 */
export function removeAncientBell(piece) {
    const matched = piece.statusEffects.filter((effect) => effect.id === TEN_THOUSAND_YEAR_BELL_ID);
    if (matched.length === 0)
        return false;
    for (const effect of matched) {
        effect.disable();
        const index = piece.statusEffects.indexOf(effect);
        if (index >= 0)
            piece.statusEffects.splice(index, 1);
    }
    piece.pruneModifiers();
    piece.draw();
    return true;
}
// 任何原因导致的位置变化（走子、击退、追击、技能推动、驱逐等）都会结束「万年古钟」。
registerAfterPieceMoveHook((piece, fromPosition) => {
    if (piece.dead)
        return;
    if (fromPosition !== undefined &&
        fromPosition.x === piece.position.x &&
        fromPosition.y === piece.position.y) {
        return;
    }
    removeAncientBell(piece);
});
let WithBellAndTripodActionCard = class WithBellAndTripodActionCard extends SelectorActionCard {
    constructor() {
        super("戴钟之鼎", "withBellAndTripod", BELL_TRIPOD_DESCRIPTION, PieceType.None, BELL_TRIPOD_FULL_DESCRIPTION);
    }
    isValidTarget(piece) {
        return !piece.dead;
    }
    final(piece) {
        if (piece.dead)
            return;
        // 千年宝鼎：持续 3 回合（6 轮）重量提升 6000%
        const tripodModifier = new AttributeModifier(60, 3 * 2);
        const tripodEffect = new StatusEffect("千年宝鼎", THOUSAND_YEAR_TRIPOD_ID, "重量提升 6000%", [tripodModifier], null, 3 * 2, -1);
        piece.weight.area(1).modify(tripodModifier);
        piece.pushEffects(tripodEffect);
        // 万年古钟：仅对己方棋子施加
        if (piece.team === getCurrentTeam()) {
            const bellEffect = new StatusEffect("万年古钟", TEN_THOUSAND_YEAR_BELL_ID, ANCIENT_BELL_DESCRIPTION, [], null, Infinity, null);
            bellEffect.setTickAction(new TenThousandYearBellTickAction());
            piece.pushEffects(bellEffect);
        }
        piece.draw();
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
/** 「威震四方」溅射伤害倍率。 */
const AREA_GUN_SPREAD_SCALE = 0.4;
/** 「威震四方」溅射伤害类型。 */
const AREA_GUN_SPREAD_TYPE = DamageType.Ranged;
/**
 * 构造一份与「威震四方」溅射完全相同的伤害对象：
 * 基于攻击者 SimulateAttack（独立结算暴击与浮动），伤害乘 0.4、类型为 Ranged，
 * source 为落点处的虚拟棋子（避免攻击者被击杀追击或前压移动），origin 为实际攻击者。
 */
function buildAreaSpreadDamage(attacker, target, centerPosition) {
    // 模拟一个与中心格点重合的虚拟棋子，直接使用中心棋子作为攻击源会识别成攻击队友
    const explosionCenter = Piece.virtualPiece(centerPosition);
    explosionCenter.team = attacker.team;
    const object = attacker.SimulateAttack(target);
    object.amount *= AREA_GUN_SPREAD_SCALE;
    object.type = AREA_GUN_SPREAD_TYPE;
    object.quasiMoveTarget = defaultQuasiMoveTargets[AREA_GUN_SPREAD_TYPE];
    object.repelTarget = defaultRepelTargets[AREA_GUN_SPREAD_TYPE];
    object.source = explosionCenter;
    object.origin = attacker;
    return object;
}
function applySpreadDamageToEnemyOnly(damageObject) {
    if (damageObject.target.team === damageObject.source?.team)
        return false;
    damageObject.apply();
    return true;
}
/** 中心格点周围上下左右四格的位置列表（不含中心本身）。 */
function fourAdjacentPositions(centerPosition) {
    return [
        centerPosition.add(new Vector2(0, 1)),
        centerPosition.add(new Vector2(0, -1)),
        centerPosition.add(new Vector2(1, 0)),
        centerPosition.add(new Vector2(-1, 0)),
    ];
}
let AreaGunActionStrategy = class AreaGunActionStrategy extends PieceActionStrategy {
    attack(thisPiece, targetCenter) {
        const centerPosition = targetCenter.position;
        const targets = fourAdjacentPositions(centerPosition)
            .map((pos) => pos.owner)
            .filter((piece) => piece != null);
        const centerDamageObject = thisPiece.SimulateAttack(targetCenter);
        centerDamageObject.origin = thisPiece;
        centerDamageObject.isAttack = true;
        const spreadDamageObjects = targets.map((target) => buildAreaSpreadDamage(thisPiece, target, centerPosition));
        // 先攻击外围，为击退腾出空间
        spreadDamageObjects.forEach(applySpreadDamageToEnemyOnly);
        return applySpreadDamageToEnemyOnly(centerDamageObject);
    }
};
AreaGunActionStrategy = __decorate([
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
            target.move(destination, true);
        }
        // 6. 车仍按原规则前压。主目标被击杀时，主伤害结算中车已经进入其原位置。
        if (!targetCenter.dead) {
            const virtualMarker = Piece.virtualPiece(mainTargetPosition);
            const destination = defaultQuasiMoveTargets[thisPiece.damageType](thisPiece, virtualMarker);
            thisPiece.move(destination, true);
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
/* ------------------------------ 移花接木 ------------------------------ */
const GRAFTING_ID = "grafting";
const GRAFTING_NAME = "移花接木";
const GRAFTING_DESCRIPTION = "选择两枚己方棋子 - 交换二者的状态效果，并令其负面效果的持续时间减少 1~3 轮。";
const GRAFTING_FULL_DESCRIPTION = "选择任意两枚己方棋子（不能相同），交换二者身上的全部状态效果。" +
    "「裂空」「逆时」、四种印记（生/死/时/空）以及将/帅无法获得的「噬生」不会被交换。" +
    "交换后，两枚棋子身上的负面效果持续时间各随机减少 1~3 轮；持续时间不足时立即失效。";
/** 固定在原持有者身上、不参与交换的状态效果 id（位置绑定 / 全局规则绑定 / 印记机制）。 */
const GRAFTING_FIXED_EFFECT_IDS = new Set([
    "crack",
    "retrograde",
    "lifeMark",
    "deathMark",
    "timeMark",
    "spaceMark",
]);
/** 将 / 帅无法获得的「噬生」效果 id。 */
const GRAFTING_MASTER_FORBIDDEN_EFFECT_ID = "devour";
/** 棋子的所有属性提供器，用于在交换状态效果时迁移相关修饰器。 */
function pieceAttributeProviders(piece) {
    return [
        piece.maxHealth,
        piece.attackDamage,
        piece.defense,
        piece.criticalRate,
        piece.criticalDamage,
        piece.weight,
        piece.movingDestinationsCallbackProvider,
        piece.attackingTargetsCallback,
        piece.attackActionCallbackProvider,
    ];
}
/** 把效果关联的修饰器从 from 的对应乘区迁移到 to 的相同乘区。 */
function moveEffectModifiers(effect, from, to) {
    const fromProviders = pieceAttributeProviders(from);
    const toProviders = pieceAttributeProviders(to);
    for (const modifier of effect.relatedModifiers) {
        if (!modifier)
            continue;
        for (let providerIndex = 0; providerIndex < fromProviders.length; providerIndex++) {
            const fromAreas = fromProviders[providerIndex].multiplicationAreas;
            for (let areaIndex = 0; areaIndex < fromAreas.length; areaIndex++) {
                const modifiers = fromAreas[areaIndex].modifiers;
                const index = modifiers.indexOf(modifier);
                if (index < 0)
                    continue;
                modifiers.splice(index, 1);
                // NumberAttributeProvider.area(index) 会自动补建缺失的乘区。
                toProviders[providerIndex].area(areaIndex).modifiers.push(modifier);
            }
        }
    }
}
/** 把引用了该效果的触发器改绑到新的持有者（如高射炮 / 威震四方 / 横冲直撞 / 决意流搏）。 */
function rebindEffectTriggers(effect, from, to) {
    for (const trigger of TriggerManager.triggers) {
        const bound = trigger;
        if (bound.effect === effect && bound.piece === from) {
            bound.piece = to;
        }
    }
}
/** 该效果能否从当前持有者交换给 to。 */
function canExchangeEffect(effect, to) {
    if (GRAFTING_FIXED_EFFECT_IDS.has(effect.id))
        return false;
    if (effect.id === GRAFTING_MASTER_FORBIDDEN_EFFECT_ID && to.type === PieceType.Master) {
        return false;
    }
    return true;
}
/** 对一枚棋子身上的负面效果各减少随机 1~3 轮持续时间，并清理因此失效的效果。 */
function shortenNegativeEffects(piece) {
    for (const effect of piece.statusEffects) {
        if (!effect.available || !effect.isNegative())
            continue;
        if (!Number.isFinite(effect.expire))
            continue;
        const roll = fixedRandom("graftingDuration", round, piece.id, effect.id);
        const reduction = 1 + Math.floor(roll * 3);
        effect.expire = effect.expire - reduction;
    }
    const kept = [];
    for (const effect of piece.statusEffects) {
        if (effect.available) {
            kept.push(effect);
        }
        else {
            effect.disable();
        }
    }
    piece.statusEffects = kept;
    piece.pruneModifiers();
    piece.draw();
}
/**
 * 交换两枚己方棋子的状态效果，并缩短其负面效果的持续时间。
 * 效果对象、关联修饰器与触发器一并迁移，持续回合数保持不变。
 */
export function exchangeStatusEffects(first, second) {
    if (first === second || first.dead || second.dead)
        return;
    const firstEffects = first.statusEffects.slice();
    const secondEffects = second.statusEffects.slice();
    const firstToSecond = firstEffects.filter((effect) => effect.available && canExchangeEffect(effect, second));
    const secondToFirst = secondEffects.filter((effect) => effect.available && canExchangeEffect(effect, first));
    first.statusEffects = [
        ...firstEffects.filter((effect) => !firstToSecond.includes(effect)),
        ...secondToFirst,
    ];
    second.statusEffects = [
        ...secondEffects.filter((effect) => !secondToFirst.includes(effect)),
        ...firstToSecond,
    ];
    for (const effect of firstToSecond) {
        moveEffectModifiers(effect, first, second);
        rebindEffectTriggers(effect, first, second);
    }
    for (const effect of secondToFirst) {
        moveEffectModifiers(effect, second, first);
        rebindEffectTriggers(effect, second, first);
    }
    shortenNegativeEffects(first);
    shortenNegativeEffects(second);
}
let GraftingActionCard = class GraftingActionCard extends ActionCard {
    constructor() {
        super(GRAFTING_NAME, GRAFTING_ID, GRAFTING_DESCRIPTION, GRAFTING_FULL_DESCRIPTION);
    }
    /** 第一目标与第二目标必须是两枚不同的、存活的己方棋子。 */
    canTarget(target, secondTarget) {
        if (!(target instanceof Piece) || !(secondTarget instanceof Piece))
            return false;
        if (target === secondTarget)
            return false;
        if (target.dead || secondTarget.dead)
            return false;
        const team = getCurrentTeam();
        return target.team === team && secondTarget.team === team;
    }
    applyTarget(target, secondTarget) {
        if (this.canTarget(target, secondTarget) &&
            target instanceof Piece &&
            secondTarget instanceof Piece) {
            exchangeStatusEffects(target, secondTarget);
        }
    }
    onApply() {
        const currentSelection = getCurrentSelection();
        const team = getCurrentTeam();
        const isOwnAlivePiece = (item) => item.data instanceof Piece &&
            !item.data.dead &&
            item.data.team === team;
        const targetSelection = new SelectionManager(new SingleSelection([], ItemType.Piece, `请选择要交换状态效果的第一枚己方棋子`, isOwnAlivePiece))
            .once()
            .then((past) => {
            const first = past[0]?.data;
            return new SingleSelection([], ItemType.Piece, `请选择要与之交换状态效果的第二枚己方棋子`, (item) => isOwnAlivePiece(item) && item.data !== first);
        })
            .oncancel(() => {
            hideCardShowcase();
            returnCardById(this.id);
        })
            .replaceWithFinally(currentSelection)
            .final((results) => {
            const first = results[0]?.data;
            const second = results[1]?.data;
            if (!(first instanceof Piece) || !(second instanceof Piece))
                return;
            recordTrajectoryAction({
                kind: "card",
                cardId: this.id,
                targetKind: "piece",
                targetPieceId: first.id,
                secondTargetPieceId: second.id,
            });
            const firstPoint = screenPointOfPiece(first);
            const secondPoint = screenPointOfPiece(second);
            const point = firstPoint !== null && secondPoint !== null
                ? {
                    x: (firstPoint.x + secondPoint.x) / 2,
                    y: (firstPoint.y + secondPoint.y) / 2,
                }
                : firstPoint ?? secondPoint;
            castCardToTarget(this, point, () => {
                exchangeStatusEffects(first, second);
            });
        });
        setCurrentSelection(targetSelection);
    }
    /** 供自测 / 脚本直接结算：传入两枚棋子即可生效。 */
    final(first, second) {
        if (first === second || first.dead || second.dead)
            return;
        exchangeStatusEffects(first, second);
    }
};
GraftingActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], GraftingActionCard);
export { GraftingActionCard };
/* ------------------------------ 马踏连营 ------------------------------ */
/** 「马踏连营」的卡牌与状态效果 id。 */
const CAVALRY_RAID_ID = "cavalryRaid";
const CAVALRY_RAID_NAME = "马踏连营";
/** 马踏连营的伤害倍率：按当前棋子攻击力的一半结算。 */
const CAVALRY_RAID_DAMAGE_SCALE = 0.5;
const CAVALRY_RAID_DESCRIPTION = "选中的「马」下一次攻击会对所有合法的攻击目标造成轻击。";
const CAVALRY_RAID_FULL_DESCRIPTION = "选中的「马」施加「马踏连营」状态效果，在下一次攻击时，将会对所有合法的攻击目标造成伤害，" +
    "攻击力等同于当前棋子攻击力的一半。所有伤害都视为「马」自己带来的攻击，并且分别结算暴击等效果。" +
    "本效果不可以和「一马平川」叠加。";
const CAVALRY_RAID_EFFECT_DESCRIPTION = "下一次攻击对所有合法的攻击目标造成轻击";
/** 棋子身上是否存在可用的指定状态效果。 */
function hasActiveStatusEffect(piece, effectId) {
    return piece.statusEffects.some((effect) => effect.id === effectId && effect.available);
}
/**
 * 「马踏连营」：下一次攻击改为对当前所有合法的攻击目标各造成一次「轻击」。
 * 「轻击」仅为卡面文字表述，实际伤害类型与击退沿用近战中（MeleeMedium）逻辑：
 * 每份伤害独立结算暴击与浮动，攻击力按马当前攻击力的一半计算，且都视为马自己带来的攻击；
 * 外层目标只承受击退、不各自前压，马自身的位置按对所选主目标单独攻击时的前压逻辑结算。
 */
let CavalryRaidActionStrategy = CavalryRaidActionStrategy_1 = class CavalryRaidActionStrategy extends PieceActionStrategy {
    /**
     * 构造一份伤害：继承马当前的攻击力、暴击率与暴击伤害，独立结算暴击与浮动。
     * @param forward 是否按近战中前压逻辑移动 source（仅所选主目标为 true；其余目标不前压）
     */
    static buildDamage(attacker, target, source, forward) {
        const damage = attacker.SimulateAttack(target);
        damage.amount *= CAVALRY_RAID_DAMAGE_SCALE;
        // 「轻击」只是文字表述：类型与击退维持近战中，不能退化成近战低。
        damage.type = DamageType.MeleeMedium;
        // 击退按近战中逻辑，但始终以马本体（重量、随机键）为准；
        // 外围目标用虚拟棋子作 source 只影响移动副作用，不影响击退判定。
        damage.repelTarget = (_piece, target) => defaultRepelTargets[DamageType.MeleeMedium](attacker, target);
        damage.quasiMoveTarget = forward
            ? defaultQuasiMoveTargets[DamageType.MeleeMedium]
            : (piece) => piece.position;
        damage.source = source;
        damage.origin = attacker;
        damage.isAttack = true;
        return damage;
    }
    attack(thisPiece, targetCenter) {
        if (thisPiece.dead || targetCenter.dead)
            return false;
        if (targetCenter.team === thisPiece.team)
            return false;
        // 合法攻击目标以马移动前的位置确定：攻击范围内、存活的敌方棋子。
        const targets = [];
        for (const position of thisPiece.attackTargets) {
            const target = position.exactOwner;
            if (target === null || target.dead || target.team === thisPiece.team)
                continue;
            if (!targets.includes(target))
                targets.push(target);
        }
        if (!targets.includes(targetCenter))
            return false;
        // 主目标最后结算（先外围，后主目标）；其余目标各用一个位于马原位的虚拟棋子作为 source，
        // 避免击杀时误移动马本身，但 origin 仍记录为这匹马。
        const origin = Position.of(thisPiece.position);
        const damages = [];
        for (const target of targets) {
            if (target === targetCenter)
                continue;
            const virtualSource = Piece.virtualPiece(origin);
            virtualSource.team = thisPiece.team;
            damages.push(CavalryRaidActionStrategy_1.buildDamage(thisPiece, target, virtualSource, false));
        }
        // 主目标：马本体作为 source，其前压 / 击杀占位即「单独攻击该目标」的结果。
        damages.push(CavalryRaidActionStrategy_1.buildDamage(thisPiece, targetCenter, thisPiece, true));
        // 先全部预构建，再统一结算：首次伤害触发结束触发器禁用效果，不影响本次已构建的伤害。
        for (const damage of damages) {
            if (damage.target.dead)
                continue;
            damage.apply();
        }
        return true;
    }
};
CavalryRaidActionStrategy = CavalryRaidActionStrategy_1 = __decorate([
    TypeRegistry.register()
], CavalryRaidActionStrategy);
let CavalryRaidActionCardEndTrigger = class CavalryRaidActionCardEndTrigger extends DamageTrigger {
    piece;
    effect;
    constructor(piece, effect) {
        super();
        this.piece = piece;
        this.effect = effect;
    }
    action(damage) {
        if (this.piece !== null &&
            this.effect !== null &&
            damage.isAttack &&
            damage.origin === this.piece) {
            this.effect.disable();
        }
    }
};
CavalryRaidActionCardEndTrigger = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Object, Object])
], CavalryRaidActionCardEndTrigger);
let CavalryRaidActionCard = class CavalryRaidActionCard extends SelectorActionCard {
    constructor() {
        super(CAVALRY_RAID_NAME, CAVALRY_RAID_ID, CAVALRY_RAID_DESCRIPTION, PieceType.Horse, CAVALRY_RAID_FULL_DESCRIPTION);
    }
    isValidTarget(piece) {
        return (!piece.dead &&
            piece.team === getCurrentTeam() &&
            piece.type === PieceType.Horse &&
            !hasActiveStatusEffect(piece, CAVALRY_RAID_ID) &&
            !hasActiveStatusEffect(piece, "limitlessHorse"));
    }
    final(piece) {
        if (!this.isValidTarget(piece))
            return;
        let attackModifier = new AttributeModifier(new CavalryRaidActionStrategy());
        piece.attackActionCallbackProvider.area(0).modify(attackModifier);
        let effect = new StatusEffect(CAVALRY_RAID_NAME, CAVALRY_RAID_ID, CAVALRY_RAID_EFFECT_DESCRIPTION, [attackModifier], null, null, null, CAVALRY_RAID_FULL_DESCRIPTION);
        piece.pushEffects(effect);
        // 一次性：下一次主动攻击（任意一份伤害）结算后移除效果与攻击策略替换。
        TriggerManager.addTrigger(new CavalryRaidActionCardEndTrigger(piece, effect));
    }
};
CavalryRaidActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], CavalryRaidActionCard);
export { CavalryRaidActionCard };
/* ------------------------------ 一飞冲天 ------------------------------ */
/** 「一飞冲天」的卡牌与状态效果 id。 */
const SKYROCKET_ID = "skyRocket";
const SKYROCKET_NAME = "一飞冲天";
const SKYROCKET_DESCRIPTION = "选中的「兵」可以被「炮」投送到远处，并在落地处造成范围伤害。";
const SKYROCKET_FULL_DESCRIPTION = "为选中的「兵/卒」施加「一飞冲天」效果。效果持续时，如果与己方的「炮」位于同一水平或竖直的直线上，" +
    "且中间没有间隔的棋子，则可以沿着由这个「炮」到自己的连线移动任意多格，但不能穿过棋子。" +
    "按照这个规则选择落点之后，对落点周围四格的敌方棋子造成范围伤害，并移动到此处。" +
    "成功投送一次后，本效果移除。";
const SKYROCKET_EFFECT_DESCRIPTION = "与己方「炮」共线且中间无子时，可沿炮线向外投送，在落点造成范围伤害";
function isOnBoardIntegerPosition(position) {
    return (Number.isInteger(position.x) &&
        Number.isInteger(position.y) &&
        position.x >= 0 &&
        position.x <= 8 &&
        position.y >= 0 &&
        position.y <= 9);
}
/**
 * 计算持有者在 `origin` 位置时，按「一飞冲天」规则可投送到的全部落点：
 * 己方存活的「炮」与 origin 同行或同列、之间无任何棋子；沿「炮 → origin」方向向外逐格延伸，
 * 直到遇到第一枚棋子或棋盘边界（落点必须为空格，不含炮所在格与 origin 本身）。
 */
export function skyRocketLaunchPositionsFrom(piece, origin) {
    if (!isOnBoardIntegerPosition(origin))
        return [];
    const result = [];
    const seen = new Set();
    for (const cannon of pieces) {
        if (cannon.dead || cannon.type !== PieceType.Gun || cannon.team !== piece.team)
            continue;
        if (!isOnBoardIntegerPosition(cannon.position))
            continue;
        const sameColumn = cannon.position.x === origin.x;
        const sameRow = cannon.position.y === origin.y;
        if ((!sameColumn && !sameRow) || (sameColumn && sameRow))
            continue;
        const direction = new Vector2(Math.sign(origin.x - cannon.position.x), Math.sign(origin.y - cannon.position.y));
        // 炮与兵之间不能有任何棋子（忽略棋子自身：移动后回调里它已站在落点上）
        const otherPieceAt = (pos) => pieces.some((item) => !item.dead &&
            item !== piece &&
            item.position.x === pos.x &&
            item.position.y === pos.y);
        let between = cannon.position.add(direction);
        let clear = true;
        while (between.x !== origin.x || between.y !== origin.y) {
            if (otherPieceAt(between)) {
                clear = false;
                break;
            }
            between = between.add(direction);
        }
        if (!clear)
            continue;
        // 沿炮 → 兵方向向外：不能穿过任何棋子，也不能落在有棋子的格点上
        let cursor = origin.add(direction);
        while (isOnBoardIntegerPosition(cursor)) {
            if (otherPieceAt(cursor))
                break;
            const key = `${cursor.x},${cursor.y}`;
            if (!seen.has(key)) {
                seen.add(key);
                result.push(new Position(cursor.x, cursor.y, true));
            }
            cursor = cursor.add(direction);
        }
    }
    return result;
}
/** 当前位置下「一飞冲天」可投送到的全部落点。 */
export function skyRocketLaunchPositions(piece) {
    return skyRocketLaunchPositionsFrom(piece, piece.position);
}
/** 落点周围四格内存活的敌方棋子（用于范围伤害结算与 AI 预估）。 */
export function skyRocketSplashTargets(piece, landing) {
    const targets = [];
    for (const position of fourAdjacentPositions(landing)) {
        const target = position.exactOwner;
        if (target === null || target.dead || target.team === piece.team)
            continue;
        if (!targets.includes(target))
            targets.push(target);
    }
    return targets;
}
/**
 * 「一飞冲天」的移动策略：保留默认走法，并叠加所有满足炮线条件的向外投送落点。
 */
let SkyRocketMovingStrategy = class SkyRocketMovingStrategy extends PieceMovingStrategy {
    getPosition(piece) {
        const baseStrategy = DefaultMovingBehaviors.auto(piece, false);
        const base = baseStrategy ? baseStrategy(piece) : [];
        return [...base, ...skyRocketLaunchPositions(piece)];
    }
};
SkyRocketMovingStrategy = __decorate([
    TypeRegistry.register()
], SkyRocketMovingStrategy);
let resolvingSkyRocketLanding = false;
/** 主动走子落地时结算一次投送：仅当落点属于起点向外炮线落点集时触发，触发后移除效果。 */
registerAfterPieceMoveHook((piece, fromPosition, forced) => {
    if (resolvingSkyRocketLanding || forced || fromPosition === undefined || piece.dead)
        return;
    const effect = piece.statusEffects.find((item) => item.id === SKYROCKET_ID && item.available);
    if (!effect)
        return;
    const landing = Position.of(piece.position);
    const reachable = skyRocketLaunchPositionsFrom(piece, fromPosition).some((pos) => pos.x === landing.x && pos.y === landing.y);
    if (!reachable)
        return;
    resolvingSkyRocketLanding = true;
    try {
        // 一次性投送：先禁用并移除效果，再结算落点周围的四格溅射。
        effect.disable();
        piece.draw();
        const damages = skyRocketSplashTargets(piece, landing).map((target) => buildAreaSpreadDamage(piece, target, landing));
        for (const damage of damages) {
            if (damage.target.dead)
                continue;
            applySpreadDamageToEnemyOnly(damage);
        }
    }
    finally {
        resolvingSkyRocketLanding = false;
    }
});
let SkyRocketActionCard = class SkyRocketActionCard extends SelectorActionCard {
    constructor() {
        super(SKYROCKET_NAME, SKYROCKET_ID, SKYROCKET_DESCRIPTION, PieceType.Pawn, SKYROCKET_FULL_DESCRIPTION);
    }
    isValidTarget(piece) {
        return (!piece.dead &&
            piece.team === getCurrentTeam() &&
            piece.type === PieceType.Pawn &&
            !hasActiveStatusEffect(piece, SKYROCKET_ID));
    }
    final(target) {
        if (!this.isValidTarget(target))
            return;
        const movingModifier = new AttributeModifier(new SkyRocketMovingStrategy());
        target.movingDestinationsCallbackProvider.area(0).modify(movingModifier);
        const effect = new StatusEffect(SKYROCKET_NAME, SKYROCKET_ID, SKYROCKET_EFFECT_DESCRIPTION, [movingModifier], null, Infinity, null, SKYROCKET_FULL_DESCRIPTION);
        target.pushEffects(effect);
    }
};
SkyRocketActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], SkyRocketActionCard);
export { SkyRocketActionCard };
/* ------------------------------ 幻影 ------------------------------ */
const PHANTOM_ID = "phantom";
const PHANTOM_NAME = "幻影";
const PHANTOM_DESCRIPTION = "消耗一轮行动，交换两个选中的相邻己方棋子的位置。";
const PHANTOM_FULL_DESCRIPTION = "选择两枚上下左右相邻的己方棋子，交换它们的位置。结算后结束本轮行动。" +
    "处于「空之隙」中的棋子不能被选中。";
/** 能否作为「幻影」的候选目标：存活的己方棋子，且位于棋盘整数格点（不在空之隙内）。 */
function isPhantomCandidate(piece, team) {
    return (piece instanceof Piece &&
        !piece.dead &&
        piece.team === team &&
        !piece.position.isVoidInterior() &&
        piece.position.isIntegerGridPos());
}
/** 两枚棋子是否上下左右相邻（曼哈顿距离恰好为 1，不含斜向）。 */
export function isOrthogonalAdjacent(a, b) {
    return a !== b && a.position.manhattanDistance(b.position) === 1;
}
/**
 * 「幻影」：交换两枚上下左右相邻的己方棋子的位置，结算后消耗一轮行动（结束本轮）。
 * 处于「空之隙」中的棋子无法被选中。
 */
let PhantomActionCard = class PhantomActionCard extends ActionCard {
    constructor() {
        super(PHANTOM_NAME, PHANTOM_ID, PHANTOM_DESCRIPTION, PHANTOM_FULL_DESCRIPTION);
    }
    canTarget(target, secondTarget) {
        if (!(target instanceof Piece) || !(secondTarget instanceof Piece))
            return false;
        const team = getCurrentTeam();
        return (isPhantomCandidate(target, team) &&
            isPhantomCandidate(secondTarget, team) &&
            isOrthogonalAdjacent(target, secondTarget));
    }
    applyTarget(target, secondTarget) {
        if (this.canTarget(target, secondTarget) && target instanceof Piece && secondTarget instanceof Piece) {
            this.final(target, secondTarget);
        }
    }
    onApply() {
        const currentSelection = getCurrentSelection();
        const team = getCurrentTeam();
        const targetSelection = new SelectionManager(new SingleSelection([], ItemType.Piece, `请选择要交换位置的第一枚己方棋子`, (item) => item.data instanceof Piece && isPhantomCandidate(item.data, team)))
            .once()
            .then((past) => {
            const first = past[0]?.data;
            return new SingleSelection([], ItemType.Piece, `请选择与第一枚棋子相邻的第二枚己方棋子`, (item) => item.data instanceof Piece &&
                first !== undefined &&
                isPhantomCandidate(item.data, team) &&
                isOrthogonalAdjacent(first, item.data));
        })
            .oncancel(() => {
            hideCardShowcase();
            returnCardById(this.id);
        })
            .replaceWithFinally(currentSelection)
            .final((results) => {
            const first = results[0]?.data;
            const second = results[1]?.data;
            if (!(first instanceof Piece) || !(second instanceof Piece))
                return;
            if (!this.canTarget(first, second))
                return;
            recordTrajectoryAction({
                kind: "card",
                cardId: this.id,
                targetKind: "piece",
                targetPieceId: first.id,
                secondTargetPieceId: second.id,
            });
            const firstPoint = screenPointOfPiece(first);
            const secondPoint = screenPointOfPiece(second);
            const point = firstPoint !== null && secondPoint !== null
                ? {
                    x: (firstPoint.x + secondPoint.x) / 2,
                    y: (firstPoint.y + secondPoint.y) / 2,
                }
                : firstPoint ?? secondPoint;
            castCardToTarget(this, point, () => {
                this.applyTarget(first, second);
            });
        });
        setCurrentSelection(targetSelection);
    }
    /** 交换两枚棋子的位置并结束本轮；供卡牌入口与脚本直接调用。 */
    final(first, second) {
        if (first === second ||
            first.dead ||
            second.dead ||
            first.team !== getCurrentTeam() ||
            second.team !== getCurrentTeam() ||
            !isPhantomCandidate(first, getCurrentTeam()) ||
            !isPhantomCandidate(second, getCurrentTeam()) ||
            !isOrthogonalAdjacent(first, second)) {
            return;
        }
        const posA = Position.of(first.position);
        const posB = Position.of(second.position);
        first.position = posB;
        second.position = posA;
        runAfterPieceMoveHooks(first, posA, true);
        runAfterPieceMoveHooks(second, posB, true);
        first.draw();
        second.draw();
        nextRound();
    }
};
PhantomActionCard = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [])
], PhantomActionCard);
export { PhantomActionCard };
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
    [GraftingActionCard, GRAFTING_ID],
    [CavalryRaidActionCard, CAVALRY_RAID_ID],
    [SkyRocketActionCard, SKYROCKET_ID],
    [PhantomActionCard, PHANTOM_ID],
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
registerTriggerCodec(CavalryRaidActionCardEndTrigger, {
    type: "cavalryRaidEnd",
    encode(trigger) {
        return {
            type: "cavalryRaidEnd",
            pieceId: trigger.piece?.id ?? null,
            effectId: trigger.effect?.id ?? null,
        };
    },
    decode(data, context) {
        const piece = context.getPiece(data.pieceId);
        if (data.pieceId !== null && piece === null) {
            throw new Error(`马踏连营结束触发器引用了不存在的棋子 ${data.pieceId}`);
        }
        const effect = context.getEffect(data.pieceId, data.effectId ?? null);
        return new CavalryRaidActionCardEndTrigger(piece, effect);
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