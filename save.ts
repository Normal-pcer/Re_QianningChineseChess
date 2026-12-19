/**
 * 存档与悔棋。
 *
 * 悔棋栈里保存的是纯数据快照（见 snapshot.ts），一经捕获即冻结、只读；
 * 悔棋 / 读档不再往旧对象里合并，而是由快照重新物化一个全新的 World，
 * 整体替换当前世界后统一收尾并重绘。
 *
 * 两类快照的语义不同：
 * - 悔棋栈里的快照是「回合开始前」的局面，还原后还要按该回合结算一次规则；
 * - 手动存档（storeSave）保存的是当前时刻的完整局面（已经结算过本回合规则），
 *   读档时直接原样还原，不再重跑回合规则，否则持续伤害 / 回复会重复结算。
 */

import { world, notifyWorldRestored, replaceWorld } from "./world.js";
import { getCurrentTeam, renderWorld, runRoundRules } from "./round.js";
import { emitTurnChange } from "./turnEvents.js";
import { captureWorld, worldFromData, SNAPSHOT_VERSION, type WorldData } from "./snapshot.js";
import { resetGeneratorFromWorld } from "./random.js";

interface SaveEntry {
    data: WorldData;
    /** 是否已经结算过该回合的规则（读档得到的当前局面为 true）。 */
    rulesApplied: boolean;
}

const saves: SaveEntry[] = [];
/** saves[0] 所对应的回合号：正常开局是 0，读档后从存档所在回合重新累积。 */
let baseRound = 0;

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
    baseRound = 0;
}

/**
 * 保存当前的游戏局面（回合开始前的快照，供悔棋栈使用）。
 */
export function saveCurrent() {
    saves.push({ data: deepFreeze(captureWorld()), rulesApplied: false });
}

/** 用一份快照整体替换当前世界，然后做运行时收尾与整体重绘（不结算回合规则）。 */
function installWorld(snapshot: WorldData) {
    const next = worldFromData(snapshot);
    replaceWorld(next);
    resetGeneratorFromWorld();
    notifyWorldRestored();
    renderWorld();
    emitTurnChange({ round: world.round, team: getCurrentTeam() });
}

/** 悔棋用：还原回合开始前的快照，再按该回合结算一次规则。 */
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

/** 读档 / 读取档基点的快照已包含本回合规则的结算结果，只还原不重算。 */
function restoreEntry(entry: SaveEntry, targetRound: number) {
    const snapshot = { ...entry.data, round: targetRound };
    if (entry.rulesApplied) installWorld(snapshot);
    else restoreFrom(snapshot);
}

/**
 * 回退一次操作
 */
export function recall() {
    if (saves.length === 0) return;
    if (world.round <= baseRound) return;
    // 弹出当前回合开始时的局面，拿出上一个回合开始时的局面。
    saves.pop();
    if (saves.length === 0) throw new Error("无法找到上一个局面");
    const entry = saves[saves.length - 1];
    const targetRound = world.round - 1;
    // 不修改存档对象本身：只把目标回合号随本次还原传入。
    restoreEntry(entry, targetRound);
}

/**
 * 调试模式：直接回到某一回合开始时（利用悔棋存档栈逐级回退）。
 * 目标回合的快照必须还在栈里；成功时更晚的快照会一并丢弃。
 */
export function restoreRound(targetRound: number): boolean {
    if (!Number.isInteger(targetRound) || targetRound < 0) return false;
    if (targetRound >= world.round) return false;
    const index = targetRound - baseRound;
    if (index < 0 || index >= saves.length) return false;
    saves.length = index + 1;
    restoreEntry(saves[index], targetRound);
    return true;
}

/**
 * 把当前状态存储到 LocalStorage 中。
 * 直接捕获此刻的世界，而不是取悔棋栈顶的「回合开始前」快照——否则读档会丢掉
 * 本回合已经发生的操作（例如使用不消耗回合的技能卡），回合号也会慢一拍。
 */
export function storeSave() {
    try {
        localStorage.setItem("save", JSON.stringify(captureWorld()));
    } catch (error) {
        console.warn("存档写入失败，已忽略本次存档", error);
    }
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
    try {
        installWorld(parsed as WorldData);
    } catch (error) {
        console.warn("存档内容损坏，已忽略该存档", error);
        return;
    }
    // 读档后重置悔棋栈：只把当前局面作为基点，不沿用读档前的历史快照，
    // 避免悔棋跳到读档前的时间线（或在新开的一局里退回到开局局面）。
    saves.length = 0;
    baseRound = world.round;
    saves.push({ data: deepFreeze(captureWorld()), rulesApplied: true });
}
