/**
 * 多人对战 · 实验性功能。
 *
 * 首页的「实验性功能」复选框把开关写入 localStorage；只有 multiplayer.ts 在开局前
 * 读取它并调用 initExperimental()，所以人机对战始终按标准规则运行。
 *
 * 同一时间最多启用一个实验（见 CURRENT_EXPERIMENT）——不做多个实验并行。
 * 当前实验：生/死之印轮换 + 奖励特殊卡「渎死之人」「噬生之人」+ 浴火/渎死/噬生/凋零。
 * - 实验规则通过 isLifeDeathExperimentActive() 在规则模块内分支；
 * - 仍然保留标准开局的 3 回合初始之护；
 * - 实验 id 会写进世界快照，读档时标记不一致的存档会被忽略。
 *
 * 实验还可以通过两个钩子介入：
 * - setup(base)：开局初始化时调用，可调用/不调用 base.applyInitialProtection()；
 * - onRoundRules(round)：每回合基础规则结算完成后调用（必须幂等，悔棋/读档会重算该回合）。
 */

import { applyInitialProtection } from "./initialProtection.js";
import { world } from "./world.js";

/** 与 index.html 中写入 localStorage 的键保持一致。 */
export const EXPERIMENTAL_STORAGE_KEY = "qianning.experimental.v1";

export interface ExperimentSetupContext {
    /** 执行标准开局的初始之护（全体棋子防御力 +11000，持续 3 回合）。 */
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
export const CURRENT_EXPERIMENT_ID = "lifeDeathMarks";

/**
 * 当前正在测试的实验。同一时间只能有一个：要换实验就直接改这里。
 *
 * 本实验包含：生/死之印轮换、第 10 回合启动与 7 回合周期、结算发特殊卡
 * 「渎死之人」「噬生之人」，以及这两张卡带来的「浴火 / 渎死 / 噬生 / 凋零」。
 */
export const CURRENT_EXPERIMENT: Experiment = {
    id: CURRENT_EXPERIMENT_ID,
    name: "生/死之印·渎死与噬生",
    description: "生/死之印自第 10 回合起每 7 回合轮换，结算改为发放「渎死之人」「噬生之人」；开局仍保留初始之护。",
    setup(base) {
        // 保留标准开局的 3 回合初始之护。
        base.applyInitialProtection();
    },
};

/** 当前对局是否启用了上述实验规则（仅多人模式且首页开关开启时）。 */
export function isLifeDeathExperimentActive(): boolean {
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
 * 未调用它的入口（人机对战）不会启用任何实验。
 * @returns 本局生效的实验；开关关闭时为 null。
 */
export function initExperimental(): Experiment | null {
    activeExperiment = isExperimentalEnabled() ? CURRENT_EXPERIMENT : null;
    return activeExperiment;
}

/** 本局当前生效的实验；未调用 initExperimental 或开关关闭时为 null。 */
export function getActiveExperiment(): Experiment | null {
    return activeExperiment;
}

/** 本局生效的实验 id；标准规则为 null。会写入世界快照用于读档校验。 */
export function getActiveExperimentId(): string | null {
    return activeExperiment?.id ?? null;
}

/**
 * 开局初始化（由 setupGame 调用）：把实验标记写进世界，再执行实验的 setup 钩子；
 * 没有实验或实验没有提供 setup 时，按标准流程施加初始之护。
 */
export function applyExperimentalSetup() {
    world.experiment = getActiveExperimentId();
    if (activeExperiment?.setup) {
        activeExperiment.setup({ applyInitialProtection });
    } else {
        applyInitialProtection();
    }
}

/** 每回合基础规则结算的末尾调用（由 runRoundRules 调用）。 */
export function runExperimentalRoundRules(round: number) {
    activeExperiment?.onRoundRules?.(round);
}
