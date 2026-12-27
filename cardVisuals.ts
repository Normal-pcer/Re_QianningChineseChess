/**
 * 特殊卡牌的纯视觉工具（不依赖规则状态，可独立测试）。
 *
 * 「裂空之人」卡面：随机缺失 1–3 个正方形区域，每个区域大小随机、面积至多占卡面 4%，
 * 各正方形互不重叠（允许相邻/贴边），每 5 秒重新随机一次。
 * 低性能模式下不再生成 SVG 缺角与 5 秒刷新器。
 */

import { isLowPerformanceMode, onLowPerformanceModeChange } from "./lowPerf.js";

export interface CrackHolePx {
    x: number;
    y: number;
    size: number;
}

/** 判断两个轴对齐正方形是否互不重叠（贴边不算重叠）。 */
export function holesOverlap(a: CrackHolePx, b: CrackHolePx): boolean {
    return !(
        a.x + a.size <= b.x ||
        b.x + b.size <= a.x ||
        a.y + a.size <= b.y ||
        b.y + b.size <= a.y
    );
}

/**
 * 在给定像素宽高的卡面上随机生成 1–3 个互不重叠的正方形孔洞。
 * 每个正方形面积 ≤ 4% 卡面积（边长上限 = sqrt(0.04 * W * H)）。
 * 返回值坐标为像素，另外提供转百分比的多边形函数以便随缩放保持形状。
 */
export function generateCrackHoles(
    width: number,
    height: number,
    rand: () => number = Math.random
): CrackHolePx[] {
    const W = Number.isFinite(width) && width > 0 ? width : 90;
    const H = Number.isFinite(height) && height > 0 ? height : 120;
    const maxSide = Math.sqrt(0.04 * W * H);
    const minSide = maxSide * 0.45;
    const targetCount = 1 + Math.floor(Math.max(0, Math.min(0.999999, rand())) * 3);
    const margin = Math.min(W, H) * 0.015;

    const placed: CrackHolePx[] = [];
    for (let i = 0; i < targetCount; i++) {
        let candidate: CrackHolePx | null = null;
        for (let attempt = 0; attempt < 120; attempt++) {
            const size = minSide + rand() * (maxSide - minSide);
            const maxX = Math.max(margin, W - margin - size);
            const maxY = Math.max(margin, H - margin - size);
            const x = margin + rand() * Math.max(0, maxX - margin);
            const y = margin + rand() * Math.max(0, maxY - margin);
            const next = { x, y, size };
            if (!placed.some((other) => holesOverlap(other, next))) {
                candidate = next;
                break;
            }
        }
        // 极小概率拥挤放不下时保底已有孔洞即可（至少 1 个）。
        if (candidate !== null) placed.push(candidate);
    }
    if (placed.length === 0) {
        const s = minSide;
        placed.push({ x: (W - s) / 2, y: (H - s) / 2, size: s });
    }
    return placed;
}

/**
 * 生成 SVG `<clipPath>`（objectBoundingBox 坐标，0..1）使用的 `path d`：
 * 外框与每个孔洞都是各自独立闭合（Z）的子路径，配合 `clip-rule="evenodd"` 挖孔。
 * 注意：CSS `polygon()` 只有单个多边形，把外框与孔洞顶点串在一个列表里会产生桥接斜线，
 * 因此必须走 SVG 多子路径 `<path>`。
 */
export function buildCrackClipPath(holes: CrackHolePx[], width: number, height: number): string {
    const W = width > 0 ? width : 90;
    const H = height > 0 ? height : 120;
    const f = (n: number) => Number(n.toFixed(5));
    const parts: string[] = ["M0 0H1V1H0Z"];
    for (const h of holes) {
        const x1 = f(h.x / W);
        const y1 = f(h.y / H);
        const x2 = f((h.x + h.size) / W);
        const y2 = f((h.y + h.size) / H);
        parts.push(`M${x1} ${y1}H${x2}V${y2}H${x1}Z`);
    }
    return parts.join("");
}

const SVG_NS = "http://www.w3.org/2000/svg";
let clipSeq = 1;
/** 追踪每个孔洞元素对应的 clipPath id，便于复用节点与清理已移除卡片的孤儿 clipPath。 */
const trackedClips = new Map<string, HTMLElement>();
const CLIP_ID_ATTR = "data-crack-clip-id";

function ensureClipDefs(): Element | null {
    if (typeof document === "undefined" || typeof document.createElementNS !== "function") return null;
    let svg = document.getElementById("crack-holes-defs-svg") as SVGSVGElement | null;
    if (!svg) {
        svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
        svg.setAttribute("id", "crack-holes-defs-svg");
        svg.setAttribute("width", "0");
        svg.setAttribute("height", "0");
        svg.setAttribute("aria-hidden", "true");
        svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;left:-9999px;top:-9999px;";
        const defs = document.createElementNS(SVG_NS, "defs");
        svg.appendChild(defs);
        (document.body || document.documentElement).appendChild(svg);
    }
    return (svg.querySelector("defs") as Element | null) ?? (svg as unknown as Element);
}

function measureElement(el: HTMLElement): { width: number; height: number } {
    try {
        const rect = el.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height };
    } catch {
        // ignore
    }
    const w = el.clientWidth || 90;
    const h = el.clientHeight || w * (4 / 3);
    return { width: w, height: h };
}

export function applyRandomCrackHoles(el: HTMLElement, rand: () => number = Math.random) {
    if (isLowPerformanceMode()) {
        // 去掉已有缺角与 SVG clipPath，恢复平实卡面
        const clipId = el.getAttribute ? el.getAttribute(CLIP_ID_ATTR) : null;
        if (clipId) {
            document.getElementById(clipId)?.remove();
            trackedClips.delete(clipId);
            el.removeAttribute?.(CLIP_ID_ATTR);
        }
        el.style.clipPath = "";
        el.setAttribute?.("data-crack-holes", "0");
        el.setAttribute?.("data-crack-clip", "low-perf");
        return;
    }
    const { width, height } = measureElement(el);
    const holes = generateCrackHoles(width, height, rand);
    const d = buildCrackClipPath(holes, width, height);

    const defs = ensureClipDefs();
    if (defs) {
        let clipId = el.getAttribute ? el.getAttribute(CLIP_ID_ATTR) : null;
        let clipEl: Element | null = clipId ? document.getElementById(clipId) : null;
        if (!clipEl) {
            clipId = `crack-clip-${clipSeq++}`;
            clipEl = document.createElementNS(SVG_NS, "clipPath");
            clipEl.setAttribute("id", clipId);
            clipEl.setAttribute("clipPathUnits", "objectBoundingBox");
            const pathEl = document.createElementNS(SVG_NS, "path");
            pathEl.setAttribute("clip-rule", "evenodd");
            clipEl.appendChild(pathEl);
            defs.appendChild(clipEl);
        }
        const pathNode = clipEl.firstElementChild ?? clipEl.querySelector("path");
        if (pathNode) pathNode.setAttribute("d", d);
        if (el.setAttribute) el.setAttribute(CLIP_ID_ATTR, clipId as string);
        trackedClips.set(clipId as string, el);
        el.style.clipPath = `url(#${clipId})`;
    }

    if (el.setAttribute) {
        el.setAttribute("data-crack-holes", String(holes.length));
        el.setAttribute("data-crack-clip", `svg-evenodd(${holes.length})`);
    }
}

export function refreshAllCrackCards() {
    if (typeof document === "undefined") return;
    // 清理已经从页面上移除的卡片对应的孤儿 clipPath 定义
    for (const [clipId, owner] of Array.from(trackedClips.entries())) {
        if (!owner.isConnected) {
            document.getElementById(clipId)?.remove();
            trackedClips.delete(clipId);
        }
    }
    const nodes = document.querySelectorAll(".action-card-frame.legendary-crack");
    for (let i = 0; i < nodes.length; i++) {
        applyRandomCrackHoles(nodes[i] as HTMLElement);
    }
}

let tickerStarted = false;

/** 启动全局唯一的 5 秒刷新器（仅在真实浏览器页面里启动，无头假 DOM 不挂定时器）。 */
export function ensureCrackCardTicker() {
    if (tickerStarted) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (typeof window.setInterval !== "function") return;
    // 无头自测的假 DOM 中 window === globalThis 且有 setInterval，用 canvas 2d 支持区分真实浏览器。
    const probe = document.createElement("canvas") as HTMLCanvasElement | null;
    if (!probe || typeof probe.getContext !== "function") return;
    tickerStarted = true;
    const handle = window.setInterval(() => {
        if (isLowPerformanceMode()) return;
        refreshAllCrackCards();
    }, 5000) as unknown as { unref?: () => void } | number;
    if (handle && typeof (handle as { unref?: () => void }).unref === "function") {
        (handle as { unref: () => void }).unref();
    }
}

// 实时切换低性能模式时立刻刷一次卡面（去掉或恢复缺角）
onLowPerformanceModeChange(() => {
    if (typeof document !== "undefined") refreshAllCrackCards();
});
