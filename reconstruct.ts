/**
 * 「重构」：牺牲当前选中的技能卡，重新随机抽取四种不同卡牌并四选一，选完后结束本回合。
 *
 * 流程与规则：
 * 1. 入口：悬浮大卡下方的「点击此处重构」（背景渐变黑、文字慢闪烁）。
 * 2. 点击入口立即：
 *    - 静默终止正在进行的卡牌选目标（不触发 oncancel 的退卡返还，牺牲已确定的卡）；
 *    - 从手牌中确认移除该卡（手动流程第二次点击时已从手牌移除，这里兜底引用查找）；
 *    - 持有交互锁直到四选一完成——期间不能操作棋盘/手牌/按钮，也不能通过背景、Esc 或关闭按钮取消。
 * 3. 演出：大卡逐渐消散为大量粒子，粒子分成四团分别聚拢到 2×2 四个位置，
 *    随后以 2×2 排布浮现四张「大卡」样式的卡牌（与悬浮大卡相同的 `.card-showcase-card`）。
 *    低性能模式 / 减少动态效果 / 无 canvas 环境直接跳过粒子演出，立即出现四张卡。
 * 4. 提示「选择「重构」的产物。」；从常规卡池（权重 > 0）按权重抽 4 张互不重复的卡牌，
 *    且保证四张卡效果各不相同、也不存在与牺牲卡效果相同的卡。
 *    必须点击其中一张才能结束：把所选卡加入手牌，记录轨迹后调用一次 nextRound() 结束本回合。
 */

import { ActionCard, createActionCard } from "./actionCard.js";
import {
    buildShowcaseCard,
    hideCardShowcase,
    paletteFor,
    setCardReconstructHandler,
} from "./cardShowcase.js";
import { effectKeyOfCard, rollDistinctCardIds } from "./cardLooting.js";
import { acquireInteractionLock } from "./interactionLock.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import { getCurrentTeam, nextRound, round } from "./round.js";
import {
    cancelCurrentSelectionSilently,
    mainSelection,
    setCurrentSelection,
} from "./selection.js";
import { isScriptedInputBlocked, recordTrajectoryAction } from "./ruleHooks.js";
import { getPlayerFromTeam } from "./team.js";
import { isGameOver } from "./turnEvents.js";
import { onWorldRestored } from "./world.js";

export const RECONSTRUCT_ENTRY_TEXT = "点击此处重构";
export const RECONSTRUCT_PROMPT_TEXT = "选择「重构」的产物。";
/** 重构供选择的产物数量：2×2 排布的四张卡。 */
export const RECONSTRUCT_OPTION_COUNT = 4;

/** 粒子消散 → 分四团 → 浮现四张卡的总时长（毫秒）。 */
const REVEAL_MS = 1080;
const BURST_END_MS = 320;
const SOURCE_FADE_MS = 560;
const PARTICLE_TOTAL = 168;
/** 选完后高亮确认再推进回合的短延迟（无动画降级路径下为 0，立即结算）。 */
const PICK_CONFIRM_MS = 240;

type ReconstructPhase = "dissolving" | "choosing" | "finishing";

interface ReconstructParticle {
    group: number;
    spawnAt: number;
    x: number;
    y: number;
    bx: number;
    by: number;
    tx: number;
    ty: number;
    arriveAt: number;
    curve: number;
    radius: number;
    color: string;
    alpha: number;
}

interface ReconstructState {
    sourceCard: ActionCard;
    options: ActionCard[];
    team: string;
    salt: string;
    phase: ReconstructPhase;
    releaseLock: () => void;
    overlay: HTMLElement;
    promptEl: HTMLElement;
    choicesEl: HTMLElement;
    sourceEl: HTMLElement | null;
    choiceElements: HTMLElement[];
    canvas: HTMLCanvasElement | null;
    rafId: number | null;
    timers: number[];
    finished: boolean;
}

let active: ReconstructState | null = null;

/* ------------------------------ 小工具 ------------------------------ */

function createElement(tag: string, className: string, text?: string): HTMLElement {
    const el = document.createElement(tag);
    if (className.length > 0) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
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

function canAnimateReconstruct(): boolean {
    if (isLowPerformanceMode() || prefersReducedMotion()) return false;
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

function safeRect(element: HTMLElement | null): { left: number; top: number; width: number; height: number } | null {
    if (element === null || typeof element.getBoundingClientRect !== "function") return null;
    const rect = element.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** 2×2 四张大卡与粒子四团共用的中心位置（像素），顺序为左上、右上、左下、右下。 */
function clusterCenters(): Array<{ x: number; y: number }> {
    const width = (typeof window !== "undefined" && window.innerWidth) || 1200;
    const height = (typeof window !== "undefined" && window.innerHeight) || 800;
    // 与 CSS 中 .reconstruct-choices 的 2×2 网格保持一致：卡宽 25vh、卡高 35vh、列距 2.4vh、行距 2vh。
    const cardWidth = Math.max(36, height * 0.25);
    const cardHeight = Math.max(40, height * 0.35);
    const gapX = height * 0.024;
    const gapY = height * 0.02;
    const cx = width / 2;
    const cy = height * 0.534; // 提示文字在网格上方，整体居中后网格中心略低于视口中心
    const dx = (cardWidth + gapX) / 2;
    const dy = (cardHeight + gapY) / 2;
    return [
        { x: cx - dx, y: cy - dy },
        { x: cx + dx, y: cy - dy },
        { x: cx - dx, y: cy + dy },
        { x: cx + dx, y: cy + dy },
    ];
}

/* ------------------------------ 卡牌元素 ------------------------------ */

/**
 * 与悬浮大卡完全一致的结构（标题 + 完整效果描述 + 卡牌故事），
 * 追加 reconstruct-product-card 类以套用 2×2 排布与可点击交互样式。
 */
function buildProductCardElement(card: ActionCard): HTMLElement {
    const frame = buildShowcaseCard(card);
    frame.classList.add("reconstruct-product-card");
    return frame;
}

/* ------------------------------ 粒子分四团 ------------------------------ */

function buildReconstructParticles(
    rect: { left: number; top: number; width: number; height: number },
    card: ActionCard
): ReconstructParticle[] {
    const palette = paletteFor(card);
    const centers = clusterCenters();
    const sizeScale = Math.max(1, Math.min(2, ((typeof window !== "undefined" && window.innerHeight) || 900) / 900));
    const burstRadius = Math.max(12, rect.width * 0.22);
    const clusterSpread = Math.max(16, Math.min(38, rect.width * 0.22));
    const particles: ReconstructParticle[] = [];

    for (let i = 0; i < PARTICLE_TOTAL; i++) {
        const group = i % RECONSTRUCT_OPTION_COUNT;
        const center = centers[group];
        const spawnAt = (i / PARTICLE_TOTAL) * 220 + Math.random() * 20;
        const angle = Math.random() * Math.PI * 2;
        const burstDist = (0.35 + Math.random() * 0.85) * burstRadius;
        const clusterAngle = Math.random() * Math.PI * 2;
        const clusterDist = Math.sqrt(Math.random()) * clusterSpread;
        const x = rect.left + rect.width * (0.06 + Math.random() * 0.88);
        const y = rect.top + rect.height * (0.05 + Math.random() * 0.9);
        particles.push({
            group,
            spawnAt,
            x,
            y,
            bx: x + Math.cos(angle) * burstDist,
            by: y + Math.sin(angle) * burstDist,
            tx: center.x + Math.cos(clusterAngle) * clusterDist,
            ty: center.y + Math.sin(clusterAngle) * clusterDist * 1.15,
            arriveAt: REVEAL_MS - 70 + Math.random() * 50,
            curve: (Math.random() - 0.5) * 56,
            radius: (1.5 + Math.random() * 2.3) * sizeScale,
            color: palette[i % palette.length],
            alpha: 0.76 + Math.random() * 0.24,
        });
    }
    return particles;
}

function drawReconstructFrame(
    ctx: CanvasRenderingContext2D,
    particles: ReconstructParticle[],
    width: number,
    height: number,
    t: number,
    sourceEl: HTMLElement | null
): void {
    ctx.clearRect(0, 0, width, height);

    if (sourceEl) {
        const fade = 1 - clamp01(t / SOURCE_FADE_MS);
        sourceEl.style.opacity = String(fade);
        sourceEl.style.filter = `blur(${((1 - fade) * 7).toFixed(2)}px)`;
    }

    for (const p of particles) {
        if (t < p.spawnAt) continue;
        let px = p.x;
        let py = p.y;
        let alpha = p.alpha;
        let scale = 1;

        if (t <= BURST_END_MS) {
            const u = clamp01((t - p.spawnAt) / Math.max(1, BURST_END_MS - p.spawnAt));
            const eased = 1 - Math.pow(1 - u, 2.2);
            px = lerp(p.x, p.bx, eased);
            py = lerp(p.y, p.by, eased);
            alpha = p.alpha * Math.min(1, (t - p.spawnAt) / 80);
        } else {
            const u = clamp01((t - BURST_END_MS) / Math.max(1, p.arriveAt - BURST_END_MS));
            // 先慢后快聚向所属团中心，临近到位时平滑落定。
            const eased = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
            const dx = p.tx - p.bx;
            const dy = p.ty - p.by;
            const len = Math.hypot(dx, dy) || 1;
            const lateral = Math.sin(Math.PI * eased) * p.curve;
            px = p.bx + dx * eased + (-dy / len) * lateral;
            py = p.by + dy * eased + (dx / len) * lateral;
            if (t > p.arriveAt) {
                const hover = Math.sin((t - p.arriveAt) * 0.02 + p.group * 1.3) * 2.2;
                px += hover;
                py -= hover;
            }
            alpha = p.alpha * (1 - 0.15 * u);
        }

        ctx.globalAlpha = alpha * 0.28;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(px, py, p.radius * 2.5 * scale, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(px, py, p.radius * scale, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.globalAlpha = 1;
}

/* ------------------------------ 四选一与收尾 ------------------------------ */

function enterChoosingPhase(st: ReconstructState): void {
    if (active !== st || st.finished || st.phase !== "dissolving") return;
    st.phase = "choosing";

    if (st.canvas !== null && st.canvas.parentElement !== null) {
        st.canvas.parentElement.removeChild(st.canvas);
    }
    st.canvas = null;
    if (st.sourceEl !== null && st.sourceEl.parentElement !== null) {
        st.sourceEl.parentElement.removeChild(st.sourceEl);
    }
    st.sourceEl = null;
    st.overlay.classList.remove("is-dissolving");
    st.overlay.classList.add("is-choosing");

    st.promptEl.textContent = RECONSTRUCT_PROMPT_TEXT;
    st.promptEl.style.display = "block";
    st.choicesEl.style.display = "grid";

    st.choiceElements = [];
    st.options.forEach((card, index) => {
        const cardEl = buildProductCardElement(card);
        if (typeof cardEl.setAttribute === "function") {
            cardEl.setAttribute("role", "button");
            cardEl.setAttribute("data-card-id", card.id);
            cardEl.setAttribute("data-choice-index", String(index));
        }
        cardEl.addEventListener("click", (event: Event) => {
            event.stopPropagation?.();
            chooseReconstructProduct(index);
        });
        st.choicesEl.appendChild(cardEl);
        st.choiceElements.push(cardEl);
    });

    // 强制回到主选择器，避免底层残留选目标状态。
    setCurrentSelection(mainSelection);
}

export function chooseReconstructProduct(index: number): boolean {
    const st = active;
    if (st === null || st.finished || st.phase !== "choosing") return false;
    const chosen = st.options[index];
    if (!chosen) return false;

    st.phase = "finishing";
    st.overlay.classList.add("is-finishing");
    st.choiceElements.forEach((el, i) => {
        el.classList.toggle("is-chosen", i === index);
        el.classList.toggle("is-unpicked", i !== index);
    });

    const delay = st.overlay.classList.contains("reconstruct-animated") ? PICK_CONFIRM_MS : 0;
    const timer = window.setTimeout(() => finishReconstruct(st, index), delay);
    st.timers.push(timer);
    return true;
}

function finishReconstruct(st: ReconstructState, chosenIndex: number | null): void {
    if (st.finished) return;
    st.finished = true;
    for (const timer of st.timers) window.clearTimeout(timer);
    st.timers.length = 0;
    if (st.rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(st.rafId);
    }
    st.rafId = null;

    if (st.overlay.parentElement !== null) {
        st.overlay.parentElement.removeChild(st.overlay);
    }
    if (active === st) active = null;

    try {
        if (chosenIndex !== null) {
            const chosen = st.options[chosenIndex];
            const player = getPlayerFromTeam(st.team);
            // 进入四选一时该卡已从手牌移除（手牌至多多少于上限 1 张），此处加入产物不会超上限。
            player.actionCards.push(createActionCard(chosen.id));
            recordTrajectoryAction({
                kind: "reconstruct",
                sacrificedCardId: st.sourceCard.id,
                chosenCardId: chosen.id,
            });
            // 结束本回合：规则、存档与双方手牌渲染都由 nextRound 统一处理。
            nextRound();
        }
    } finally {
        st.releaseLock();
    }
}

/** 外部世界整体还原（读档/悔棋等）或测试清理：移除界面、释放锁，不发卡也不推进回合。 */
export function cancelReconstructEffects(): void {
    const st = active;
    if (st === null) return;
    st.finished = true;
    for (const timer of st.timers) window.clearTimeout(timer);
    st.timers.length = 0;
    if (st.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(st.rafId);
    }
    st.rafId = null;
    if (st.overlay.parentElement !== null) {
        st.overlay.parentElement.removeChild(st.overlay);
    }
    active = null;
    st.releaseLock();
}

export function isReconstructActive(): boolean {
    return active !== null && !active.finished;
}

/* ------------------------------ 入口 ------------------------------ */

/**
 * 牺牲指定卡牌并开始「重构」四选一。
 * 返回 false 表示当前不可发起（已在重构中、追忆脚本锁输入、游戏已结束或无 document）。
 */
export function startReconstruct(sourceCard: ActionCard, sourceRect?: { left: number; top: number; width: number; height: number } | null): boolean {
    if (active !== null || sourceCard === null || sourceCard === undefined) return false;
    if (typeof document === "undefined" || typeof window === "undefined") return false;
    if (isGameOver() || isScriptedInputBlocked()) return false;

    // 先取得交互锁：后续任何界面重绘、规则变化都不会放进手动操作。
    const releaseLock = acquireInteractionLock();
    const team = getCurrentTeam();

    // 静默终止选目标（不触发 oncancel 的 returnCardById 退卡），收起旧悬浮大卡。
    cancelCurrentSelectionSilently();
    try {
        hideCardShowcase();
    } catch {
        // ignore
    }

    // 确保这张卡被牺牲（手动流程第二次点击时已 splice，这里兜底处理仍在手牌中的引用）。
    const player = getPlayerFromTeam(team);
    const handIndex = player.actionCards.indexOf(sourceCard);
    if (handIndex >= 0) player.actionCards.splice(handIndex, 1);
    try {
        player.showActionCards();
    } catch {
        // 无界面环境下忽略手牌渲染。
    }
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && typeof activeEl.blur === "function") {
        activeEl.blur();
    }

    // 抽 4 张效果互不相同的常规卡，并排除与牺牲卡效果相同的卡。
    const ids = rollDistinctCardIds(
        RECONSTRUCT_OPTION_COUNT,
        `reconstruct:${sourceCard.id}:${round}`,
        effectKeyOfCard(sourceCard.id)
    );
    const options = ids.map((id) => createActionCard(id));

    const overlay = createElement("div", "reconstruct-overlay");
    overlay.classList.add("is-dissolving");
    overlay.addEventListener("click", (event: Event) => {
        // 背景与空白区域点击一律不取消：必须选一张产物。
        if (event.target === overlay) {
            event.preventDefault?.();
        }
    });
    overlay.addEventListener("contextmenu", (event: Event) => {
        event.preventDefault?.();
    });

    const promptEl = createElement("div", "reconstruct-prompt", RECONSTRUCT_PROMPT_TEXT);
    promptEl.style.display = "none";
    const choicesEl = createElement("div", "reconstruct-choices");
    choicesEl.style.display = "none";
    overlay.appendChild(promptEl);
    overlay.appendChild(choicesEl);
    document.body.appendChild(overlay);

    const st: ReconstructState = {
        sourceCard,
        options,
        team,
        salt: `reconstruct:${sourceCard.id}:${round}`,
        phase: "dissolving",
        releaseLock,
        overlay,
        promptEl,
        choicesEl,
        sourceEl: null,
        choiceElements: [],
        canvas: null,
        rafId: null,
        timers: [],
        finished: false,
    };
    active = st;

    if (!canAnimateReconstruct()) {
        enterChoosingPhase(st);
        return true;
    }

    try {
        overlay.classList.add("reconstruct-animated");
        // 触发背景「渐变黑」CSS 过渡。
        void overlay.offsetWidth;
        overlay.classList.add("is-shown");

        const fallbackRect = {
            left: (window.innerWidth || 1200) / 2 - ((window.innerHeight || 800) * 0.09) * 1.4,
            top: (window.innerHeight || 800) * 0.5 - ((window.innerHeight || 800) * 0.12) * 1.2,
            width: ((window.innerHeight || 800) * 0.09) * 2.8,
            height: ((window.innerHeight || 800) * 0.12) * 2.4,
        };
        const rect = sourceRect ?? fallbackRect;

        const sourceClone = buildShowcaseCard(sourceCard);
        sourceClone.classList.add("reconstruct-source-card");
        sourceClone.style.position = "fixed";
        sourceClone.style.left = `${rect.left}px`;
        sourceClone.style.top = `${rect.top}px`;
        sourceClone.style.width = `${rect.width}px`;
        sourceClone.style.height = `${rect.height}px`;
        sourceClone.style.margin = "0";
        sourceClone.style.maxHeight = "none";
        sourceClone.style.pointerEvents = "none";
        overlay.appendChild(sourceClone);
        st.sourceEl = sourceClone;

        const canvas = document.createElement("canvas");
        canvas.className = "reconstruct-particles-canvas";
        const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
        const width = window.innerWidth || 1200;
        const height = window.innerHeight || 800;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        overlay.appendChild(canvas);
        st.canvas = canvas;

        const ctx = canvas.getContext("2d");
        if (!ctx) {
            enterChoosingPhase(st);
            return true;
        }
        if (typeof ctx.setTransform === "function") {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        const particles = buildReconstructParticles(rect, sourceCard);
        const startTime = now();
        const drawLoop = () => {
            if (st.finished || st.phase !== "dissolving") return;
            drawReconstructFrame(ctx, particles, width, height, now() - startTime, st.sourceEl);
            if (now() - startTime < REVEAL_MS) {
                st.rafId = window.requestAnimationFrame(drawLoop);
            }
        };
        st.rafId = window.requestAnimationFrame(drawLoop);

        // 用定时器驱动四张卡浮现：后台标签页 rAF 暂停时也会准时进入四选一。
        const revealTimer = window.setTimeout(() => enterChoosingPhase(st), REVEAL_MS);
        st.timers.push(revealTimer);
    } catch (error) {
        console.error("重构动画初始化失败，改为直接显示四张候选卡", error);
        enterChoosingPhase(st);
    }
    return true;
}

// 世界被整体还原（读档/悔棋）时，安全清理重构界面与锁。
onWorldRestored(() => {
    cancelReconstructEffects();
});

// 向悬浮大卡注册「点击此处重构」回调。
setCardReconstructHandler((card: ActionCard) => {
    startReconstruct(card);
});
