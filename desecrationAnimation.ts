/**
 * 「渎死之人」浴火演出的粒子特效。
 *
 * 规则在 desecration.ts 里同步算完，这里只负责把整条复苏链路演出来：
 *   1. 需要驱逐时：旧位置淡出、新位置淡入，共 0.3 秒；
 *   2. 第一次复苏（选中格点）：周围的生之粒子汇聚成一个明确的圆环并绕圈，
 *      约 2 秒后火焰绕格点扫过、飘出伤害数字，然后淡入复苏的棋子；
 *   3. 若「渎死」同时触发了第二个复苏：在第二个棋子的出生点周围，用更小的范围
 *      重复生之粒子汇聚 / 绕圈，然后淡入该棋子。
 *
 * 粒子画面用两块叠加的 canvas 绘制：
 *   - 生之粒子用清除重绘（无拖尾，强调清晰的圆环与绕圈）；
 *   - 火焰用 destination-out 渐隐形成拖尾，与参考实现一致。
 */

import { showDamageNumberAt } from "./damage.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import { acquireInteractionLock } from "./interactionLock.js";
import type { Piece } from "./piece.js";
import { Position } from "./position.js";

export interface ScreenPoint {
    x: number;
    y: number;
}

export interface BathOfFireExpel {
    piece: Piece;
    from: ScreenPoint;
    to: ScreenPoint;
}

export interface BathOfFireHit {
    x: number;
    y: number;
    amount: number;
}

export interface BathOfFireFire {
    center: ScreenPoint;
    targets: BathOfFireHit[];
}

export interface BathOfFireRevive {
    piece: Piece;
    spot: ScreenPoint;
}

export interface BathOfFireAnimationResult {
    expel: BathOfFireExpel | null;
    fire: BathOfFireFire | null;
    firstRevive: BathOfFireRevive | null;
    secondRevive: BathOfFireRevive | null;
}

/** 页面具备演出条件吗？无头自测里没有真正的棋盘，直接跳过。 */
export function canPlayDesecrationAnimation(): boolean {
    if (isLowPerformanceMode()) return false;
    if (typeof document === "undefined") return false;
    if (typeof window === "undefined") return false;
    return (
        document.getElementById("gameboard") !== null &&
        document.getElementById("effects") !== null
    );
}

/* ============================== 时间常量 ============================== */

const EXPEL_FADE_OUT = 150;
const EXPEL_FADE_IN = 150;
/** 第一次复苏前生之粒子汇聚 + 绕圈的时长。 */
const FIRST_LIFE_LEAD = 2000;
/** 火焰绕一圈并收尾的时长。 */
const FIRE_DURATION_MS = 1300;
/** 第二次（渎死连锁）复苏前生之粒子阶段时长。 */
const SECOND_LIFE_LEAD = 1550;
/** 复苏棋子淡入时长（与 CSS 动画对应）。 */
const REVEAL_DURATION_MS = 320;

const TAU = Math.PI * 2;
const FIRE_TURN_SECONDS = 1.05;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/* ============================== 颜色与贴图 ============================== */

type Rgb = [number, number, number];

/** 生之印色调：亮薄荷白 → 翠绿 → 生之印深绿（#2f5d50 / #dff3e8）。 */
const LIFE_COLORS: Rgb[] = [
    [238, 255, 246],
    [166, 255, 216],
    [96, 238, 178],
    [64, 176, 136],
];

/** 火焰颜色：亮黄 → 橙 → 红 → 深红（与参考一致，去掉过曝白高光）。 */
const FIRE_COLORS: Rgb[] = [
    [255, 228, 118],
    [255, 212, 82],
    [255, 190, 44],
    [255, 162, 22],
    [255, 130, 12],
    [246, 98, 8],
    [224, 68, 8],
    [190, 42, 8],
    [150, 24, 8],
    [104, 12, 8],
    [58, 5, 6],
];

const SPRITE_SIZE = 64;

function makeSprite(rgb: Rgb): HTMLCanvasElement {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = SPRITE_SIZE;
    const ctx = sprite.getContext("2d");
    if (!ctx) return sprite;
    const half = SPRITE_SIZE / 2;
    const [r, g, b] = rgb;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, `rgba(${r},${g},${b},1)`);
    gradient.addColorStop(0.28, `rgba(${r},${g},${b},0.62)`);
    gradient.addColorStop(0.58, `rgba(${r},${g},${b},0.2)`);
    gradient.addColorStop(0.82, `rgba(${r},${g},${b},0.05)`);
    gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
    return sprite;
}

/* ============================== 数学工具 ============================== */

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function clamp01(value: number): number {
    return clamp(value, 0, 1);
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function smoothstep(t: number): number {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
}

function easeOutCubic(t: number): number {
    const x = clamp01(t);
    return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t: number): number {
    const x = clamp01(t);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function measureCellSize(): number {
    try {
        const a = new Position(0, 0, true).screenX;
        const b = new Position(1, 0, true).screenX;
        const size = Math.abs(b - a);
        if (Number.isFinite(size) && size > 0) return size;
    } catch {
        // ignore
    }
    return 84;
}

/* ============================== 粒子数据结构 ============================== */

interface LifeParticle {
    angle0: number;
    radius0: number;
    jitter: number;
    size: number;
    baseAlpha: number;
    orbitSpeed: number;
    delay: number;
    spriteIndex: number;
    radialPhase: number;
    radialSpeed: number;
}

interface LifeRingEffect {
    cx: number;
    cy: number;
    ringRadius: number;
    particles: LifeParticle[];
    start: number;
    appear: number;
    converge: number;
    end: number;
    fadeOut: number;
}

interface FireParticle {
    u: number;
    flow: number;
    rad: number;
    size: number;
    wob: number;
    wobSpeed: number;
}

interface FireHitState {
    x: number;
    y: number;
    amount: number;
    hitTime: number;
    fired: boolean;
}

interface Spark {
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    life: number;
    size: number;
    spriteIndex: number;
}

interface FireEffect {
    cx: number;
    cy: number;
    radius: number;
    particles: FireParticle[];
    hits: FireHitState[];
    sparks: Spark[];
    start: number;
    duration: number;
}

/* ============================== 粒子生成 ============================== */

function createLifeParticles(
    count: number,
    spawnRadius: number,
    ringRadius: number,
    cell: number
): LifeParticle[] {
    const particles: LifeParticle[] = [];
    for (let i = 0; i < count; i++) {
        const radius0 = spawnRadius * (0.28 + 0.72 * Math.sqrt(Math.random()));
        const sizeFactor = cell / 100;
        particles.push({
            angle0: Math.random() * TAU,
            radius0,
            jitter: (Math.random() - 0.5) * ringRadius * 0.14,
            size: (4.0 + Math.random() * 4.6) * sizeFactor,
            baseAlpha: 0.78 + Math.random() * 0.22,
            orbitSpeed: (2.15 + Math.random() * 0.9) * (Math.random() < 0.12 ? 0.6 : 1),
            delay: Math.random() * 0.16,
            spriteIndex:
                Math.random() < 0.38
                    ? 0
                    : Math.random() < 0.68
                      ? 1
                      : Math.random() < 0.9
                        ? 2
                        : 3,
            radialPhase: Math.random() * TAU,
            radialSpeed: 2.4 + Math.random() * 3.2,
        });
    }
    return particles;
}

function createFireParticles(count: number): FireParticle[] {
    const particles: FireParticle[] = [];
    for (let i = 0; i < count; i++) {
        particles.push({
            u: Math.random(),
            flow: 0.55 + Math.random() * 1.25,
            rad: Math.random() * 2 - 1,
            size: 0.55 + Math.random() * 1.0,
            wob: Math.random() * TAU,
            wobSpeed: 3 + Math.random() * 9,
        });
    }
    return particles;
}

/* ============================== 舞台 ============================== */

class FxStage {
    readonly layer: HTMLElement;
    private readonly lifeCanvas: HTMLCanvasElement;
    private readonly fireCanvas: HTMLCanvasElement;
    private readonly lifeCtx: CanvasRenderingContext2D;
    private readonly fireCtx: CanvasRenderingContext2D;
    private readonly lifeSprites: HTMLCanvasElement[];
    private readonly fireSprites: HTMLCanvasElement[];
    private width = 1;
    private height = 1;
    private dpr = 1;
    private clock = 0;
    private lastTime = 0;
    private rafId: number | null = null;
    private destroyed = false;
    private readonly lifeEffects: LifeRingEffect[] = [];
    private readonly fireEffects: FireEffect[] = [];

    static create(host: HTMLElement): FxStage | null {
        try {
            return new FxStage(host);
        } catch {
            return null;
        }
    }

    private constructor(host: HTMLElement) {
        this.layer = document.createElement("div");
        this.layer.className = "desecration-fx";

        this.lifeCanvas = document.createElement("canvas");
        this.lifeCanvas.className = "desecration-fx-canvas desecration-fx-life";
        this.fireCanvas = document.createElement("canvas");
        this.fireCanvas.className = "desecration-fx-canvas desecration-fx-fire";
        this.layer.appendChild(this.lifeCanvas);
        this.layer.appendChild(this.fireCanvas);

        const lifeCtx = this.lifeCanvas.getContext("2d");
        const fireCtx = this.fireCanvas.getContext("2d");
        if (!lifeCtx || !fireCtx) throw new Error("canvas 2d context unavailable");
        this.lifeCtx = lifeCtx;
        this.fireCtx = fireCtx;
        host.appendChild(this.layer);

        this.lifeSprites = LIFE_COLORS.map(makeSprite);
        this.fireSprites = FIRE_COLORS.map(makeSprite);

        this.resize(host);
        this.lastTime = typeof performance !== "undefined" ? performance.now() : Date.now();
        this.rafId = window.requestAnimationFrame(this.tick);
    }

    private resize(host: HTMLElement) {
        this.width = Math.max(1, host.clientWidth || window.innerWidth);
        this.height = Math.max(1, host.clientHeight || window.innerHeight);
        this.dpr = Math.min(window.devicePixelRatio || 1, 2);
        for (const [canvas, ctx] of [
            [this.lifeCanvas, this.lifeCtx],
            [this.fireCanvas, this.fireCtx],
        ] as Array<[HTMLCanvasElement, CanvasRenderingContext2D]>) {
            canvas.width = Math.round(this.width * this.dpr);
            canvas.height = Math.round(this.height * this.dpr);
            ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        }
    }

    addLifeRing(
        center: ScreenPoint,
        spawnRadius: number,
        ringRadius: number,
        count: number,
        cell: number,
        leadSeconds: number,
        appear: number,
        converge: number,
        fadeOut: number
    ) {
        this.lifeEffects.push({
            cx: center.x,
            cy: center.y,
            ringRadius,
            particles: createLifeParticles(count, spawnRadius, ringRadius, cell),
            start: this.clock,
            appear,
            converge,
            end: leadSeconds + fadeOut,
            fadeOut,
        });
    }

    addFire(center: ScreenPoint, radius: number, targets: BathOfFireHit[]) {
        const hits: FireHitState[] = targets.map((target) => {
            const angle = Math.atan2(target.y - center.y, target.x - center.x);
            // 火头从正上方开始逆时针旋转，求火头扫过目标角度的时间
            const d = (((-Math.PI / 2 - angle) % TAU) + TAU) % TAU;
            const hitTime = clamp(d / TAU, 0.05, 0.95) * FIRE_TURN_SECONDS;
            return { x: target.x, y: target.y, amount: target.amount, hitTime, fired: false };
        });
        this.fireEffects.push({
            cx: center.x,
            cy: center.y,
            radius,
            particles: createFireParticles(280),
            hits,
            sparks: [],
            start: this.clock,
            duration: FIRE_DURATION_MS / 1000,
        });
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
        if (this.layer.parentElement) this.layer.parentElement.removeChild(this.layer);
    }

    private tick = (now: number) => {
        if (this.destroyed) return;
        const dt = Math.min((now - this.lastTime) / 1000, 0.05);
        this.lastTime = now;
        this.clock += dt;
        this.drawLife();
        this.drawFire(dt);
        if (!this.destroyed) this.rafId = window.requestAnimationFrame(this.tick);
    };

    private drawLife() {
        const ctx = this.lifeCtx;
        ctx.clearRect(0, 0, this.width, this.height);
        if (this.lifeEffects.length === 0) return;

        ctx.save();
        ctx.globalCompositeOperation = "lighter";

        for (let i = this.lifeEffects.length - 1; i >= 0; i--) {
            const fx = this.lifeEffects[i];
            const t = this.clock - fx.start;
            if (t > fx.end + 0.1) {
                this.lifeEffects.splice(i, 1);
                continue;
            }
            if (t <= 0) continue;

            const master = smoothstep(t / 0.08) * clamp01((fx.end - t) / fx.fadeOut);
            if (master <= 0.003) continue;

            // 汇聚完成后画出清晰的圆环，强化「明确的圆形」
            const ringStart = fx.appear + fx.converge - 0.08;
            const ringAlpha = smoothstep((t - ringStart) / 0.35) * master;
            if (ringAlpha > 0.01) {
                ctx.save();
                ctx.strokeStyle = `rgba(170, 255, 220, ${0.52 * ringAlpha})`;
                ctx.lineWidth = 2.2;
                ctx.lineJoin = "round";
                ctx.shadowColor = `rgba(130, 255, 200, ${0.8 * ringAlpha})`;
                ctx.shadowBlur = 18;
                ctx.beginPath();
                ctx.arc(fx.cx, fx.cy, fx.ringRadius, 0, TAU);
                ctx.stroke();
                ctx.restore();
            }

            for (const p of fx.particles) {
                const lt = t - p.delay;
                if (lt <= 0) continue;

                let radius: number;
                let presence: number;
                if (lt < fx.appear) {
                    const q = lt / fx.appear;
                    presence = easeOutCubic(q);
                    radius =
                        p.radius0 +
                        Math.sin(lt * p.radialSpeed + p.radialPhase) * fx.ringRadius * 0.04;
                } else if (lt < fx.appear + fx.converge) {
                    const q = (lt - fx.appear) / fx.converge;
                    const e = easeInOutCubic(q);
                    presence = 1;
                    radius = lerp(p.radius0, fx.ringRadius + p.jitter, e);
                } else {
                    presence = 1;
                    radius =
                        fx.ringRadius +
                        p.jitter +
                        Math.sin(lt * p.radialSpeed + p.radialPhase) * fx.ringRadius * 0.035;
                }

                const angle = p.angle0 + p.orbitSpeed * Math.max(0, lt - fx.appear * 0.5);
                const x = fx.cx + Math.cos(angle) * radius;
                const y = fx.cy + Math.sin(angle) * radius;
                const twinkle = 0.8 + 0.2 * Math.sin(lt * p.radialSpeed * 2.3 + p.radialPhase);
                const alpha = p.baseAlpha * presence * master * twinkle;
                if (alpha <= 0.004) continue;

                const size = p.size * (0.72 + 0.28 * presence);
                const sprite = this.lifeSprites[p.spriteIndex];
                ctx.globalAlpha = clamp01(alpha);
                ctx.drawImage(sprite, x - size, y - size, size * 2, size * 2);
                // 内层亮芯，让粒子在棋盘上也足够醒目
                const core = size * 0.45;
                ctx.globalAlpha = clamp01(alpha * 0.9);
                ctx.drawImage(sprite, x - core, y - core, core * 2, core * 2);
            }
        }

        ctx.restore();
        ctx.globalAlpha = 1;
    }

    private drawFire(dt: number) {
        const ctx = this.fireCtx;

        if (this.fireEffects.length === 0) {
            ctx.clearRect(0, 0, this.width, this.height);
            return;
        }

        // 渐隐上一帧，形成火焰拖尾
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillStyle = "rgba(0, 0, 0, 0.34)";
        ctx.fillRect(0, 0, this.width, this.height);
        ctx.restore();

        ctx.save();
        ctx.globalCompositeOperation = "lighter";

        for (let i = this.fireEffects.length - 1; i >= 0; i--) {
            const fx = this.fireEffects[i];
            const t = this.clock - fx.start;
            if (t > fx.duration + 0.35) {
                this.fireEffects.splice(i, 1);
                continue;
            }
            if (t < 0) continue;

            const master = Math.min(1, t / 0.12) * clamp01((fx.duration - t) / 0.3);
            const headAngle = -Math.PI / 2 - TAU * (t / FIRE_TURN_SECONDS);
            const arc = Math.PI / 2;

            if (master > 0.003) {
                for (const p of fx.particles) {
                    p.u += dt * p.flow;
                    if (p.u >= 1) p.u -= 1;

                    const ang = headAngle + p.u * arc;
                    const spread = 0.07 + 0.06 * p.u;
                    const wobble = Math.sin(t * p.wobSpeed + p.wob) * 0.03;
                    const rr = fx.radius * (1 + p.rad * spread + wobble);
                    const x = fx.cx + Math.cos(ang) * rr;
                    const y = fx.cy + Math.sin(ang) * rr;
                    const size = fx.radius * 0.062 * p.size * (1 - 0.42 * p.u);
                    const flicker = 0.72 + 0.28 * Math.sin(t * p.wobSpeed * 1.9 + p.wob);
                    const alpha = Math.pow(1 - p.u, 1.15) * 0.14 * flicker * master;
                    if (alpha <= 0.002) continue;

                    const ci = Math.min(
                        FIRE_COLORS.length - 1,
                        Math.floor(p.u * FIRE_COLORS.length)
                    );
                    ctx.globalAlpha = alpha;
                    ctx.drawImage(
                        this.fireSprites[ci],
                        x - size,
                        y - size,
                        size * 2,
                        size * 2
                    );
                }
            }

            // 火头扫到目标时飘出伤害数字，并迸出火星
            for (const hit of fx.hits) {
                if (hit.fired || t < hit.hitTime) continue;
                hit.fired = true;
                showDamageNumberAt(hit.amount, hit.x, hit.y, null);
                const burstCount = 16;
                for (let k = 0; k < burstCount; k++) {
                    const angle = Math.random() * TAU;
                    const speed = 34 + Math.random() * 78;
                    fx.sparks.push({
                        x: hit.x,
                        y: hit.y,
                        vx: Math.cos(angle) * speed,
                        vy: Math.sin(angle) * speed - 18,
                        age: 0,
                        life: 0.32 + Math.random() * 0.3,
                        size: 1.6 + Math.random() * 2.6,
                        spriteIndex: Math.floor(Math.random() * 6),
                    });
                }
            }

            for (let k = fx.sparks.length - 1; k >= 0; k--) {
                const spark = fx.sparks[k];
                spark.age += dt;
                if (spark.age >= spark.life) {
                    fx.sparks.splice(k, 1);
                    continue;
                }
                spark.x += spark.vx * dt;
                spark.y += spark.vy * dt;
                spark.vy -= 46 * dt;
                const p = spark.age / spark.life;
                const alpha = (1 - p) * 0.85 * master;
                if (alpha <= 0.003) continue;
                const size = spark.size * (1 - 0.45 * p);
                ctx.globalAlpha = alpha;
                ctx.drawImage(
                    this.fireSprites[spark.spriteIndex],
                    spark.x - size,
                    spark.y - size,
                    size * 2,
                    size * 2
                );
            }
        }

        ctx.restore();
        ctx.globalAlpha = 1;
    }
}

/* ============================== 棋子显隐 ============================== */

function hidePiece(piece: Piece) {
    piece.htmlElement?.classList.add("desecration-piece-hidden");
}

async function revealPiece(piece: Piece) {
    const el = piece.htmlElement;
    if (!el) return;
    el.classList.remove("desecration-piece-hidden");
    el.classList.add("desecration-fade-in");
    await sleep(REVEAL_DURATION_MS);
    el.classList.remove("desecration-fade-in");
}

/** 驱逐：旧位置留一个残影淡出，新位置淡入，合计约 0.3 秒。 */
async function playExpel(stage: FxStage, expel: BathOfFireExpel) {
    const el = expel.piece.htmlElement;
    let ghost: HTMLElement | null = null;

    if (el) {
        hidePiece(expel.piece);
        ghost = el.cloneNode(true) as HTMLElement;
        ghost.removeAttribute("id");
        ghost.classList.remove(
            "desecration-piece-hidden",
            "desecration-fade-in",
            "desecration-fade-in-fast",
            "selected-piece"
        );
        ghost.classList.add("desecration-piece-ghost");
        // 浮光层是独立 canvas，克隆出来也不会动，直接去掉避免残影闪烁。
        ghost.querySelector(".piece-glimmer-layer")?.remove();
        ghost.style.left = `${expel.from.x}px`;
        ghost.style.top = `${expel.from.y}px`;
        stage.layer.appendChild(ghost);
    }

    await sleep(EXPEL_FADE_OUT);
    if (ghost && ghost.parentElement) ghost.parentElement.removeChild(ghost);

    if (el) {
        el.classList.remove("desecration-piece-hidden");
        el.classList.add("desecration-fade-in", "desecration-fade-in-fast");
        await sleep(EXPEL_FADE_IN);
        el.classList.remove("desecration-fade-in", "desecration-fade-in-fast");
    } else {
        await sleep(EXPEL_FADE_IN);
    }
}

/* ============================== 入口 ============================== */

/**
 * 播放一次「渎死之人」的完整演出。规则已经同步算完，这里只是按结果复盘。
 * 没有 DOM 时立即返回。
 */
export async function playBathOfFireAnimation(result: BathOfFireAnimationResult): Promise<void> {
    if (!canPlayDesecrationAnimation()) return;

    // 规则已经让复苏棋子出现在场上：先藏起来，等演出到对应阶段再淡入。
    if (result.firstRevive) hidePiece(result.firstRevive.piece);
    if (result.secondRevive) hidePiece(result.secondRevive.piece);

    const release = acquireInteractionLock();
    let stage: FxStage | null = null;
    try {
        const host = document.getElementById("effects");
        if (!host) return;
        stage = FxStage.create(host);
        if (!stage) return;

        const cell = measureCellSize();

        // 1. 驱逐现有棋子：淡出淡入并等待 0.3 秒
        if (result.expel) await playExpel(stage, result.expel);

        const fireRadius = cell * 0.95;

        // 2. 第一次复苏：生之粒子汇聚成环绕圈 2 秒 → 火焰扫场 → 淡入复苏棋子
        if (result.firstRevive) {
            stage.addLifeRing(
                result.firstRevive.spot,
                cell * 1.05,
                cell * 0.46,
                96,
                cell,
                FIRST_LIFE_LEAD / 1000,
                0.4,
                0.5,
                0.35
            );
            await sleep(FIRST_LIFE_LEAD);
            if (result.fire) stage.addFire(result.fire.center, fireRadius, result.fire.targets);
            await sleep(FIRE_DURATION_MS);
            await revealPiece(result.firstRevive.piece);
        } else if (result.fire) {
            // 没有复苏时也把火焰演出来
            stage.addFire(result.fire.center, fireRadius, result.fire.targets);
            await sleep(FIRE_DURATION_MS);
        }

        // 3. 第二个复苏棋子：出生点周围更小范围的生之粒子 → 转圈 → 淡入
        if (result.secondRevive) {
            stage.addLifeRing(
                result.secondRevive.spot,
                cell * 0.72,
                cell * 0.34,
                64,
                cell,
                SECOND_LIFE_LEAD / 1000,
                0.3,
                0.45,
                0.35
            );
            await sleep(SECOND_LIFE_LEAD);
            await revealPiece(result.secondRevive.piece);
        }
    } finally {
        // 中途被打断（例如切换页面）时，别把棋子留在隐藏状态。
        for (const piece of [
            result.firstRevive?.piece,
            result.secondRevive?.piece,
            result.expel?.piece,
        ]) {
            const el = piece?.htmlElement;
            if (!el) continue;
            el.classList.remove(
                "desecration-piece-hidden",
                "desecration-fade-in",
                "desecration-fade-in-fast"
            );
        }
        stage?.destroy();
        release();
    }
}
