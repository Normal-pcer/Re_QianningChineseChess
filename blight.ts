/**
 * 实验规则 ·「噬生之人」与「噬生 / 凋零」。
 *
 * 规则要点：
 * - 噬生 II：无时限（类似高射炮），下一次主动攻击的主目标若没有凋零，
 *   则为其附加凋零 II（3 回合）并从该目标蔓延；若目标已有凋零，则按普通
 *   攻击触发凋零的被攻击规则。攻击后噬生 II 降为噬生 I（3 回合）。
 * - 噬生 I：敌方棋子受到凋零伤害时，所有持有「噬生」I 的己方棋子各自回血：
 *   按实际伤害数字（含溢出）的 50%，最终血量不超过自身上限的 50%。将帅不能获得噬生 I。
 * - 凋零：每轮（半回合）受到生命上限比例的魔法伤害（I=2% II=4% III=5%
 *   IV=6% V 及以上=7%），可以致命。被主动攻击的主伤害命中时（含致命攻击）：
 *   持续时间刷新为接下来的 3 回合；等级变为「自己与曼哈顿相邻己方棋子中
 *   凋零最高等级 +1」；从受击者（死前格点）以新等级触发一次蔓延；给攻击者
 *   施加 3 回合噬生 I（攻击者为将帅时不施加）。
 * - 蔓延：同阵营、到起点曼哈顿距离 d（1 ≤ d < 起始等级）的存活棋子获得
 *   等级为 |起始等级 - d| 的凋零，持续时间与起点相同；不递归，不含起点。
 * - 同 id 状态效果合并一律沿用 Piece.pushEffects 的通用规则。
 */

import { ActionCard, registerActionCardType } from "./actionCard.js";
import { returnCardById } from "./cardLooting.js";
import {
    castCardToTarget,
    hideCardShowcase,
    screenPointOfPiece,
} from "./cardShowcase.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { registerDamageAppliedHook } from "./damageEvents.js";
import {
    registerLevelDescriptionFactory,
    registerTickActionFactory,
    StatusEffect,
    TickActionStrategy,
} from "./effect.js";
import { showHealLink, showHealNumber } from "./healVisuals.js";
import { Piece, PieceType, pieces } from "./piece.js";
import { Position } from "./position.js";
import { recordTrajectoryAction } from "./ruleHooks.js";
import {
    getCurrentSelection,
    ItemType,
    SelectedItem,
    SelectionManager,
    setCurrentSelection,
    SingleSelection,
} from "./selection.js";
import { DEVOUR_CARD_ID } from "./specialCardIds.js";
import { world } from "./world.js";

export const DEVOUR_ID = "devour";
export const BLIGHT_ID = "blight";

/** 3 回合 = 6 轮（半回合）的绝对过期回合号。 */
function expireForRounds(rounds: number): number {
    return world.round + rounds * 2 - 1;
}

export function blightDamageRatio(level: number): number {
    if (level <= 1) return 0.02;
    if (level === 2) return 0.04;
    if (level === 3) return 0.05;
    if (level === 4) return 0.06;
    return 0.07;
}

/* ------------------------------ 描述文字 ------------------------------ */

/**
 * 噬生 I / II 的短描述与完整描述。
 * 同时供等级描述注册表（同 id 合并后动态刷新）和新建效果实例复用，避免两处文案漂移。
 */
function devourTexts(level: number) {
    if (level >= 2) {
        return {
            description: "使敌人陷入「凋零」的法术……",
            fullDescription:
                "下一次主动攻击的主目标若没有「凋零」，为其施加持续 3 回合的「凋零」II，然后从目标蔓延；" +
                "若目标已有「凋零」，则按普通攻击触发其被攻击规则。此后本效果降为「噬生」I，持续 3 回合。",
        };
    }
    return {
        description: "吞噬正在「凋零」的生命……",
        fullDescription:
            "持续时间内，己方每个持有「噬生」I 的棋子在敌方棋子受到「凋零」伤害时，" +
            "各自按实际伤害数字（包含溢出部分）的 50% 回复生命值，最终血量不超过自身上限的 50%。",
    };
}

function blightTexts(level: number) {
    const pct = Math.round(blightDamageRatio(level) * 100);
    return {
        description: `每轮受到生命上限 ${pct}% 的魔法伤害；被主动攻击时升级并蔓延`,
        fullDescription:
            `每轮（半回合）受到生命值上限 ${pct}% 的魔法伤害，可以致命。` +
            "被主动攻击的主伤害命中时（致命攻击同样触发）：持续时间刷新为接下来的 3 回合；" +
            "等级变为自己与周围（曼哈顿距离 1）己方棋子中最高凋零等级 +1；" +
            "从受击者处再触发一次蔓延；并给攻击者施加 3 回合的「噬生」I（攻击者为将帅时不施加）。",
    };
}

registerLevelDescriptionFactory(DEVOUR_ID, devourTexts);
registerLevelDescriptionFactory(BLIGHT_ID, blightTexts);

/* ------------------------------ 效果查询与施加 ------------------------------ */

function findDevourEffect(piece: Piece): StatusEffect | null {
    return (
        piece.statusEffects.find((effect) => effect.id === DEVOUR_ID && effect.available) ??
        null
    );
}

function findBlightEffect(piece: Piece): StatusEffect | null {
    return (
        piece.statusEffects.find((effect) => effect.id === BLIGHT_ID && effect.available) ??
        null
    );
}

function makeDevourEffect(level: number, expireAbs: number): StatusEffect {
    const effect = new StatusEffect("噬生", DEVOUR_ID, "", [], level, expireAbs, null);
    effect.setLevelDescriptionFactory(DEVOUR_ID, devourTexts);
    return effect;
}

/**
 * 施加「噬生」。等级 2 且 rounds === null 表示直到下一次攻击（永久持续）。
 * 将帅不能获得噬生 I（噬生 II 也不能选将帅，这里一并拒绝）。
 */
export function applyDevour(target: Piece, level: number, rounds: number | null): boolean {
    if (target.dead) return false;
    if (target.type === PieceType.Master) return false;
    const expireAbs = rounds === null ? Infinity : expireForRounds(rounds);
    const effect = makeDevourEffect(level, expireAbs);
    target.pushEffects(effect);
    target.draw();
    return true;
}

function makeBlightEffect(level: number, expireAbs: number): StatusEffect {
    const effect = new StatusEffect("凋零", BLIGHT_ID, "", [], level, expireAbs, null);
    effect.setLevelDescriptionFactory(BLIGHT_ID, blightTexts);
    effect.setTickAction(new BlightTickAction());
    return effect;
}

/** 给存活棋子施加凋零；合并遵循 pushEffects 通用规则。 */
export function applyBlight(target: Piece, level: number, expireAbs: number) {
    if (target.dead) return;
    const effect = makeBlightEffect(level, expireAbs);
    target.pushEffects(effect);
    target.draw();
}

/* ------------------------------ 蔓延 ------------------------------ */

/**
 * 从 origin 起点向同阵营存活棋子蔓延一层，不递归、不含起点。
 */
export function spreadBlight(
    originPosition: Position,
    team: string,
    startLevel: number,
    expireAbs: number,
    originPiece: Piece | null
) {
    for (const piece of pieces.slice()) {
        if (piece.dead) continue;
        if (piece === originPiece) continue;
        if (piece.team !== team) continue;
        const distance = piece.position.manhattanDistance(originPosition);
        if (distance < 1 || distance >= startLevel) continue;
        const level = Math.abs(startLevel - distance);
        if (level <= 0) continue;
        applyBlight(piece, level, expireAbs);
    }
}

/* ------------------------------ 凋零每轮伤害与噬生 I 回血 ------------------------------ */

export class BlightTickAction extends TickActionStrategy {
    action(target: Piece, effectArg?: StatusEffect): void {
        if (target.dead || target.health <= 0) return;
        const effect =
            effectArg !== undefined &&
            effectArg.id === BLIGHT_ID &&
            target.statusEffects.includes(effectArg)
                ? effectArg
                : findBlightEffect(target);
        if (!effect || !effect.available) return;
        const level = effect.level ?? 1;
        const amount = blightDamageRatio(level) * target.maxHealth.result;
        const damage = new Damage(DamageType.Magic, amount, null, target);
        const damageNumber = damage.realAmount;
        // 若凋零伤害击杀目标，destroyed() 会把 position 移到棋盘外 (-10,-10)，提前记下失血位置。
        const victimX = target.position.screenX;
        const victimY = target.position.screenY;
        damage.apply();
        healDevourersOnBlightDamage(target, damageNumber, victimX, victimY);
    }

    serializeData() {
        return { kind: "BlightTickAction" };
    }
}

registerTickActionFactory("BlightTickAction", () => new BlightTickAction());

/**
 * 敌方棋子因凋零扣血时，所有敌方阵营中持有「噬生」I 的棋子各自回血。
 * 按伤害数字（含溢出）的 50%，最终血量不超过自身上限的 50%。
 */
function healDevourersOnBlightDamage(
    victim: Piece,
    damageNumber: number,
    victimX: number,
    victimY: number
) {
    if (damageNumber <= 0) return;
    const healed = damageNumber * 0.5;
    for (const holder of pieces.slice()) {
        if (holder.dead || holder.team === victim.team) continue;
        const effect = findDevourEffect(holder);
        if (!effect || (effect.level ?? 1) !== 1) continue;
        const cap = holder.maxHealth.result * 0.5;
        if (holder.health >= cap) continue;
        const before = holder.health;
        holder.health = Math.min(cap, holder.health + healed);
        const realHeal = holder.health - before;
        if (realHeal > 0) {
            showHealLink(
                victimX,
                victimY,
                holder.position.screenX,
                holder.position.screenY,
                "drain"
            );
            showHealNumber(holder, realHeal);
        }
        holder.draw();
    }
}

/* ------------------------------ 被攻击 / 噬生 II 触发 ------------------------------ */

function triggerBlightOnAttacked(
    target: Piece,
    targetPosition: Position,
    attacker: Piece | null
) {
    const effect = findBlightEffect(target);
    if (!effect) return;

    let highest = effect.level ?? 1;
    for (const ally of pieces) {
        if (ally.dead || ally === target) continue;
        if (ally.team !== target.team) continue;
        if (ally.position.manhattanDistance(targetPosition) !== 1) continue;
        const allyEffect = findBlightEffect(ally);
        if (allyEffect) highest = Math.max(highest, allyEffect.level ?? 1);
    }

    const newLevel = highest + 1;
    effect.setLevel(newLevel);
    const newExpire = Math.max(effect.expire, expireForRounds(3));
    effect.expire = newExpire;

    spreadBlight(targetPosition, target.team, newLevel, newExpire, target);

    if (attacker !== null && attacker.type !== PieceType.Master) {
        applyDevour(attacker, 1, 3);
    }
}

function triggerDevourII(
    attacker: Piece,
    target: Piece,
    targetPosition: Position,
    targetHadBlight: boolean
) {
    const effect = findDevourEffect(attacker);
    if (!effect || (effect.level ?? 1) < 2) return;

    const expireAbs = expireForRounds(3);
    if (!targetHadBlight) {
        // 给受击者附加凋零 II，然后从受击者蔓延。
        if (!target.dead) applyBlight(target, 2, expireAbs);
        spreadBlight(targetPosition, target.team, 2, expireAbs, target);
    }
    // 此后本效果降级为等级 I，持续 3 回合。
    effect.setLevel(1);
    effect.expire = expireAbs;
    attacker.draw();
}

registerDamageAppliedHook(({ target, damage }) => {
    if (!damage.isAttack) return;
    const attacker = damage.origin ?? damage.source;
    if (!attacker || attacker === target) return;
    if (attacker.team === target.team) return;

    // 存活的受击者用当前格点（可能已被击退）；阵亡棋子已被移出棋盘，用死亡前格点。
    const targetPosition = !target.dead
        ? Position.of(target.position)
        : damage.targetPositionBefore !== null
          ? Position.of(damage.targetPositionBefore)
          : Position.of(target.position);
    const targetEffect = findBlightEffect(target);
    const targetHadBlight = targetEffect !== null;

    if (targetHadBlight) {
        triggerBlightOnAttacked(target, targetPosition, attacker);
    }
    triggerDevourII(attacker, target, targetPosition, targetHadBlight);
});

/* ------------------------------ 卡牌「噬生之人」 ------------------------------ */

export class DevourPersonCard extends ActionCard {
    constructor() {
        super(
            "噬生之人",
            DEVOUR_CARD_ID,
            "吞噬生命、带来凋亡之人……",
            "选择一个棋子（双方棋子均可，但不能是将/帅），使其获得「噬生」II：" +
                "下一次主动攻击的主目标若没有「凋零」，为其附加持续 3 回合的「凋零」II 并蔓延；" +
                "若已有「凋零」，则改为触发其被攻击规则。此后降为「噬生」I，持续 3 回合。" +
                "「噬生」I：敌方棋子受到「凋零」伤害时，所有持有者各按实际伤害的 50% 回复生命（最终不超过自身上限的 50%）。",
            "legendary",
            "devour"
        );
    }

    canTarget(target: Piece | Position | null): boolean {
        return target instanceof Piece && !target.dead && target.type !== PieceType.Master;
    }

    applyTarget(target: Piece | Position | null): void {
        if (this.canTarget(target) && target instanceof Piece) {
            applyDevour(target, 2, null);
        }
    }

    onApply(): void {
        const currentSelection = getCurrentSelection();
        const targetSelection = new SelectionManager(
            new SingleSelection(
                [],
                ItemType.Piece,
                `请选择要应用「${this.name}」的棋子`,
                (item: SelectedItem) => {
                    if (!(item.data instanceof Piece)) return false;
                    return item.data.type !== PieceType.Master;
                },
                null,
                false
            )
        )
            .once()
            .oncancel(() => {
                hideCardShowcase();
                returnCardById(this.id);
            })
            .replaceWithFinally(currentSelection)
            .final((results) => {
                const target = results[0]?.data;
                if (target instanceof Piece) {
                    recordTrajectoryAction({
                        kind: "card",
                        cardId: this.id,
                        targetKind: "piece",
                        targetPieceId: target.id,
                    });
                    castCardToTarget(this, screenPointOfPiece(target), () => {
                        applyDevour(target, 2, null);
                    });
                }
            });
        setCurrentSelection(targetSelection);
    }
}

registerActionCardType(DevourPersonCard, DEVOUR_CARD_ID);
