/**
 * 人机对战入口。
 *
 * 玩家执红，AI 执黑。棋盘、摆子、初始之护、触发器、选子系统全部复用
 * gameSetup.ts / selection.ts 中的实现，与多人对战（multiplayer.ts）共用同一套代码；
 * 这里额外负责「AI 的回合」：自动抽卡、自动用卡、自动走棋或攻击。
 *
 * AI 的所有判断都在 aiEngine.ts 中完成，本文件只负责把决策执行出来，并补上动画。
 */
import * as Selection from "./selection.js";
import { pieces } from "./piece.js";
import { getCurrentTeam, nextRound, round } from "./round.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { initGameModules, registerResizeHandler, setupGame } from "./gameSetup.js";
import { chooseAction, pickBestCardPlan } from "./aiEngine.js";
import { onGameOver, onTurnChange } from "./turnEvents.js";
import { showDefaultPiece, showPiece } from "./pieceFrame.js";
import { SelectorActionCard } from "./actionCard.js";
import { lootCard } from "./cardLooting.js";
import { recall } from "./save.js";
import { isInteractionLocked, waitUntilInteractable } from "./interactionLock.js";
import { playSettlementAnimation } from "./settlementAnimation.js";
/** 玩家执红先行，AI 执黑。 */
const HUMAN_TEAM = Team.Red;
const AI_TEAM = Team.Black;
/** AI 思考与行动的停顿（毫秒），让玩家看得清发生了什么。 */
const THINK_DELAY = 430;
const ACTION_DELAY = 760;
/** 每回合最多使用几张技能卡，避免一次行动过长。 */
const MAX_CARDS_PER_TURN = 4;
let aiRunning = false;
let aiTimer = null;
let aiRetry = 0;
let suspendAI = false;
let gameEnded = false;
const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
/* ------------------------------- 界面辅助 ------------------------------- */
function setStatus(text) {
    const element = document.getElementById("ai-status");
    if (element !== null)
        element.textContent = text;
}
function updateRoundTip(team) {
    const tip = document.querySelector("#round-tip");
    if (tip !== null)
        tip.style.display = "block";
    const label = document.querySelector("#round-tip > span");
    if (label !== null)
        label.innerText = team === HUMAN_TEAM ? "你" : "AI";
}
function clearHighlights() {
    const container = document.getElementById("highlight-positions");
    if (container !== null)
        container.innerHTML = "";
}
function highlightPosition(position) {
    const container = document.getElementById("highlight-positions");
    if (container === null)
        return;
    const element = document.createElement("div");
    element.classList.add("highlight-position", "blink");
    element.style.left = `${position.screenX}px`;
    element.style.top = `${position.screenY}px`;
    container.appendChild(element);
}
function clearDamageFrames() {
    pieces.forEach((piece) => piece.exitDamageFrame());
}
function readDifficulty() {
    const select = document.getElementById("ai-difficulty");
    if (select instanceof HTMLSelectElement) {
        if (select.value === "easy")
            return "easy";
        if (select.value === "hard")
            return "hard";
    }
    return "normal";
}
/**
 * 收起玩家正在进行的操作（选择器、高亮、提示条）。
 */
function cancelHumanSelection() {
    const current = Selection.getCurrentSelection();
    if (current !== null)
        current.stop(false);
    Selection.setCurrentSelection(null);
    const actionBar = document.getElementById("action-bar");
    if (actionBar instanceof HTMLElement)
        actionBar.style.display = "none";
}
/* ------------------------------- AI 行动 ------------------------------- */
function scheduleAI(delay) {
    if (aiTimer !== null)
        window.clearTimeout(aiTimer);
    aiTimer = window.setTimeout(() => {
        aiTimer = null;
        void runAITurn();
    }, delay);
}
/**
 * AI 使用一张技能卡。技能卡不消耗回合，因此一回合内可以连续使用。
 */
async function playCard(plan) {
    const player = getPlayerFromTeam(AI_TEAM);
    const index = player.actionCards.indexOf(plan.card);
    if (index < 0)
        return;
    if (plan.target !== null) {
        plan.target.selected = true;
        showPiece(plan.target);
    }
    setStatus(`AI 使用「${plan.card.name}」`);
    await sleep(THINK_DELAY);
    if (plan.target !== null)
        plan.target.selected = false;
    if (plan.target !== null && plan.card instanceof SelectorActionCard) {
        // 技能卡正常流程需要玩家选目标，这里直接把选好的目标交给它
        plan.card.final(plan.target);
    }
    else {
        plan.card.apply();
    }
    player.actionCards.splice(index, 1);
    player.showActionCards(false);
    if (plan.target !== null)
        plan.target.draw();
    await sleep(180);
}
/**
 * 执行一个消耗回合的行动。
 * @returns 是否成功执行。
 */
async function performAction(action) {
    if (action.kind === "draw") {
        setStatus("AI 抽一张技能卡");
        await sleep(THINK_DELAY);
        lootCard();
        // 手牌已满或没有可抽的卡时 lootCard 不会推进回合，这里补一次，
        // 否则 AI 会卡在自己的回合里，玩家一直等不到出手机会。
        if (getCurrentTeam() === AI_TEAM)
            nextRound();
        await waitUntilInteractable();
        return true;
    }
    const piece = action.piece;
    if (piece === null || piece.dead)
        return false;
    showPiece(piece);
    piece.selected = true;
    if (action.kind === "attack" && action.target !== null) {
        action.target.damageFrame(piece.SimulateAttack(action.target));
        setStatus(`AI：${action.label}`);
        await sleep(ACTION_DELAY);
        piece.selected = false;
        clearDamageFrames();
        clearHighlights();
        return piece.attack(action.target);
    }
    if (action.kind === "move" && action.destination !== null) {
        highlightPosition(action.destination);
        setStatus(`AI：${action.label}`);
        await sleep(ACTION_DELAY);
        piece.selected = false;
        clearHighlights();
        return piece.move(action.destination);
    }
    piece.selected = false;
    clearHighlights();
    return false;
}
async function runAITurn() {
    if (aiRunning || gameEnded || suspendAI)
        return;
    if (getCurrentTeam() !== AI_TEAM)
        return;
    // 「生之印」演出或教程弹窗期间先别动手，过一会儿再来。
    if (isInteractionLocked()) {
        scheduleAI(260);
        return;
    }
    aiRunning = true;
    const difficulty = readDifficulty();
    try {
        cancelHumanSelection();
        clearHighlights();
        setStatus("AI 正在思考…");
        await sleep(THINK_DELAY);
        // 1. 先用掉手上的技能卡（不消耗回合）
        let usedCards = 0;
        while (!gameEnded && usedCards < MAX_CARDS_PER_TURN) {
            const plan = pickBestCardPlan(AI_TEAM, difficulty);
            if (plan === null)
                break;
            await playCard(plan);
            usedCards++;
            if (!gameEnded)
                await sleep(160);
        }
        if (gameEnded)
            return;
        // 2. 再走棋或攻击
        const action = chooseAction(AI_TEAM, difficulty);
        if (action === null) {
            // 兜底：任何棋子都动不了，直接把回合让给玩家
            setStatus("AI 无棋可走，跳过回合");
            await sleep(THINK_DELAY);
            if (getCurrentTeam() === AI_TEAM)
                nextRound();
            return;
        }
        const success = await performAction(action);
        if (!success && !gameEnded) {
            // 理论上不该发生（候选行动都经过合法性过滤），留一条兜底
            aiRetry++;
            if (aiRetry <= 2) {
                aiRunning = false;
                scheduleAI(180);
                return;
            }
            // 连续失败就把回合让出去，避免整局卡在 AI 的回合里
            if (getCurrentTeam() === AI_TEAM)
                nextRound();
            return;
        }
        if (success && action.kind !== "draw" && !gameEnded) {
            nextRound();
            // 回合推进可能正好触发「生之印」演出，等它演完再收尾。
            await waitUntilInteractable();
        }
    }
    finally {
        aiRunning = false;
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
/**
 * 悔棋：回到自己上一次行动之前。
 * 每一步都会存档，所以需要回退两次才能拿回自己的一步。
 */
function doRecall() {
    if (gameEnded || aiRunning || suspendAI)
        return;
    if (isInteractionLocked())
        return;
    if (getCurrentTeam() !== HUMAN_TEAM)
        return;
    if (round < 2) {
        setStatus("没有可悔的棋了");
        return;
    }
    suspendAI = true;
    try {
        recall(); // 回到 AI 的回合
        recall(); // 再回到自己的回合
    }
    finally {
        suspendAI = false;
        if (aiTimer !== null) {
            window.clearTimeout(aiTimer);
            aiTimer = null;
        }
        // 局面已经整体换掉，选择器里残留的「棋子 + 可走格点」必须作废，
        // 否则下一步点击会拿悔棋前的旧数据走一次非法移动。
        Selection.resetMainSelection();
        clearDamageFrames();
        clearHighlights();
        showDefaultPiece();
        setStatus("已悔棋，轮到你行动");
    }
}
function onBoardClick(position) {
    if (gameEnded)
        return;
    if (isInteractionLocked())
        return;
    if (getCurrentTeam() !== HUMAN_TEAM || aiRunning) {
        setStatus("还没轮到你行动");
        return;
    }
    Selection.onGameboardClick(position);
}
/* ------------------------------- 初始化 ------------------------------- */
initGameModules();
// 回合切换：轮到 AI 就自动行动
onTurnChange(({ team }) => {
    if (gameEnded)
        return;
    updateRoundTip(team);
    if (team === AI_TEAM) {
        aiRetry = 0;
        if (!suspendAI)
            scheduleAI(700);
    }
    else if (!aiRunning) {
        Selection.setCurrentSelection(Selection.mainSelection);
    }
});
// 对局结束：停止 AI，显示胜负
onGameOver((victor) => {
    gameEnded = true;
    if (aiTimer !== null) {
        window.clearTimeout(aiTimer);
        aiTimer = null;
    }
    Selection.setCurrentSelection(null);
    clearDamageFrames();
    clearHighlights();
    const win = victor === HUMAN_TEAM;
    const victorTipBar = document.querySelector("#victor-tip span");
    if (victorTipBar !== null)
        victorTipBar.innerHTML = win ? "你赢了" : "AI 赢了";
    setStatus(win ? "你赢了！点「重新开始」再来一局" : "AI 赢了，点「重新开始」再战一局");
    playSettlementAnimation({ victor, title: win ? "你赢了" : "AI 赢了" });
});
window.onload = () => {
    const container = document.getElementById("game-container");
    if (container !== null)
        container.style.display = "block";
    Selection.setCurrentSelection(Selection.mainSelection);
    setupGame({ onBoardClick });
    registerResizeHandler();
    // 玩家：抽卡
    const lootButton = document.getElementById("loot-card-button");
    if (lootButton !== null) {
        lootButton.onclick = () => {
            if (gameEnded || isInteractionLocked())
                return;
            if (getCurrentTeam() !== HUMAN_TEAM || aiRunning) {
                setStatus("还没轮到你行动");
                return;
            }
            lootCard();
        };
    }
    // 玩家：悔棋
    const recallButton = document.getElementById("recall-button");
    if (recallButton !== null)
        recallButton.onclick = () => doRecall();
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
            if (isInteractionLocked())
                return;
            Selection.cancelCurrentSelection();
        };
    }
    updateRoundTip(getCurrentTeam());
    setStatus("轮到你行动");
};
//# sourceMappingURL=ai.js.map