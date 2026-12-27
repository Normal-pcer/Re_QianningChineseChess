/**
 * 「凋零」场地特效。
 *
 * 在每个持有「凋零」的棋子脚下画一块圆角方形区域（边长约为棋盘方格的 80%）：
 *   - 颜色随凋零等级加深：半透明浅深红 → 血红 → 极深的近黑红；
 *   - 相邻（上下左右）的凋零格会向彼此延伸并在角上改为直角，拼成联通的整片区域，
 *     只有整片区域最外侧的角保留圆角。
 *
 * 画布放在 #pieces 之前、棋盘背景之上，因此始终位于棋子下方。
 * 由 Piece.draw() 触发重绘（并按签名缓存，状态没变时不重复绘制）。
 */

import type { Piece } from "./piece.js";
import { Position } from "./position.js";
import { isLowPerformanceMode } from "./lowPerf.js";

const BLIGHT_ID = "blight";

/** 场地边长占棋盘方格的比例。 */
const FIELD_SIZE_RATIO = 0.8;
/** 外侧圆角半径占边长的比例。 */
const CORNER_RADIUS_RATIO = 0.18;
/** 相邻格拼接时相互伸出的重叠像素，避免抗锯齿留下细缝。 */
const SEAM_OVERLAP = 0.5;

/** 凋零等级 I ~ V+ 对应的场地颜色。 */
const BLIGHT_LEVEL_COLORS = [
    "rgba(206, 82, 96, 0.34)", // I：半透明浅深红
    "rgba(184, 48, 62, 0.48)", // II
    "rgba(160, 16, 32, 0.64)", // III：血红
    "rgba(112, 8, 20, 0.78)", // IV
    "rgba(56, 4, 12, 0.9)", // V 及以上：极深的近黑红
];

interface BlightCell {
    x: number;
    y: number;
    level: number;
    screenX: number;
    screenY: number;
}

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let lastSignature = "";

function colorForLevel(level: number): string {
    const index = Math.min(
        BLIGHT_LEVEL_COLORS.length - 1,
        Math.max(0, Math.floor(level) - 1)
    );
    return BLIGHT_LEVEL_COLORS[index];
}

function ensureCanvas(): CanvasRenderingContext2D | null {
    if (typeof document === "undefined") return null;
    if (canvas !== null && ctx !== null && canvas.isConnected) return ctx;

    const gameboard = document.getElementById("gameboard");
    if (!gameboard) return null;

    const created = document.createElement("canvas");
    if (typeof created.getContext !== "function") return null;
    const context = created.getContext("2d");
    if (!context) return null;

    created.className = "blight-field-layer";
    const piecesLayer = document.getElementById("pieces");
    if (piecesLayer && piecesLayer.parentElement === gameboard) {
        gameboard.insertBefore(created, piecesLayer);
    } else {
        gameboard.appendChild(created);
    }
    canvas = created;
    ctx = context;
    lastSignature = "";
    return ctx;
}

function resizeCanvas(host: HTMLElement) {
    if (canvas === null || ctx === null) return;
    const cssWidth = Math.max(1, host.clientWidth || window.innerWidth);
    const cssHeight = Math.max(1, host.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (
        canvas.width !== Math.round(cssWidth * dpr) ||
        canvas.height !== Math.round(cssHeight * dpr)
    ) {
        canvas.width = Math.round(cssWidth * dpr);
        canvas.height = Math.round(cssHeight * dpr);
        lastSignature = "";
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function cellPath(
    context: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    left: number,
    right: number,
    top: number,
    bottom: number,
    rTL: number,
    rTR: number,
    rBR: number,
    rBL: number
) {
    const l = cx - left;
    const r = cx + right;
    const t = cy - top;
    const b = cy + bottom;

    context.beginPath();
    context.moveTo(l + rTL, t);
    context.lineTo(r - rTR, t);
    if (rTR > 0) context.quadraticCurveTo(r, t, r, t + rTR);
    context.lineTo(r, b - rBR);
    if (rBR > 0) context.quadraticCurveTo(r, b, r - rBR, b);
    context.lineTo(l + rBL, b);
    if (rBL > 0) context.quadraticCurveTo(l, b, l, b - rBL);
    context.lineTo(l, t + rTL);
    if (rTL > 0) context.quadraticCurveTo(l, t, l + rTL, t);
    context.closePath();
}

/** 收集当前所有凋零格（以格子坐标去重，等级取最高）。 */
function collectBlightCells(allPieces: readonly Piece[]): BlightCell[] {
    const byGrid = new Map<string, BlightCell>();
    for (const piece of allPieces) {
        if (piece.dead) continue;
        let level = 0;
        for (const effect of piece.statusEffects) {
            if (!effect.available || effect.id !== BLIGHT_ID) continue;
            level = Math.max(level, effect.level ?? 1);
        }
        if (level <= 0) continue;
        const gx = Math.round(piece.position.x);
        const gy = Math.round(piece.position.y);
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue;
        let screenX: number;
        let screenY: number;
        try {
            screenX = piece.position.screenX;
            screenY = piece.position.screenY;
        } catch {
            continue;
        }
        if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) continue;
        const key = `${gx},${gy}`;
        const existing = byGrid.get(key);
        if (existing) {
            existing.level = Math.max(existing.level, level);
        } else {
            byGrid.set(key, { x: gx, y: gy, level, screenX, screenY });
        }
    }
    return [...byGrid.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}

function measureCellSize(): { width: number; height: number } | null {
    try {
        const origin = new Position(0, 0, true);
        const right = new Position(1, 0, true);
        const up = new Position(0, 1, true);
        const width = Math.abs(right.screenX - origin.screenX);
        const height = Math.abs(up.screenY - origin.screenY);
        if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
            return { width, height };
        }
    } catch {
        // ignore
    }
    return null;
}

/**
 * 按当前所有棋子的凋零状态重画场地特效。没有凋零时清空画布。
 */
export function renderBlightField(allPieces: readonly Piece[]) {
    // 低性能模式：不绘制凋零场地层，保留棋子状态栏里的「凋零」文字说明。
    if (isLowPerformanceMode()) {
        if (canvas !== null) {
            canvas.remove();
            canvas = null;
            ctx = null;
        }
        lastSignature = "low-perf";
        return;
    }
    const context = ensureCanvas();
    if (context === null || canvas === null) return;
    const host = document.getElementById("effects");
    if (!host) return;
    resizeCanvas(host);

    const cells = collectBlightCells(allPieces);
    const cellSize = measureCellSize();

    // 没有变化就跳过重绘（棋子 draw 调用很频繁）。
    const signature =
        cells.length === 0 || cellSize === null
            ? "empty"
            : `${canvas.width}x${canvas.height}|${cellSize.width.toFixed(2)}x${cellSize.height.toFixed(2)}|` +
              cells
                  .map(
                      (cell) =>
                          `${cell.x},${cell.y},${cell.level},${Math.round(cell.screenX)},${Math.round(cell.screenY)}`
                  )
                  .join(";");
    if (signature === lastSignature) return;
    lastSignature = signature;

    context.clearRect(0, 0, canvas.width, canvas.height);
    if (cells.length === 0 || cellSize === null) return;

    const cellW = cellSize.width;
    const cellH = cellSize.height;
    const cellAvg = (cellW + cellH) / 2;
    const side = cellAvg * FIELD_SIZE_RATIO;
    const half = side / 2;
    const corner = side * CORNER_RADIUS_RATIO;

    const occupied = new Set(cells.map((cell) => `${cell.x},${cell.y}`));

    context.save();
    for (const cell of cells) {
        // 注意棋盘 y 轴向上：格子 y+1 在屏幕上更靠上。
        const hasLeft = occupied.has(`${cell.x - 1},${cell.y}`);
        const hasRight = occupied.has(`${cell.x + 1},${cell.y}`);
        const hasUp = occupied.has(`${cell.x},${cell.y + 1}`);
        const hasDown = occupied.has(`${cell.x},${cell.y - 1}`);

        // 有相邻格时向对方延伸半格（两格在中线相遇），并把接缝处的角改直角。
        const left = hasLeft ? cellW / 2 + SEAM_OVERLAP : half;
        const right = hasRight ? cellW / 2 + SEAM_OVERLAP : half;
        const top = hasUp ? cellH / 2 + SEAM_OVERLAP : half;
        const bottom = hasDown ? cellH / 2 + SEAM_OVERLAP : half;

        const rTL = hasLeft || hasUp ? 0 : corner;
        const rTR = hasRight || hasUp ? 0 : corner;
        const rBR = hasRight || hasDown ? 0 : corner;
        const rBL = hasLeft || hasDown ? 0 : corner;

        cellPath(
            context,
            cell.screenX,
            cell.screenY,
            left,
            right,
            top,
            bottom,
            rTL,
            rTR,
            rBR,
            rBL
        );
        context.fillStyle = colorForLevel(cell.level);
        context.fill();
    }
    context.restore();
}
