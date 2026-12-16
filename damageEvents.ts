/**
 * 伤害结算的运行时扩展钩子。
 *
 * 只放注册表与调用入口，不 import 任何游戏模块（只用类型），
 * 这样 damage.ts / piece.ts 可以安全引用，而具体规则放在 desecration.ts、blight.ts 里。
 */

import type { Damage } from "./damage.js";
import type { Piece } from "./piece.js";

export interface PreDamageInfo {
    target: Piece;
    damage: Damage;
    /** 这次伤害原本实际会扣掉的血量（已含防御减免与扣血下限）。 */
    amount: number;
    healthBefore: number;
}

export interface PreDamageResult {
    /** 强制把目标扣血后的生命值设为该值（用于「致死伤害压到 5%」）。 */
    healthAfter: number;
}

export interface DamageAppliedInfo {
    target: Piece;
    damage: Damage;
    healthBefore: number;
    healthAfter: number;
    /** 实际损失的生命值（被救活抬高血量时为 0）。 */
    actualLoss: number;
    /** 这次伤害是否导致目标阵亡。 */
    died: boolean;
    /** 是否被「致死保护」类效果拦截。 */
    saved: boolean;
}

type PreDamageListener = (info: PreDamageInfo) => PreDamageResult | null | undefined;
type DamageAppliedListener = (info: DamageAppliedInfo) => void;

const preDamageListeners: PreDamageListener[] = [];
const damageAppliedListeners: DamageAppliedListener[] = [];

export function registerPreDamageHook(listener: PreDamageListener) {
    preDamageListeners.push(listener);
}

export function registerDamageAppliedHook(listener: DamageAppliedListener) {
    damageAppliedListeners.push(listener);
}

/** 在真正扣血前询问所有钩子；第一个给出明确结果的钩子生效。 */
export function runPreDamageHooks(info: PreDamageInfo): PreDamageResult | null {
    for (const listener of preDamageListeners.slice()) {
        const result = listener(info);
        if (result && typeof result.healthAfter === "number") return result;
    }
    return null;
}

/** 伤害完全结算后（含触发旧版 DamageTrigger）通知所有钩子。 */
export function runDamageAppliedHooks(info: DamageAppliedInfo) {
    for (const listener of damageAppliedListeners.slice()) {
        listener(info);
    }
}
