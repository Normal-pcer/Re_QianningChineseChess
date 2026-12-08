/**
 * 轻量事件总线。
 *
 * 游戏逻辑模块（棋子、回合、技能卡）不应该反向依赖某个页面入口，
 * 否则一个入口被另一个入口导入时，会连带执行它的 window.onload 等页面代码。
 * 因此把「回合切换」「对局结束」这类事件发布到这里，由各个入口页面自行订阅。
 *
 * 本文件不导入任何其它模块，可以被任意模块安全引用。
 */

export interface TurnChangeInfo {
    /** 切换后的回合数（已经自增）。 */
    round: number;
    /** 当前应该行动的阵营。 */
    team: string;
}

type TurnChangeListener = (info: TurnChangeInfo) => void;
type GameOverListener = (victor: string) => void;

const turnChangeListeners: TurnChangeListener[] = [];
const gameOverListeners: GameOverListener[] = [];

/** 本局对局已经结束时的胜者阵营；未结束时为 null。 */
let victory: string | null = null;

/**
 * 订阅回合切换事件。
 * @returns 取消订阅的函数。
 */
export function onTurnChange(listener: TurnChangeListener) {
    turnChangeListeners.push(listener);
    return () => removeListener(turnChangeListeners, listener);
}

/**
 * 发布回合切换事件。
 * 由 round.ts 的 newRound 在每回合开始时调用。
 */
export function emitTurnChange(info: TurnChangeInfo) {
    for (const listener of turnChangeListeners.slice()) {
        listener(info);
    }
}

/**
 * 订阅对局结束事件。
 * @returns 取消订阅的函数。
 */
export function onGameOver(listener: GameOverListener) {
    gameOverListeners.push(listener);
    return () => removeListener(gameOverListeners, listener);
}

/**
 * 发布对局结束事件。
 * 只在第一次调用时生效，避免重复宣告胜负。
 */
export function emitGameOver(victor: string) {
    if (victory !== null) return;
    victory = victor;
    for (const listener of gameOverListeners.slice()) {
        listener(victor);
    }
}

/**
 * 获取胜者阵营。对局尚未结束时返回 null。
 */
export function getVictory() {
    return victory;
}

/**
 * 对局是否已经结束。
 */
export function isGameOver() {
    return victory !== null;
}

/**
 * 重置对局结束标记。仅在重开一局时使用。
 */
export function resetGameOver() {
    victory = null;
}

function removeListener<T>(list: T[], listener: T) {
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
}
