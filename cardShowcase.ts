/**
 * 卡牌展示与施放演出。
 *
 * 1. 进入「请选择要应用卡牌的对象」阶段时，在右栏正中悬浮展示放大的卡牌：
 *    卡面（标题 + 完整效果描述）加底部「卡牌故事」，同时把下方手牌列表模糊压暗；
 *    点击卡牌以外的灰色背景可以取消这次选目标（把卡牌退回手牌）。
 * 2. 选定目标后串行播放施放动画：卡牌逐渐模糊消散成大量粒子，
 *    粒子先轻微炸散，再骤然加速飞向目标位置；粒子命中瞬间才调用 onImpact 结算卡牌效果，
 *    整段动画期间持有交互锁，避免操作穿插进来。
 *
 * 没有悬浮卡（AI 直接用卡、脚本直接调用 final）或环境不支持 canvas/rAF 时，
 * 立刻同步结算，不引入任何时序变化，方便无头自测与不同入口复用。
 */

import { acquireInteractionLock } from "./interactionLock.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import { applyRandomCrackHoles } from "./cardVisuals.js";
import { getCardStory } from "./cardStory.js";
import type { ActionCard } from "./actionCard.js";
import type { Piece } from "./piece.js";
import type { Position } from "./position.js";

export interface ScreenPoint {
    x: number;
    y: number;
}

/** 粒子飞行与结算的时间轴（毫秒）。 */
const IMPACT_MS = 720;
const FLASH_MS = 240;
const TOTAL_MS = IMPACT_MS + FLASH_MS;
/** 降级（减少动态效果偏好）时只做一次快速淡出。 */
const REDUCED_FADE_MS = 200;

const PARTICLE_COUNT = 80;
const SPAWN_SPREAD_MS = 180;
const BURST_MS = 160;

interface ShowcaseState {
    card: ActionCard;
    host: HTMLElement;
    root: HTMLElement;
    cardElement: HTMLElement;
    onBackdropClick: (() => void) | null;
}

interface CastState {
    releaseLock: () => void;
    rafId: number | null;
    timers: number[];
    canvas: HTMLCanvasElement | null;
    showcase: ShowcaseState;
    impactFired: boolean;
    finished: boolean;
}

interface DustParticle {
    spawnAt: number;
    burstEndAt: number;
    arriveAt: number;
    /** 卡牌内部的出生点。 */
    x: number;
    y: number;
    /** 短暂炸散后的位置。 */
    bx: number;
    by: number;
    /** 飞行弧线的横向偏移量（像素）。 */
    curve: number;
    radius: number;
    color: string;
    alpha: number;
}

let showcase: ShowcaseState | null = null;
let activeCast: CastState | null = null;

/** 点击「点击此处重构」时的回调（由 reconstruct.ts 注册，避免 cardShowcase ↔ reconstruct 循环依赖）。 */
let reconstructHandler: ((card: ActionCard) => void) | null = null;

export function setCardReconstructHandler(handler: ((card: ActionCard) => void) | null) {
    reconstructHandler = handler;
}

export interface ShowCardShowcaseOptions {
    /** 是否在悬浮大卡下方显示「重构」入口（追忆自动重演等脚本展示传 false）。默认 true。 */
    allowReconstruct?: boolean;
    /** 悬浮大卡下方的非按钮提示（如「点击棋盘任意处使用「逆时之人」」）。 */
    confirmHint?: string;
}

/** 「点击棋盘任意处确认使用」回调：由选目标入口在棋盘/棋子点击时消费。 */
let boardConfirmHandler: (() => void) | null = null;

/** 为当前悬浮大卡设置棋盘确认回调；传 null 清除。 */
export function setShowcaseBoardConfirmHandler(handler: (() => void) | null): void {
    boardConfirmHandler = handler;
}

/**
 * 若当前悬浮大卡正在等待「点击棋盘任意处确认使用」，则收起悬浮卡并执行确认回调。
 * 返回 true 表示该次棋盘/棋子点击已被消费，不再走正常的选子 / 落子逻辑。
 */
export function consumeShowcaseBoardConfirm(): boolean {
    if (boardConfirmHandler === null || activeCast !== null) return false;
    const handler = boardConfirmHandler;
    boardConfirmHandler = null;
    hideCardShowcase();
    handler();
    return true;
}

/* ------------------------------ 小工具 ------------------------------ */

function createElement(tag: string, className: string, text?: string): HTMLElement {
    const element = document.createElement(tag);
    if (className.length > 0) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function now(): number {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
        return performance.now();
    }
    return Date.now();
}

function clamp01(value: number): number {
    return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

function prefersReducedMotion(): boolean {
    try {
        return (
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches
        );
    } catch {
        return false;
    }
}

function supportsParticleAnimation(): boolean {
    if (isLowPerformanceMode()) return false;
    if (typeof document === "undefined" || typeof window === "undefined") return false;
    if (typeof window.requestAnimationFrame !== "function") return false;
    try {
        const probe = document.createElement("canvas");
        if (typeof probe.getContext !== "function") return false;
        return Boolean(probe.getContext("2d"));
    } catch {
        return false;
    }
}

function safeRect(element: HTMLElement | null): DOMRect | null {
    if (element === null || typeof element.getBoundingClientRect !== "function") return null;
    const rect = element.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    return rect;
}

/* ------------------------------ 悬浮大卡 ------------------------------ */

function appendStoryText(container: HTMLElement, text: string): void {
    // 「///」是刻意保留的遮蔽符号，单独包一层以便做微弱发光处理，文字本身不变。
    const segments = text.split("///");
    segments.forEach((segment, index) => {
        if (segment.length > 0) {
            if (typeof document.createTextNode === "function") {
                container.appendChild(document.createTextNode(segment));
            } else {
                container.appendChild(createElement("span", "card-story-chunk", segment));
            }
        }
        if (index < segments.length - 1) {
            container.appendChild(createElement("span", "card-story-veil", "///"));
        }
    });
}

export function buildShowcaseCard(card: ActionCard): HTMLElement {
    const frameClasses = ["action-card-frame", "card-showcase-card"];
    if (card.rarity === "legendary") {
        frameClasses.push("legendary", `legendary-${card.theme}`);
    }
    const frame = createElement("div", frameClasses.join(" "));
    if (card.rarity === "legendary" && card.theme === "crack") {
        applyRandomCrackHoles(frame);
    }
    frame.appendChild(createElement("div", "action-card-title", card.name));
    const effectText = card.fullDescription ?? card.description;
    frame.appendChild(createElement("div", "action-card-description", effectText));

    const story = getCardStory(card.id);
    // 故事区只用一条灰线与卡面分隔，不再显示「卡牌故事」标题。
    const storyBlock = createElement("div", "action-card-story");
    const storyText = createElement(
        "div",
        story.isPlaceholder ? "card-story-text is-placeholder" : "card-story-text"
    );
    appendStoryText(storyText, story.text);
    storyBlock.appendChild(storyText);
    frame.appendChild(storyBlock);
    return frame;
}

function clearShowcaseDom(): void {
    boardConfirmHandler = null;
    const current = showcase;
    if (current === null) return;
    showcase = null;
    if (current.root.parentElement !== null) {
        current.root.parentElement.removeChild(current.root);
    }
    current.host.classList.remove("card-showcase-open");
}

/**
 * 在右栏正中展示一张放大的卡牌（含卡牌故事），并模糊压暗下方手牌列表。
 * 重复对同一张卡调用不会重建。
 *
 * @param onBackdropClick 点击卡牌外的灰色背景时调用（用于取消选目标、退回卡牌）；
 *                        不传时只收起悬浮卡。
 */
export function showCardShowcase(
    card: ActionCard,
    onBackdropClick?: () => void,
    options: ShowCardShowcaseOptions = {}
): void {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    if (showcase !== null && showcase.card === card) return;
    hideCardShowcase();
    if (showcase !== null) return; // 正在播放施放动画，不打断

    const host = document.getElementById("right-column") ?? document.body;
    if (!host || typeof host.appendChild !== "function") return;

    const root = createElement("div", "card-showcase");
    const cardElement = buildShowcaseCard(card);
    root.appendChild(cardElement);
    if (options.allowReconstruct !== false && reconstructHandler !== null) {
        const entry = createElement("button", "card-reconstruct-entry", "点击此处重构");
        if (typeof entry.setAttribute === "function") {
            entry.setAttribute("type", "button");
            entry.setAttribute(
                "title",
                "牺牲这张卡，重新随机抽取三种不同卡牌并任选其一（必须选择，选完结束本回合）"
            );
        }
        entry.addEventListener("click", (event: Event) => {
            event.stopPropagation?.();
            if (showcase === null || activeCast !== null) return;
            reconstructHandler?.(card);
        });
        root.appendChild(entry);
    }
    if (options.confirmHint !== undefined && options.confirmHint.length > 0) {
        root.appendChild(createElement("div", "card-confirm-hint", options.confirmHint));
    }
    host.appendChild(root);
    host.classList.add("card-showcase-open");

    const state: ShowcaseState = {
        card,
        host,
        root,
        cardElement,
        onBackdropClick: typeof onBackdropClick === "function" ? onBackdropClick : null,
    };
    if (typeof root.addEventListener === "function") {
        root.addEventListener("click", (event: Event) => {
            // 只有点在悬浮卡之外（事件目标就是遮罩本身）才算点背景；卡面上的点击不取消。
            if (showcase !== state || activeCast !== null) return;
            if (event.target !== root) return;
            if (state.onBackdropClick !== null) {
                state.onBackdropClick();
            } else {
                hideCardShowcase();
            }
        });
    }
    showcase = state;

    // 触发布局后加上 is-shown，让 CSS transition 播放「弹出并聚焦」的入场。
    void root.offsetWidth;
    root.classList.add("is-shown");
}

/** 收起悬浮卡。施放动画进行中时由动画自己收尾，不在这里抢跑。 */
export function hideCardShowcase(): void {
    if (activeCast !== null) return;
    clearShowcaseDom();
}

/**
 * 当前是否有卡牌施放动画（消散 / 粒子飞行 / 收尾）正在进行。
 * 联机模式据此判断「手牌已扣、效果刚落地」的过渡态，暂不上传快照，避免对面收到半截状态。
 */
export function isCardCastActive(): boolean {
    return activeCast !== null;
}

/* ------------------------------ 目标坐标 ------------------------------ */

/** 棋子在视口坐标系中的中心点；元素不可用时退回棋盘格点换算。 */
export function screenPointOfPiece(piece: Piece): ScreenPoint | null {
    try {
        const element =
            piece.htmlElement ??
            (piece.htmlElementId !== null ? document.getElementById(piece.htmlElementId) : null);
        const rect = safeRect(element);
        if (rect !== null) {
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
    } catch {
        // ignore
    }
    try {
        return screenPointOfGrid(piece.position);
    } catch {
        return null;
    }
}

/** 棋盘格点在视口坐标系中的中心点（按棋盘图片的实际显示区域与内边距换算）。 */
export function screenPointOfGrid(position: Position): ScreenPoint | null {
    if (typeof document === "undefined") return null;
    const image = document.querySelector("#gameboard .background img") as HTMLImageElement | null;
    if (image === null || typeof image.getBoundingClientRect !== "function") return null;
    const rect = image.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;

    const marginLeft = 39 / 545;
    const marginRight = 35 / 545;
    const marginTop = 39 / 603;
    const marginBottom = 44 / 603;
    const realWidth = rect.width * (1 - marginLeft - marginRight);
    const realHeight = rect.height * (1 - marginTop - marginBottom);
    const gridWidth = realWidth / 8;
    const gridHeight = realHeight / 9;

    const x = rect.left + marginLeft * rect.width + position.x * gridWidth;
    const y = rect.top + marginTop * rect.height + realHeight - position.y * gridHeight;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
}

/* ------------------------------ 施放动画 ------------------------------ */

export function paletteFor(card: ActionCard): string[] {
    if (card.rarity === "legendary") {
        if (card.theme === "retrograde") {
            return ["#1d4ed8", "#38bdf8", "#7dd3fc", "#dbeafe", "#93c5fd"];
        }
        if (card.theme === "crack") {
            return ["#b45309", "#f59e0b", "#fbbf24", "#fef3c7", "#ea580c"];
        }
        if (card.theme === "devour") {
            return ["#ff2d55", "#ff7b9c", "#b01a6a", "#8a2cff", "#ffd0e0"];
        }
        if (card.theme === "desecration") {
            return ["#ff8fb3", "#7fbdf0", "#a98cf0", "#f0b45a", "#ffffff"];
        }
    }
    return ["#d9a441", "#f2c96b", "#b8742a", "#fff1c9"];
}

function buildParticles(rect: DOMRect, card: ActionCard): DustParticle[] {
    const palette = paletteFor(card);
    // 界面的字号与卡面都按 vh 缩放，粒子大小也跟着视口高度走，避免高分屏上细到看不见。
    const sizeScale = Math.max(1, Math.min(2, (typeof window !== "undefined" ? window.innerHeight : 900) / 900));
    const insetX = rect.width * 0.08;
    const insetY = rect.height * 0.06;
    const innerWidth = Math.max(1, rect.width - insetX * 2);
    const innerHeight = Math.max(1, rect.height - insetY * 2);
    const burstBase = Math.max(8, rect.width * 0.12);
    const particles: DustParticle[] = [];

    for (let index = 0; index < PARTICLE_COUNT; index++) {
        const spawnAt = (index / PARTICLE_COUNT) * SPAWN_SPREAD_MS + Math.random() * 18;
        const burstEndAt = spawnAt + BURST_MS * (0.75 + Math.random() * 0.5);
        const arriveAt = IMPACT_MS - 70 + Math.random() * 70;
        const x = rect.left + insetX + Math.random() * innerWidth;
        const y = rect.top + insetY + Math.random() * innerHeight;
        const angle = Math.random() * Math.PI * 2;
        const distance = (0.4 + Math.random()) * burstBase;
        particles.push({
            spawnAt,
            burstEndAt,
            arriveAt: Math.max(burstEndAt + 40, arriveAt),
            x,
            y,
            bx: x + Math.cos(angle) * distance,
            by: y + Math.sin(angle) * distance,
            curve: (Math.random() - 0.5) * 42,
            radius: (1.5 + Math.random() * 2.4) * sizeScale,
            color: palette[Math.floor(Math.random() * palette.length)],
            alpha: 0.72 + Math.random() * 0.28,
        });
    }
    return particles;
}

interface ParticleFrame {
    x: number;
    y: number;
    alpha: number;
    scale: number;
}

function particleAt(particle: DustParticle, t: number, target: ScreenPoint): ParticleFrame | null {
    if (t < particle.spawnAt) return null;
    if (t <= particle.burstEndAt) {
        const u = clamp01((t - particle.spawnAt) / Math.max(1, particle.burstEndAt - particle.spawnAt));
        const eased = 1 - Math.pow(1 - u, 2.2);
        return {
            x: lerp(particle.x, particle.bx, eased),
            y: lerp(particle.y, particle.by, eased),
            alpha: particle.alpha * Math.min(1, u * 3),
            scale: 1,
        };
    }
    if (t >= particle.arriveAt) return null;

    const u = clamp01((t - particle.burstEndAt) / Math.max(1, particle.arriveAt - particle.burstEndAt));
    // 骤然加速：先慢后快，最后一头扎进目标。
    const eased = Math.pow(u, 2.5);
    const dx = target.x - particle.bx;
    const dy = target.y - particle.by;
    const length = Math.hypot(dx, dy) || 1;
    const normalX = -dy / length;
    const normalY = dx / length;
    const lateral = Math.sin(Math.PI * u) * particle.curve * (1 - u * 0.5);
    return {
        x: particle.bx + dx * eased + normalX * lateral,
        y: particle.by + dy * eased + normalY * lateral,
        alpha: particle.alpha * (1 - 0.3 * u),
        scale: 1 - 0.35 * u,
    };
}

function drawImpactFlash(
    ctx: CanvasRenderingContext2D,
    target: ScreenPoint,
    progress: number,
    palette: string[]
): void {
    const p = clamp01(progress);
    const eased = 1 - Math.pow(1 - p, 2.2);
    const radius = 8 + 46 * eased;
    const fade = 1 - p;

    // 中心光晕
    if (typeof ctx.createRadialGradient === "function") {
        const gradient = ctx.createRadialGradient(
            target.x,
            target.y,
            0,
            target.x,
            target.y,
            radius * 1.15
        );
        gradient.addColorStop(0, `rgba(255, 255, 255, ${0.9 * fade})`);
        gradient.addColorStop(0.45, hexToRgba(palette[0], 0.55 * fade));
        gradient.addColorStop(1, hexToRgba(palette[0], 0));
        ctx.globalAlpha = 1;
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(target.x, target.y, radius * 1.15, 0, Math.PI * 2);
        ctx.fill();
    }

    // 扩散光环
    ctx.globalAlpha = 0.85 * fade;
    ctx.strokeStyle = palette[0];
    ctx.lineWidth = 1 + 2.4 * fade;
    ctx.beginPath();
    ctx.arc(target.x, target.y, radius, 0, Math.PI * 2);
    ctx.stroke();

    // 向外迸溅的短光线
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 10; i++) {
        const angle = (Math.PI * 2 * i) / 10 + 0.25;
        const inner = radius * 0.72;
        const outer = inner + (10 + 16 * eased) * (i % 2 === 0 ? 1 : 0.65);
        ctx.globalAlpha = (0.65 - 0.45 * p) * (i % 2 === 0 ? 1 : 0.7);
        ctx.strokeStyle = palette[i % palette.length];
        ctx.beginPath();
        ctx.moveTo(target.x + Math.cos(angle) * inner, target.y + Math.sin(angle) * inner);
        ctx.lineTo(target.x + Math.cos(angle) * outer, target.y + Math.sin(angle) * outer);
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
}

function hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    if (clean.length !== 6) return `rgba(255, 255, 255, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function fireImpact(cast: CastState, onImpact: () => void): void {
    // 注意：completeCast 会先标记 finished 再补触发 pendingImpact，这里只防重复结算。
    if (cast.impactFired) return;
    cast.impactFired = true;
    try {
        onImpact();
    } catch (error) {
        console.error("卡牌效果结算出错", error);
    }
}

/** 结束一次施放动画：清理定时器、画布与悬浮卡，并释放交互锁。 */
function completeCast(cast: CastState, pendingImpact: (() => void) | null): void {
    if (cast.finished) return;
    cast.finished = true;
    for (const timer of cast.timers) window.clearTimeout(timer);
    cast.timers.length = 0;
    if (cast.rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(cast.rafId);
    }
    cast.rafId = null;
    if (cast.canvas !== null && cast.canvas.parentElement !== null) {
        cast.canvas.parentElement.removeChild(cast.canvas);
    }
    cast.canvas = null;
    if (activeCast === cast) activeCast = null;
    if (showcase === cast.showcase) clearShowcaseDom();
    try {
        if (pendingImpact !== null && !cast.impactFired) fireImpact(cast, pendingImpact);
    } finally {
        cast.releaseLock();
    }
}

function startFadeFallback(current: ShowcaseState, onImpact: () => void): void {
    const releaseLock = acquireInteractionLock();
    const cast: CastState = {
        releaseLock,
        rafId: null,
        timers: [],
        canvas: null,
        showcase: current,
        impactFired: false,
        finished: false,
    };
    activeCast = cast;
    current.root.classList.add("is-dissolving");
    const timer = window.setTimeout(() => {
        completeCast(cast, onImpact);
    }, REDUCED_FADE_MS);
    cast.timers.push(timer);
}

function startParticleCast(
    current: ShowcaseState,
    card: ActionCard,
    target: ScreenPoint,
    rect: DOMRect,
    onImpact: () => void
): void {
    const releaseLock = acquireInteractionLock();
    const cast: CastState = {
        releaseLock,
        rafId: null,
        timers: [],
        canvas: null,
        showcase: current,
        impactFired: false,
        finished: false,
    };
    activeCast = cast;

    current.root.classList.add("is-dissolving");

    try {
        const canvas = document.createElement("canvas");
        canvas.className = "card-cast-canvas";
        const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
        const width = Math.max(1, window.innerWidth || 1);
        const height = Math.max(1, window.innerHeight || 1);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            completeCast(cast, onImpact);
            return;
        }
        if (typeof ctx.setTransform === "function") {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        document.body.appendChild(canvas);
        cast.canvas = canvas;

        const particles = buildParticles(rect, card);
        const palette = paletteFor(card);
        const startTime = now();

        const drawFrame = () => {
            if (cast.finished) return;
            const t = now() - startTime;
            ctx.clearRect(0, 0, width, height);
            ctx.lineCap = "round";

            for (const particle of particles) {
                if (t < particle.spawnAt || t >= particle.arriveAt) continue;
                const position = particleAt(particle, t, target);
                const previous = particleAt(particle, Math.max(particle.spawnAt, t - 26), target);
                if (position === null || previous === null) continue;

                // 拖尾
                ctx.globalAlpha = position.alpha * 0.35;
                ctx.strokeStyle = particle.color;
                ctx.lineWidth = particle.radius * 1.3 * position.scale;
                ctx.beginPath();
                ctx.moveTo(previous.x, previous.y);
                ctx.lineTo(position.x, position.y);
                ctx.stroke();

                // 柔光晕 + 粒子核心
                ctx.globalAlpha = position.alpha * 0.2;
                ctx.fillStyle = particle.color;
                ctx.beginPath();
                ctx.arc(position.x, position.y, particle.radius * 2.6 * position.scale, 0, Math.PI * 2);
                ctx.fill();

                ctx.globalAlpha = position.alpha;
                ctx.beginPath();
                ctx.arc(position.x, position.y, particle.radius * position.scale, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;

            if (t >= IMPACT_MS) {
                drawImpactFlash(ctx, target, (t - IMPACT_MS) / FLASH_MS, palette);
            }

            if (t < TOTAL_MS) {
                cast.rafId = window.requestAnimationFrame(drawFrame);
            }
        };
        cast.rafId = window.requestAnimationFrame(drawFrame);

        // 用定时器而不是 rAF 驱动结算：后台标签页 rAF 暂停时，卡牌仍会按时生效。
        const impactTimer = window.setTimeout(() => fireImpact(cast, onImpact), IMPACT_MS);
        const finishTimer = window.setTimeout(() => completeCast(cast, onImpact), TOTAL_MS);
        cast.timers.push(impactTimer, finishTimer);
    } catch (error) {
        console.error("卡牌施放动画初始化失败，改为立即结算", error);
        completeCast(cast, onImpact);
    }
}

/**
 * 选定目标后的入口：先播放卡牌消散→粒子飞向目标的动画，命中时再调用 onImpact。
 *
 * @param card     正在使用的卡牌（必须与当前悬浮卡一致才会播放动画）
 * @param target   目标在视口坐标系中的位置
 * @param onImpact 粒子命中瞬间执行的结算回调
 */
export function castCardToTarget(
    card: ActionCard,
    target: ScreenPoint | null,
    onImpact: () => void
): void {
    const current = showcase;
    if (current === null || current.card !== card) {
        // AI、脚本或直接选目标：没有对应的悬浮卡，收起残留展示后同步结算。
        if (current !== null) clearShowcaseDom();
        onImpact();
        return;
    }
    if (target === null) {
        clearShowcaseDom();
        onImpact();
        return;
    }

    const rect = safeRect(current.cardElement);
    if (prefersReducedMotion() && rect !== null) {
        startFadeFallback(current, onImpact);
        return;
    }
    if (rect === null || !supportsParticleAnimation()) {
        clearShowcaseDom();
        onImpact();
        return;
    }

    startParticleCast(current, card, target, rect, onImpact);
}

/**
 * 强制取消正在进行的展示/动画（读档、悔棋、重开等世界整体还原时调用）。
 * 取消的动画不会补结算效果，但一定会释放交互锁并移除残留画布。
 */
export function cancelCardShowcaseEffects(): void {
    if (activeCast !== null) {
        completeCast(activeCast, null);
    }
    clearShowcaseDom();
}
