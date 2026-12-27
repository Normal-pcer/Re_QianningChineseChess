/**
 * 对局结算动画（终局演出）。
 *
 * 棋子阵亡触发对局结束时（turnEvents 的 onGameOver），由 ai.ts / multiplayer.ts 调用
 * playSettlementAnimation() 播放；多人对战 ?debug 调试面板里也提供预览按钮（测试功能）。
 *
 * 画面结构（整屏固定层，盖在棋盘与所有面板之上，z-index 见 style.css）：
 *   1. 墨色压场：整屏暗下并轻微虚化，只留中央一团胜方色调的暖光；
 *   2. 金芒与冲击环：旋转的放射光芒，标题落下的瞬间扩散出两圈光环；
 *   3. 结算主体：大字标题「red赢了 / black赢了」砸下，朱红「胜」印盖在标题右下角；
 *   4. 结果信息：副标题（第 N 回合 · red-master / black-master 陨落）与三格数据（回合 / 双方存活棋子）；
 *   5. 粒子：标题砸下时炸出一圈金色火星，之后整屏一直有缓慢上浮的金尘。
 *
 * 点击任意处（或按 Esc / 回车 / 空格）关闭；关闭前保持交互锁，避免误触棋盘。
 * 无头自测的假 DOM 里没有 canvas.getContext，canAnimateSettlement() 会返回 false，
 * 调用方拿到的也是 false，不会留下任何定时器或 DOM。
 */

import { acquireInteractionLock } from "./interactionLock.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import { Team } from "./team.js";
import { pieces, round } from "./world.js";

export interface SettlementAnimationOptions {
    /** 胜者阵营：Team.Red / Team.Black。 */
    victor: string;
    /** 主标题；不传时按阵营显示「red赢了 / black赢了」。 */
    title?: string;
    /** 副标题；不传时显示「第 N 回合 · red-master陨落 / black-master陨落」。 */
    subtitle?: string;
}

/** 关闭时淡出的时长（毫秒），与 style.css 的 settlement-overlay-out 对齐。 */
export const SETTLEMENT_CLOSE_DURATION_MS = 320;

/** 标题砸下的时刻（毫秒）：与 CSS 里 .settlement-title 的 animation-delay 对齐，也是火星爆发的时刻。 */
const REVEAL_DELAY_MS = 430;
/** 刚出现的短时间内不允许点击关闭，避免连点误关。 */
const CLOSE_UNLOCK_DELAY_MS = 420;
/** 数据卡片数字滚动的开始时刻与时长（与 CSS 里卡片的 animation-delay 对齐）。 */
const COUNT_DELAY_MS = 1180;
const COUNT_DURATION_MS = 640;

/** 悬浮金尘的数量上限与标题落下时爆出的火星数量。 */
const MAX_EMBERS = 64;
const INITIAL_EMBERS = 34;
const BURST_SPARKS = 170;

const TAU = Math.PI * 2;

/** 火星颜色（金 → 橙 → 红）；胜方色调的火星会按比例掺进去。 */
const SPARK_COLORS = ["#fff8e2", "#ffe6ab", "#ffcd6c", "#ffa63f", "#ff7f33"];
/** 金尘颜色（都用暖金色系，叠在暗场上更像飘浮的余烬）。 */
const EMBER_COLORS = ["#ffe7b0", "#ffcf76", "#ffb552", "#fff3d6"];
/** 胜方色调：红方偏朱红，黑方偏冷蓝。 */
const SIDE_ACCENTS: { [side: string]: string } = {
    red: "#ff6a3d",
    black: "#9db8ff",
};

const SPRITE_SIZE = 32;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);

interface Spark {
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    life: number;
    size: number;
    color: string;
    drag: number;
    gravity: number;
}

interface Ember {
    /** 生成时的横坐标；左右摆动在绘制时叠加。 */
    x: number;
    y: number;
    age: number;
    life: number;
    /** 上升速度（像素/秒）。 */
    rise: number;
    swayAmp: number;
    swaySpeed: number;
    phase: number;
    size: number;
    colorIndex: number;
    blink: number;
}

interface StatEntry {
    label: string;
    value: number;
    dot: "round" | "red" | "black";
}

/** 页面具备播放条件吗？无头自测的假 DOM 没有 canvas 2D 上下文，直接判否。 */
export function canAnimateSettlement(): boolean {
    if (isLowPerformanceMode()) return false;
    if (typeof document === "undefined" || typeof window === "undefined") return false;
    const body = document.body;
    if (!body || typeof body.appendChild !== "function") return false;
    if (typeof document.createElement !== "function") return false;
    try {
        const probe = document.createElement("canvas");
        return typeof (probe as HTMLCanvasElement).getContext === "function";
    } catch {
        return false;
    }
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (ch) => {
        switch (ch) {
            case "&":
                return "&amp;";
            case "<":
                return "&lt;";
            case ">":
                return "&gt;";
            case '"':
                return "&quot;";
            default:
                return "&#39;";
        }
    });
}

function hexToRgb(hex: string): [number, number, number] {
    const num = parseInt(hex.replace("#", ""), 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

/** 预渲染一团柔和的光点，绘制金尘时直接缩放贴上去。 */
function makeGlowSprite(hex: string): HTMLCanvasElement {
    const [r, g, b] = hexToRgb(hex);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SPRITE_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;
    const half = SPRITE_SIZE / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    gradient.addColorStop(0.2, `rgba(${r}, ${g}, ${b}, 0.88)`);
    gradient.addColorStop(0.52, `rgba(${r}, ${g}, ${b}, 0.3)`);
    gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
    return canvas;
}

/** 结算数据：当前回合、红黑双方存活棋子数。 */
function collectStats(): StatEntry[] {
    let red = 0;
    let black = 0;
    for (const piece of pieces) {
        if (piece.dead) continue;
        if (piece.team === Team.Red) red++;
        else if (piece.team === Team.Black) black++;
    }
    return [
        { label: "回合", value: round, dot: "round" },
        { label: "红方存活", value: red, dot: "red" },
        { label: "黑方存活", value: black, dot: "black" },
    ];
}

class SettlementStage {
    onClosed: (() => void) | null = null;

    private readonly layer: HTMLDivElement;
    private readonly canvas: HTMLCanvasElement;
    private readonly ctx: CanvasRenderingContext2D;
    private readonly releaseLock: () => void;
    private readonly side: string;
    private readonly sprites: HTMLCanvasElement[];
    private readonly sparks: Spark[] = [];
    private readonly embers: Ember[] = [];
    private readonly timers: number[] = [];
    private readonly statValues: HTMLElement[] = [];
    private readonly statTargets: number[] = [];

    private width = 1;
    private height = 1;
    private dpr = 1;
    private rafId: number | null = null;
    private lastTime = 0;
    private clock = 0;
    private emberTimer = 0;
    private burstFired = false;
    private closing = false;
    private destroyed = false;

    constructor(options: SettlementAnimationOptions) {
        this.side = options.victor === Team.Black ? "black" : "red";
        const sideName = this.side === "black" ? "black" : "red";
        const loserFallen = this.side === "black" ? "red-master陨落" : "black-master陨落";

        const title = options.title ?? `${sideName}赢了`;
        const roundPrefix = round > 0 ? `第 ${round} 回合 · ` : "";
        const subtitle = options.subtitle ?? `${roundPrefix}${loserFallen}`;
        const stats = collectStats();

        const statsHtml = stats
            .map(
                (stat, index) => `
                <div class="settlement-stat" style="--stat-index: ${index}">
                    <span class="settlement-stat-label"><i class="settlement-stat-dot dot-${stat.dot}"></i>${stat.label}</span>
                    <span class="settlement-stat-value">${stat.value}</span>
                </div>`
            )
            .join("");

        const layer = document.createElement("div");
        layer.id = "settlement-overlay";
        layer.className = "settlement-overlay";
        layer.dataset.victor = this.side;
        layer.innerHTML = `
            <div class="settlement-veil"></div>
            <div class="settlement-halo"></div>
            <div class="settlement-rays"></div>
            <div class="settlement-rings" aria-hidden="true">
                <span class="settlement-ring ring-1"></span>
                <span class="settlement-ring ring-2"></span>
            </div>
            <canvas class="settlement-canvas"></canvas>
            <div class="settlement-content">
                <div class="settlement-kicker">
                    <span class="settlement-rule"></span>
                    <span class="settlement-kicker-text">对局结算</span>
                    <span class="settlement-rule"></span>
                </div>
                <div class="settlement-title-wrap">
                    <div class="settlement-flash"></div>
                    <h2 class="settlement-title">${escapeHtml(title)}</h2>
                    <div class="settlement-seal"><span>胜</span></div>
                </div>
                <div class="settlement-subtitle">${escapeHtml(subtitle)}</div>
                <div class="settlement-stats">${statsHtml}</div>
                <div class="settlement-hint">点击任意处关闭</div>
            </div>
        `;

        const canvas = layer.querySelector("canvas.settlement-canvas") as HTMLCanvasElement | null;
        if (!canvas) throw new Error("settlement canvas missing");
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d context unavailable");

        this.layer = layer;
        this.canvas = canvas;
        this.ctx = ctx;

        const values = layer.querySelectorAll(".settlement-stat-value");
        for (let i = 0; i < values.length; i++) this.statValues.push(values[i] as HTMLElement);
        this.statTargets = stats.map((stat) => stat.value);

        this.sprites = EMBER_COLORS.map(makeGlowSprite);

        // 以上任何一步抛错时都还没有挂到页面 / 上锁，不会泄漏状态。
        document.body.appendChild(layer);
        this.releaseLock = acquireInteractionLock();

        layer.addEventListener("pointerdown", this.onPointerDown);
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("resize", this.onResize);
        this.resize();

        for (let i = 0; i < INITIAL_EMBERS; i++) this.spawnEmber(true);

        this.timers.push(window.setTimeout(() => this.fireBurst(), REVEAL_DELAY_MS));

        if (typeof window.requestAnimationFrame === "function") {
            this.lastTime = performance.now();
            this.rafId = window.requestAnimationFrame(this.tick);
        } else {
            // 没有 rAF 的极端环境：数据直接显示最终值，靠 CSS 完成其余演出。
            for (let i = 0; i < this.statValues.length; i++) {
                this.statValues[i].textContent = String(this.statTargets[i]);
            }
        }
    }

    /** 关闭结算画面：默认淡出后再移除；immediate 时立刻移除（用于被新的结算替换）。 */
    dismiss(immediate = false): void {
        if (this.destroyed || this.closing) return;
        this.closing = true;
        this.layer.removeEventListener("pointerdown", this.onPointerDown);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("resize", this.onResize);
        if (immediate) {
            this.cleanup();
            return;
        }
        this.layer.classList.add("closing");
        this.timers.push(
            window.setTimeout(() => this.cleanup(), SETTLEMENT_CLOSE_DURATION_MS)
        );
    }

    private cleanup(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const id of this.timers) window.clearTimeout(id);
        this.timers.length = 0;
        if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
        if (this.layer.parentElement) this.layer.parentElement.removeChild(this.layer);
        this.releaseLock();
        const callback = this.onClosed;
        this.onClosed = null;
        callback?.();
    }

    private readonly onPointerDown = (event: Event) => {
        event.preventDefault();
        if (this.clock * 1000 < CLOSE_UNLOCK_DELAY_MS) return;
        this.dismiss();
    };

    private readonly onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape" && event.key !== "Enter" && event.key !== " ") return;
        if (this.clock * 1000 < CLOSE_UNLOCK_DELAY_MS) return;
        this.dismiss();
    };

    private readonly onResize = () => {
        this.resize();
    };

    private resize(): void {
        this.width = Math.max(1, window.innerWidth || 1);
        this.height = Math.max(1, window.innerHeight || 1);
        this.dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = Math.round(this.width * this.dpr);
        this.canvas.height = Math.round(this.height * this.dpr);
    }

    /* ------------------------------ 粒子 ------------------------------ */

    private spawnEmber(spreadOverScreen: boolean): void {
        const ember: Ember = {
            x: Math.random() * this.width,
            y: spreadOverScreen
                ? this.height * (0.08 + Math.random() * 0.94)
                : this.height + 16 + Math.random() * 24,
            age: spreadOverScreen ? Math.random() * 1.6 : 0,
            life: 2.8 + Math.random() * 3.6,
            rise: 12 + Math.random() * 34,
            swayAmp: 8 + Math.random() * 24,
            swaySpeed: 0.4 + Math.random() * 1,
            phase: Math.random() * TAU,
            size: 1.4 + Math.random() * 2.6,
            colorIndex: Math.floor(Math.random() * this.sprites.length),
            blink: 1.2 + Math.random() * 2.2,
        };
        this.embers.push(ember);
    }

    /** 标题砸下的一瞬间：从标题中心向四周炸出金色火星。 */
    private fireBurst(): void {
        if (this.destroyed || this.burstFired) return;
        this.burstFired = true;

        let cx = this.width / 2;
        let cy = this.height * 0.46;
        const titleWrap = this.layer.querySelector(".settlement-title-wrap") as HTMLElement | null;
        if (titleWrap) {
            const rect = titleWrap.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                cx = rect.left + rect.width / 2;
                cy = rect.top + rect.height * 0.52;
            }
        }

        const scale = Math.min(this.width, this.height) / 900;
        const accent = SIDE_ACCENTS[this.side];
        const ellipse = 1.32;

        for (let i = 0; i < BURST_SPARKS; i++) {
            const angle = Math.random() * TAU;
            const speed = (240 + Math.pow(Math.random(), 1.7) * 1080) * scale;
            const color = i % 6 === 0 ? accent : SPARK_COLORS[Math.floor(Math.random() * SPARK_COLORS.length)];
            this.sparks.push({
                x: cx + Math.cos(angle) * 14,
                y: cy + Math.sin(angle) * 10,
                vx: Math.cos(angle) * speed * ellipse,
                vy: Math.sin(angle) * speed * 0.76,
                age: 0,
                life: 0.45 + Math.random() * 0.9,
                size: 1.5 + Math.random() * 2.6,
                color,
                drag: 1.8 + Math.random() * 1.5,
                gravity: 220 + Math.random() * 160,
            });
        }

        // 再补几缕从标题处升起的大金尘，让爆发的余韵多留一会儿。
        for (let i = 0; i < 14; i++) {
            this.embers.push({
                x: cx + (Math.random() - 0.5) * 360,
                y: cy + (Math.random() - 0.5) * 90,
                age: 0,
                life: 2.6 + Math.random() * 2.4,
                rise: 24 + Math.random() * 46,
                swayAmp: 10 + Math.random() * 26,
                swaySpeed: 0.5 + Math.random() * 1.1,
                phase: Math.random() * TAU,
                size: 2 + Math.random() * 3,
                colorIndex: Math.floor(Math.random() * this.sprites.length),
                blink: 1.4 + Math.random() * 2,
            });
        }
    }

    private updateSparks(dt: number): void {
        for (let i = this.sparks.length - 1; i >= 0; i--) {
            const spark = this.sparks[i];
            spark.age += dt;
            if (spark.age >= spark.life) {
                this.sparks.splice(i, 1);
                continue;
            }
            const damping = Math.exp(-spark.drag * dt);
            spark.vx *= damping;
            spark.vy = spark.vy * damping + spark.gravity * dt;
            spark.x += spark.vx * dt;
            spark.y += spark.vy * dt;
        }
    }

    private updateEmbers(dt: number): void {
        for (let i = this.embers.length - 1; i >= 0; i--) {
            const ember = this.embers[i];
            ember.age += dt;
            ember.y -= ember.rise * dt;
            if (ember.age >= ember.life || ember.y < -40) this.embers.splice(i, 1);
        }
        this.emberTimer -= dt;
        while (this.emberTimer <= 0) {
            if (this.embers.length < MAX_EMBERS) this.spawnEmber(false);
            this.emberTimer += 0.045 + Math.random() * 0.06;
        }
    }

    private updateStatCounters(): void {
        const progress = easeOutCubic(
            (this.clock * 1000 - COUNT_DELAY_MS) / COUNT_DURATION_MS
        );
        for (let i = 0; i < this.statValues.length; i++) {
            const text = String(Math.round(this.statTargets[i] * progress));
            if (this.statValues[i].textContent !== text) this.statValues[i].textContent = text;
        }
    }

    private draw(): void {
        const ctx = this.ctx;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, this.width, this.height);
        ctx.globalCompositeOperation = "lighter";

        // 金尘
        for (const ember of this.embers) {
            const fadeIn = Math.min(1, ember.age / 0.6);
            const fadeOut = Math.min(1, (ember.life - ember.age) / 1.2);
            const blink = 0.55 + 0.45 * Math.sin(ember.age * ember.blink + ember.phase);
            const alpha = clamp01(fadeIn * fadeOut * blink);
            if (alpha <= 0.01) continue;
            const x = ember.x + Math.sin(ember.age * ember.swaySpeed + ember.phase) * ember.swayAmp;
            ctx.globalAlpha = alpha;
            ctx.drawImage(
                this.sprites[ember.colorIndex],
                x - ember.size,
                ember.y - ember.size,
                ember.size * 2,
                ember.size * 2
            );
        }

        // 火星（沿速度方向拉出短拖尾）
        ctx.lineCap = "round";
        for (const spark of this.sparks) {
            const t = spark.age / spark.life;
            const alpha = t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88;
            ctx.globalAlpha = clamp01(alpha) * 0.92;
            ctx.strokeStyle = spark.color;
            ctx.lineWidth = Math.max(0.6, spark.size * (1 - t * 0.65));
            ctx.beginPath();
            ctx.moveTo(spark.x - spark.vx * 0.035, spark.y - spark.vy * 0.035);
            ctx.lineTo(spark.x, spark.y);
            ctx.stroke();
        }

        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
    }

    private readonly tick = (now: number) => {
        if (this.destroyed) return;
        const dt = Math.min(Math.max((now - this.lastTime) / 1000, 0), 0.05);
        this.lastTime = now;
        this.clock += dt;
        if (this.burstFired) this.updateSparks(dt);
        this.updateEmbers(dt);
        this.updateStatCounters();
        this.draw();
        this.rafId = window.requestAnimationFrame(this.tick);
    };
}

let activeStage: SettlementStage | null = null;

/** 当前是否正在显示结算画面。 */
export function isSettlementPlaying(): boolean {
    return activeStage !== null;
}

/** 关闭正在显示的结算画面；immediate=true 时不做淡出直接移除。 */
export function dismissSettlementAnimation(immediate = false): void {
    activeStage?.dismiss(immediate);
}

/**
 * 播放对局结算动画。
 * @returns 是否真的播放了；无头自测的假 DOM / 缺少 canvas 时返回 false，不产生任何副作用。
 */
export function playSettlementAnimation(options: SettlementAnimationOptions): boolean {
    if (!canAnimateSettlement()) return false;
    if (activeStage !== null) activeStage.dismiss(true);

    let stage: SettlementStage;
    try {
        stage = new SettlementStage(options);
    } catch {
        return false;
    }
    activeStage = stage;
    stage.onClosed = () => {
        if (activeStage === stage) activeStage = null;
    };
    return true;
}
