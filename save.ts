/**
 * 存档与悔棋。
 *
 * 存档栈里保存的是纯数据快照（见 snapshot.ts），一经捕获即冻结、只读；
 * 悔棋 / 读档不再往旧对象里合并，而是由快照重新物化一个全新的 World，
 * 整体替换当前世界后统一收尾并重绘。
 */

import { world, notifyWorldRestored, replaceWorld } from "./world.js";
import { getCurrentTeam, renderWorld, runRoundRules } from "./round.js";
import { emitTurnChange } from "./turnEvents.js";
import { captureWorld, worldFromData, SNAPSHOT_VERSION, type WorldData } from "./snapshot.js";
import { resetGeneratorFromWorld } from "./random.js";

const saves: WorldData[] = [];

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value as any)) deepFreeze(child);
    }
    return value;
}

/**
 * 清空悔棋栈。重开一局或自测时用来避免沿用上一局的存档。
 */
export function clearSaves() {
    saves.length = 0;
}

/**
 * 保存当前的游戏局面。
 */
export function saveCurrent() {
    saves.push(deepFreeze(captureWorld()));
}

/** 用一份快照整体替换当前世界，然后做运行时收尾与整体重绘。 */
function restoreFrom(snapshot: WorldData) {
    const next = worldFromData(snapshot);
    replaceWorld(next);
    resetGeneratorFromWorld();
    notifyWorldRestored();
    // 与旧版 newRound 的语义保持一致：还原到的回合仍按规则结算一次
    // （lastTickedRound 会阻止生之印重复赋予/结算），然后整体重绘并广播回合变化。
    runRoundRules();
    renderWorld();
    emitTurnChange({ round: world.round, team: getCurrentTeam() });
}

/**
 * 回退一次操作
 */
export function recall() {
    if (saves.length === 0) return;
    if (world.round === 0) return;
    // 弹出当前回合开始时的局面，拿出上一个回合开始时的局面。
    saves.pop();
    if (saves.length === 0) throw new Error("无法找到上一个局面");
    const snapshot = saves[saves.length - 1];
    const targetRound = world.round - 1;
    // 不修改存档对象本身：只把目标回合号随本次还原传入。
    restoreFrom({ ...snapshot, round: targetRound });
}

/**
 * 调试模式：直接回到某一回合开始时（利用悔棋存档栈逐级回退）。
 * 目标回合的快照必须还在栈里；成功时更晚的快照会一并丢弃。
 */
export function restoreRound(targetRound: number): boolean {
    if (!Number.isInteger(targetRound) || targetRound < 0) return false;
    if (targetRound >= world.round) return false;
    if (targetRound >= saves.length) return false;
    saves.length = targetRound + 1;
    const snapshot = saves[targetRound];
    restoreFrom({ ...snapshot, round: targetRound });
    return true;
}

/**
 * 把当前状态存储到 LocalStorage 中
 */
export function storeSave() {
    const snapshot = saves[saves.length - 1];
    if (!snapshot) return;
    localStorage.setItem("save", JSON.stringify(snapshot));
}

export function loadSave() {
    const str = localStorage.getItem("save");
    if (str === null) return;
    let parsed: any;
    try {
        parsed = JSON.parse(str);
    } catch {
        console.warn("存档解析失败，已忽略该存档");
        return;
    }
    if (!parsed || parsed.version !== SNAPSHOT_VERSION) {
        console.warn("存档版本不兼容，已忽略该存档");
        return;
    }
    // 实验性功能会改变规则 / 初始状态：只允许在当前对局与存档的实验标记一致时载入。
    const savedExperiment = parsed.experiment ?? null;
    if (savedExperiment !== world.experiment) {
        console.warn(
            `存档的实验性功能不一致（存档：${savedExperiment ?? "无"}，当前：${world.experiment ?? "无"}），已忽略该存档`
        );
        return;
    }
    restoreFrom(parsed as WorldData);
}
