/**
 * 多人对战 · 实验性功能开关。
 *
 * 现在的模式划分：
 * - 常规模式（首页不勾选实验，`world.experiment === null`）：
 *   生之印 / 死之印自第 10 回合（round 20）起每 7 回合（14 轮）轮换，结算发放
 *   「渎死之人」「噬生之人」传说卡（不再直接复苏），附带浴火 / 渎死 / 噬生 / 凋零规则。
 * - 新实验模式（勾选实验，`world.experiment === "timeSpaceMarks"`）：
 *   生 → 死 → 时 → 空 四种印记循环轮转；时之印发「逆时之人」，空之印发「裂空之人」，
 *   生/死之印仍发「渎死之人」「噬生之人」。「逆时之人」与「裂空之人」只在此模式出现。
 *
 * 实验 id 会写进世界快照；读档时实验标记不一致的存档会被忽略（save.ts 已处理）。
 */

import { applyInitialProtection } from "./initialProtection.js";
import { world } from "./world.js";

/** 与 index.html 中写入 localStorage 的键保持一致。 */
export const EXPERIMENTAL_STORAGE_KEY = "qianning.experimental.v1";

export interface ExperimentSetupContext {
    /** 执行开局的初始之护（全体棋子防御力加成，持续 3 回合）。 */
    applyInitialProtection(): void;
}

export interface Experiment {
    /** 写入世界快照的稳定标识；改动 id 会让旧实验存档因标记不一致而无法载入。 */
    id: string;
    /** 多人对战右上角名牌显示的名称。 */
    name: string;
    /** 一句话说明，鼠标悬停在名牌上可见。 */
    description: string;
    /** 开局初始化钩子。不提供时按标准流程施加初始之护。 */
    setup?(base: ExperimentSetupContext): void;
    /** 每回合规则钩子，必须幂等（见文件头说明）。 */
    onRoundRules?(round: number): void;
}

/** 当前实验的稳定 id（写入存档用于读档校验）。 */
export const CURRENT_EXPERIMENT_ID = "timeSpaceMarks";

/** 当前正在测试的实验：时/空之印与「逆时之人」「裂空之人」。 */
export const CURRENT_EXPERIMENT: Experiment = {
    id: CURRENT_EXPERIMENT_ID,
    name: "四象印记·逆时与裂空",
    description:
        "生/死/时/空四种印记循环轮转并发放对应传说卡；「逆时之人」回溯时间进入「追忆」，「裂空之人」开启「空之隙」空间。",
    setup(base) {
        base.applyInitialProtection();
    },
};

/** 当前对局是否启用了新实验规则（四印记 + 逆时/裂空）。 */
export function isTimeSpaceExperimentActive(): boolean {
    return activeExperiment !== null && activeExperiment.id === CURRENT_EXPERIMENT_ID;
}

let activeExperiment: Experiment | null = null;

/** 读取首页复选框记录的开关状态。 */
export function isExperimentalEnabled(): boolean {
    try {
        return localStorage.getItem(EXPERIMENTAL_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

/**
 * 多人对战入口在开局前调用一次，决定本局是否启用当前实验。
 * @returns 本局生效的实验；开关关闭时为 null（常规模式）。
 */
export function initExperimental(): Experiment | null {
    activeExperiment = isExperimentalEnabled() ? CURRENT_EXPERIMENT : null;
    return activeExperiment;
}

/** 本局当前生效的实验；未调用 initExperimental 或开关关闭时为 null。 */
export function getActiveExperiment(): Experiment | null {
    return activeExperiment;
}

/** 本局生效的实验 id；常规规则为 null。会写入世界快照用于读档校验。 */
export function getActiveExperimentId(): string | null {
    return activeExperiment?.id ?? null;
}

/**
 * 开局初始化（由 setupGame 调用）：把实验标记写进世界，再执行实验的 setup 钩子；
 * 常规模式也保留开局初始之护。
 */
export function applyExperimentalSetup() {
    world.experiment = getActiveExperimentId();
    if (activeExperiment?.setup) {
        activeExperiment.setup({ applyInitialProtection });
    } else {
        applyInitialProtection();
    }
}

/** 每轮规则结算的末尾调用（由 runRoundRules 调用）。 */
export function runExperimentalRoundRules(round: number) {
    activeExperiment?.onRoundRules?.(round);
}
