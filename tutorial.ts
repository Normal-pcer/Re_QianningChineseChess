/**
 * 新手互动教程（tutorial.html）——三幕反转版。
 *
 * 1. 伪装成传统象棋入门：左栏展示当前选中棋子但属性只有「位置」，棋盘无血环，
 *    右栏无抽卡与手牌；只教车、马、炮、兵、象的走法，最后弹「基础走法教学完成」。
 * 2. 玩家点「完成教学」后全黑：逐句打出「悖理之人」官方文案；生与死、时与空句旁
 *    分别亮起生/死、时/空四枚印记。台词渐隐后四枚印记聚拢摆成圆；黑幕散去，
 *    四枚印记从天而降砸向指定的敌方棋子，留下四角印记。
 * 3. 进阶教学（标题统一「第 X 步」，正文严格使用剧本原文）：
 *    - 将帅生命仪式：先只显示「第一步」、弹出「凡有血气的」，将帅血量从 1 点每 0.8s
 *      跳 +500 / +1500 / +2500 / +2999（左侧只露位置与生命值），随后全部血环亮起；
 *    - 第一步 生命值：红方走一步、黑方走一步，弹出「独一不死」低语；
 *    - 第二步 抽卡：固定抽力量药水（不剧透「必定获得」）-> 黑方走 -> 用力量药水 -> 攻击；
 *      依次弹出低语并赠予「忍俊不禁」-> 对指定敌子使用 -> 再抽（固定一马平川）->
 *      依次弹出低语 -> 对己方马用一马平川并跳过挡腿兵一步；
 *    - 第三步 追思之印：攻击带四色印记的敌子，把印记抢到自己棋子上；
 *    - 结束：旅途寄语与「撼动世界之人」-> 依次播放生/死/时/空四系印记结算动画并发放
 *      对应奖励卡 -> 写入 done 并弹出结束页。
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
import { NumberAttributeProvider } from "./attributeProvider.js";
import { showHealNumber } from "./healVisuals.js";
import { grantCardToTeam } from "./cardGrant.js";
import {
    ALL_MARK_KINDS,
    markConfigOf,
    markIconSvg,
    setLifeMarksEnabled,
    type MarkKind,
} from "./lifeMark.js";

export const GUIDED_TUTORIAL_FLAG_KEY = "qianning.guidedTutorial.v1";
/** 四枚印记从天而降时赋予的指定敌方棋子（C6 黑卒）。 */
export const QUAD_MARK_VICTIM_ID = "black-pawn2";
/** 第三步引导玩家用来抢夺四印记的己方棋子（跳到 D4 的红马）。 */
export const QUAD_MARK_ATTACKER_ID = "red-horse1";

type GridCoord = [number, number];
type Phase = "select" | "target" | "card" | "cardTarget";
type TutorialStage = "pretend" | "real";
type NodeKind =
    | "move"
    | "attack"
    | "seizeMarks"
    | "draw"
    | "useCard"
    | "autoBlack"
    | "show"
    | "fakeEnd"
    | "blackout"
    | "bloodRitual"
    | "whispers"
    | "finalRitual";

export interface TutorialNode {
    kind: NodeKind;
    stage: TutorialStage;
    title: string;
    text: string;
    hint?: string;
    pieceId?: string;
    to?: GridCoord;
    targetPieceId?: string;
    giveCardId?: string;
    cardId?: string;
    cardName?: string;
    effectId?: string;
    durationMs?: number;
    whispers?: string[];
    grantCardId?: string;
    grantOnWhisperIndex?: number;
    nextPanelTitle?: string;
    nextPanelText?: string;
    nextPanelHint?: string;
}

/** 官方「悖理之人」原文（与 content.md / stories_writing.md 一字不差）。marks 为句左 / 句右的印记。 */
export const BLACKOUT_LINES: Array<{
    text: string;
    accent?: boolean;
    speed?: number;
    pauseAfter?: number;
    marks?: [MarkKind, MarkKind];
}> = [
    { text: "我们本应拥有一切。", speed: 85, pauseAfter: 1400 },
    { text: "理，放逐了所有不可思之物，使世人再也无法抵达本性；", pauseAfter: 1200 },
    {
        text: "生与死，制造了肉体凡胎的牢笼，禁锢一切灵魂的野心；",
        pauseAfter: 1350,
        marks: ["life", "death"],
    },
    {
        text: "时与空，限制了人类思想的边界，使人们变得短视顺从。",
        pauseAfter: 1500,
        marks: ["time", "space"],
    },
    {
        text: "生命的流变并不具有秩序的结构，唯有抹除施加在这个世界上的层层枷锁，才能窥见一切事物的本质。",
        pauseAfter: 1400,
    },
    { text: "那便是新世界的光芒。", accent: true, speed: 70, pauseAfter: 1500 },
    { text: "「你们难道愿意忍受这个迂腐陈旧的世界吗？」", accent: true, speed: 65, pauseAfter: 1800 },
];

/** 结尾依次结算的四种印记顺序（生 -> 死 -> 时 -> 空）。 */
export const FINAL_SETTLE_ORDER: readonly MarkKind[] = ["life", "death", "time", "space"];

export const GUIDED_NODES: TutorialNode[] = [
    /* ---------------- 第一幕：伪装传统象棋（标题统一「第 X 步」） ---------------- */
    {
        kind: "move",
        stage: "pretend",
        title: "第一步 · 炮走直线",
        text: "象棋红先黑后，你执红方。这是右路的「砲」，走法和车一样横平竖直。点击这枚红「砲」，再点击棋盘中央的光圈落点，把它平到中路。",
        hint: "① 点击光圈标出的红方棋子  ② 点击绿色光圈标出的落点",
        pieceId: "red-gun2",
        to: [4, 2],
    },
    {
        kind: "autoBlack",
        stage: "pretend",
        title: "对手示范 · 马走日",
        text: "黑方应了一手跳马：马走「日」字，先直一格再斜一格。黑方这一手只是在照规矩办事。",
        pieceId: "black-horse2",
        to: [6, 7],
    },
    {
        kind: "move",
        stage: "pretend",
        title: "第二步 · 马走日",
        text: "轮到你了。左下角有一匹红「馬」，马同样走「日」字。点击这匹红「馬」，再点它斜前方光圈标出的落点，让它跳起来。",
        hint: "① 点击光圈标出的红方棋子  ② 点击绿色光圈标出的落点",
        pieceId: "red-horse1",
        to: [2, 2],
    },
    {
        kind: "autoBlack",
        stage: "pretend",
        title: "对手示范 · 双马呼应",
        text: "黑方左马也跳了出来，两匹马遥遥呼应。马在开局的作用是抢占要点、守护中卒。",
        pieceId: "black-horse1",
        to: [2, 7],
    },
    {
        kind: "move",
        stage: "pretend",
        title: "第三步 · 兵不后退",
        text: "中路这枚红「兵」是你的排头兵。兵卒只能向前，没过河之前不能左右横走，过了河也不能后退。把它向前挺一格。",
        hint: "① 点击光圈标出的红方棋子  ② 点击绿色光圈标出的落点",
        pieceId: "red-pawn3",
        to: [4, 4],
    },
    {
        kind: "autoBlack",
        stage: "pretend",
        title: "对手示范 · 车走直线",
        text: "黑方把左路「車」向前开出一格。車只要前方没有子挡路，想走几格就走几格。",
        pieceId: "black-chariot1",
        to: [0, 8],
    },
    {
        kind: "move",
        stage: "pretend",
        title: "第四步 · 开车出击",
        text: "最后练一次「車」：点击右下角这辆红「車」，再点击正前方标出的落点，把它开出来。走完这一步，基础走法就全学完了。",
        hint: "① 点击光圈标出的红方棋子  ② 点击绿色光圈标出的落点",
        pieceId: "red-chariot2",
        to: [8, 1],
    },
    {
        kind: "autoBlack",
        stage: "pretend",
        title: "对手示范 · 象飞田字",
        text: "黑方飞象护住中路。象走「田」字格，而且飞不过河界，只能守在自己这一半场。",
        pieceId: "black-elephant1",
        to: [4, 7],
    },
    {
        kind: "fakeEnd",
        stage: "pretend",
        title: "基础走法已全部学完",
        text: "车、马、炮、兵、象的走法都已经练过一遍。点击下方按钮结束这堂入门课吧。",
    },

    /* ---------------- 第二幕：黑屏独白、四印围圆、天降四印 ---------------- */
    {
        kind: "blackout",
        stage: "real",
        title: "",
        text: "",
    },

    /* ---------------- 第三幕：生命仪式与进阶玩法（正文严格为剧本原文） ---------------- */
    {
        kind: "bloodRitual",
        stage: "real",
        title: "第一步",
        text: "",
    },
    {
        kind: "move",
        stage: "real",
        title: "第一步 生命值",
        text: "棋子周围的弧形指示棋子的生命值，棋子的攻击不再一击致命，而是根据伤害扣除生命值。",
        hint: "① 点击光圈标出的红「車」  ② 点击绿色光圈标出的落点",
        pieceId: "red-chariot1",
        to: [0, 1],
    },
    {
        kind: "autoBlack",
        stage: "real",
        title: "第一步 生命值",
        text: "棋子周围的弧形指示棋子的生命值，棋子的攻击不再一击致命，而是根据伤害扣除生命值。",
        pieceId: "black-chariot1",
        to: [1, 8],
    },
    {
        kind: "whispers",
        stage: "real",
        title: "",
        text: "",
        whispers: ["「……『独一不死、住在人不能靠近的光里』的那一位。死亡，不能……」"],
        nextPanelTitle: "第二步 抽卡",
        nextPanelText: "消耗一轮的行动，抽取一张卡牌。\n故去的追忆，追忆之中的力量，在此展现。\n这些力量，能用来做什么？",
        nextPanelHint: "点击右侧的「抽卡」按钮",
        durationMs: 3600,
    },
    {
        kind: "draw",
        stage: "real",
        title: "第二步 抽卡",
        text: "消耗一轮的行动，抽取一张卡牌。\n故去的追忆，追忆之中的力量，在此展现。\n这些力量，能用来做什么？",
        hint: "点击右侧的「抽卡」按钮",
        giveCardId: "streangthPotion",
    },
    {
        kind: "autoBlack",
        stage: "real",
        title: "第二步 抽卡",
        text: "",
        pieceId: "black-chariot1",
        to: [2, 8],
    },
    {
        kind: "useCard",
        stage: "real",
        title: "第二步 抽卡",
        text: "",
        hint: "① 连点两次手牌「力量药水」  ② 点击 E2 的红「砲」",
        cardId: "streangthPotion",
        cardName: "力量药水",
        effectId: "strength",
        targetPieceId: "red-gun2",
    },
    {
        kind: "attack",
        stage: "real",
        title: "第二步 抽卡",
        text: "",
        hint: "① 点击 E2 的红「砲」  ② 点击 E6 的黑卒发动攻击",
        pieceId: "red-gun2",
        targetPieceId: "black-pawn3",
    },
    {
        kind: "whispers",
        stage: "real",
        title: "",
        text: "",
        whispers: [
            "「我造日头管昼，造月亮星宿管夜。」",
            "「凡事都有定期，天下万务都有定时。」",
            "获得卡牌：『忍俊不禁』",
        ],
        grantCardId: "superLaughing",
        grantOnWhisperIndex: 2,
        nextPanelTitle: "第二步 抽卡",
        nextPanelText: "……这些力量不仅仅在刀锋之上。\n那是一个传奇，也是一句哀叹。\n看似牢不可破的规则，或许并非不会被改变。",
        nextPanelHint: "",
        durationMs: 6400,
    },
    {
        kind: "useCard",
        stage: "real",
        title: "第二步 抽卡",
        text: "……这些力量不仅仅在刀锋之上。\n那是一个传奇，也是一句哀叹。\n看似牢不可破的规则，或许并非不会被改变。",
        hint: "① 连点两次手牌「忍俊不禁」  ② 点击光圈标出的敌方黑马",
        cardId: "superLaughing",
        cardName: "忍俊不禁",
        effectId: "superLaughing",
        targetPieceId: "black-horse2",
    },
    {
        kind: "draw",
        stage: "real",
        title: "第二步 抽卡",
        text: "",
        hint: "点击右侧的「抽卡」按钮",
        giveCardId: "limitlessHorse",
    },
    {
        kind: "whispers",
        stage: "real",
        title: "",
        text: "",
        whispers: [
            "「我实在告诉你，你只可到这里，不可越过。」",
            "「空间不能藏住你们，我充满天地。」",
        ],
        nextPanelTitle: "第二步 抽卡",
        nextPanelText: "……这些力量不仅仅在刀锋之上。\n看似牢不可破的规则，或许并非不会被改变。",
        nextPanelHint: "",
        durationMs: 4800,
    },
    {
        kind: "useCard",
        stage: "real",
        title: "第二步 抽卡",
        text: "……这些力量不仅仅在刀锋之上。\n看似牢不可破的规则，或许并非不会被改变。",
        hint: "① 连点两次手牌「一马平川」  ② 点击你的红「馬」",
        cardId: "limitlessHorse",
        cardName: "一马平川",
        effectId: "limitlessHorse",
        targetPieceId: "red-horse1",
    },
    {
        kind: "move",
        stage: "real",
        title: "第二步 抽卡",
        text: "……这些力量不仅仅在刀锋之上。\n看似牢不可破的规则，或许并非不会被改变。",
        hint: "① 点击红「馬」  ② 点击绿色光圈落点跳一步",
        pieceId: "red-horse1",
        to: [3, 4],
    },
    {
        kind: "seizeMarks",
        stage: "real",
        title: "第三步 追思之印",
        text: "可以通过「攻击」在棋子间抢夺的印记，流转着不甘与幽思。\n印记每隔一段时间进行结算，持有印记较多的一方可以获得对应的奖励。\n那是一个传奇，也是一句哀叹。",
        hint: "① 点击 D4 的红「馬」  ② 点击 C6 带四色印记的黑卒，攻击并抢夺印记",
        pieceId: QUAD_MARK_ATTACKER_ID,
        targetPieceId: QUAD_MARK_VICTIM_ID,
    },
    {
        kind: "finalRitual",
        stage: "real",
        title: "结束",
        text: "接下来的旅途，由你自己来完成。\n这里还有很多东西值得去探索。\n但请不必担忧，不必迷茫。",
    },
];

export const GUIDED_STEPS = GUIDED_NODES;

/* ------------------------------ 运行状态 ------------------------------ */

let started = false;
let finished = false;
let busy = false;
let advancing = false;
let nodeIndex = 0;
let phase: Phase = "select";
let runToken = 0;
let lastWrongAt = 0;
let pretendNotesEl: HTMLElement | null = null;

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

function currentNode(): TutorialNode | undefined {
    return GUIDED_NODES[nodeIndex];
}

function rewardCardIdOf(kind: MarkKind): string {
    return (markConfigOf(kind) as unknown as { rewardCardId: string }).rewardCardId;
}

function rewardCardName(kind: MarkKind): string {
    try {
        return createActionCard(rewardCardIdOf(kind)).name;
    } catch {
        return markConfigOf(kind).name;
    }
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

/* ------------------------------ 动画基础工具 ------------------------------ */

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeInQuad = (t: number) => t * t;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** rAF 坐标补间（纯 JS 驱动，兼容低性能模式），带超时保护保证必定 resolve。 */
function tween(durationMs: number, onUpdate: (progress: number) => void, ease: (t: number) => number = easeInOutCubic): Promise<void> {
    return new Promise((resolve) => {
        const start = performance.now();
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            resolve();
        };
        const guard = window.setTimeout(() => {
            onUpdate(1);
            finish();
        }, durationMs + 1200);
        const tick = () => {
            if (done) return;
            const raw = Math.min(1, (performance.now() - start) / Math.max(1, durationMs));
            onUpdate(ease(raw));
            if (raw >= 1) {
                window.clearTimeout(guard);
                finish();
                return;
            }
            window.requestAnimationFrame(tick);
        };
        window.requestAnimationFrame(tick);
    });
}

function setCenterPos(el: HTMLElement, x: number, y: number) {
    el.style.transform = `translate(${x}px, ${y}px)`;
}

/* ------------------------------ 神谕提示浮层队列 ------------------------------ */

const whisperQueue: Array<{ text: string; durationMs: number }> = [];
let whisperPlaying = false;
let whisperToken = 0;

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

function whisperLayerEl(): HTMLElement {
    let layer = document.getElementById("guide-whisper-layer") as HTMLElement | null;
    if (!layer) {
        layer = createEl("div", "");
        layer.id = "guide-whisper-layer";
        document.body.appendChild(layer);
    }
    return layer;
}

function pushWhisper(text: string, durationMs = 3400) {
    whisperQueue.push({ text, durationMs });
    if (!whisperPlaying) void drainWhispers();
}

async function drainWhispers() {
    if (whisperPlaying) return;
    whisperPlaying = true;
    const myToken = whisperToken;
    while (whisperQueue.length > 0 && myToken === whisperToken) {
        const item = whisperQueue.shift();
        if (!item) break;
        const layer = whisperLayerEl();
        const box = createEl("div", "guide-whisper", item.text);
        if (item.text.includes("获得卡牌：")) box.classList.add("is-card-get");
        layer.innerHTML = "";
        layer.appendChild(box);
        box.style.opacity = "1";
        await sleep(item.durationMs);
        if (myToken !== whisperToken) break;
        box.style.opacity = "0";
        await sleep(240);
    }
    if (myToken === whisperToken) {
        const layer = document.getElementById("guide-whisper-layer");
        if (layer) layer.innerHTML = "";
    }
    whisperPlaying = false;
}

function clearWhispers() {
    whisperToken++;
    whisperQueue.length = 0;
    const layer = document.getElementById("guide-whisper-layer");
    if (layer) layer.innerHTML = "";
}

/* ------------------------------ 四色角标管理 ------------------------------ */

function detachQuadMarks(piece: Piece | null) {
    if (!piece?.htmlElement) return;
    piece.htmlElement.querySelectorAll(".guide-quad-marks").forEach((el) => el.remove());
}

function attachQuadMarks(piece: Piece | null) {
    if (!piece?.htmlElement) return;
    detachQuadMarks(piece);
    const wrap = createEl("div", "guide-quad-marks");
    const posClass: Record<MarkKind, string> = {
        life: "guide-quad-life",
        death: "guide-quad-death",
        time: "guide-quad-time",
        space: "guide-quad-space",
    };
    for (const kind of ALL_MARK_KINDS) {
        const slot = createEl("span", `guide-quad-slot ${posClass[kind]}`);
        slot.dataset.markKind = kind;
        slot.innerHTML = markIconSvg(kind);
        wrap.appendChild(slot);
    }
    piece.htmlElement.appendChild(wrap);
}

function pieceScreenPoint(piece: Piece): { x: number; y: number } {
    const el = piece.htmlElement;
    if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: piece.position.screenX, y: piece.position.screenY };
}

function pieceCornerOffsets(piece: Piece): Array<{ x: number; y: number }> {
    const el = piece.htmlElement;
    let halfW = 22;
    let halfH = 22;
    if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 4) {
            halfW = r.width * 0.3;
            halfH = r.height * 0.3;
        }
    }
    const c = pieceScreenPoint(piece);
    return [
        { x: c.x - halfW, y: c.y - halfH }, // life 左上
        { x: c.x + halfW, y: c.y - halfH }, // death 右上
        { x: c.x - halfW, y: c.y + halfH }, // time 左下
        { x: c.x + halfW, y: c.y + halfH }, // space 右下
    ];
}

function makeFlyingMark(kind: MarkKind): HTMLElement {
    const el = createEl("div", "flying-mark");
    el.dataset.markKind = kind;
    el.innerHTML = markIconSvg(kind);
    return el;
}

function flightLayerEl(): HTMLElement {
    let layer = document.getElementById("guide-mark-flight") as HTMLElement | null;
    if (!layer) {
        layer = createEl("div", "");
        layer.id = "guide-mark-flight";
        document.body.appendChild(layer);
    }
    return layer;
}

/* ------------------------------ 面板与标记 ------------------------------ */

let guidePanel: HTMLElement | null = null;
let markersLayer: HTMLElement | null = null;
let guideStepEl: HTMLElement | null = null;
let guideTitleEl: HTMLElement | null = null;
let guideTextEl: HTMLElement | null = null;
let guideActionEl: HTMLElement | null = null;
let guideProgressEl: HTMLElement | null = null;
let guideStatusEl: HTMLElement | null = null;
let guideBadgeEl: HTMLElement | null = null;

function buildGuideUI() {
    document.documentElement.classList.add("guided-tutorial-active");
    document.documentElement.classList.add("guide-pretend-ui", "guide-hide-hp");

    const leftColumn = document.getElementById("left-column") ?? document.body;
    guidePanel = createEl("section", "guide-panel");
    guidePanel.id = "guide-panel";

    const head = createEl("div", "guide-head");
    guideBadgeEl = createEl("span", "guide-badge", "象棋入门 · 红方先行");
    const badge = guideBadgeEl;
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

    pretendNotesEl = createEl("aside", "pretend-notes");
    pretendNotesEl.id = "pretend-notes";
    pretendNotesEl.appendChild(createEl("div", "pretend-notes-title", "象棋走法口诀"));
    pretendNotesEl.appendChild(
        createEl("p", "pretend-notes-body", "車走直線，馬踏斜日；象飛田字，不過河界。士守九宮，帥居其中。兵卒向前，有進無退；隔山打牛，惟砲獨長。")
    );
    guidePanel.insertAdjacentElement("afterend", pretendNotesEl);

    const caption = document.querySelector(".piece-showcase-caption");
    if (caption) caption.textContent = "当前选中棋子";

    const effects = document.getElementById("effects") ?? document.getElementById("gameboard");
    if (effects) {
        markersLayer = createEl("div", "guide-markers");
        markersLayer.id = "guide-markers";
        effects.appendChild(markersLayer);
    }

    for (const id of ["recall-button", "store-button", "load-button"]) {
        document.getElementById(id)?.classList.add("guide-dimmed-button");
    }
}

function initialPhaseOf(node: TutorialNode): Phase {
    if (node.kind === "useCard") return "card";
    return "select";
}

function actionLabel(node: TutorialNode, currentPhase: Phase): string {
    switch (node.kind) {
        case "move":
            return currentPhase === "select" ? "① 点击光圈标出的红方棋子" : "② 点击绿色光圈标出的落点";
        case "attack":
        case "seizeMarks":
            return currentPhase === "select" ? "① 点击光圈标出的己方棋子" : "② 点击标记了攻击的敌方棋子";
        case "draw":
            return "点击右侧「抽卡」按钮（会消耗这一手）";
        case "useCard":
            return currentPhase === "card"
                ? `① 连点两次手牌「${node.cardName ?? "技能卡"}」`
                : "② 点击光圈标出的目标棋子";
        default:
            return "";
    }
}

function renderGuide(customTitle?: string, customText?: string, customHint?: string) {
    if (!guidePanel) return;
    const node = currentNode();
    if (!node) return;

    const title = customTitle !== undefined ? customTitle : node.title;
    const text = customText !== undefined ? customText : node.text;
    const hint = customHint !== undefined ? customHint : node.hint;

    const pretendRedTotal = GUIDED_NODES.filter((n) => n.stage === "pretend" && n.kind === "move").length;
    const pretendRedDone = GUIDED_NODES.slice(0, nodeIndex).filter(
        (n) => n.stage === "pretend" && n.kind === "move"
    ).length;

    if (guideStepEl) {
        if (node.stage === "pretend") {
            const shown = Math.min(pretendRedDone + (node.kind === "move" ? 1 : 0), pretendRedTotal);
            guideStepEl.textContent = `象棋入门 · 第 ${shown} / ${pretendRedTotal} 步`;
        } else {
            guideStepEl.textContent = "进阶教学";
        }
    }
    if (guideStatusEl) {
        guideStatusEl.style.display = "";
        guideStatusEl.textContent = busy
            ? "当前状态：请稍候，正在结算 / 演示"
            : "当前状态：轮到你（红方）行动";
    }
    if (guideStepEl) guideStepEl.style.display = "";
    if (guideProgressEl?.parentElement) guideProgressEl.parentElement.style.display = "";
    if (guideBadgeEl) {
        guideBadgeEl.textContent = node.stage === "pretend" ? "象棋入门 · 红方先行" : "进阶指引";
    }
    if (guideTitleEl) guideTitleEl.textContent = title;

    if (guideTextEl) {
        guideTextEl.textContent = text;
        guideTextEl.style.display = text ? "" : "none";
    }
    if (guideActionEl) {
        const label = hint !== undefined ? hint : actionLabel(node, phase);
        guideActionEl.textContent = label;
        guideActionEl.style.display = label ? "" : "none";
        guideActionEl.classList.toggle("is-black", node.kind === "autoBlack" || busy);
    }
    if (guideProgressEl) {
        const pct = node.stage === "pretend"
            ? Math.round(((pretendRedDone + (node.kind === "move" ? 1 : 0)) / pretendRedTotal) * 100)
            : 100;
        guideProgressEl.style.width = `${pct}%`;
    }
    guidePanel.classList.toggle("is-black-turn", busy || node.kind === "autoBlack");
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

function renderMarkers() {
    clearMarkers();
    if (!started || finished) return;
    const node = currentNode();
    if (!node) return;

    if (node.kind === "autoBlack") {
        const piece = findPiece(node.pieceId);
        if (piece && !piece.dead) addBoardMarker(piece.position, "guide-marker-black", "对手棋子");
        if (node.to) addBoardMarker(gridPos(node.to), "guide-marker-target", "落点", node.to);
        return;
    }
    if (node.kind === "draw") {
        document.getElementById("loot-card-button")?.classList.add("guide-button-highlight");
        return;
    }
    if (node.kind === "useCard") {
        if (phase === "card" && node.cardId) {
            findRedCardItem(node.cardId)?.classList.add("guide-card-highlight");
        } else if (phase === "cardTarget") {
            const target = findPiece(node.targetPieceId);
            if (target && !target.dead) addBoardMarker(target.position, "guide-marker-target", "施放目标");
        }
        return;
    }
    if (node.kind === "move" || node.kind === "attack" || node.kind === "seizeMarks") {
        const source = findPiece(node.pieceId);
        if (source && !source.dead) {
            addBoardMarker(
                source.position,
                phase === "select" ? "guide-marker-piece" : "guide-marker-source",
                phase === "select" ? "① 点这里" : undefined
            );
        }
        if (phase === "target") {
            if ((node.kind === "attack" || node.kind === "seizeMarks") && node.targetPieceId) {
                const enemy = findPiece(node.targetPieceId);
                if (enemy) addBoardMarker(enemy.position, "guide-marker-attack", "② 攻击抢夺");
            } else if (node.to) {
                addBoardMarker(gridPos(node.to), "guide-marker-target", "② 落子这里", node.to);
            }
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
    for (const text of paragraphs) {
        const p = createEl("p", "guide-overlay-text", text);
        p.style.whiteSpace = "pre-line";
        dialog.appendChild(p);
    }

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
        "CHINESE CHESS · BASIC LESSONS",
        "象棋新手入门",
        [
            "从零开始认识中国象棋：车、马、炮、兵、象，各有各的走法规矩。",
            "这是一局手把手的走法练习：你执红方先行，按左侧提示点击光圈标记的位置；黑方会一步一步示范回应。",
            "点错棋子或落点也没关系，棋局不会被走乱；学会基础走法大约只需要两三分钟。",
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
    enterNode();
}

function showFakeEnding() {
    if (document.getElementById("guide-fake-finish")) return;
    if (guidePanel) guidePanel.classList.add("is-complete");
    if (guideStepEl) guideStepEl.textContent = "象棋入门 · 4 / 4 步已完成";
    if (guideStatusEl) guideStatusEl.textContent = "基础课程已结束";

    buildOverlay(
        "guide-fake-finish",
        "CHINESE CHESS · BASIC COURSE COMPLETE",
        "基础走法教学完成！",
        [
            "你已经亲手练过了砲、馬、兵、車的走法，也看过对手示范马与象的规矩。中国象棋最基本的规律，就这么简单。",
            "棋盘九纵十横，楚河汉界居中；把对方的「将 / 帅」将死，便赢下这一局。现在，你已经可以回去下自己的第一盘棋了。",
        ],
        [
            {
                label: "完成教学，开始下棋",
                primary: true,
                onClick: () => {
                    document.getElementById("guide-fake-finish")?.remove();
                    busy = false;
                    advanceNode();
                },
            },
            { label: "再复习一遍", onClick: () => window.location.reload() },
        ]
    );
}

function completeTutorial() {
    if (finished) return;
    finished = true;
    busy = false;
    runToken++;
    markTutorialFlag("done");
    clearMarkers();
    clearWhispers();
    document.getElementById("guide-settle-stage")?.remove();
    document.getElementById("guide-blackout")?.remove();
    document.getElementById("guide-mark-flight")?.remove();
    detachQuadMarks(findPiece(QUAD_MARK_ATTACKER_ID));
    detachQuadMarks(findPiece(QUAD_MARK_VICTIM_ID));
    document.documentElement.classList.remove("guide-pretend-ui", "guide-hide-hp", "guide-masters-hp", "guide-stats-hp");

    if (guideBadgeEl) guideBadgeEl.textContent = "自由旅途";
    if (guidePanel) {
        guidePanel.classList.add("is-complete", "is-real");
        guidePanel.classList.remove("is-black-turn");
    }
    if (guideStepEl) guideStepEl.style.display = "none";
    if (guideStatusEl) guideStatusEl.style.display = "none";
    if (guideProgressEl?.parentElement) guideProgressEl.parentElement.style.display = "none";
    if (guideTitleEl) guideTitleEl.textContent = "结束";
    if (guideTextEl) {
        guideTextEl.style.display = "";
        guideTextEl.textContent = "接下来的旅途，由你自己来完成。\n这里还有很多东西值得去探索。\n但请不必担忧，不必迷茫。";
    }
    if (guideActionEl) {
        guideActionEl.style.display = "";
        guideActionEl.textContent = "可返回主页开始真正的对局";
    }

    buildOverlay(
        "guide-finish",
        "HARBINGER OF CHANGE",
        "撼动世界之人",
        ["接下来的旅途，由你自己来完成。\n这里还有很多东西值得去探索。\n但请不必担忧，不必迷茫。"],
        [
            { label: "返回主页", primary: true, onClick: () => goHome(true) },
            { label: "再走一遍", onClick: () => window.location.reload() },
        ]
    );
}

function cleanupAllOverlays() {
    clearWhispers();
    document.getElementById("guide-blackout")?.remove();
    document.getElementById("guide-mark-flight")?.remove();
    document.getElementById("guide-settle-stage")?.remove();
    document.getElementById("guide-fake-finish")?.remove();
    detachQuadMarks(findPiece(QUAD_MARK_ATTACKER_ID));
    detachQuadMarks(findPiece(QUAD_MARK_VICTIM_ID));
}

function skipTutorial() {
    if (finished) return;
    finished = true;
    busy = true;
    runToken++;
    clearMarkers();
    cleanupAllOverlays();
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
        } else if (busy) {
            message = "请稍候，正在演示或结算。";
        } else {
            message = `请按引导操作：${actionLabel(currentNode() ?? GUIDED_NODES[0], phase)}`;
        }
    }
    showTransientNotice(message, 2100);
    guidePanel?.classList.remove("is-shaking");
    if (guidePanel) void guidePanel.offsetWidth;
    guidePanel?.classList.add("is-shaking");
}

/* ------------------------------ 节点推进框架 ------------------------------ */

function ensureRedTurn() {
    if (getCurrentTeam() !== Team.Red) nextRound();
}

function advanceNode() {
    if (advancing || finished) return;
    advancing = true;
    nodeIndex++;
    phase = "select";
    clearMarkers();
    advancing = false;
    enterNode();
}

function enterNode() {
    if (finished) return;
    const node = currentNode();
    if (!node) {
        completeTutorial();
        return;
    }
    phase = initialPhaseOf(node);
    const token = runToken;

    if (node.kind === "fakeEnd") {
        busy = true;
        clearMarkers();
        renderGuide();
        showFakeEnding();
        return;
    }

    if (node.kind === "blackout") {
        busy = true;
        clearMarkers();
        void runBlackoutAndQuadMarks(token).then((proceed) => {
            if (token !== runToken || finished) return;
            if (!proceed) {
                skipTutorial();
                return;
            }
            busy = false;
            advanceNode();
        });
        return;
    }

    if (node.kind === "bloodRitual") {
        busy = true;
        clearMarkers();
        renderGuide("第一步", "", "");
        // 左上角只显示「第一步」，其余小字、状态、进度条与提示全部收起。
        if (guideStepEl) guideStepEl.style.display = "none";
        if (guideStatusEl) guideStatusEl.style.display = "none";
        if (guideProgressEl?.parentElement) guideProgressEl.parentElement.style.display = "none";
        if (guideTextEl) guideTextEl.style.display = "none";
        if (guideActionEl) guideActionEl.style.display = "none";
        void runBloodRitual(token).then(() => {
            if (token !== runToken || finished) return;
            busy = false;
            advanceNode();
        });
        return;
    }

    if (node.kind === "show") {
        busy = true;
        clearMarkers();
        renderGuide();
        void (async () => {
            await sleep(node.durationMs ?? 3000);
            if (token !== runToken || finished) return;
            busy = false;
            advanceNode();
        })();
        return;
    }

    if (node.kind === "autoBlack") {
        busy = true;
        void runAutoBlackMove(node, token);
        return;
    }

    if (node.kind === "whispers") {
        busy = true;
        clearMarkers();
        ensureRedTurn();
        renderGuide(node.nextPanelTitle ?? "", node.nextPanelText ?? "", node.nextPanelHint ?? "");
        const list = node.whispers ?? [];
        const intervalMs = list.length > 0 ? Math.min(2400, Math.max(1600, ((node.durationMs ?? 6000) - 1200) / list.length)) : 2000;
        void (async () => {
            for (let i = 0; i < list.length; i++) {
                if (token !== runToken || finished) return;
                pushWhisper(list[i], Math.max(3200, intervalMs + 1400));
                if (i === (node.grantOnWhisperIndex ?? -1) && node.grantCardId) {
                    grantCardToTeam(Team.Red, node.grantCardId);
                    getPlayerFromTeam(Team.Red).showActionCards();
                    renderMarkers();
                }
                if (i < list.length - 1) await sleep(intervalMs);
            }
            await sleep(Math.max(1200, (node.durationMs ?? 6000) - intervalMs * Math.max(0, list.length - 1)));
            if (token !== runToken || finished) return;
            busy = false;
            advanceNode();
        })();
        return;
    }

    if (node.kind === "finalRitual") {
        busy = true;
        clearMarkers();
        renderGuide();
        ensureRedTurn();
        void runFinalRitual(token).then(() => {
            if (token !== runToken || finished) return;
            completeTutorial();
        });
        return;
    }

    // 玩家实操类节点：确保轮到红方行动；第一幕保持伪装，进阶阶段才开放正式 UI。
    busy = false;
    ensureRedTurn();
    if (node.stage === "real") {
        document.documentElement.classList.remove("guide-pretend-ui");
        document.documentElement.classList.remove("guide-hide-hp", "guide-masters-hp");
        document.documentElement.classList.add("guide-stats-hp");
    }
    renderGuide();
    renderMarkers();
}

/* ------------------------------ 黑方自动走子 ------------------------------ */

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

async function runAutoBlackMove(node: TutorialNode, token: number) {
    busy = true;
    renderGuide();
    renderMarkers();

    if (getCurrentTeam() !== Team.Black) {
        nextRound();
        await waitUntilInteractable();
        if (token !== runToken || finished) return;
    }

    const piece = findPiece(node.pieceId);
    const isUsable = (pos: Position) => piece !== null && !piece.dead && piece.destinations.some((d) => d.equals(pos));
    let dest = node.to ? gridPos(node.to) : null;
    if (!piece || piece.dead) {
        console.warn("新手教程：黑方预设棋子不可用，跳过该手", node);
        nextRound();
        await waitUntilInteractable();
        if (token !== runToken || finished) return;
        busy = false;
        advanceNode();
        return;
    }
    if (!dest || !isUsable(dest)) {
        dest =
            piece.destinations.find((p) => p.integerGrid().owner === null) ??
            piece.destinations[0] ??
            null;
    }

    if (dest) {
        await sleep(360);
        if (token !== runToken || finished) return;
        piece.selected = true;
        showPiece(piece);
        scriptedHighlight(dest);
        await sleep(520);
        if (token !== runToken || finished) {
            clearScriptedVisuals();
            return;
        }
        piece.selected = false;
        clearScriptedVisuals();
        const ok = piece.destinations.some((pos) => pos.equals(dest!)) && piece.move(dest!);
        if (!ok) console.warn("新手教程：预设黑方走法未能执行", node, dest.toString());
    }
    nextRound();
    await waitUntilInteractable();
    if (token !== runToken || finished) return;
    busy = false;
    advanceNode();
}

/* ------------------------------ 卡牌步骤辅助 ------------------------------ */

async function finishCardUseWhenSettled(target: Piece, token: number, expectedNodeIndex: number) {
    const startedAt = Date.now();
    await sleep(160);
    while (token === runToken && !finished && Date.now() - startedAt < 6500) {
        if (!isCardCastActive() && !isInteractionLocked() && Selection.getCurrentSelection() === Selection.mainSelection) {
            break;
        }
        await sleep(100);
    }
    if (token !== runToken || finished || nodeIndex !== expectedNodeIndex) return;

    const node = currentNode();
    const applied = node?.effectId
        ? target.statusEffects.some((effect) => effect.id === node.effectId && effect.available)
        : true;
    if (applied) {
        busy = false;
        advanceNode();
        return;
    }

    busy = false;
    const hand = getPlayerFromTeam(Team.Red).actionCards;
    phase = hand.some((card) => card.id === node?.cardId) ? "card" : "cardTarget";
    renderGuide();
    renderMarkers();
    if (phase !== "cardTarget") return;

    void (async () => {
        for (let i = 0; i < 24; i++) {
            await sleep(150);
            if (token !== runToken || finished || nodeIndex !== expectedNodeIndex) return;
            const stillNode = currentNode();
            if (stillNode?.effectId && target.statusEffects.some((e) => e.id === stillNode.effectId && e.available)) {
                advanceNode();
                return;
            }
        }
    })();
}

/* ------------------------------ 黑屏独白 + 四印围圆 + 天降四印 ------------------------------ */

async function runBlackoutAndQuadMarks(token: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        document.getElementById("guide-blackout")?.remove();
        document.getElementById("guide-mark-flight")?.remove();

        const overlay = createEl("div", "guide-blackout");
        overlay.id = "guide-blackout";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-label", "悖理之人");
        const linesBox = createEl("div", "blackout-lines");
        overlay.appendChild(linesBox);
        const hint = createEl("div", "blackout-hint", "点击画面：显现当前句 / 继续");
        overlay.appendChild(hint);

        const actions = createEl("div", "blackout-actions");
        const skipMonologue = createButton("blackout-btn blackout-btn-main", "跳过独白 ▸");
        const exitTutorial = createButton("blackout-btn", "退出教程");
        actions.appendChild(skipMonologue);
        actions.appendChild(exitTutorial);
        overlay.appendChild(actions);
        document.body.appendChild(overlay);

        const flightLayer = flightLayerEl();
        let settled = false;
        let instantFill = false;
        let activeTimer: number | null = null;
        let wake: (() => void) | null = null;
        const createdEls: HTMLElement[] = [];

        const cleanupAll = () => {
            if (activeTimer !== null) window.clearTimeout(activeTimer);
            activeTimer = null;
            wake = null;
            createdEls.forEach((el) => el.remove());
            flightLayer.querySelectorAll(".flying-mark, .flying-mark-ring").forEach((el) => el.remove());
            overlay.remove();
        };

        const settle = (proceed: boolean) => {
            if (settled) return;
            settled = true;
            cleanupAll();
            resolve(proceed);
        };

        const giveQuadToVictimNow = () => {
            const victim = findPiece(QUAD_MARK_VICTIM_ID);
            if (victim) attachQuadMarks(victim);
        };

        const pause = (ms: number) =>
            new Promise<void>((res) => {
                activeTimer = window.setTimeout(() => {
                    activeTimer = null;
                    wake = null;
                    res();
                }, ms);
                wake = () => {
                    if (activeTimer !== null) window.clearTimeout(activeTimer);
                    activeTimer = null;
                    wake = null;
                    res();
                };
            });

        overlay.addEventListener("click", (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(".blackout-btn")) return;
            instantFill = true;
            wake?.();
        });
        skipMonologue.addEventListener("click", (event) => {
            event.stopPropagation();
            giveQuadToVictimNow();
            settle(true);
        });
        exitTutorial.addEventListener("click", (event) => {
            event.stopPropagation();
            settle(false);
        });

        const moveMarkTo = (el: HTMLElement, fromX: number, fromY: number, toX: number, toY: number, ms: number, ease = easeInOutCubic) =>
            tween(ms, (p) => {
                if (settled) return;
                setCenterPos(el, fromX + (toX - fromX) * p, fromY + (toY - fromY) * p);
            }, ease);

        void (async () => {
            await pause(1100);
            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }

            // 逐句打字；「生与死」「时与空」两句在句旁展示四枚印记。
            for (let idx = 0; idx < BLACKOUT_LINES.length; idx++) {
                const line = BLACKOUT_LINES[idx];
                if (settled || token !== runToken || finished) {
                    settle(false);
                    return;
                }

                const lineEl = createEl("p", "blackout-line");
                if (line.accent) lineEl.classList.add("is-accent");
                const textSpan = createEl("span", "blackout-text");

                let leftSlot: HTMLElement | null = null;
                let rightSlot: HTMLElement | null = null;
                if (line.marks) {
                    leftSlot = createEl("span", "blackout-mark-slot");
                    rightSlot = createEl("span", "blackout-mark-slot");
                    leftSlot.dataset.slotKind = line.marks[0];
                    rightSlot.dataset.slotKind = line.marks[1];
                    leftSlot.style.opacity = "0";
                    rightSlot.style.opacity = "0";
                    lineEl.appendChild(leftSlot);
                    lineEl.appendChild(textSpan);
                    lineEl.appendChild(rightSlot);
                } else {
                    lineEl.appendChild(textSpan);
                }
                linesBox.appendChild(lineEl);

                instantFill = false;
                const chars = Array.from(line.text);
                for (let i = 1; i <= chars.length; i++) {
                    textSpan.textContent = chars.slice(0, i).join("");
                    if (instantFill) break;
                    await pause(line.speed ?? 32);
                    if (settled || token !== runToken || finished) {
                        settle(false);
                        return;
                    }
                }
                textSpan.textContent = line.text;
                lineEl.classList.add("is-done");
                instantFill = false;

                if (line.marks && leftSlot && rightSlot) {
                    leftSlot.innerHTML = markIconSvg(line.marks[0]);
                    rightSlot.innerHTML = markIconSvg(line.marks[1]);
                    leftSlot.style.opacity = "1";
                    rightSlot.style.opacity = "1";
                }

                await pause(line.pauseAfter ?? 1200);
            }

            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }

            // 收集四个印记槽位位置，随后其他台词逐渐消失。
            const slotCenters = new Map<MarkKind, { x: number; y: number }>();
            for (const kind of ALL_MARK_KINDS) {
                const slot = linesBox.querySelector(`[data-slot-kind="${kind}"]`);
                if (slot) {
                    const r = slot.getBoundingClientRect();
                    slotCenters.set(kind, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
                    (slot as HTMLElement).style.opacity = "0";
                }
            }
            linesBox.querySelectorAll(".blackout-line").forEach((row) => {
                (row as HTMLElement).style.opacity = "0";
            });
            hint.style.opacity = "0";

            // 四枚飞行印记从句边出发，集合到屏幕中心摆成一个圆。
            const cx = window.innerWidth / 2;
            const cy = window.innerHeight / 2;
            const radius = Math.min(window.innerWidth, window.innerHeight) * 0.16;

            const ring = createEl("div", "flying-mark-ring");
            ring.style.opacity = "0";
            setCenterPos(ring, cx, cy);
            flightLayer.appendChild(ring);
            createdEls.push(ring);

            const order: MarkKind[] = ["life", "death", "time", "space"];
            const baseAngles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
            const marksOnCircle: Array<{ kind: MarkKind; el: HTMLElement; fromX: number; fromY: number; angle: number }> = [];

            order.forEach((kind, i) => {
                const c = slotCenters.get(kind) ?? { x: cx, y: cy };
                const el = makeFlyingMark(kind);
                el.style.opacity = "1";
                setCenterPos(el, c.x, c.y);
                flightLayer.appendChild(el);
                createdEls.push(el);
                marksOnCircle.push({ kind, el, fromX: c.x, fromY: c.y, angle: baseAngles[i] });
            });

            const flights = marksOnCircle.map((m, i) => {
                const tx = cx + Math.cos(baseAngles[i]) * radius;
                const ty = cy + Math.sin(baseAngles[i]) * radius;
                return moveMarkTo(m.el, m.fromX, m.fromY, tx, ty, 1150, easeInOutCubic);
            });
            ring.style.opacity = "1";
            await Promise.all(flights);
            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }

            // 摆成圆后缓慢公转。
            await tween(1900, (p) => {
                if (settled) return;
                const extra = p * Math.PI * 0.5;
                marksOnCircle.forEach((m) => {
                    const a = m.angle + extra;
                    setCenterPos(m.el, cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
                });
            });
            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }

            // 黑幕淡出消失。
            try {
                const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 950, fill: "forwards" });
                await Promise.race([fade.finished.catch(() => undefined), sleep(1100)]);
            } catch {
                await sleep(900);
            }
            overlay.style.display = "none";
            ring.remove();

            // 四枚印记升到指定敌子上方高空，随后如同从天而降砸落。
            const victim = findPiece(QUAD_MARK_VICTIM_ID);
            if (!victim) {
                settle(true);
                return;
            }
            const vp = pieceScreenPoint(victim);
            const skyY = Math.max(40, vp.y - 250);
            const riseFlights = marksOnCircle.map((m, i) => {
                const startX = cx + Math.cos(m.angle + Math.PI * 0.5) * radius;
                const startY = cy + Math.sin(m.angle + Math.PI * 0.5) * radius;
                return moveMarkTo(m.el, startX, startY, vp.x + (i - 1.5) * 72, skyY, 640, easeInOutCubic);
            });
            await Promise.all(riseFlights);
            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }
            await pause(220);

            const corners = pieceCornerOffsets(victim);
            const dropFlights = marksOnCircle.map((m, i) => {
                const startX = vp.x + (i - 1.5) * 72;
                const startY = skyY;
                return moveMarkTo(m.el, startX, startY, corners[i].x, corners[i].y, 720, easeInQuad);
            });
            await Promise.all(dropFlights);
            if (settled || token !== runToken || finished) {
                settle(false);
                return;
            }

            attachQuadMarks(victim);
            createdEls.forEach((el) => el.remove());
            createdEls.length = 0;

            if (victim.htmlElement) {
                try {
                    victim.htmlElement.animate(
                        [
                            { transform: "translate(0px, 0px)" },
                            { transform: "translate(-4px, 3px)" },
                            { transform: "translate(4px, -3px)" },
                            { transform: "translate(-2px, 2px)" },
                            { transform: "translate(0px, 0px)" },
                        ],
                        { duration: 360 }
                    );
                } catch {
                    /* ignore */
                }
            }
            const shock = createEl("div", "flying-mark-ring");
            flightLayer.appendChild(shock);
            await tween(
                650,
                (p) => {
                    const scale = 0.35 + p * 2.1;
                    shock.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${scale})`;
                    shock.style.opacity = `${1 - p}`;
                },
                easeOutCubic
            );
            shock.remove();

            settle(true);
        })();
    });
}

/* ------------------------------ 将帅生命仪式 ------------------------------ */

function healMaster(piece: Piece, delta: number) {
    const before = piece.health;
    piece.health = Math.min(piece.maxHealth.result, piece.health + delta);
    const actual = piece.health - before;
    if (actual > 0) {
        piece.drawHealthBar(piece.health, 0);
        showHealNumber(piece, actual);
    }
}

async function runBloodRitual(token: number): Promise<void> {
    const root = document.documentElement;
    // 只露位置与生命值；血环暂时只有将帅亮起。
    root.classList.add("guide-stats-hp", "guide-hide-hp", "guide-masters-hp");
    pretendNotesEl?.remove();

    const redMaster = findPiece("red-master1");
    const blackMaster = findPiece("black-master1");
    if (redMaster) {
        redMaster.maxHealth = new NumberAttributeProvider(13000);
        redMaster.health = 1;
        redMaster.dead = false;
        redMaster.draw();
        showPiece(redMaster);
    }
    if (blackMaster) {
        blackMaster.maxHealth = new NumberAttributeProvider(13000);
        blackMaster.health = 1;
        blackMaster.dead = false;
        blackMaster.draw();
    }

    pushWhisper("「你们当听：凡有血气的，不过如草……」", 5400);
    await sleep(500);

    const beats = [500, 1500, 2500, 2999];
    for (const delta of beats) {
        if (token !== runToken || finished) return;
        const beatStart = performance.now();
        if (blackMaster) healMaster(blackMaster, delta);
        await sleep(90);
        if (token !== runToken || finished) return;
        if (redMaster) {
            healMaster(redMaster, delta);
            showPiece(redMaster);
        }
        const elapsed = performance.now() - beatStart;
        await sleep(Math.max(80, 800 - elapsed));
    }

    if (token !== runToken || finished) return;
    // 跳完之后所有棋子的生命条同时亮起。
    root.classList.remove("guide-hide-hp", "guide-masters-hp");
    pieces.forEach((piece) => {
        if (!piece.dead) piece.draw();
    });
    if (redMaster) showPiece(redMaster);
    await sleep(650);
}

/* ------------------------------ 抢夺与四系结算 ------------------------------ */

let seizeTransferring = false;

async function completeSeizeAndAdvance(attacker: Piece, token: number) {
    if (seizeTransferring) return;
    seizeTransferring = true;
    busy = true;
    clearMarkers();
    Selection.resetMainSelection();

    const victim = findPiece(QUAD_MARK_VICTIM_ID);
    const flightLayer = flightLayerEl();
    const start = victim ? pieceScreenPoint(victim) : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const corners = pieceCornerOffsets(attacker);
    const order: MarkKind[] = ["life", "death", "time", "space"];
    const flyers: Array<{ el: HTMLElement; toX: number; toY: number }> = [];

    detachQuadMarks(victim);
    order.forEach((kind, i) => {
        const el = makeFlyingMark(kind);
        setCenterPos(el, start.x, start.y);
        flightLayer.appendChild(el);
        flyers.push({ el, toX: corners[i].x, toY: corners[i].y });
    });

    await Promise.all(
        flyers.map((f) => {
            const fromX = start.x;
            const fromY = start.y;
            return tween(780, (p) => setCenterPos(f.el, fromX + (f.toX - fromX) * p, fromY + (f.toY - fromY) * p));
        })
    );
    flyers.forEach((f) => f.el.remove());
    attachQuadMarks(attacker);
    await sleep(650);

    seizeTransferring = false;
    if (token !== runToken || finished) return;
    busy = false;
    advanceNode();
}

function runSigilBurst(kind: MarkKind): void {
    const stage = document.getElementById("guide-settle-stage");
    if (!stage) return;
    const sigil = stage.querySelector(".settle-sigil") as HTMLElement | null;
    const svg = sigil?.querySelector("svg") as SVGElement | null;
    if (svg) {
        try {
            svg.animate([{ transform: "rotate(0deg) scale(1)" }, { transform: "rotate(360deg) scale(1.18)" }], {
                duration: 700,
            });
        } catch { /* ignore */ }
    }
    const colors: Record<MarkKind, string> = {
        life: "#7be0a0",
        death: "#d9788b",
        time: "#7fc2ff",
        space: "#ffbe6b",
    };
    for (let i = 0; i < 14; i++) {
        const angle = (i / 14) * Math.PI * 2;
        const dot = createEl("div");
        dot.style.cssText = `position:fixed;left:50%;top:50%;width:8px;height:8px;border-radius:50%;margin:-4px 0 0 -4px;background:${colors[kind]};pointer-events:none;z-index:986000;box-shadow:0 0 10px ${colors[kind]};`;
        document.body.appendChild(dot);
        const dx = Math.cos(angle) * 150;
        const dy = Math.sin(angle) * 150;
        void tween(680, (p) => {
            dot.style.transform = `translate(${dx * p}px, ${dy * p}px) scale(${1 - p * 0.7})`;
            dot.style.opacity = `${1 - p}`;
        }, easeOutCubic).then(() => dot.remove());
    }
}

async function runFinalRitual(token: number): Promise<void> {
    // 先展示「结束」三句旅途寄语，再弹出「撼动世界之人」……，随后依次结算。
    await sleep(2400);
    if (token !== runToken || finished) return;
    pushWhisper("「撼动世界之人」……", 4200);
    await sleep(2300);
    if (token !== runToken || finished) return;

    const stage = createEl("div", "");
    stage.id = "guide-settle-stage";
    const sigil = createEl("div", "settle-sigil");
    const nameEl = createEl("div", "settle-name");
    const rewardEl = createEl("div", "settle-reward");
    stage.appendChild(sigil);
    stage.appendChild(nameEl);
    stage.appendChild(rewardEl);
    document.body.appendChild(stage);

    const glow: Record<MarkKind, string> = {
        life: "rgba(123,224,160,0.45)",
        death: "rgba(217,120,139,0.45)",
        time: "rgba(127,194,255,0.45)",
        space: "rgba(255,190,107,0.45)",
    };
    const border: Record<MarkKind, string> = {
        life: "#7be0a0",
        death: "#d9788b",
        time: "#7fc2ff",
        space: "#ffbe6b",
    };

    for (const kind of FINAL_SETTLE_ORDER) {
        if (token !== runToken || finished) {
            stage.remove();
            return;
        }
        sigil.style.borderColor = border[kind];
        sigil.style.boxShadow = `0 0 60px ${glow[kind]}, inset 0 0 36px ${glow[kind]}`;
        sigil.innerHTML = markIconSvg(kind);
        nameEl.textContent = `${markConfigOf(kind).name} · 结算`;
        rewardEl.textContent = "印记汇聚，归于胜者……";
        try {
            stage.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 320 });
        } catch { /* ignore */ }

        await sleep(760);
        if (token !== runToken || finished) {
            stage.remove();
            return;
        }
        runSigilBurst(kind);
        const rewardId = rewardCardIdOf(kind);
        grantCardToTeam(Team.Red, rewardId);
        try {
            getPlayerFromTeam(Team.Red).showActionCards();
        } catch { /* ignore */ }
        rewardEl.textContent = `获得卡牌：『${rewardCardName(kind)}』`;
        await sleep(1550);
    }

    stage.remove();
    detachQuadMarks(findPiece(QUAD_MARK_ATTACKER_ID));
}

/* ------------------------------ 输入守卫 ------------------------------ */

function installInputGuards() {
    onTurnChange(({ team }) => {
        if (!started || finished || busy || advancing || seizeTransferring) return;
        const node = currentNode();
        if (!node || team === Team.Red || getCurrentTeam() !== Team.Black) return;
        if (node.kind === "move" || node.kind === "attack") {
            advanceNode();
        } else if (node.kind === "seizeMarks") {
            const attacker = findPiece(node.pieceId);
            const token = runToken;
            if (attacker) void completeSeizeAndAdvance(attacker, token);
            else advanceNode();
        }
    });

    Selection.setDebugClickHandler({
        onPieceClick(piece: Piece): boolean {
            if (!started || finished) return true;
            const node = currentNode();
            if (busy || !node || (node.kind !== "move" && node.kind !== "attack" && node.kind !== "useCard" && node.kind !== "seizeMarks")) {
                wrongAction();
                return true;
            }

            if ((node.kind === "move" || node.kind === "attack" || node.kind === "seizeMarks") && phase === "select") {
                if (piece.id === node.pieceId && getCurrentTeam() === Team.Red) {
                    phase = "target";
                    renderGuide();
                    renderMarkers();
                    return false;
                }
                wrongAction("先点击光圈标出的那枚红方棋子，点击其他棋子不会走棋。");
                return true;
            }

            if ((node.kind === "attack" || node.kind === "seizeMarks") && phase === "target") {
                if (piece.id === node.targetPieceId) return false;
                wrongAction("请点击标记了「攻击」的那枚敌方棋子。");
                return true;
            }

            if (node.kind === "useCard" && phase === "card") {
                wrongAction(`这一步先点右侧手牌「${node.cardName ?? "技能卡"}」；选中棋子请等下一步。`);
                return true;
            }

            if (node.kind === "useCard" && phase === "cardTarget") {
                if (piece.id === node.targetPieceId && !busy) {
                    const token = runToken;
                    const expectedNode = nodeIndex;
                    busy = true;
                    renderGuide();
                    renderMarkers();
                    window.setTimeout(() => {
                        void finishCardUseWhenSettled(piece, token, expectedNode);
                    }, 0);
                    return false;
                }
                wrongAction("请点击光圈标出的那枚目标棋子。");
                return true;
            }

            wrongAction("现在请点击棋盘上的绿色光圈落点；按「重开」可从头练习。");
            return true;
        },

        onGameboardClick(position: Position): boolean {
            if (!started || finished) return true;
            const node = currentNode();
            if (busy || !node) {
                wrongAction();
                return true;
            }
            if (phase !== "target") {
                wrongAction();
                return true;
            }
            if (node.kind === "move" && node.to) {
                if (sameGrid(position.integerGrid(), node.to)) return false;
                wrongAction("落点不对：请点击绿色光圈标出的那一格。");
                return true;
            }
            if ((node.kind === "attack" || node.kind === "seizeMarks") && node.targetPieceId) {
                const enemy = findPiece(node.targetPieceId);
                if (enemy && sameGrid(position.integerGrid(), [enemy.position.x, enemy.position.y])) {
                    return false;
                }
                wrongAction("请点击光圈标出的那枚敌方棋子发动攻击。");
                return true;
            }
            wrongAction();
            return true;
        },
    });

    const lootButton = document.getElementById("loot-card-button");
    if (lootButton) {
        lootButton.onclick = () => {
            const node = currentNode();
            if (
                !started ||
                finished ||
                busy ||
                node?.kind !== "draw" ||
                getCurrentTeam() !== Team.Red
            ) {
                wrongAction();
                return;
            }
            Selection.resetMainSelection();
            busy = true;
            const cardId = node.giveCardId ?? "streangthPotion";
            const red = getPlayerFromTeam(Team.Red);
            if (red.actionCards.length >= 6) {
                wrongAction("手牌已满时无法抽卡。");
                busy = false;
                return;
            }
            grantCardToTeam(Team.Red, cardId);
            red.showActionCards();
            const cardName = createActionCard(cardId).name;
            showTransientNotice(`获得卡牌：${cardName}`, 1700);
            nextRound();
            advanceNode();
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

    document.addEventListener(
        "click",
        (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;

            const showcase = target.closest(".card-showcase");
            if (showcase && started && !finished) {
                const node = currentNode();
                const clickedBackdrop = target === showcase;
                const clickedReconstruct = Boolean(target.closest(".card-reconstruct-entry"));
                if (clickedReconstruct || clickedBackdrop || phase !== "cardTarget" || node?.kind !== "useCard") {
                    event.preventDefault();
                    event.stopPropagation();
                    wrongAction("请直接点击棋盘上光圈标出的目标棋子，无需使用「重构」或点背景取消。");
                }
            }

            const redList = document.getElementById("red-action-cards-list");
            const li = target.closest("li");
            const inRedHand = li !== null && li.parentElement === redList;
            const inBlackHand = li !== null && li.parentElement?.id === "black-action-cards-list";
            if ((!inRedHand && !inBlackHand) || li === null) return;

            const node = currentNode();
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
                node?.kind === "useCard" &&
                phase === "card" &&
                inRedHand &&
                clickedCard !== null &&
                clickedCard.id === node.cardId;

            if (!canUse || !node) {
                event.preventDefault();
                event.stopPropagation();
                wrongAction("现在请使用左侧引导指定的技能卡。");
                return;
            }

            if (li.getAttribute("selected") === "true") {
                phase = "cardTarget";
                renderGuide();
                renderMarkers();
            }
        },
        true
    );

    document.getElementById("gameboard")?.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (started && !finished) wrongAction();
    });
}

/* ------------------------------ 启动 ------------------------------ */

initGameModules();

window.onload = () => {
    // 教程内关闭自然印记轮次触发，避免剧情中途乱入额外印记；剧情印记由教程自行管理。
    setLifeMarksEnabled(false);

    const container = document.getElementById("game-container");
    if (container !== null) container.style.display = "block";

    Selection.setCurrentSelection(Selection.mainSelection);
    setupGame({ onBoardClick: (position) => Selection.onGameboardClick(position) });
    registerResizeHandler();

    buildGuideUI();
    installInputGuards();
    showIntro();
    renderGuide();

    window.addEventListener("resize", () => {
        pieces.forEach((piece) => piece.draw());
        renderMarkers();
    });
    renderMarkers();
};
