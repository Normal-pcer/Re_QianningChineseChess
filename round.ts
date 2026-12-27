import { world, setWorldRound, round } from "./world.js";
import { pieces } from "./piece.js";
import { showDefaultPiece } from "./pieceFrame.js";
import { commitTurnStartSnapshot, isStrictSavesMode, saveCurrent } from "./save.js";
import { runAllSchedules } from "./schedule.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { emitTurnChange } from "./turnEvents.js";
import { tickLifeMarks, renderLifeMarkIcons } from "./lifeMark.js";
import { playLifeMarkSequence } from "./lifeMarkAnimation.js";
import { runExperimentalRoundRules } from "./experimental.js";
import { runPreRoundRulesHooks, runRoundRulesHooks } from "./ruleHooks.js";

/** 兼容旧模块与自测：round 是 world.round 的实时绑定。 */
export { round };

export const roundMap = [Team.Red, Team.Black];

export function _setRound(r: number) {
    setWorldRound(r);
    newRound();
}

export function nextRound() {
    skipRound();
}

/**
 * 跳过当前回合：直接进入下一回合，规则照常结算（延迟计划、生之印的赋予与结算、
 * 状态效果持续动作、实验规则）。相当于当前行动方什么都没做就结束回合。
 * 调试模式的「跳过这个回合」和「跳到回合」都走这里。
 */
export function skipRound(options: RoundRulesOptions = {}) {
    if (!isStrictSavesMode()) saveCurrent();
    setWorldRound(round + 1);
    newRound(options);
}

export interface RoundRulesOptions {
    /** 生之印触发时是否播放演出（默认播放；调试跳回合时只为最后一回合播放）。 */
    animateLifeMarks?: boolean;
}

/**
 * 推进一回合的规则：到期的延迟计划、生之印结算与赋予、状态效果的持续动作、
 * 顺手清理失效修饰器。不碰任何界面。
 */
export function runRoundRules(options: RoundRulesOptions = {}) {
    runPreRoundRulesHooks(round);
    runAllSchedules();

    // 「生之印」的赋予与结算。规则同步算完，演出异步播放：
    // 演出期间会锁住操作，但不会阻塞逻辑。
    const lifeMarkResult = tickLifeMarks(round);
    if (lifeMarkResult !== null && options.animateLifeMarks !== false) void playLifeMarkSequence(lifeMarkResult);

    pieces.forEach((p) => {
        // 执行状态效果持续动作。遍历副本：持续动作可能结束效果（例如渎死触发结束），
        // 直接 forEach 原数组会导致跳过后面的效果。
        p.statusEffects.slice().forEach((eff) => {
            if (!p.statusEffects.includes(eff)) return;
            eff.runContinuedAction(p);
        });
        // 显式清理已失效 / 过期的修饰器（读取数值不再有副作用）
        p.pruneModifiers();
    });

    // 实验性功能在基础规则结算完之后介入（未启用实验时为空操作）
    runExperimentalRoundRules(round);
    runRoundRulesHooks();
}

/**
 * 按当前世界状态整体刷新界面：手牌、回合提示、棋子、生之印图标与阵亡显隐。
 * 只读状态、不推进规则，因此悔棋 / 读档后可以安全调用。
 */
export function renderWorld() {
    // 展示技能卡
    getPlayerFromTeam(getCurrentTeam()).showActionCards();
    getPlayerFromTeam(Team.enemy(getCurrentTeam())).showActionCards(false);

    // 轮次提示
    const roundTip = document.querySelector("#round-tip > span") as HTMLElement | null;
    if (roundTip !== null) roundTip.innerText = getCurrentTeam();

    // 展示默认棋子
    showDefaultPiece();

    pieces.forEach((p) => {
        // 重绘棋子
        p.draw();

        // 印记图标挂在棋子元素上，不是数据的一部分：按当前数据整体重画一次。
        renderLifeMarkIcons(p);

        // 阵亡棋子 draw() 会直接 return，这里统一把它从棋盘上藏起来。
        if (p.dead && p.htmlElement) {
            p.htmlElement.style.display = "none";
        }
    });
    runWorldRenderHooks();
}

/** 额外的纯渲染收尾钩子（例如空之隙入口层重绘），不参与规则。 */
const worldRenderHooks: Array<() => void> = [];
export function registerWorldRenderHook(hook: () => void) {
    worldRenderHooks.push(hook);
}
function runWorldRenderHooks() {
    for (const hook of worldRenderHooks.slice()) hook();
}

/**
 * 新的一轮次开始：先算规则，再整体渲染，最后通知订阅者（例如 AI 自动行动）。
 */
export function newRound(options: RoundRulesOptions = {}) {
    console.log(`Round ${round}`);

    runRoundRules(options);
    commitTurnStartSnapshot();
    renderWorld();

    // 通知订阅者（例如人机对战需要在 AI 回合自动行动）
    emitTurnChange({ round, team: getCurrentTeam() });
}

export function getCurrentTeam() {
    return roundMap[round % 2];
}

export function setRound(r: number) {
    setWorldRound(r);
}

/**
 * 连续跳过多个回合直到 target（含 target 的规则结算）：等价于反复调用 skipRound。
 * 每个被越过的回合仍然照常存档并执行回合规则，只是只在最后一回合播放生之印演出，
 * 避免一次跳过很多回合时演出重叠。仅供调试模式使用。
 */
export function advanceToRound(target: number): boolean {
    if (!Number.isInteger(target) || target < round) return false;
    while (round < target) {
        skipRound({ animateLifeMarks: round + 1 === target });
    }
    return true;
}
