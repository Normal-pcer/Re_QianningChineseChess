/**
 * 互动新手教程入口（tutorial.html）。
 *
 * 与 tutorials.ts 的「机制词条弹窗」不同，这里是一局真实但被编排的对局：
 * - 玩家执红，只能执行当前步骤指定的走子 / 攻击 / 抽卡 / 用卡动作；
 * - 黑方按预设走法自动回应，不使用 AI；
 * - 棋局规则、选子器、伤害预览、卡牌与演出全部复用正式模块。
 *
 * 首次打开 index.html 时若 localStorage 中没有标记会自动跳到这里；
 * 跳过或完成后写入标记，之后可从主页「新手教程」入口再次进入。
 */

import * as Selection from "./selection.js";
import { pieces, type Piece } from "./piece.js";
import { Position } from "./position.js";
import { getCurrentTeam, nextRound } from "./round.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { initGameModules, registerResizeHandler, setupGame } from "./gameSetup.js";
import { showTransientNotice } from "./uiNotice.js";
import { createActionCard } from "./actionCard.js";
import { showPiece } from "./pieceFrame.js";
import { isInteractionLocked, waitUntilInteractable } from "./interactionLock.js";
import { isCardCastActive } from "./cardShowcase.js";
import { onTurnChange } from "./turnEvents.js";

export const GUIDED_TUTORIAL_FLAG_KEY = "qianning.guidedTutorial.v1";

type GridCoord = [number, number];
type StepAction = "move" | "attack" | "draw" | "useCard";
type Phase = "select" | "target" | "card" | "cardTarget";

export interface GuidedStep {
    actor: "red" | "black";
    action?: StepAction;
    title: string;
    text: string;
    notation?: string;
    pieceId?: string;
    from?: GridCoord;
    to?: GridCoord;
    targetPieceId?: string;
    giveCardId?: string;
    cardId?: string;
    cardName?: string;
}

/** 六步红方操作 + 四手黑方固定回应（坐标 0~8 从左到右，0~9 从红方底线向上）。 */
export const GUIDED_STEPS: GuidedStep[] = [
    {
        actor: "red",
        action: "move",
        title: "第一步 · 架起中炮",
        text: "欢迎来到千宁中国象棋！你执红方先行。点击右路的「砲」（右侧两门炮中靠右的一门），再点击棋盘中央标出的落点，把它平到中路。后续每一步都会有光圈指路。",
        pieceId: "red-gun2",
        from: [7, 2],
        to: [4, 2],
    },
    {
        actor: "black",
        notation: "馬8进7",
        title: "对手回应 · 跳马护中",
        text: "黑方按预设走法自动落子：右马跳到中路附近，保护中卒。这一步不需要你操作。",
        pieceId: "black-horse2",
        from: [7, 9],
        to: [6, 7],
    },
    {
        actor: "red",
        action: "move",
        title: "第二步 · 挺起中兵",
        text: "轮到你了。点击中路最靠前的红「兵」，再点正前方的落点。这枚兵随后会充当红炮隔子攻击的「炮架」。",
        pieceId: "red-pawn3",
        from: [4, 3],
        to: [4, 4],
    },
    {
        actor: "black",
        notation: "車1进1",
        title: "对手回应 · 黑车出动",
        text: "对手预设走法：左路黑车向前开出一格，准备疏通车路。",
        pieceId: "black-chariot1",
        from: [0, 9],
        to: [0, 8],
    },
    {
        actor: "red",
        action: "draw",
        title: "第三步 · 抽一张技能卡",
        text: "除了走子或攻击，你还可以「抽卡」：消耗本手行动换一张技能卡。点击右侧「抽卡」按钮（教程固定发一张「力量药水」，保证后面的练习能稳定打出伤害）。",
        giveCardId: "streangthPotion",
    },
    {
        actor: "black",
        notation: "象3进5",
        title: "对手回应 · 补象固防",
        text: "对手预设走法：黑象飞向中路内侧，加固防线。",
        pieceId: "black-elephant1",
        from: [2, 9],
        to: [4, 7],
    },
    {
        actor: "red",
        action: "useCard",
        title: "第四步 · 使用技能卡",
        text: "点击右侧手牌「力量药水」两次（第一次抬起查看，第二次确认使用），再点击中路的红「砲」。用卡不消耗回合，本手仍然可以走子或攻击。",
        cardId: "streangthPotion",
        cardName: "力量药水",
        targetPieceId: "red-gun2",
    },
    {
        actor: "red",
        action: "attack",
        title: "第五步 · 隔子打卒",
        text: "开局的「初始之护」已消退，现在能打出真正的伤害！先选中 E2 的红「砲」，血条上会显示攻击预览；再点击 E6 的黑「卒」。炮必须隔着恰好一枚棋子攻击，刚才走到 E4 的红兵就是炮架。",
        pieceId: "red-gun2",
        from: [4, 2],
        targetPieceId: "black-pawn3",
    },
    {
        actor: "black",
        notation: "車1平2",
        title: "对手回应 · 黑车横移",
        text: "对手预设走法：黑车从边路向内横移一格，调整阵型。",
        pieceId: "black-chariot1",
        from: [0, 8],
        to: [1, 8],
    },
    {
        actor: "red",
        action: "move",
        title: "第六步 · 开出右车",
        text: "最后练一次直线走子：选中右下角红「車」（最右侧底线那辆车），再点击正前方标出的落点，把右侧车路打开。",
        pieceId: "red-chariot2",
        from: [8, 0],
        to: [8, 1],
    },
];

const TOTAL_PLAYER_STEPS = GUIDED_STEPS.filter((step) => step.actor === "red").length;

/* ------------------------------ 运行状态 ------------------------------ */

let started = false;
let finished = false;
/** 黑方演出、回合衔接或卡牌命中动画期间为 true，禁止玩家继续操作。 */
let busy = false;
let stepIndex = 0;
let phase: Phase = "select";
/** 每次跳步 / 完成 / 跳过时递增，使旧的异步等待失效。 */
let runToken = 0;
let lastWrongAt = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function findPiece(id?: string): Piece | null {
    if (!id) return null;
    return pieces.find((piece) => piece.id === id) ?? null;
}

function gridPos(coord: GridCoord): Position {
    return new Position(coord[0], coord[1], true);
}

function sameGrid(a: Position, b: GridCoord): boolean {
    return Math.abs(a.x - b[0]) < 0.01 && Math.abs(a.y - b[1]) < 0.01;
}

function markTutorialFlag(value: "done" | "skipped"): boolean {
    try {
        localStorage.setItem(GUIDED_TUTORIAL_FLAG_KEY, value);
        return localStorage.getItem(GUIDED_TUTORIAL_FLAG_KEY) === value;
    } catch {
        return false;
    }
}

function goHome(stored: boolean) {
    const target = stored ? "index.html" : "index.html?tutorialSeen=1";
    window.location.replace(target);
}

/* ------------------------------ 引导面板与标记 ------------------------------ */

let guidePanel: HTMLElement | null = null;
let markersLayer: HTMLElement | null = null;
let guideStepEl: HTMLElement | null = null;
let guideTitleEl: HTMLElement | null = null;
let guideTextEl: HTMLElement | null = null;
let guideActionEl: HTMLElement | null = null;
let guideProgressEl: HTMLElement | null = null;
let guideStatusEl: HTMLElement | null = null;

function createEl(tag: string, className = "", text?: string): HTMLElement {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

function createButton(className: string, text: string): HTMLButtonElement {
    const button = document.createElement("button") as HTMLButtonElement;
    button.type = "button";
    button.className = className;
    button.textContent = text;
    return button;
}

function buildGuideUI() {
    document.documentElement.classList.add("guided-tutorial-active");

    const leftColumn = document.getElementById("left-column") ?? document.body;
    guidePanel = createEl("section", "guide-panel");
    guidePanel.id = "guide-panel";

    const head = createEl("div", "guide-head");
    const badge = createEl("span", "guide-badge", "新手引导 · 红方实操");
    const headActions = createEl("div", "guide-head-actions");
    const restart = createButton("guide-restart", "重开");
    restart.title = "从第一步重新开始本教程";
    restart.addEventListener("click", () => {
        window.location.reload();
    });
    const skip = createButton("guide-skip", "跳过教程");
    skip.id = "guide-skip-button";
    skip.addEventListener("click", () => skipTutorial());
    headActions.appendChild(restart);
    headActions.appendChild(skip);
    head.appendChild(badge);
    head.appendChild(headActions);

    guideStepEl = createEl("div", "guide-step");
    guideStatusEl = createEl("div", "guide-status");
    guideTitleEl = createEl("h3", "guide-title");
    guideTitleEl.id = "guide-title";
    const titleRow = createEl("div", "guide-title-row");
    titleRow.appendChild(guideTitleEl);

    const progressTrack = createEl("div", "guide-progress-track");
    guideProgressEl = createEl("div", "guide-progress-fill");
    progressTrack.appendChild(guideProgressEl);

    guideTextEl = createEl("p", "guide-text");
    guideActionEl = createEl("div", "guide-action");

    guidePanel.appendChild(head);
    guidePanel.appendChild(guideStepEl);
    guidePanel.appendChild(guideStatusEl);
    guidePanel.appendChild(titleRow);
    guidePanel.appendChild(progressTrack);
    guidePanel.appendChild(guideTextEl);
    guidePanel.appendChild(guideActionEl);
    leftColumn.insertBefore(guidePanel, leftColumn.firstChild);

    const effects = document.getElementById("effects") ?? document.getElementById("gameboard");
    if (effects) {
        markersLayer = createEl("div", "guide-markers");
        markersLayer.id = "guide-markers";
        effects.appendChild(markersLayer);
    }

    // 引导期间不提供悔棋和存读档，弱化外观（点击仍会给原因提示）。
    for (const id of ["recall-button", "store-button", "load-button"]) {
        document.getElementById(id)?.classList.add("guide-dimmed-button");
    }
}

function initialPhaseOf(step: GuidedStep): Phase {
    if (step.actor === "black") return "select";
    return step.action === "useCard" ? "card" : "select";
}

function actionLabel(step: GuidedStep, currentPhase: Phase): string {
    if (step.actor === "black") return `对手预设走法：${step.notation ?? "落子"}（自动进行）`;
    if (busy && step.action === "useCard" && currentPhase === "cardTarget") {
        return "力量药水正在生效，请稍候…";
    }
    switch (step.action) {
        case "move":
            return currentPhase === "select"
                ? "① 点击光圈标出的红方棋子"
                : "② 点击绿色光圈标出的落点";
        case "attack":
            return currentPhase === "select"
                ? "① 点击光圈标出的红「砲」"
                : "② 点击黑「卒」，查看预览后发动攻击";
        case "draw":
            return "点击右侧「抽卡」按钮（会消耗这一手）";
        case "useCard":
            return currentPhase === "card"
                ? `① 连点两次手牌「${step.cardName ?? "力量药水"}」`
                : `② 点击中路的红「砲」（光圈目标）`;
        default:
            return "按引导操作";
    }
}

function renderGuide(step?: GuidedStep) {
    if (!guidePanel) return;
    const current = step ?? GUIDED_STEPS[stepIndex];
    if (!current) return;

    const playerStepsBefore = GUIDED_STEPS.slice(0, stepIndex).filter((item) => item.actor === "red").length;
    const shown = Math.min(playerStepsBefore + (current.actor === "red" ? 1 : 0), TOTAL_PLAYER_STEPS);

    if (guideStepEl) guideStepEl.textContent = `引导进度 · ${shown} / ${TOTAL_PLAYER_STEPS} 步`;
    if (guideStatusEl) {
        guideStatusEl.textContent = current.actor === "black" || busy
            ? "当前状态：请稍候，正在结算 / 对手行动中"
            : "当前状态：轮到你（红方）操作";
    }
    if (guideTitleEl) guideTitleEl.textContent = current.title;
    if (guideTextEl) guideTextEl.textContent = current.text;
    if (guideActionEl) {
        guideActionEl.textContent = actionLabel(current, phase);
        guideActionEl.classList.toggle("is-black", current.actor === "black");
    }
    if (guideProgressEl) guideProgressEl.style.width = `${Math.round((shown / TOTAL_PLAYER_STEPS) * 100)}%`;
    guidePanel.classList.toggle("is-black-turn", current.actor === "black" || busy);
}

function clearMarkers() {
    if (markersLayer) markersLayer.innerHTML = "";
    document.querySelectorAll(".guide-card-highlight").forEach((el) => el.classList.remove("guide-card-highlight"));
    document.querySelectorAll(".guide-button-highlight").forEach((el) => el.classList.remove("guide-button-highlight"));
}

function addBoardMarker(position: Position, className: string, label?: string, targetGrid?: GridCoord) {
    if (!markersLayer) return;
    const marker = createEl("div", `guide-marker ${className}`);
    if (targetGrid) marker.dataset.grid = `${targetGrid[0]},${targetGrid[1]}`;
    marker.style.left = `${position.screenX}px`;
    marker.style.top = `${position.screenY}px`;
    if (label) marker.appendChild(createEl("span", "guide-marker-label", label));
    markersLayer.appendChild(marker);
}

function findRedCardItem(cardId: string): HTMLElement | null {
    const list = document.getElementById("red-action-cards-list");
    if (!list) return null;
    const cards = getPlayerFromTeam(Team.Red).actionCards;
    for (let i = 0; i < list.children.length && i < cards.length; i++) {
        if (cards[i].id === cardId) {
            const child = list.children[i];
            if (child instanceof HTMLElement) return child;
        }
    }
    return null;
}

function highlightCardOrButton(step: GuidedStep) {
    if (step.action === "draw") {
        document.getElementById("loot-card-button")?.classList.add("guide-button-highlight");
        return;
    }
    if (step.action === "useCard" && phase === "card" && step.cardId) {
        findRedCardItem(step.cardId)?.classList.add("guide-card-highlight");
    }
}

function renderMarkers() {
    clearMarkers();
    if (!started || finished) return;
    const step = GUIDED_STEPS[stepIndex];
    if (!step) return;

    if (step.actor === "black") {
        const piece = findPiece(step.pieceId);
        if (piece && !piece.dead) addBoardMarker(piece.position, "guide-marker-black", "对手棋子");
        if (step.to) addBoardMarker(gridPos(step.to), "guide-marker-target", "预设落点", step.to);
        return;
    }

    if (step.action === "draw" || step.action === "useCard") {
        highlightCardOrButton(step);
        if (step.action === "useCard" && phase === "cardTarget") {
            const target = findPiece(step.targetPieceId);
            if (target && !target.dead) addBoardMarker(target.position, "guide-marker-target", "施放目标");
        }
        return;
    }

    const source = findPiece(step.pieceId);
    if (source && !source.dead) {
        addBoardMarker(
            source.position,
            phase === "select" ? "guide-marker-piece" : "guide-marker-source",
            phase === "select" ? "① 点这里" : undefined
        );
    }
    if (phase === "target") {
        if (step.action === "attack" && step.targetPieceId) {
            const enemy = findPiece(step.targetPieceId);
            if (enemy && !enemy.dead) addBoardMarker(enemy.position, "guide-marker-attack", "② 攻击它");
        } else if (step.to) {
            addBoardMarker(gridPos(step.to), "guide-marker-target", "② 落子这里", step.to);
        }
    }
}

/* ------------------------------ 弹窗与流程收尾 ------------------------------ */

function buildOverlay(
    id: string,
    eyebrow: string,
    title: string,
    paragraphs: string[],
    buttons: Array<{ label: string; primary?: boolean; onClick: () => void }>
): HTMLElement {
    const modal = createEl("div", "guide-overlay");
    modal.id = id;
    const dialog = createEl("div", "guide-overlay-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", title);
    dialog.appendChild(createEl("div", "guide-overlay-eyebrow", eyebrow));
    dialog.appendChild(createEl("h2", "guide-overlay-title", title));
    for (const text of paragraphs) dialog.appendChild(createEl("p", "guide-overlay-text", text));

    const row = createEl("div", "guide-overlay-buttons");
    for (const spec of buttons) {
        const button = createButton(spec.primary ? "guide-btn guide-btn-primary" : "guide-btn", spec.label);
        button.addEventListener("click", () => spec.onClick());
        row.appendChild(button);
    }
    dialog.appendChild(row);
    modal.appendChild(dialog);
    document.body.appendChild(modal);
    return modal;
}

let introOverlay: HTMLElement | null = null;

function showIntro() {
    introOverlay = buildOverlay(
        "guide-intro",
        "QIANNING · INTERACTIVE TUTORIAL",
        "新手互动教程",
        [
            "用一局简短的编排对局，亲手学会走子、攻击、抽卡与使用技能卡。",
            "你执红方，按左侧引导点击光圈标记的位置；黑方会按固定走法自动回应，不会突然打乱剧本。",
            "点错位置不会走坏棋局，只会提示正确操作；任何时候都可以点「跳过教程」回主页。",
        ],
        [
            { label: "开始教程", primary: true, onClick: startTutorial },
            { label: "跳过教程", onClick: () => skipTutorial() },
        ]
    );
}

function startTutorial() {
    if (started || finished) return;
    started = true;
    busy = false;
    introOverlay?.remove();
    introOverlay = null;
    renderGuide(GUIDED_STEPS[0]);
    renderMarkers();
}

function completeTutorial() {
    if (finished) return;
    finished = true;
    busy = false;
    runToken++;
    markTutorialFlag("done");
    clearMarkers();

    if (guidePanel) guidePanel.classList.add("is-complete");
    if (guideStepEl) guideStepEl.textContent = `引导完成 · ${TOTAL_PLAYER_STEPS} / ${TOTAL_PLAYER_STEPS} 步`;
    if (guideStatusEl) guideStatusEl.textContent = "本局编排练习已完成";
    if (guideTitleEl) guideTitleEl.textContent = "你已掌握核心操作！";
    if (guideTextEl) {
        guideTextEl.textContent =
            "真正的对局目标是击杀对方「将 / 帅」（其他棋子阵亡只是减员）。记得结合属性面板、伤害预览和技能卡寻找击杀机会。";
    }
    if (guideActionEl) guideActionEl.textContent = "可返回主页开始对战，或再练一遍";

    buildOverlay(
        "guide-finish",
        "TUTORIAL COMPLETE",
        "教程完成，轮到你上场了！",
        [
            "你已经亲手完成了架炮、挺兵、抽卡、用卡增益、隔子攻击与开车六个动作。",
            "进阶要点：双方各 16 枚棋子有生命、攻击、防御与重量；近战攻击可能前压或击退目标；第 20 回合起还会出现「印记」争夺与传说卡奖励（首次触发时游戏会另弹说明）。",
            "回到主页后点击「多人游戏」即可正式对弈；本次完成状态已记录，之后不会再自动弹出教程。",
        ],
        [
            { label: "返回主页", primary: true, onClick: () => goHome(true) },
            { label: "再练一遍", onClick: () => window.location.reload() },
        ]
    );
}

function skipTutorial() {
    if (finished) return;
    finished = true;
    busy = true;
    runToken++;
    clearMarkers();
    const stored = markTutorialFlag("skipped");
    goHome(stored);
}

/* ------------------------------ 错误提示 ------------------------------ */

function wrongAction(customMessage?: string) {
    const now = Date.now();
    if (now - lastWrongAt < 700) return;
    lastWrongAt = now;

    let message = customMessage;
    if (!message) {
        if (!started || finished) {
            message = "请先点击「开始教程」。";
        } else if (busy || GUIDED_STEPS[stepIndex]?.actor !== "red") {
            message = "请稍候，黑方正在按预设走法行动。";
        } else {
            message = `请按引导操作：${actionLabel(GUIDED_STEPS[stepIndex], phase)}`;
        }
    }
    showTransientNotice(message, 2100);
    guidePanel?.classList.remove("is-shaking");
    if (guidePanel) void guidePanel.offsetWidth;
    guidePanel?.classList.add("is-shaking");
}

/* ------------------------------ 步骤推进 ------------------------------ */

function enterStep() {
    if (finished) return;
    const step = GUIDED_STEPS[stepIndex];
    if (!step) {
        completeTutorial();
        return;
    }
    phase = initialPhaseOf(step);
    renderGuide(step);
    renderMarkers();
    if (step.actor === "black") void runBlackStep(step, runToken);
}

/** 当前红方的「消耗一手」动作已经完成（走子、攻击或抽卡）后推进剧本。 */
function advanceAfterPlayerTurn() {
    if (!started || finished) return;
    stepIndex++;
    phase = "select";
    clearMarkers();

    const next = GUIDED_STEPS[stepIndex];
    if (!next) {
        completeTutorial();
        return;
    }

    if (next.actor === "black") {
        busy = true;
        renderGuide(next);
        renderMarkers();
        const token = runToken;
        window.setTimeout(() => {
            if (token !== runToken || finished) return;
            void runBlackStep(next, token);
        }, 360);
    } else {
        busy = false;
        enterStep();
    }
}

function clearScriptedVisuals() {
    pieces.forEach((piece) => piece.exitDamageFrame());
    const container = document.getElementById("highlight-positions");
    if (container) container.innerHTML = "";
}

function scriptedHighlight(position: Position) {
    const container = document.getElementById("highlight-positions");
    if (!container) return;
    const dot = createEl("div", "highlight-position blink");
    dot.style.left = `${position.screenX}px`;
    dot.style.top = `${position.screenY}px`;
    container.appendChild(dot);
}

async function runBlackStep(step: GuidedStep, token: number) {
    busy = true;
    renderGuide(step);
    renderMarkers();

    const piece = findPiece(step.pieceId);
    if (!step.to || !piece || piece.dead || getCurrentTeam() !== Team.Black) {
        console.warn("新手教程：黑方预设步骤状态异常，跳过该手", step);
        if (getCurrentTeam() === Team.Black) nextRound();
        await waitUntilInteractable();
        if (token !== runToken || finished) return;
        busy = false;
        stepIndex++;
        advanceAfterSkippedBlack();
        return;
    }

    const destination = gridPos(step.to);
    await sleep(480);
    if (token !== runToken || finished) return;

    piece.selected = true;
    showPiece(piece);
    scriptedHighlight(destination);

    await sleep(560);
    if (token !== runToken || finished) {
        clearScriptedVisuals();
        return;
    }

    piece.selected = false;
    clearScriptedVisuals();
    const ok = piece.destinations.some((pos) => pos.equals(destination)) && piece.move(destination);
    if (!ok) console.warn("新手教程：预设黑方走法未能执行", step);
    nextRound();

    await waitUntilInteractable();
    if (token !== runToken || finished) return;
    busy = false;
    stepIndex++;
    enterStep();
}

function advanceAfterSkippedBlack() {
    const next = GUIDED_STEPS[stepIndex];
    if (!next) completeTutorial();
    else enterStep();
}

/* ------------------------------ 卡牌步骤辅助 ------------------------------ */

async function finishCardUseWhenSettled(target: Piece, token: number, expectedStep: number) {
    const startedAt = Date.now();
    // 给正常点击回调留出启动施放动画的时间，再等待粒子命中与交互锁释放。
    await sleep(140);
    while (token === runToken && !finished && Date.now() - startedAt < 6000) {
        if (!isCardCastActive() && !isInteractionLocked() && Selection.getCurrentSelection() === Selection.mainSelection) {
            break;
        }
        await sleep(100);
    }
    if (token !== runToken || finished || stepIndex !== expectedStep) return;

    const applied = target.statusEffects.some((effect) => effect.id === "strength" && effect.available);
    if (applied) {
        busy = false;
        advanceAfterPlayerTurn();
        return;
    }

    // 极端情况下若效果尚未结算（例如动画超时），恢复可操作状态让玩家继续。
    busy = false;
    const hand = getPlayerFromTeam(Team.Red).actionCards;
    phase = hand.some((card) => card.id === GUIDED_STEPS[expectedStep]?.cardId) ? "card" : "cardTarget";
    renderGuide(GUIDED_STEPS[stepIndex]);
    renderMarkers();
    if (phase !== "cardTarget") return;

    // 效果可能因延迟计划稍后落地，再轮询一小段。
    void (async () => {
        for (let i = 0; i < 20; i++) {
            await sleep(150);
            if (token !== runToken || finished || stepIndex !== expectedStep) return;
            if (target.statusEffects.some((effect) => effect.id === "strength" && effect.available)) {
                advanceAfterPlayerTurn();
                return;
            }
        }
    })();
}

/* ------------------------------ 输入守卫 ------------------------------ */

function installInputGuards() {
    // 红方走子 / 攻击 / 抽卡真正推进回合时统一在这里推进教程，兼容「点敌子冒泡被阻止」等情况。
    onTurnChange(({ team }) => {
        if (!started || finished || busy) return;
        const step = GUIDED_STEPS[stepIndex];
        if (
            team === Team.Black &&
            step?.actor === "red" &&
            (step.action === "move" || step.action === "attack")
        ) {
            advanceAfterPlayerTurn();
        }
    });

    // 棋子和棋盘点击：借用 selection 已有的 debugClickHandler 钩子做前置校验。
    Selection.setDebugClickHandler({
        onPieceClick(piece: Piece): boolean {
            if (!started || finished) return true;
            const step = GUIDED_STEPS[stepIndex];
            if (busy || !step || step.actor !== "red") {
                wrongAction();
                return true;
            }

            if ((step.action === "move" || step.action === "attack") && phase === "select") {
                if (piece.id === step.pieceId && getCurrentTeam() === Team.Red) {
                    phase = "target";
                    renderGuide(step);
                    renderMarkers();
                    return false; // 交给正式选子器显示合法落点与伤害预览
                }
                wrongAction("先点击光圈标出的那枚红方棋子，点击其他棋子不会走棋。");
                return true;
            }

            if (step.action === "attack" && phase === "target") {
                if (piece.id === step.targetPieceId) return false;
                wrongAction("请点击标记了「攻击」的那枚黑「卒」。");
                return true;
            }

            if (step.action === "useCard" && phase === "card") {
                wrongAction("这一步先点右侧手牌「力量药水」；选中棋子请等下一步。");
                return true;
            }

            if (step.action === "useCard" && phase === "cardTarget") {
                if (piece.id === step.targetPieceId && !busy) {
                    const token = runToken;
                    const expectedStep = stepIndex;
                    busy = true;
                    renderGuide(step);
                    renderMarkers();
                    window.setTimeout(() => {
                        void finishCardUseWhenSettled(piece, token, expectedStep);
                    }, 0);
                    return false;
                }
                wrongAction("「力量药水」请点在中路被光圈标出的红「砲」身上。");
                return true;
            }

            // move 的 target 阶段点到棋子（包括想换子或取消）：给出提示并保持当前选择。
            wrongAction("现在请点击棋盘上的绿色光圈落点；按「重开」可从头练习。");
            return true;
        },

        onGameboardClick(position: Position): boolean {
            if (!started || finished) return true;
            const step = GUIDED_STEPS[stepIndex];
            if (busy || !step || step.actor !== "red") {
                wrongAction();
                return true;
            }
            if (phase !== "target") {
                wrongAction();
                return true;
            }

            if (step.action === "move" && step.to) {
                if (sameGrid(position.integerGrid(), step.to)) return false;
                wrongAction("落点不对：请点击绿色光圈标出的那一格。");
                return true;
            }
            if (step.action === "attack" && step.targetPieceId) {
                const enemy = findPiece(step.targetPieceId);
                if (enemy && !enemy.dead && sameGrid(position.integerGrid(), [enemy.position.x, enemy.position.y])) {
                    return false;
                }
                wrongAction("请点击黑「卒」所在的格子发动攻击。");
                return true;
            }
            return true;
        },
    });

    // 抽卡按钮：只在 draw 步骤放行，发放固定卡牌并用真实 nextRound 结束本手。
    const lootButton = document.getElementById("loot-card-button");
    if (lootButton) {
        lootButton.onclick = () => {
            const step = GUIDED_STEPS[stepIndex];
            if (
                !started ||
                finished ||
                busy ||
                step?.actor !== "red" ||
                step.action !== "draw" ||
                getCurrentTeam() !== Team.Red
            ) {
                wrongAction();
                return;
            }
            const cardId = step.giveCardId ?? "streangthPotion";
            const red = getPlayerFromTeam(Team.Red);
            if (red.actionCards.length >= 6) {
                wrongAction("手牌已满时无法抽卡（教程默认手牌为空，可直接重开排查）。");
                return;
            }
            Selection.resetMainSelection();
            busy = true;
            red.actionCards.push(createActionCard(cardId));
            red.showActionCards();
            showTransientNotice("获得技能卡：力量药水（抽卡结束这一手）", 1900);
            nextRound();
            advanceAfterPlayerTurn();
        };
    }

    for (const id of ["recall-button", "store-button", "load-button"]) {
        const button = document.getElementById(id);
        if (button) {
            button.onclick = () => {
                wrongAction("互动引导中不需要悔棋或存读档；想从头练习可点左上「重开」。");
            };
        }
    }

    const actionBar = document.getElementById("action-bar");
    if (actionBar) {
        actionBar.onclick = () => wrongAction("请先按左侧引导完成当前这一步。");
    }

    // 手牌监听器由 player.ts 每次渲染时动态挂载，所以在 document 捕获阶段统一过滤。
    document.addEventListener(
        "click",
        (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;

            // 悬浮大卡背景会取消选目标并把卡退回手牌；教程中避免误触导致步骤卡住。
            const showcase = target.closest(".card-showcase");
            if (showcase && started && !finished) {
                const step = GUIDED_STEPS[stepIndex];
                const clickedBackdrop = target === showcase;
                const clickedReconstruct = Boolean(target.closest(".card-reconstruct-entry"));
                if (clickedReconstruct || clickedBackdrop || phase !== "cardTarget" || step?.action !== "useCard") {
                    event.preventDefault();
                    event.stopPropagation();
                    wrongAction("教程中请直接点击棋盘上的目标棋子，无需使用「重构」或点背景取消。");
                }
            }

            const redList = document.getElementById("red-action-cards-list");
            const li = target.closest("li");
            const inRedHand = li !== null && li.parentElement === redList;
            const inBlackHand =
                li !== null && li.parentElement?.id === "black-action-cards-list";
            if (!inRedHand && !inBlackHand) return;
            if (li === null) return;

            const step = GUIDED_STEPS[stepIndex];
            const redCards = getPlayerFromTeam(Team.Red).actionCards;
            let cardIndex = -1;
            if (inRedHand && redList) {
                for (let i = 0; i < redList.children.length; i++) {
                    if (redList.children[i] === li) {
                        cardIndex = i;
                        break;
                    }
                }
            }
            const clickedCard = cardIndex >= 0 && cardIndex < redCards.length ? redCards[cardIndex] : null;
            const canUse =
                started &&
                !finished &&
                !busy &&
                step?.actor === "red" &&
                step.action === "useCard" &&
                phase === "card" &&
                inRedHand &&
                clickedCard !== null &&
                clickedCard.id === (step.cardId ?? "streangthPotion");

            if (!canUse || !step) {
                event.preventDefault();
                event.stopPropagation();
                wrongAction("现在请使用左侧引导指定的技能卡。");
                return;
            }

            // player.ts 的规则：第一次点抬起（selected 还不是 true），第二次点确认施放。
            if (li.getAttribute("selected") === "true") {
                phase = "cardTarget";
                renderGuide(step);
                renderMarkers();
            }
        },
        true
    );

    // 右键菜单不作为引导操作。
    document.getElementById("gameboard")?.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (started && !finished) wrongAction();
    });
}

/* ------------------------------ 启动 ------------------------------ */

initGameModules();

window.onload = () => {
    const container = document.getElementById("game-container");
    if (container !== null) container.style.display = "block";

    // 本教程固定标准规则，不读取首页的实验性开关。
    Selection.setCurrentSelection(Selection.mainSelection);
    setupGame({ onBoardClick: (position) => Selection.onGameboardClick(position) });
    registerResizeHandler();

    buildGuideUI();
    installInputGuards();
    showIntro();
    renderGuide(GUIDED_STEPS[0]);

    // 与正式入口的 resize 监听保持同步：重算棋盘尺寸后重画棋子与引导光圈。
    window.addEventListener("resize", () => {
        pieces.forEach((piece) => piece.draw());
        renderMarkers();
    });
    renderMarkers();
};
