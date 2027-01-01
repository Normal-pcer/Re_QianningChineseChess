/**
 * 棋子「浮光效果」。
 *
 * 根据棋子当前生效的状态效果，在棋子元素内部渲染可叠加的波浪浮光：
 *   - 普通正面效果 → 金色小波浪（gold）
 *   - 普通负面效果 → 红色小波浪（red）
 *   - 「渎死」      → 白色大波浪（desecration）
 *   - 「噬生」      → 墨绿色大波浪（devour）
 *   - 「凋零」      → 深紫红色大波浪（blight）
 *
 * 暂时不做过度抽象：渲染时直接按状态效果的 id 归类，新效果只需在此加一条映射。
 * 画面由每枚棋子内的一块 canvas 绘制：沿棋子圆形边缘游走的几段波浪带，
 * 波浪幅度 / 带宽 / 段数 / 速度都在 GLIMMER_SPECS 里调整。
 */
import type { Piece } from "./piece.js";
import { isLowPerformanceMode, onLowPerformanceModeChange } from "./lowPerf.js";

/** 与 desecration.ts / blight.ts 中的效果 id 保持一致。 */
const DESECRATION_EFFECT_ID = "desecration";
const DEVOUR_EFFECT_ID = "devour";
const BLIGHT_EFFECT_ID = "blight";
const RETROGRADE_EFFECT_ID = "retrograde";
const CRACK_EFFECT_ID = "crack";

export type GlimmerKey =
    | "gold"
    | "red"
    | "desecration"
    | "devour"
    | "blight"
    | "retrograde"
    | "crack";

export interface GlimmerSpec {
    /** 波浪带填充色（rgb 三元组）。 */
    color: string;
    /** 波浪外轮廓线颜色（rgb 三元组）。 */
    lineColor: string;
    /** 波浪幅度：相对棋子半径的比例（越大起伏越明显）。 */
    amplitude: number;
    /** 波浪带厚度（向外扩展）：相对棋子半径的比例。 */
    band: number;
    /** 波浪带内缘相对棋子外沿的偏移（正值表示在黑圈之外）：相对棋子半径的比例。 */
    radiusOffset: number;
    /** 同时存在的波浪段数量范围 [最少, 最多]。 */
    segments: [number, number];
    /** 每段波浪占据的圆心角（弧度）。 */
    segmentAngle: number;
    /** 沿圆周游走速度（弧度 / 秒）。 */
    speed: number;
    /** 行波频率系数（段内波峰数量）。 */
    waveFreq: number;
    /** 整体透明度倍率。 */
    alpha: number;
    /** 外发光强度（相对棋子半径，0 表示不发光）。 */
    glow: number;
    /** 轮廓线宽（相对棋子半径）。 */
    lineWidth: number;
    /** 起伏节拍周期（秒）。 */
    duration: number;
    /** 初始相位，让同种浮光在不同棋子上错开。 */
    phase: number;
}

/**
 * 各浮光的波浪参数。改这里即可统一调整幅度、大小与节奏。
 * 普通金 / 红浮光较小；渎死 / 噬生 / 凋零更大、更厚、段数更多。
 */
export const GLIMMER_SPECS: Record<GlimmerKey, GlimmerSpec> = {
    gold: {
        color: "255, 196, 0",
        lineColor: "255, 224, 110",
        amplitude: 0.06,
        band: 0.095,
        radiusOffset: 0.1,
        segments: [2, 3],
        segmentAngle: Math.PI / 4,
        speed: 0.55,
        waveFreq: 1.2,
        alpha: 0.95,
        glow: 0.18,
        lineWidth: 0.045,
        duration: 2.4,
        phase: 0.4,
    },
    red: {
        color: "255, 55, 35",
        lineColor: "255, 120, 100",
        amplitude: 0.06,
        band: 0.095,
        radiusOffset: 0.1,
        segments: [2, 3],
        segmentAngle: Math.PI / 4,
        speed: 0.6,
        waveFreq: 1.2,
        alpha: 0.9,
        glow: 0.16,
        lineWidth: 0.045,
        duration: 2.1,
        phase: 1.1,
    },
    desecration: {
        color: "255, 255, 255",
        lineColor: "235, 244, 255",
        amplitude: 0.115,
        band: 0.17,
        radiusOffset: 0.13,
        segments: [3, 4],
        segmentAngle: Math.PI / 4,
        speed: 0.5,
        waveFreq: 1.3,
        alpha: 1,
        glow: 0.3,
        lineWidth: 0.06,
        duration: 3.2,
        phase: 0.7,
    },
    devour: {
        color: "14, 104, 72",
        lineColor: "42, 160, 112",
        amplitude: 0.11,
        band: 0.165,
        radiusOffset: 0.13,
        segments: [3, 4],
        segmentAngle: Math.PI / 4,
        speed: 0.55,
        waveFreq: 1.3,
        alpha: 1,
        glow: 0.28,
        lineWidth: 0.06,
        duration: 2.9,
        phase: 1.6,
    },
    blight: {
        color: "146, 28, 92",
        lineColor: "198, 68, 142",
        amplitude: 0.12,
        band: 0.17,
        radiusOffset: 0.13,
        segments: [3, 4],
        segmentAngle: Math.PI / 4,
        speed: 0.45,
        waveFreq: 1.35,
        alpha: 1,
        glow: 0.28,
        lineWidth: 0.06,
        duration: 3.6,
        phase: 2.3,
    },
    retrograde: {
        color: "30, 110, 245",
        lineColor: "115, 185, 255",
        amplitude: 0.11,
        band: 0.16,
        radiusOffset: 0.12,
        segments: [3, 4],
        segmentAngle: Math.PI / 4,
        speed: 0.5,
        waveFreq: 1.25,
        alpha: 1,
        glow: 0.28,
        lineWidth: 0.055,
        duration: 3.0,
        phase: 0.4,
    },
    crack: {
        // 比普通金色（255,196,0）更深、更鲜艳的橙黄琥珀色
        color: "228, 110, 0",
        lineColor: "255, 158, 18",
        amplitude: 0.11,
        band: 0.16,
        radiusOffset: 0.12,
        segments: [3, 4],
        segmentAngle: Math.PI / 4,
        speed: 0.55,
        waveFreq: 1.3,
        alpha: 1,
        glow: 0.3,
        lineWidth: 0.058,
        duration: 2.8,
        phase: 1.2,
    },
};

/** 空间需求更大的浮光（渎死 / 噬生 / 凋零 / 逆时 / 裂空）。 */
const COMPLEX_KEYS: ReadonlySet<GlimmerKey> = new Set<GlimmerKey>([
    "desecration",
    "devour",
    "blight",
    "retrograde",
    "crack",
]);

/**
 * 逆时蓝色波浪的「钟表式」逆时针角度偏移（弧度）：
 * 每秒整点瞬间逆时针跳 30°（π/6），随后停顿到下一秒再跳；每 12 秒恰好一圈（-2π）。
 */
export function retrogradeAngleOffset(tSeconds: number): number {
    if (!Number.isFinite(tSeconds) || tSeconds < 0) return 0;
    return -Math.floor(tSeconds) * (Math.PI / 6);
}

/** canvas 层相对棋子外框的放大倍数，与 style.css 中 .piece-glimmer-layer 的 inset 对应。
 *  浮光全部画在棋子黑色实线边框之外，因此需要留出比棋子大近一倍的画布。 */
const LAYER_SCALE = 1.96;
const MAX_DPR = 2;

/** 收集一个棋子当前应该显示的浮光（可叠加，顺序固定）。 */
export function collectGlimmerKeys(piece: Piece): GlimmerKey[] {
    let hasPositive = false;
    let hasNegative = false;
    let hasDesecration = false;
    let hasDevour = false;
    let hasBlight = false;
    let hasRetrograde = false;
    let hasCrack = false;

    for (const effect of piece.statusEffects) {
        if (!effect.available) continue;
        switch (effect.id) {
            case DESECRATION_EFFECT_ID:
                hasDesecration = true;
                continue;
            case DEVOUR_EFFECT_ID:
                hasDevour = true;
                continue;
            case BLIGHT_EFFECT_ID:
                hasBlight = true;
                continue;
            case RETROGRADE_EFFECT_ID:
                hasRetrograde = true;
                continue;
            case CRACK_EFFECT_ID:
                hasCrack = true;
                continue;
            default:
                if (effect.isNegative()) hasNegative = true;
                else hasPositive = true;
        }
    }

    const keys: GlimmerKey[] = [];
    if (hasPositive) keys.push("gold");
    if (hasNegative) keys.push("red");
    if (hasDesecration) keys.push("desecration");
    if (hasDevour) keys.push("devour");
    if (hasBlight) keys.push("blight");
    if (hasRetrograde) keys.push("retrograde");
    if (hasCrack) keys.push("crack");
    return keys;
}

function glimmerLayerOf(element: HTMLElement): HTMLElement | null {
    try {
        const found = element.querySelector(".piece-glimmer-layer") as HTMLElement | null;
        if (found) return found;
    } catch {
        // ignore
    }
    const children = element.children as unknown as ArrayLike<HTMLElement> | undefined;
    if (children) {
        for (let index = 0; index < children.length; index++) {
            const child = children[index] as HTMLElement & { className?: string };
            if (String(child.className ?? "").split(/\s+/).includes("piece-glimmer-layer")) {
                return child;
            }
        }
    }
    return null;
}

function glimmerMarkersHtml(keys: GlimmerKey[]): string {
    const markers = keys
        .map((key) => {
            const spec = GLIMMER_SPECS[key];
            const style = `--glimmer-amp:${spec.amplitude};--glimmer-duration:${spec.duration}s;--glimmer-phase:${spec.phase}s`;
            const complex = COMPLEX_KEYS.has(key) ? " piece-glimmer-complex" : "";
            return `<span class="piece-glimmer piece-glimmer-${key}${complex}" data-glimmer="${key}" style="${style}"></span>`;
        })
        .join("");
    return `${markers}<canvas class="piece-glimmer-canvas"></canvas>`;
}

/* ============================== canvas 波浪绘制 ============================== */

interface WaveSegment {
    pos: number;
    dir: number;
    speed: number;
    wobble: number;
    phase: number;
    freq: number;
    amp: number;
    pulsePhase: number;
    pulseFreq: number;
    pulseAmp: number;
    age: number;
    life: number;
}

interface GlimmerChannel {
    key: GlimmerKey;
    spec: GlimmerSpec;
    segments: WaveSegment[];
    spawnTimer: number;
}

interface LayerState {
    layer: HTMLElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    channels: GlimmerChannel[];
    clock: number;
    cssWidth: number;
    cssHeight: number;
}

const activeLayers = new Map<HTMLElement, LayerState>();
let rafId: number | null = null;
let lastFrameTime = 0;
let lastDrawTime = 0;
/**
 * 浮光画布的最小重绘间隔（毫秒）。
 * 每枚带状态的棋子各有一块 canvas，开局「初始之护」会让 30 多块画布同时存在；
 * 若每个 rAF 都重绘，在 120Hz 高刷屏上每帧要跑 30 多次 2D 绘制，主线程会被占满。
 * 浮光只是棋子边缘的柔光，限制到约 30fps 重绘肉眼看不出差别，开销降到 1/4。
 */
const GLIMMER_FRAME_INTERVAL = 28;

function angDist(a: number, b: number): number {
    const d = Math.abs(a - b) % (Math.PI * 2);
    return d > Math.PI ? Math.PI * 2 - d : d;
}

function makeSegment(channel: GlimmerChannel): WaveSegment {
    const seg: WaveSegment = {
        pos: Math.random() * Math.PI * 2,
        dir: Math.random() < 0.5 ? 1 : -1,
        speed: 0.75 + Math.random() * 0.5,
        wobble: Math.random() * Math.PI * 2,
        phase: Math.random() * Math.PI * 2,
        freq: 0.9 + Math.random() * 1.3,
        amp: 0.85 + Math.random() * 0.45,
        pulsePhase: Math.random() * Math.PI * 2,
        pulseFreq: 3.6 + Math.random() * 2.4,
        pulseAmp: 0.4 + Math.random() * 0.3,
        age: 0,
        life: 3.2 + Math.random() * 2.4,
    };
    // 尽量不与已有波浪段重叠
    for (let attempt = 0; attempt < 24; attempt++) {
        const overlap = channel.segments.some(
            (other) => angDist(other.pos, seg.pos) < channel.spec.segmentAngle * 1.05
        );
        if (!overlap) break;
        seg.pos = Math.random() * Math.PI * 2;
    }
    return seg;
}

function easeOutBack(p: number): number {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
}

function segmentAlpha(seg: WaveSegment): number {
    const fadeIn = 0.7;
    const fadeOut = 1.1;
    if (seg.age < fadeIn) return seg.age / fadeIn;
    if (seg.age > seg.life - fadeOut) return Math.max(0, (seg.life - seg.age) / fadeOut);
    return 1;
}

function segmentScale(seg: WaveSegment, t: number): number {
    const fadeIn = 0.55;
    const fadeOut = 0.7;
    let lifeScale = 1;
    if (seg.age < fadeIn) {
        lifeScale = easeOutBack(Math.max(seg.age / fadeIn, 0.001));
    } else if (seg.age > seg.life - fadeOut) {
        const p = Math.max(0, (seg.life - seg.age) / fadeOut);
        lifeScale = p * p;
    }
    // 节拍式跳动：峰值尖锐、回落快
    const beat = Math.pow(Math.abs(Math.sin(t * seg.pulseFreq + seg.pulsePhase)), 0.65);
    const pulse = 1 + seg.pulseAmp * (beat - 0.5);
    return lifeScale * pulse;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function drawWaveSegment(
    ctx: CanvasRenderingContext2D,
    seg: WaveSegment,
    t: number,
    alpha: number,
    scale: number,
    spec: GlimmerSpec,
    radius: number,
    cx: number,
    cy: number,
    angleOffset = 0
) {
    const sAng = clamp(scale, 0.45, 1.35);
    const sAmp = Math.min(scale, 1.4);

    const half = (spec.segmentAngle / 2) * (0.75 + 0.25 * sAng);
    const a0 = seg.pos + angleOffset - half;
    const a1 = seg.pos + angleOffset + half;
    const steps = 28;
    const amp = seg.amp * spec.amplitude * radius * sAmp;
    const band = spec.band * radius * (0.5 + 0.5 * sAmp);
    const baseRadius = radius * (1 + spec.radiusOffset);

    const outerX: number[] = [];
    const outerY: number[] = [];
    const innerX: number[] = [];
    const innerY: number[] = [];

    for (let i = 0; i <= steps; i++) {
        const p = i / steps;
        const ang = a0 + (a1 - a0) * p;
        const env = Math.sin(p * Math.PI);
        const wave = Math.sin(
            p * Math.PI * 2 * seg.freq * spec.waveFreq + seg.phase + t * 3.2 + seg.wobble
        );
        const off = amp * env * wave;
        // 波浪带从棋子外沿向外扩展，不再压到棋子本体和黑色边框上
        const ro = baseRadius + off + band * env;
        const ri = baseRadius + off * 0.45;

        outerX.push(cx + Math.cos(ang) * ro);
        outerY.push(cy + Math.sin(ang) * ro);
        innerX.push(cx + Math.cos(ang) * ri);
        innerY.push(cy + Math.sin(ang) * ri);
    }

    const lineWidth = Math.max(1, spec.lineWidth * radius);
    const glowBlur = spec.glow * radius * 2;

    ctx.save();

    // 半透明波浪带
    ctx.beginPath();
    ctx.moveTo(outerX[0], outerY[0]);
    for (let i = 1; i <= steps; i++) ctx.lineTo(outerX[i], outerY[i]);
    for (let i = steps; i >= 0; i--) ctx.lineTo(innerX[i], innerY[i]);
    ctx.closePath();
    ctx.fillStyle = `rgba(${spec.color}, ${0.3 * alpha * spec.alpha})`;
    if (glowBlur > 0) {
        ctx.shadowColor = `rgba(${spec.lineColor}, ${0.55 * alpha})`;
        ctx.shadowBlur = glowBlur;
    }
    ctx.fill();

    // 外侧波浪轮廓，强化波浪感
    ctx.beginPath();
    ctx.moveTo(outerX[0], outerY[0]);
    for (let i = 1; i <= steps; i++) ctx.lineTo(outerX[i], outerY[i]);
    ctx.strokeStyle = `rgba(${spec.lineColor}, ${0.62 * alpha * spec.alpha})`;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (glowBlur > 0) {
        ctx.shadowColor = `rgba(${spec.lineColor}, ${0.6 * alpha})`;
        ctx.shadowBlur = glowBlur;
    }
    ctx.stroke();

    ctx.restore();
}

function updateChannel(channel: GlimmerChannel, dt: number, t: number) {
    const spec = channel.spec;
    const minSeg = spec.segments[0];
    const maxSeg = spec.segments[1];

    // 绕圆移动 + 生命周期
    for (let i = channel.segments.length - 1; i >= 0; i--) {
        const seg = channel.segments[i];
        seg.age += dt;
        seg.pos += seg.dir * spec.speed * seg.speed * dt;
        const wobbleSpeed = seg.speed + Math.sin(t * 0.7 + seg.wobble) * dt * 0.5;
        seg.speed = clamp(wobbleSpeed, 0.45, 1.5);
        if (seg.age >= seg.life) channel.segments.splice(i, 1);
    }

    // 维持 minSeg ~ maxSeg 个波浪段
    channel.spawnTimer += dt;
    while (channel.segments.length < minSeg) {
        channel.segments.push(makeSegment(channel));
    }
    if (channel.spawnTimer > 1.15 && channel.segments.length < maxSeg) {
        channel.spawnTimer = 0;
        channel.segments.push(makeSegment(channel));
    }
}

function drawLayer(state: LayerState, dt: number) {
    const canvas = state.canvas;
    if (!canvas.isConnected) return;

    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    if (cssWidth <= 0 || cssHeight <= 0) return;

    if (cssWidth !== state.cssWidth || cssHeight !== state.cssHeight) {
        const dpr = Math.min(
            (typeof window !== "undefined" && window.devicePixelRatio) || 1,
            MAX_DPR
        );
        state.cssWidth = cssWidth;
        state.cssHeight = cssHeight;
        canvas.width = Math.round(cssWidth * dpr);
        canvas.height = Math.round(cssHeight * dpr);
        state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    state.clock += dt;
    const t = state.clock;
    const ctx = state.ctx;
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const cx = cssWidth / 2;
    const cy = cssHeight / 2;
    // 棋子本身只占 canvas 层的中间 1 / LAYER_SCALE
    const radius = Math.min(cssWidth, cssHeight) / 2 / LAYER_SCALE;

    for (const channel of state.channels) {
        updateChannel(channel, dt, t + channel.spec.phase);
        const angleOffset = channel.key === "retrograde" ? retrogradeAngleOffset(state.clock) : 0;
        for (const seg of channel.segments) {
            const alpha = segmentAlpha(seg);
            if (alpha <= 0.002) continue;
            const scale = segmentScale(seg, t + channel.spec.phase);
            drawWaveSegment(ctx, seg, t, alpha, scale, channel.spec, radius, cx, cy, angleOffset);
        }
    }
}

function frame(now: number) {
    if (isLowPerformanceMode()) {
        stopAllGlimmers();
        rafId = null;
        return;
    }
    if (activeLayers.size === 0) {
        rafId = null;
        return;
    }
    if (now - lastDrawTime < GLIMMER_FRAME_INTERVAL) {
        rafId = requestAnimationFrame(frame);
        return;
    }
    // 跳过的帧会累计到 dt 里，波浪流速与原来一致。
    const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
    lastFrameTime = now;
    lastDrawTime = now;

    for (const [layerEl, state] of activeLayers) {
        if (!layerEl.isConnected) {
            activeLayers.delete(layerEl);
            continue;
        }
        drawLayer(state, dt);
    }

    if (activeLayers.size === 0) {
        rafId = null;
        return;
    }
    rafId = requestAnimationFrame(frame);
}

function stopAllGlimmers() {
    for (const layer of activeLayers.keys()) {
        if (layer.parentElement) layer.parentElement.removeChild(layer);
    }
    activeLayers.clear();
    if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    rafId = null;
}

onLowPerformanceModeChange((on) => {
    if (on) stopAllGlimmers();
});

function ensureAnimationLoop() {
    if (isLowPerformanceMode()) return;
    if (rafId !== null) return;
    if (typeof requestAnimationFrame !== "function") return;
    lastFrameTime = typeof performance !== "undefined" ? performance.now() : Date.now();
    rafId = requestAnimationFrame(frame);
}

function createLayerState(layer: HTMLElement, keys: GlimmerKey[]): LayerState | null {
    const canvas = layer.querySelector(".piece-glimmer-canvas") as HTMLCanvasElement | null;
    if (!canvas || typeof canvas.getContext !== "function") return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const channels: GlimmerChannel[] = keys.map((key) => ({
        key,
        spec: GLIMMER_SPECS[key],
        segments: [],
        spawnTimer: 0,
    }));
    return {
        layer,
        canvas,
        ctx,
        channels,
        clock: 0,
        cssWidth: 0,
        cssHeight: 0,
    };
}

/** 记录每个棋子元素上次渲染的浮光组合，避免每次 draw 都重建画布、重启动画。 */
const layerSignatures = new WeakMap<HTMLElement, string>();

/** 按棋子当前状态效果重绘浮光层；没有浮光时移除整层。 */
export function renderPieceGlimmers(piece: Piece) {
    const element = piece.htmlElement;
    if (!element) return;

    // 低性能模式：不创建浮光画布，也不启动 rAF 循环；已有浮光层一并移除。
    if (isLowPerformanceMode()) {
        const existing = glimmerLayerOf(element);
        if (existing) {
            activeLayers.delete(existing);
            if (existing.parentElement) existing.parentElement.removeChild(existing);
            else element.removeChild(existing);
            layerSignatures.delete(element);
        }
        return;
    }

    const keys = piece.dead ? [] : collectGlimmerKeys(piece);
    const signature = keys.join(",");
    let layer = glimmerLayerOf(element);

    if (keys.length === 0) {
        if (layer) {
            activeLayers.delete(layer);
            if (layer.parentElement) layer.parentElement.removeChild(layer);
            else element.removeChild(layer);
            layerSignatures.delete(element);
        }
        return;
    }

    if (layer && layerSignatures.get(element) === signature) return;

    if (!layer) {
        layer = document.createElement("div");
        layer.className = "piece-glimmer-layer";
        element.appendChild(layer);
    }
    layer.innerHTML = glimmerMarkersHtml(keys);
    layerSignatures.set(element, signature);

    activeLayers.delete(layer);
    const state = createLayerState(layer, keys);
    if (state) {
        activeLayers.set(layer, state);
        ensureAnimationLoop();
    }
}
