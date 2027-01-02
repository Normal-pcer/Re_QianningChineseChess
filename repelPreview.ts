import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { Piece } from "./piece.js";
import { Position } from "./position.js";

/** 默认不产生击退的伤害类型（其默认 repelTarget 返回攻击者位置，不能当作击退落点）。 */
const NON_REPELLING_TYPES = new Set<DamageType>([
    DamageType.None,
    DamageType.Magic,
    DamageType.MeleeLow,
]);

/**
 * 预测一次普通攻击会把目标击退到哪个格点。
 *
 * 复用本次 `SimulateAttack` 生成的伤害对象（`repelTarget` 内部使用固定随机种子逐格判定，
 * 同一轮、同一对攻击者与目标重复计算结果一致，且与实际攻击结算时的取值相同）。
 * 以下情况不显示击退箭头（返回 null）：
 * - 任一方已死亡，或目标不是敌方棋子；
 * - 伤害类型本身不产生击退（近战低、魔法等，如帅与兵）；
 * - 目标位于「空之隙」（半整数坐标）内——空之隙中的棋子不受击退；
 * - 按预览伤害本击会击杀目标（目标死亡后直接退场，不进入击退分支）；
 * - 击退判定后落点与原位置相同（重量免疫、随机判定未通过或身后被棋子/边界挡住）。
 */
export function predictAttackRepelPosition(
    attacker: Piece,
    target: Piece,
    damage?: Damage
): Position | null {
    if (attacker.dead || target.dead || attacker.team === target.team) return null;
    if (target.position.isVoidInterior()) return null;
    const previewDamage = damage ?? attacker.SimulateAttack(target);
    if (NON_REPELLING_TYPES.has(previewDamage.type)) return null;
    if (target.health - previewDamage.realAmount <= 0) return null;
    const destination = previewDamage.repelTarget(attacker, target);
    if (destination.equals(target.position) || destination.equals(attacker.position)) return null;
    if (destination.isVoidInterior()) return null;
    return new Position(destination.x, destination.y, true);
}
