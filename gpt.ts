/**
 * 与 GPT 对战入口。
 *
 * 玩家执红先行，GPT 执黑。棋盘、摆子、初始之护、触发器、选子系统全部复用
 * gameSetup.ts / selection.ts，整体骨架与 ai.ts（人机对战）一致；
 * 唯一的区别是「黑方回合」：不再由 aiEngine 本地决定行动，而是把当前局面
 * 发布给本地对局桥（tools/gpt-relay.mjs，页面与桥同源），等 GPT 通过桥
 * 发回一份行动计划，再由页面逐步执行并播放动画。
 *
 * 对局桥协议（全部同源 JSON）：
 *   POST /api/turn   { turnId, state }        轮到 GPT：发布局面，进入等待
 *   GET  /api/plan?turnId=N                   轮询 GPT 的着法计划
 *   POST /api/result { turnId, ok, error, state } 执行结果回报
 *   POST /api/state  { state }                同步最新局面（开局 / 悔棋 / 终局）
 *   POST /api/over   { winner, state }        对局结束
 */

import * as Selection from "./selection.js";
import { pieces, Piece, PieceType } from "./piece.js";
import { Position } from "./position.js";
import { getCurrentTeam, nextRound, round } from "./round.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { initGameModules, registerResizeHandler, setupGame } from "./gameSetup.js";
import { describePiece } from "./aiEngine.js";
import { onGameOver, onTurnChange } from "./turnEvents.js";
import { showDefaultPiece, showPiece } from "./pieceFrame.js";
import { SelectorActionCard } from "./actionCard.js";
import { lootCard } from "./cardLooting.js";
import { recall } from "./save.js";
import { isInteractionLocked, waitUntilInteractable } from "./interactionLock.js";
import { playSettlementAnimation } from "./settlementAnimation.js";
import { captureWorld } from "./snapshot.js";

/** 玩家执红先行，GPT 执黑。 */
const HUMAN_TEAM = Team.Red;
const GPT_TEAM = Team.Black;

/** 思考与行动之间的停顿（毫秒），让玩家看得清发生了什么。 */
const THINK_DELAY = 430;
const ACTION_DELAY = 760;
/** 等待 GPT 着法时轮询对局桥的间隔。 */
const POLL_INTERVAL = 600;

/** GPT 的一步行动。 */
export interface GPTStep {
    /** card 出牌（不消耗回合）；move 移动；attack 攻击；draw 抽卡（消耗回合）。 */
    type: "card" | "move" | "attack" | "draw";
    /** card：手牌 id。 */
    cardId?: string;
    /** move / attack：行动棋子 id。 */
    pieceId?: string;
    /** card / attack：目标棋子 id。 */
    targetId?: string;
    /** move：目标格点坐标。 */
    x?: number;
    y?: number;
}

export interface GPTPlan {
    summary?: string;
    steps: GPTStep[];
}

interface PlanOutcome {
    error: string | null;
    /** 是否执行了消耗回合的行动（走子 / 攻击 / 抽卡）。 */
    consumed: boolean;
}

let gptRunning = false;
let gptTimer: number | null = null;
let suspendGPT = false;
let gameEnded = false;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/* ------------------------------- 界面辅助 ------------------------------- */

function setStatus(text: string) {
    const element = document.getElementById("ai-status");
    if (element !== null) element.textContent = text;
}

function updateRoundTip(team: string) {
    const tip = document.querySelector("#round-tip") as HTMLElement | null;
    if (tip !== null) tip.style.display = "block";
    const label = document.querySelector("#round-tip > span") as HTMLElement | null;
    if (label !== null) label.innerText = team === HUMAN_TEAM ? "你" : "GPT";
}

function clearHighlights() {
    const container = document.getElementById("highlight-positions");
    if (container !== null) container.innerHTML = "";
}

function highlightPosition(position: Position) {
    const container = document.getElementById("highlight-positions");
    if (container === null) return;
    const element = document.createElement("div");
    element.classList.add("highlight-position", "blink");
    element.style.left = `${position.screenX}px`;
    element.style.top = `${position.screenY}px`;
    container.appendChild(element);
}

function clearDamageFrames() {
    pieces.forEach((piece) => piece.exitDamageFrame());
}

/* ------------------------------- 对局桥通讯 ------------------------------- */

async function postJSON(path: string, body: unknown): Promise<any> {
    const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return response.json();
}

async function getJSON(path: string): Promise<any> {
    const response = await fetch(path, { cache: "no-store" });
    return response.json();
}

/** 把此刻的局面同步给对局桥（失败时静默忽略：桥不在线时页面仍可本地对局）。 */
async function reportState() {
    try {
        await postJSON("/api/state", { state: captureWorld() });
    } catch {
        // 对局桥未启动时不影响页面正常操作
    }
}

async function reportGameOver(victor: string) {
    try {
        await postJSON("/api/over", { winner: victor, state: captureWorld() });
    } catch {
        // 忽略
    }
}

async function reportResult(turnId: number, ok: boolean, error: string | null) {
    try {
        await postJSON("/api/result", { turnId, ok, error, state: captureWorld() });
    } catch {
        // 桥不在线时忽略
    }
}

/**
 * 把「轮到 GPT」发布给对局桥；桥不在线时持续重试，直到成功或回合已经不属于 GPT。
 */
async function publishTurn(turnId: number): Promise<boolean> {
    while (!gameEnded && getCurrentTeam() === GPT_TEAM && round === turnId) {
        try {
            const response = await postJSON("/api/turn", { turnId, state: captureWorld() });
            if (response && response.ok) return true;
        } catch {
            // 落到下面的重试提示
        }
        setStatus("连接不上对局桥，正在重试…（请确认 node tools/gpt-relay.mjs serve 正在运行）");
        await sleep(1500);
    }
    return false;
}

/**
 * 轮询对局桥，直到 GPT 的着法到达；回合结束 / 页面重开 / 对局结束时返回 null。
 */
async function waitForPlan(turnId: number): Promise<GPTPlan | null> {
    let offlineShown = false;
    while (!gameEnded && getCurrentTeam() === GPT_TEAM && round === turnId) {
        try {
            const data = await getJSON(`/api/plan?turnId=${turnId}`);
            if (offlineShown) {
                offlineShown = false;
                setStatus("已连上对局桥，等待 GPT 下棋…（去聊天窗口喊我一声）");
            }
            if (data && data.status === "plan" && data.plan && Array.isArray(data.plan.steps)) {
                return data.plan as GPTPlan;
            }
            if (data && (data.status === "done" || data.status === "stale" || data.status === "none")) {
                return null;
            }
        } catch {
            if (!offlineShown) {
                offlineShown = true;
                setStatus("连接不上对局桥，等待重连…（请确认对局桥服务还在运行）");
            }
        }
        await sleep(POLL_INTERVAL);
    }
    return null;
}

/* ------------------------------- 执行 GPT 的行动 ------------------------------- */

/**
 * 使用一张技能卡。技能卡不消耗回合，因此可以在一步走棋之前连续使用。
 * @returns 错误信息；成功为 null。
 */
async function playCardStep(step: GPTStep): Promise<string | null> {
    const player = getPlayerFromTeam(GPT_TEAM);
    const index = player.actionCards.findIndex((card) => card.id === step.cardId);
    if (index < 0) return `手牌里没有「${step.cardId ?? "?"}」`;
    const card = player.actionCards[index];

    let target: Piece | null = null;
    if (step.targetId !== undefined) {
        target = pieces.find((piece) => piece.id === step.targetId && !piece.dead) ?? null;
        if (target === null) return `找不到目标棋子 ${step.targetId}`;
    }

    if (card instanceof SelectorActionCard) {
        if (target === null) return `卡牌「${card.name}」需要指定目标棋子`;
        if (card.pieceType !== PieceType.None && target.type !== card.pieceType) {
            return `卡牌「${card.name}」只能对「${card.pieceType}」使用，不能选 ${target.id}`;
        }
    } else if (target !== null) {
        return `卡牌「${card.name}」不需要目标`;
    }

    if (target !== null) {
        target.selected = true;
        showPiece(target);
    }
    setStatus(`GPT 使用「${card.name}」${target !== null ? " → " + describePiece(target) : ""}`);
    await sleep(THINK_DELAY);
    if (target !== null) target.selected = false;

    if (target !== null && card instanceof SelectorActionCard) {
        // 技能卡正常流程需要玩家选目标，这里直接把选好的目标交给它
        card.final(target);
    } else {
        card.apply();
    }

    player.actionCards.splice(index, 1);
    player.showActionCards(false);
    if (target !== null) target.draw();
    await sleep(180);
    return null;
}

/**
 * 执行一个消耗回合的行动：移动 / 攻击 / 抽卡。
 * @returns 错误信息；成功为 null。
 */
async function performConsumingStep(step: GPTStep): Promise<string | null> {
    if (step.type === "draw") {
        setStatus("GPT 抽一张技能卡");
        await sleep(THINK_DELAY);
        lootCard();
        // 手牌已满时 lootCard 不会推进回合，由 executePlan 统一补一次 nextRound。
        return null;
    }

    if (step.type === "move") {
        const piece = pieces.find(
            (candidate) => candidate.id === step.pieceId && candidate.team === GPT_TEAM && !candidate.dead
        );
        if (!piece) return `找不到己方棋子 ${step.pieceId ?? "?"}`;
        if (typeof step.x !== "number" || typeof step.y !== "number") return "移动步骤缺少目标坐标";
        const destination = new Position(step.x, step.y, true);
        const reachable = piece.destinations.some((position) =>
            position.integerGrid().equals(destination)
        );
        if (!reachable) return `${describePiece(piece)}（${piece.id}）不能移动到 ${destination.toString()}`;
        if (destination.owner !== null) return `目标格 ${destination.toString()} 已被占据（攻击请用 attack）`;

        showPiece(piece);
        piece.selected = true;
        highlightPosition(destination);
        setStatus(`GPT：${describePiece(piece)} 移动到 ${destination.toString()}`);
        await sleep(ACTION_DELAY);
        piece.selected = false;
        clearHighlights();
        const success = piece.move(destination);
        return success ? null : "移动失败";
    }

    if (step.type === "attack") {
        const attacker = pieces.find(
            (candidate) => candidate.id === step.pieceId && candidate.team === GPT_TEAM && !candidate.dead
        );
        if (!attacker) return `找不到己方棋子 ${step.pieceId ?? "?"}`;
        const target = pieces.find((candidate) => candidate.id === step.targetId && !candidate.dead) ?? null;
        if (target === null) return `找不到攻击目标 ${step.targetId ?? "?"}`;
        if (target.team === GPT_TEAM) return `不能攻击己方棋子 ${target.id}`;
        const reachable = attacker.attackTargets.some((position) =>
            position.integerGrid().equals(target.position.integerGrid())
        );
        if (!reachable) return `${describePiece(attacker)}（${attacker.id}）打不到 ${target.id}`;

        showPiece(attacker);
        attacker.selected = true;
        target.damageFrame(attacker.SimulateAttack(target));
        setStatus(`GPT：${describePiece(attacker)} 攻击 ${describePiece(target)}`);
        await sleep(ACTION_DELAY);
        attacker.selected = false;
        clearDamageFrames();
        clearHighlights();
        const success = attacker.attack(target);
        return success ? null : "攻击失败";
    }

    return `未知的行动类型：${String((step as GPTStep).type)}`;
}

/**
 * 按顺序执行一份计划。
 * 计划可以是「若干张牌 + 一个消耗回合的行动（放在最后）」，也可以只出牌——
 * 只出牌时回合不会结束，页面会把新局面重新发布，继续等 GPT 的下一步。
 */
async function executePlan(plan: GPTPlan, turnId: number): Promise<PlanOutcome> {
    if (plan.steps.length === 0) return { error: "计划里没有任何步骤", consumed: false };

    let consumed = false;
    for (const step of plan.steps) {
        if (gameEnded || getCurrentTeam() !== GPT_TEAM || round !== turnId) {
            return { error: "轮到 GPT 的回合已经结束", consumed };
        }
        if (step.type === "card") {
            const error = await playCardStep(step);
            if (error !== null) return { error, consumed };
            await waitUntilInteractable();
            continue;
        }
        const error = await performConsumingStep(step);
        if (error !== null) return { error, consumed };
        consumed = true;
        // 消耗回合的行动应当放在最后；它之后的步骤不再执行
        break;
    }

    if (consumed) {
        // 抽卡且手牌未满时 lootCard 已经推进了回合，这里只在仍是 GPT 的回合时补推进
        if (!gameEnded && getCurrentTeam() === GPT_TEAM && round === turnId) nextRound();
        await waitUntilInteractable();
    }
    return { error: null, consumed };
}

/* ------------------------------- GPT 的回合 ------------------------------- */

function scheduleGPT(delay: number) {
    if (gptTimer !== null) window.clearTimeout(gptTimer);
    gptTimer = window.setTimeout(() => {
        gptTimer = null;
        void runGPTTurn();
    }, delay);
}

async function runGPTTurn() {
    if (gptRunning || gameEnded || suspendGPT) return;
    if (getCurrentTeam() !== GPT_TEAM) return;
    // 「生之印」演出或教程弹窗期间先别动手，过一会儿再来。
    if (isInteractionLocked()) {
        scheduleGPT(260);
        return;
    }

    gptRunning = true;
    const turnId = round;
    try {
        cancelHumanSelection();
        clearHighlights();

        let firstPublish = true;
        while (!gameEnded && getCurrentTeam() === GPT_TEAM && round === turnId) {
            setStatus(
                firstPublish
                    ? "等待 GPT 走棋…（去聊天窗口喊我一声）"
                    : "等待 GPT 继续走棋…（去聊天窗口喊我一声）"
            );
            if (!(await publishTurn(turnId))) return;
            firstPublish = false;

            const plan = await waitForPlan(turnId);
            if (plan === null) return;

            setStatus(plan.summary ? `GPT：${plan.summary}` : "GPT 正在行动…");
            const outcome = await executePlan(plan, turnId);
            if (outcome.error !== null) {
                // 计划没执行成功（例如目标已不合法）：回报失败，重新发布当前局面等 GPT 修正
                setStatus(`GPT 这一步没走成（${outcome.error}），等它重新想办法…`);
                await reportResult(turnId, false, outcome.error);
                continue;
            }
            if (outcome.consumed) {
                // 回合已交给红方（或对局已经结束）：回报结果后结束等待
                await reportResult(turnId, true, null);
                return;
            }
            // 只出了牌：局面已变化但仍是 GPT 的回合，回到循环顶部重新发布并继续等
        }
    } finally {
        gptRunning = false;
        clearDamageFrames();
        clearHighlights();
        if (!gameEnded && getCurrentTeam() === HUMAN_TEAM) {
            Selection.setCurrentSelection(Selection.mainSelection);
            showDefaultPiece();
            setStatus("轮到你行动");
        }
    }
}

/* ------------------------------- 玩家操作 ------------------------------- */

/** 收起玩家正在进行的操作（选择器、高亮、提示条）。 */
function cancelHumanSelection() {
    const current = Selection.getCurrentSelection();
    if (current !== null) current.stop(false);
    Selection.setCurrentSelection(null);
    const actionBar = document.getElementById("action-bar");
    if (actionBar instanceof HTMLElement) actionBar.style.display = "none";
}

/**
 * 悔棋：回到自己上一次行动之前。
 * 每一步都会存档，所以需要回退两次才能拿回自己的一步。
 */
function doRecall() {
    if (gameEnded || gptRunning || suspendGPT) return;
    if (isInteractionLocked()) return;
    if (getCurrentTeam() !== HUMAN_TEAM) return;
    if (round < 2) {
        setStatus("没有可悔的棋了");
        return;
    }

    suspendGPT = true;
    try {
        recall(); // 回到 GPT 的回合
        recall(); // 再回到自己的回合
    } finally {
        suspendGPT = false;
        if (gptTimer !== null) {
            window.clearTimeout(gptTimer);
            gptTimer = null;
        }
        // 局面已经整体换掉，选择器里残留的「棋子 + 可走格点」必须作废
        Selection.resetMainSelection();
        clearDamageFrames();
        clearHighlights();
        showDefaultPiece();
        setStatus("已悔棋，轮到你行动");
        // 悔棋后局面变了，同步给对局桥，免得桥那边还留着旧局面
        void reportState();
    }
}

function onBoardClick(position: Position) {
    if (gameEnded) return;
    if (isInteractionLocked()) return;
    if (getCurrentTeam() !== HUMAN_TEAM || gptRunning) {
        setStatus("还没轮到你行动");
        return;
    }
    Selection.onGameboardClick(position);
}

/* ------------------------------- 初始化 ------------------------------- */

initGameModules();

// 回合切换：轮到 GPT 就自动进入等待 / 执行流程
onTurnChange(({ team }) => {
    if (gameEnded) return;
    updateRoundTip(team);
    if (team === GPT_TEAM) {
        if (!suspendGPT) scheduleGPT(700);
    } else if (!gptRunning) {
        Selection.setCurrentSelection(Selection.mainSelection);
    }
});

// 对局结束：停止等待，显示胜负
onGameOver((victor) => {
    gameEnded = true;
    if (gptTimer !== null) {
        window.clearTimeout(gptTimer);
        gptTimer = null;
    }
    Selection.setCurrentSelection(null);
    clearDamageFrames();
    clearHighlights();
    gptRunning = false;

    const win = victor === HUMAN_TEAM;
    const victorTipBar = document.querySelector("#victor-tip span");
    if (victorTipBar !== null) victorTipBar.innerHTML = win ? "你赢了" : "GPT 赢了";
    setStatus(win ? "你赢了！点「重新开始」再来一局" : "GPT 赢了，点「重新开始」再战一局");
    void reportGameOver(victor);
    playSettlementAnimation({ victor, title: win ? "你赢了" : "GPT 赢了" });
});

window.onload = () => {
    const container = document.getElementById("game-container");
    if (container !== null) container.style.display = "block";

    Selection.setCurrentSelection(Selection.mainSelection);
    setupGame({ onBoardClick });
    registerResizeHandler();

    // 玩家：抽卡
    const lootButton = document.getElementById("loot-card-button");
    if (lootButton !== null) {
        lootButton.onclick = () => {
            if (gameEnded || isInteractionLocked()) return;
            if (getCurrentTeam() !== HUMAN_TEAM || gptRunning) {
                setStatus("还没轮到你行动");
                return;
            }
            lootCard();
        };
    }

    // 玩家：悔棋
    const recallButton = document.getElementById("recall-button");
    if (recallButton !== null) recallButton.onclick = () => doRecall();

    // 重新开始
    const restartButton = document.getElementById("restart-button");
    if (restartButton !== null) {
        restartButton.onclick = () => {
            localStorage.removeItem("save");
            window.location.reload();
        };
    }

    // 取消选择（与多人模式一致）
    const actionBar = document.getElementById("action-bar");
    if (actionBar !== null) {
        actionBar.onclick = () => {
            if (isInteractionLocked()) return;
            Selection.cancelCurrentSelection();
        };
    }

    updateRoundTip(getCurrentTeam());
    setStatus("轮到你行动");
    // 开局就把初始局面同步给对局桥，方便 GPT 那边随时查看
    void reportState();
};
