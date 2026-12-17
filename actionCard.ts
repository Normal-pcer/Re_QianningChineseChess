import { AttributeModifier } from "./attributeProvider.js";
import { returnCardById } from "./cardLooting.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { filterGrids, ray } from "./defaultMovingBehaviors.js";
import { StatusEffect } from "./effect.js";
import {
    PotionEffectTemplate,
    RegenerationEffectTemplate,
    StrengthEffectTemplate,
    WeaknessEffectTemplate,
} from "./effectTemplate.js";
import { Piece, PieceType } from "./piece.js";
import {
    PieceActionStrategy,
    PieceAttackingStrategy,
    PieceMovingStrategy,
} from "./pieceStrategy.js";
import { Position } from "./position.js";
import {
    getCurrentSelection,
    ItemType,
    SelectionManager,
    setCurrentSelection,
    SingleSelection,
} from "./selection.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { TriggerManager, DamageTrigger, Trigger, registerTriggerCodec } from "./trigger.js";
import { Vector2 } from "./vector.js";

/** 卡牌稀有度。传奇卡会获得专属的流动光效与配色（目前仍由生/死之印结算发放）。 */
export type CardRarity = "common" | "legendary";
/** 传奇卡的视觉主题，决定光效配色；后续新增传奇卡在此扩展。 */
export type CardTheme = "desecration" | "devour" | "none";

/**
 * 行为卡。
 * 在使用时调用 onApply() 方法。
 */
export abstract class ActionCard extends Serializable {
    readonly name: string;
    readonly id: string;
    /** 卡面上显示的简化文字。 */
    readonly description: string;
    /**
     * 选中卡牌、尚未选取目标时显示的完整效果描述。
     * 为 null 时不展示额外文本框——大多数卡牌都属于这种情况。
     */
    readonly fullDescription: string | null;
    /** 稀有度，默认普通卡。 */
    readonly rarity: CardRarity;
    /** 传奇卡的配色主题，普通卡为 "none"。 */
    readonly theme: CardTheme;
    private enabled: boolean = true;

    abstract onApply(): void;
    constructor(
        name: string,
        id: string,
        description: string,
        fullDescription: string | null = null,
        rarity: CardRarity = "common",
        theme: CardTheme = "none"
    ) {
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
}

@TypeRegistry.register()
export class TestActionCard extends ActionCard {
    constructor() {
        super("测试卡牌", "test", "这是一个测试卡牌");
    }
    onApply(): void {
        console.log("使用测试卡牌");
    }
}

/**
 * 进行一次单选棋子，然后进行接下来的操作。
 * pieceType 成员指定棋子类型，null 表示没有限制
 */
export abstract class SelectorActionCard extends ActionCard {
    readonly pieceType: string;
    constructor(
        name: string,
        id: string,
        description: string,
        pieceType: string = PieceType.None,
        fullDescription: string | null = null
    ) {
        super(name, id, description, fullDescription);
        this.pieceType = pieceType;
    }

    onApply(): void {
        // 进行一次选择
        let currentSelection = getCurrentSelection();
        // 新的选择
        let targetSelection = new SelectionManager(
            new SingleSelection(
                [],
                ItemType.Piece,
                `请选择要应用「${this.name}」的棋子`,
                (item) => {
                    if (item.data instanceof Piece) {
                        return (
                            item.data.type === this.pieceType || this.pieceType === PieceType.None
                        );
                    }
                    return false;
                }
            )
        )
            .once() // 只能选择一次
            .oncancel((_) => {
                returnCardById(this.id);
            })
            .replaceWithFinally(currentSelection) // 回到当前选择
            .final((result) => {
                let target = result[0].data;
                if (target instanceof Piece) {
                    this.final(target);
                }
            });

        setCurrentSelection(targetSelection);
    }

    abstract final(target: Piece): void;
}

@TypeRegistry.register()
export class StrengthPotionActionCard extends SelectorActionCard {
    constructor() {
        super("力量药水", "streangthPotion", "持续 3 回合-选中棋子的攻击力提升 15%");
    }

    final(target: Piece): void {
        let factory = new StrengthEffectTemplate();
        factory.apply(target, 1, 3 * 2);
    }
}

@TypeRegistry.register()
class HighGunAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece: Piece): Position[] {
        return ray(piece.position, new Vector2(1, 0), 2, 1).concat(
            ray(piece.position, new Vector2(-1, 0), 2, 1),
            ray(piece.position, new Vector2(0, 1), 2, 1),
            ray(piece.position, new Vector2(0, -1), 2, 1)
        );
    }
}

@TypeRegistry.register()
export class HighGunActionCardEndTrigger extends DamageTrigger {
    constructor(public piece: Piece | null, public effect: StatusEffect | null) {
        super();
    }
    action(damage: Damage): void {
        if (this.piece !== null && damage.source === this.piece && this.effect !== null) {
            this.effect.disable();
        }
    }
}

/**
 * 高射炮。
 */
@TypeRegistry.register()
export class HighGunActionCard extends SelectorActionCard {
    constructor() {
        super(
            "高射炮",
            "highGun",
            "下一次攻击允许间隔至多两个棋子",
            PieceType.Gun
        );
    }

    final(piece: Piece): void {
        let modifier = new AttributeModifier(new HighGunAttackingStrategy());
        piece.attackingTargetsCallback.area(0).modify(modifier);

        let effect = new StatusEffect(
            "高射炮",
            "highGun",
            "下一次攻击允许间隔至多两个棋子",
            [modifier]
        );
        piece.pushEffects(effect);

        TriggerManager.addTrigger(new HighGunActionCardEndTrigger(piece, effect));
    }
}

/**
 * “一马平川”状态下的马的移动、攻击策略
 */
@TypeRegistry.register()
class LimitlessHorseMovingStrategy extends PieceMovingStrategy {
    getPosition(piece: Piece): Position[] {
        return filterGrids(
            (pos) =>
                piece.position.manhattanDistance(pos) == 3 &&
                piece.position.chebyshevDistance(pos) == 2
        );
    }
}
@TypeRegistry.register()
class LimitlessHorseAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece: Piece): Position[] {
        return filterGrids(
            (pos) =>
                piece.position.manhattanDistance(pos) == 3 &&
                piece.position.chebyshevDistance(pos) == 2
        );
    }
}

@TypeRegistry.register()
export class LimitlessHorseActionCard extends SelectorActionCard {
    constructor() {
        super(
            "一马平川",
            "limitlessHorse",
            "持续 3 回合 - 马的行动不再受「蹩马腿」限制",
            PieceType.Horse
        );
    }

    final(target: Piece): void {
        let attackingModifier = new AttributeModifier(new LimitlessHorseAttackingStrategy(), 3 * 2);
        let movingModifier = new AttributeModifier(new LimitlessHorseMovingStrategy(), 3 * 2);
        let effect = new StatusEffect(
            "一马平川",
            "limitlessHorse",
            "马的行动不再受「蹩马腿」限制",
            [attackingModifier, movingModifier]
        );

        target.pushEffects(effect);
        target.attackingTargetsCallback.area(0).modify(attackingModifier);
        target.movingDestinationsCallbackProvider.area(0).modify(movingModifier);
    }
}

@TypeRegistry.register()
export class WeaknessPotionActionCard extends SelectorActionCard {
    constructor() {
        super("虚弱药水", "weaknessPotion", "持续 3 回合 - 选中棋子的攻击力降低 20%");
    }

    final(target: Piece): void {
        new WeaknessEffectTemplate().apply(target, 1, 3 * 2);
    }
}

@TypeRegistry.register()
export class InstantHealthPotionActionCard extends SelectorActionCard {
    constructor() {
        super("治疗药水", "instantHealthPotion", "选中棋子回复 600 点生命值");
    }
    final(target: Piece): void {
        target.health = Math.min(target.health + 600, target.maxHealth.result);
        target.draw(); // 直接重绘棋子
    }
}

@TypeRegistry.register()
export class RegenerationPotionActionCard extends SelectorActionCard {
    constructor() {
        super("再生药水", "regenerationPotion", "持续 3 回合 - 选中棋子每回合回复 6% 生命值");
    }
    final(target: Piece): void {
        new RegenerationEffectTemplate().apply(target, 1, 3 * 2);
    }
}

@TypeRegistry.register()
export class PotionPotionActionCard extends SelectorActionCard {
    constructor() {
        super(
            "剧毒药水",
            "potionPotion",
            "持续 3 回合 - 每轮造成 3% 生命值上限 + 40 的魔法伤害。至多使生命值降低到 5%。"
        );
    }
    final(target: Piece): void {
        new PotionEffectTemplate().apply(target, 1, 3 * 2);
    }
}

@TypeRegistry.register()
export class PotionPotionEnhancedActionCard extends SelectorActionCard {
    constructor() {
        super(
            "剧毒药水（加强）",
            "potionPotionEnhanced",
            "持续 2 回合 - 每轮造成 5% 生命值上限 + 80 的魔法伤害。至多使生命值降低到 5%。"
        );
    }
    final(target: Piece): void {
        new PotionEffectTemplate().apply(target, 2, 2 * 2);
    }
}

@TypeRegistry.register()
export class StrengthPotionEnhancedActionCard extends SelectorActionCard {
    constructor() {
        super(
            "力量药水（加强）",
            "strengthPotionEnhanced",
            "持续 2 回合 - 选中棋子的攻击力提升 25%"
        );
    }
    final(target: Piece): void {
        new StrengthEffectTemplate().apply(target, 2, 2 * 2);
    }
}

@TypeRegistry.register()
export class StrengthPotionExtendedActionCard extends SelectorActionCard {
    constructor() {
        super(
            "力量药水（延长）",
            "strengthPotionExtended",
            "持续 5 回合 - 选中棋子的攻击力提升 15%"
        );
    }
    final(target: Piece): void {
        new StrengthEffectTemplate().apply(target, 1, 5 * 2);
    }
}

@TypeRegistry.register()
class SuperLaughingMovingStrategy extends PieceMovingStrategy {
    getPosition(piece: Piece): Position[] {
        return [];
    }
}
@TypeRegistry.register()
class SuperLaughingAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece: Piece): Position[] {
        return [];
    }
}

@TypeRegistry.register()
export class SuperLaughingActionCard extends SelectorActionCard {
    constructor() {
        super("忍俊不禁", "superLaughing", "持续 2 回合 - 棋子不能主动移动和攻击。");
    }
    final(piece: Piece): void {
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
}

@TypeRegistry.register()
export class WithBellAndTripodActionCard extends SelectorActionCard {
    constructor() {
        super("戴钟之鼎", "withBellAndTripod", "持续 3 回合 - 选中棋子重量提升 6000%。");
    }
    final(piece: Piece): void {
        let modifier = new AttributeModifier(60, 3 * 2);
        let effect = new StatusEffect("戴钟之鼎", "withBellAndTripod", "重量提升 6000%。", [
            modifier,
        ]);
        piece.weight.area(1).modify(modifier);
        piece.pushEffects(effect);
    }
}

/** 「决意流搏」的效果标识。 */
const DETERMINED_RESISTANCE_ID = "determinedResistance";
/** 每层「决意流搏」提供的暴击率加成。 */
const DETERMINED_RESISTANCE_STEP = 0.33;

/**
 * 「决意流搏」的层数增长与清除。
 * 每次造成非暴击伤害提升一级，造成暴击伤害时清除该棋子身上所有「决意流搏」增益。
 */
@TypeRegistry.register()
export class DeterminedResistanceTrigger extends DamageTrigger {
    constructor(
        public piece: Piece | null,
        public effect: StatusEffect | null,
        public modifier: AttributeModifier<number> | null
    ) {
        super();
    }

    action(damage: Damage): void {
        if (
            this.piece === null ||
            this.effect === null ||
            this.modifier === null ||
            !this.effect.available
        )
            return;
        // 范围伤害使用虚拟棋子作为 source，这里统一取实际攻击者。
        const origin = damage.origin ?? damage.source;
        if (origin !== this.piece) return;

        if (damage.isCritical) {
            // 暴击：清除该棋子上所有「决意流搏」提供的增益。
            this.piece.statusEffects
                .filter((effect) => effect.id === DETERMINED_RESISTANCE_ID)
                .forEach((effect) => effect.disable());
        } else {
            // 非暴击：等级 +1，暴击率再加一层。持续时间不变。
            this.effect.setLevel((this.effect.level ?? 1) + 1);
            this.modifier.amount += DETERMINED_RESISTANCE_STEP;
        }
        this.piece.draw();
    }
}

@TypeRegistry.register()
export class DeterminedResistanceActionCard extends SelectorActionCard {
    constructor() {
        super(
            "决意流搏",
            DETERMINED_RESISTANCE_ID,
            "持续5回合 - 选中棋子暴击率提升 20%，并提供额外的暴击率加成。",
            PieceType.None,
            "持续 5 回合 - 选中棋子暴击率立即提升20%。持续时间内，每造成一次非暴击伤害，" +
                "额外提升33%暴击率；当造成暴击伤害，则清除所有「决意流搏」为这个棋子提供的增益。"
        );
    }

    final(piece: Piece): void {
        let modifier = new AttributeModifier(0.2, 5 * 2);

        // 重复施加：只刷新持续时间，等级与加成保持不变。
        const existing = piece.statusEffects.find(
            (effect) => effect.id === DETERMINED_RESISTANCE_ID && effect.available
        );
        if (existing) {
            existing.expire = Math.max(existing.expire, modifier.expire);
            modifier.disable();
            piece.draw();
            return;
        }

        let effect = new StatusEffect(
            "决意流搏",
            DETERMINED_RESISTANCE_ID,
            "暴击率提升 20%",
            [modifier],
            1
        ).setLevelDescriptionFactory(DETERMINED_RESISTANCE_ID, (level) => ({
            description: `暴击率提升 ${20 + 33 * (level - 1)}%`,
            fullDescription:
                `暴击率提升 ${20 + 33 * (level - 1)}%；持续时间内，每造成一次非暴击伤害，` +
                "本状态效果的等级提升一级；当造成暴击伤害，则清除本棋子的「决意流搏」效果。",
        }));

        piece.criticalRate.area(0).modify(modifier);
        piece.pushEffects(effect);
        TriggerManager.addTrigger(new DeterminedResistanceTrigger(piece, effect, modifier));
    }
}

@TypeRegistry.register()
class AreaGunActionStrategy extends PieceActionStrategy {
    /** 范围伤害的伤害倍率。 */
    private static readonly spreadDamageScale = 0.4;
    /** 范围伤害使用的伤害类型。 */
    private static readonly spreadDamageType = DamageType.Ranged;

    private static applyDamageToEnemyOnly(damageObject: Damage): boolean {
        if (damageObject.target.team === damageObject.source?.team) return false;
        damageObject.apply();
        return true;
    }

    attack(thisPiece: Piece, targetCenter: Piece): boolean {
        const spreadDamageScale = AreaGunActionStrategy.spreadDamageScale;
        const spreadDamageType = AreaGunActionStrategy.spreadDamageType;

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
        spreadDamageObjects.forEach(AreaGunActionStrategy.applyDamageToEnemyOnly);
        return AreaGunActionStrategy.applyDamageToEnemyOnly(centerDamageObject);
    }
}

@TypeRegistry.register()
class AreaGunActionCardEndTrigger extends DamageTrigger {
    constructor(public piece: Piece | null, public effect: StatusEffect | null) {
        super();
    }
    action(damage: Damage): void {
        if (this.piece !== null && damage.source === this.piece && this.effect !== null) {
            this.effect.disable(); // 禁用效果
        }
    }
}
@TypeRegistry.register()
export class AreaGunActionCard extends SelectorActionCard {
    constructor() {
        super("威震四方", "areaGun", "一次性 - 选中的「炮」下次攻击造成范围伤害。");
    }
    final(piece: Piece): void {
        let modifier = new AttributeModifier(new AreaGunActionStrategy());
        piece.attackActionCallbackProvider.area(0).modify(modifier);
        let effect = new StatusEffect("威震四方", "areaGun", "下一次攻击造成范围伤害", [modifier]);
        piece.pushEffects(effect);

        // 添加触发器，在主动攻击后移除效果，达到一次性使用。
        TriggerManager.addTrigger(
            new AreaGunActionCardEndTrigger(piece, effect)
        );
    }
}


/* ------------------------------ 卡牌注册表与触发器编解码 ------------------------------ */

const actionCardRegistry = new Map<string, new () => ActionCard>();

export function registerActionCardType(ctor: new () => ActionCard, id: string) {
    actionCardRegistry.set(id, ctor);
}

export function createActionCard(id: string): ActionCard {
    const Ctor = actionCardRegistry.get(id);
    if (!Ctor) throw new Error(`未知的卡牌 id：${id}`);
    return new Ctor();
}

const ACTION_CARD_TYPES: Array<[new () => ActionCard, string]> = [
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
];
for (const [ctor, id] of ACTION_CARD_TYPES) registerActionCardType(ctor, id);

registerTriggerCodec(HighGunActionCardEndTrigger, {
    type: "highGunEnd",
    encode(trigger: HighGunActionCardEndTrigger) {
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
    encode(trigger: AreaGunActionCardEndTrigger) {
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

registerTriggerCodec(DeterminedResistanceTrigger, {
    type: "determinedResistance",
    encode(trigger: DeterminedResistanceTrigger) {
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
        return new DeterminedResistanceTrigger(piece, effect, modifier as AttributeModifier<number> | null);
    },
});
