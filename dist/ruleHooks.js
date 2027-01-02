/**
 * 跨模块规则扩展钩子（零运行时依赖）。
 *
 * 用来让 `crackSpace.ts` / `retrograde.ts` 等规则模块向底层 `piece.ts`、`selection.ts`
 * 注入额外走法、额外攻击目标、友军换位与位置变化回调，而无需让底层模块反向 import 它们。
 */
const extraMoveHooks = [];
const extraAttackHooks = [];
const swapTargetHooks = [];
const swapExecutorHooks = [];
export function registerSwapExecutorHook(hook) {
    swapExecutorHooks.push(hook);
}
export function runSwapExecute(a, b) {
    for (const hook of swapExecutorHooks.slice()) {
        const result = hook(a, b);
        if (result)
            return true;
    }
    return false;
}
const afterMoveHooks = [];
const roundRulesHooks = [];
const preRoundRulesHooks = [];
export function registerPreRoundRulesHook(hook) {
    preRoundRulesHooks.push(hook);
}
export function runPreRoundRulesHooks(round) {
    for (const hook of preRoundRulesHooks.slice())
        hook(round);
}
let scriptedInputBlocker = null;
export function registerRoundRulesHook(hook) {
    roundRulesHooks.push(hook);
}
export function runRoundRulesHooks() {
    for (const hook of roundRulesHooks.slice())
        hook();
}
function dedupePositions(list) {
    const seen = new Set();
    const out = [];
    for (const pos of list) {
        const key = `${pos.x},${pos.y}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(pos);
    }
    return out;
}
export function registerExtraMoveDestinationsHook(hook) {
    extraMoveHooks.push(hook);
}
export function runExtraMoveDestinations(piece) {
    const out = [];
    for (const hook of extraMoveHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result))
            out.push(...result);
    }
    return dedupePositions(out);
}
export function registerExtraAttackTargetsHook(hook) {
    extraAttackHooks.push(hook);
}
export function runExtraAttackTargets(piece) {
    const out = [];
    for (const hook of extraAttackHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result))
            out.push(...result);
    }
    return dedupePositions(out);
}
export function registerSwapTargetsHook(hook) {
    swapTargetHooks.push(hook);
}
export function runSwapTargets(piece) {
    const out = [];
    for (const hook of swapTargetHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result)) {
            for (const item of result) {
                if (!out.includes(item))
                    out.push(item);
            }
        }
    }
    return out;
}
/**
 * 棋子位置变化（含击退、击杀追击、走子）后触发，用来同步空之隙/裂空状态。
 * fromPosition 为移动前的位置；forced 为 true 表示击退 / 追击 / 技能位移等被动位移（非主动走子）。
 */
export function registerAfterPieceMoveHook(hook) {
    afterMoveHooks.push(hook);
}
export function runAfterPieceMoveHooks(piece, fromPosition, forced) {
    for (const hook of afterMoveHooks.slice())
        hook(piece, fromPosition, forced);
}
/** 追忆自动重演期间接管输入：返回 true 时拦截玩家手动点击/出牌/抽卡/悔棋。 */
export function setScriptedInputBlocker(blocker) {
    scriptedInputBlocker = blocker;
}
export function isScriptedInputBlocked() {
    return scriptedInputBlocker !== null ? scriptedInputBlocker() : false;
}
let trajectoryRecorder = null;
const cardUseBanHooks = [];
export function setTrajectoryRecorder(fn) {
    trajectoryRecorder = fn;
}
export function recordTrajectoryAction(rec) {
    if (trajectoryRecorder !== null)
        trajectoryRecorder(rec);
}
export function registerCardUseBanHook(fn) {
    cardUseBanHooks.push(fn);
}
export function isCardUseBanned(cardId) {
    return cardUseBanHooks.some((fn) => fn(cardId));
}
//# sourceMappingURL=ruleHooks.js.map