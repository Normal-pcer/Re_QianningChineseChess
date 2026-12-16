/**
 * 伤害结算的运行时扩展钩子。
 *
 * 只放注册表与调用入口，不 import 任何游戏模块（只用类型），
 * 这样 damage.ts / piece.ts 可以安全引用，而具体规则放在 desecration.ts、blight.ts 里。
 */
const preDamageListeners = [];
const damageAppliedListeners = [];
export function registerPreDamageHook(listener) {
    preDamageListeners.push(listener);
}
export function registerDamageAppliedHook(listener) {
    damageAppliedListeners.push(listener);
}
/** 在真正扣血前询问所有钩子；第一个给出明确结果的钩子生效。 */
export function runPreDamageHooks(info) {
    for (const listener of preDamageListeners.slice()) {
        const result = listener(info);
        if (result && typeof result.healthAfter === "number")
            return result;
    }
    return null;
}
/** 伤害完全结算后（含触发旧版 DamageTrigger）通知所有钩子。 */
export function runDamageAppliedHooks(info) {
    for (const listener of damageAppliedListeners.slice()) {
        listener(info);
    }
}
//# sourceMappingURL=damageEvents.js.map