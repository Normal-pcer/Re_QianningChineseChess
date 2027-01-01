/**
 * 回血视觉反馈：绿色「+数字」飘字与回血 / 吸血虚线连线。
 *
 * - showHealNumber：在所有回血生效处展示，绿色、带「+」号、字号比伤害数字小（1.2em 对 1.6em），
 *   复用 #damage-numbers 容器与 damage-number 浮动淡出动画。
 * - showHealLink：在失血棋子与回血棋子之间连接一条虚线，默认持续约 1 秒：
 *     - kind = "heal"  → 绿色（「渎死」持有者消耗生命给己方棋子回血）
 *     - kind = "drain" → 深红色（「噬生 I」从受凋零伤害的敌方棋子处吸血）
 *   虚线画布插在 #pieces 之前（与 blightField.ts 同层位），位于棋子下方、不挡棋子与飘字。
 *   没有浏览器 DOM 或 canvas 2d 的环境（如无头自测假 DOM）会直接跳过，不创建定时器或残留节点。
 */

import { isDamageNumbersSuppressed } from "./damage.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import { resolveNumberDuration } from "./uiSkin.js";
import type { Piece } from "./piece.js";

export type HealLinkKind = "heal" | "drain";

/** 虚线连线默认持续时间（毫秒）。 */
export const HEAL_LINK_DURATION = 1000;
/** 回血飘字默认持续时间（毫秒）。 */
export const HEAL_NUMBER_DURATION = 850;

const HEAL_LINK_COLORS: Record<HealLinkKind, string> = {
    heal: "#1fa845", // 绿色
    drain: "#8b0000", // 深红色
};

const HEAL_NUMBER_COLOR = "#16a34a";

/**
 * 在指定屏幕坐标展示绿色「+amount」回血数字（比伤害数字更小）。
 */
export function showHealNumberAt(
    amount: number,
    screenX: number,
    screenY: number,
    lastTime: number = HEAL_NUMBER_DURATION
) {
    if (typeof document === "undefined") return;
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (isDamageNumbersSuppressed()) return;

    const parent = document.getElementById("damage-numbers") as HTMLElement | null;
    if (!parent) return;

    const effectElement = document.createElement("div");
    effectElement.innerText = `+${Math.round(amount)}`;
    effectElement.className = "damage-effect heal-number-effect";
    // 新版界面下回血飘字同样停留更久（经典界面仍为传入的原始时长）
    const duration = resolveNumberDuration(lastTime);
    effectElement.style.animation = `damage-number ${duration}ms ease-out`;
    effectElement.style.color = HEAL_NUMBER_COLOR;
    effectElement.style.fontSize = "1.2em"; // 普通伤害数字为 1.6em
    effectElement.style.fontWeight = "bold";
    effectElement.style.textShadow = "0 0 4px #ffffff, 0 0 2px #ffffff";

    setTimeout(() => {
        if (effectElement.parentElement === parent) parent.removeChild(effectElement);
    }, Math.max(20, duration - 20));

    parent.appendChild(effectElement);
    effectElement.style.left = `${screenX - effectElement.offsetWidth / 2}px`;
    effectElement.style.top = `${screenY - effectElement.offsetHeight / 2}px`;
}

/**
 * 在棋子当前位置展示一次实际回血量（传入实际增加的生命值，已扣除上限溢出）。
 */
export function showHealNumber(piece: Piece, actualHeal: number) {
    if (piece.dead || !Number.isFinite(piece.position.x) || !Number.isFinite(piece.position.y)) return;
    showHealNumberAt(
        actualHeal,
        piece.position.screenX,
        piece.position.screenY,
        HEAL_NUMBER_DURATION
    );
}

/**
 * 在两个棋子的屏幕坐标之间画一条持续约 1 秒的虚线（从失血点到回血点）。
 */
export function showHealLink(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    kind: HealLinkKind,
    lastTime: number = HEAL_LINK_DURATION
) {
    if (isLowPerformanceMode()) return;
    if (typeof document === "undefined") return;
    if (![fromX, fromY, toX, toY].every(Number.isFinite)) return;

    const gameboard = document.getElementById("gameboard");
    if (!gameboard) return;

    const canvas = document.createElement("canvas");
    if (typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.className = "heal-link-canvas";
    const piecesLayer = document.getElementById("pieces");
    if (piecesLayer && piecesLayer.parentElement === gameboard) {
        gameboard.insertBefore(canvas, piecesLayer);
    } else {
        gameboard.appendChild(canvas);
    }

    // 与 position.screenX / screenY 同一参考系（gameboard 的 offsetParent，即 #center-column）。
    const refHost =
        (gameboard.offsetParent as HTMLElement | null) ??
        (document.getElementById("center-column") as HTMLElement | null) ??
        gameboard;
    const cssWidth = Math.max(1, refHost.clientWidth || window.innerWidth);
    const cssHeight = Math.max(1, refHost.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const color = HEAL_LINK_COLORS[kind];
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.lineCap = "butt";
    ctx.setLineDash([11, 8]);
    ctx.shadowColor = color;
    ctx.shadowBlur = 5;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
    ctx.restore();

    canvas.style.animation = `heal-link-fade ${lastTime}ms ease-out forwards`;
    setTimeout(() => {
        if (canvas.parentElement === gameboard) gameboard.removeChild(canvas);
    }, Math.max(20, lastTime - 20));
}
