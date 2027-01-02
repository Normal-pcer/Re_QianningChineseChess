/**
 * 「裂空之人」与「空之隙 / 裂空」规则（实验模式）。
 *
 * 规则要点：
 * - 卡牌「裂空之人」：选一个格点，其周围 3×3 格点区域成为「空之隙」入口，持续 5 回合（10 轮）。
 *   入口记录阵营颜色：红方入口只能红方棋子进入，黑方同理；允许多个入口并存。
 * - 坐标空间：整数格点是棋盘正常空间；方格内部为半整数坐标 `(ix + 0.5, iy + 0.5)`，
 *   「位于空之隙」⇔ 棋子坐标的 x、y 均为半整数。不需要额外标记。
 * - 进入：只有站在己方颜色的有效入口格点上，主动移动进相邻的方格中心才算进入（获得裂空 III）；
 *   或者通过友军换位进入。其他任何方式不能进入空之隙。
 *   将 / 帅无论如何都不能进入空之隙（包括通过友军换位）。
 * - 退出：方格内的棋子可以随时移动到相邻的 4 个整数格点（坐标变整数即离开空之隙、移除裂空）。
 *   入口到期消失后，已处于空之隙中的棋子仍能在半整数点之间正常移动，也能正常退回格点离开。
 * - 裂隙内移动：可在半整数点之间按后八向射线移动（只能穿过整数坐标的棋子，会被半整数坐标棋子挡住）；
 *   也可移动到相邻 4 个整数格点。移动与正常走子一样结束本轮（nextRound）。
 * - 裂隙内攻击：八向王后射线上的半整数敌方棋子（被半整数棋子遮挡，无视整数棋子）+ 相邻 4 个整数格点上的敌方棋子。
 *   攻击不造成击退；击杀目标时照常追击移动到死者原位；非致死攻击后自己保持原位。
 *   站在有效入口格点上的裂隙外棋子，也可以额外攻击相邻 4 个方格内的敌方棋子（友军仍不可攻击）。
 * - 裂隙内棋子不受任何击退（由 Damage.apply 统一保证）。
 * - 裂空状态（计数器即效果等级）：
 *   - 初始 III；III 与 II 描述相同，可以移动或发动攻击；每次真正攻击后降一级（III→II→I）。
 *   - I 级不能再攻击任何棋子，但仍可移动、可与友军换位。
 *   - 与相邻 4 个格点上的己方棋子换位：不造成伤害、不触发攻击效果、保留效果等级不减——
 *     进入方格的友军继承原持有者的裂空等级（如裂空 II 的 A 与格点上 B 换位后 B 得 II），离开方格的失去裂空。
 *     两个都在方格内（裂隙内）的己方棋子之间不能换位。
 */

import { ActionCard, registerActionCardType } from "./actionCard.js";
import { AttributeModifier } from "./attributeProvider.js";
import { castCardToTarget, hideCardShowcase, screenPointOfGrid } from "./cardShowcase.js";
import { returnCardById } from "./cardLooting.js";
import { registerLevelDescriptionFactory, StatusEffect } from "./effect.js";
import { Piece, PieceType, pieces } from "./piece.js";
import {
    PieceActionStrategy,
    PieceAttackingStrategy,
    PieceMovingStrategy,
} from "./pieceStrategy.js";
import { Position } from "./position.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import {
    getCurrentSelection,
    ItemType,
    SelectionManager,
    setCurrentSelection,
    SingleSelection,
} from "./selection.js";
import { TypeRegistry } from "./serialize.js";
import { CRACK_CARD_ID } from "./specialCardIds.js";
import { getCurrentTeam, registerWorldRenderHook, round } from "./round.js";
import {
    registerAfterPieceMoveHook,
    registerExtraAttackTargetsHook,
    registerExtraMoveDestinationsHook,
    registerRoundRulesHook,
    registerSwapExecutorHook,
    registerSwapTargetsHook,
    recordTrajectoryAction,
    runAfterPieceMoveHooks,
} from "./ruleHooks.js";
import { world } from "./world.js";

export const CRACK_ID = "crack";
export const VOID_ENTRANCE_DURATION_ROUNDS = 10; // 5 回合 = 10 轮

export interface VoidEntranceData {
    id: string;
    centerX: number;
    centerY: number;
    /** 入口颜色（阵营）：红方入口只能红方棋子进入，黑方同理。 */
    team: string;
    /** 最后有效的 world.round（含）。 */
    expire: number;
}

/* ------------------------------ 几何工具 ------------------------------ */

export function pieceAtExact(x: number, y: number): Piece | null {
    return (
        pieces.find(
            (p) => !p.dead && Math.abs(p.position.x - x) < 1e-6 && Math.abs(p.position.y - y) < 1e-6
        ) ?? null
    );
}

export function isVoidPiece(piece: Piece): boolean {
    return !piece.dead && piece.position.isVoidInterior();
}

function inHalfBounds(x: number, y: number): boolean {
    return x >= 0.5 && x <= 7.5 && y >= 0.5 && y <= 8.5;
}

function inGridBounds(x: number, y: number): boolean {
    return x >= 0 && x <= 8 && y >= 0 && y <= 9 && Number.isInteger(x) && Number.isInteger(y);
}

/** 方格中心的 4 个角格点（相邻整数格点）。 */
export function adjacentIntegerCorners(pos: Position): Position[] {
    const ix = Math.floor(pos.x + 1e-6);
    const iy = Math.floor(pos.y + 1e-6);
    const out: Position[] = [];
    for (const [x, y] of [
        [ix, iy],
        [ix + 1, iy],
        [ix, iy + 1],
        [ix + 1, iy + 1],
    ]) {
        if (inGridBounds(x, y)) out.push(new Position(x, y, true));
    }
    return out;
}

/** 整数格点周围的 4 个方格中心（相邻半整数节点）。 */
export function adjacentSquareCenters(gx: number, gy: number): Position[] {
    const out: Position[] = [];
    for (const [x, y] of [
        [gx - 0.5, gy - 0.5],
        [gx + 0.5, gy - 0.5],
        [gx - 0.5, gy + 0.5],
        [gx + 0.5, gy + 0.5],
    ]) {
        if (inHalfBounds(x, y)) out.push(new Position(x, y, true));
    }
    return out;
}

const QUEEN_DIRS: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
];

/* ------------------------------ 入口状态查询 ------------------------------ */

function entranceList(): VoidEntranceData[] {
    if (!Array.isArray(world.voidEntrances)) world.voidEntrances = [];
    return world.voidEntrances as VoidEntranceData[];
}

export function activeEntrances(): VoidEntranceData[] {
    return entranceList().filter((entry) => entry.expire >= world.round);
}

/** 格点 (gx, gy) 是否为 team 阵营有效入口（3×3 区域之一格）。 */
export function isEntranceGridForTeam(gx: number, gy: number, team: string): boolean {
    if (!inGridBounds(gx, gy)) return false;
    return activeEntrances().some(
        (entry) =>
            entry.team === team &&
            Math.abs(gx - entry.centerX) <= 1 &&
            Math.abs(gy - entry.centerY) <= 1
    );
}

/** 格点 (gx, gy) 是否为任意有效入口格点（用于「站在裂隙入口上可攻击相邻方格敌人」）。 */
export function isActiveEntranceGrid(gx: number, gy: number): boolean {
    if (!inGridBounds(gx, gy)) return false;
    return activeEntrances().some(
        (entry) => Math.abs(gx - entry.centerX) <= 1 && Math.abs(gy - entry.centerY) <= 1
    );
}

/* ------------------------------ 裂空状态与生命周期 ------------------------------ */

const CRACK_SHORT_DESCRIPTION = "可在「空之隙」内移动或攻击；攻击使效果降级";

function crackTexts(level: number) {
    if (level <= 1) {
        return {
            description: "可在「空之隙」内移动与换位，不能再攻击",
            fullDescription:
                "裂空 I 级：你仍可以在「空之隙」内（半整数格点之间及相邻 4 格点）移动，并与相邻 4 格点上的友军换位；" +
                "但不能再攻击裂隙内外的敌方棋子。离开「空之隙」后本效果移除。",
        };
    }
    return {
        description: CRACK_SHORT_DESCRIPTION,
        fullDescription:
            `裂空 ${level === 3 ? "III" : "II"} 级：可在「空之隙」内按后八向射线移动（穿不过半整数棋子），或退回相邻 4 格点离开空之隙；` +
            "可攻击射线上的敌方半整数棋子或相邻 4 格点上的敌方棋子（攻击无击退，击杀则追击到死者原位）。每次真正攻击使效果降一级：" +
            "III→II→I（初始 III 共可攻击 2 次）。与相邻 4 格点上的友军可互换位置：不造成伤害、不减等级，由进入方格的友军继承当前等级。" +
            "离开「空之隙」后本效果移除。",
    };
}

registerLevelDescriptionFactory(CRACK_ID, crackTexts);

export function findCrackEffect(piece: Piece): StatusEffect | null {
    return piece.statusEffects.find((e) => e.id === CRACK_ID && e.available) ?? null;
}

export function crackLevel(piece: Piece): number {
    return findCrackEffect(piece)?.level ?? 0;
}

export function removeCrack(piece: Piece): void {
    let changed = false;
    const kept: StatusEffect[] = [];
    for (const effect of piece.statusEffects) {
        if (effect.id === CRACK_ID) {
            effect.disable();
            changed = true;
        } else {
            kept.push(effect);
        }
    }
    if (changed) {
        piece.statusEffects = kept;
        piece.pruneModifiers();
        piece.draw();
    }
}

/** 将 / 帅永远不能进入空之隙。 */
function isVoidForbiddenPiece(piece: Piece): boolean {
    return piece.type === PieceType.Master;
}

/** 将 / 帅若因异常路径落入裂隙，强制退回最近的空闲整数格点。 */
function nearestEmptyGridPosition(pos: Position): Position | null {
    let best: Position | null = null;
    let bestDist = Infinity;
    for (let x = 0; x <= 8; x++) {
        for (let y = 0; y <= 9; y++) {
            if (pieceAtExact(x, y) !== null) continue;
            const dist = Math.abs(x - pos.x) + Math.abs(y - pos.y);
            if (dist < bestDist) {
                bestDist = dist;
                best = new Position(x, y, true);
            }
        }
    }
    return best;
}

export function applyCrack(piece: Piece, level: number = 3): void {
    if (piece.dead || isVoidForbiddenPiece(piece)) return;
    removeCrack(piece);
    const movingMod = new AttributeModifier(new CrackMovingStrategy());
    const attackMod = new AttributeModifier(new CrackAttackingStrategy());
    const actionMod = new AttributeModifier(new CrackActionStrategy());
    const effect = new StatusEffect(
        "裂空",
        CRACK_ID,
        CRACK_SHORT_DESCRIPTION,
        [movingMod, attackMod, actionMod],
        level,
        Infinity,
        null,
        crackTexts(level).fullDescription
    );
    effect.setLevelDescriptionFactory(CRACK_ID, crackTexts);
    effect.setLevel(Math.max(1, Math.min(3, Math.round(level))));
    piece.movingDestinationsCallbackProvider.area(0).modify(movingMod);
    piece.attackingTargetsCallback.area(0).modify(attackMod);
    piece.attackActionCallbackProvider.area(0).modify(actionMod);
    piece.statusEffects.push(effect);
    piece.draw();
}

/** 每次棋子位移（走子/追击等）后同步：进入半整数空间拿裂空 III，退回整数格点移除裂空。 */
registerAfterPieceMoveHook((piece) => {
    if (piece.dead) {
        if (findCrackEffect(piece)) removeCrack(piece);
        return;
    }
    if (isVoidForbiddenPiece(piece) && piece.position.isVoidInterior()) {
        // 兜底：将 / 帅绝不进入空之隙（正常走子、换位都已在入口处拦截）。
        const exit = nearestEmptyGridPosition(piece.position);
        if (exit !== null) piece.position = exit;
        removeCrack(piece);
        return;
    }
    const inVoid = piece.position.isVoidInterior();
    const hasCrack = findCrackEffect(piece) !== null;
    if (inVoid && !hasCrack) {
        applyCrack(piece, 3);
    } else if (!inVoid && hasCrack) {
        removeCrack(piece);
    }
});

/* ------------------------------ 移动 / 攻击 / 换位计算 ------------------------------ */

/** 裂隙内半整数点之间的后八向射线移动落点（被半整数棋子挡，穿得过整数棋子）。 */
export function voidQueenHalfMoves(piece: Piece): Position[] {
    if (!isVoidPiece(piece)) return [];
    const { x: px, y: py } = piece.position;
    const out: Position[] = [];
    for (const [dx, dy] of QUEEN_DIRS) {
        for (let k = 1; ; k++) {
            const cx = px + dx * k;
            const cy = py + dy * k;
            if (!inHalfBounds(cx, cy)) break;
            if (pieceAtExact(cx, cy) !== null) break; // 半整数棋子不可穿过也不可落子其上
            out.push(new Position(cx, cy, true));
        }
    }
    return out;
}

/** 方格内棋子可退回的相邻 4 个空整数格点。 */
export function voidGridExits(piece: Piece): Position[] {
    if (!isVoidPiece(piece)) return [];
    return adjacentIntegerCorners(piece.position).filter((pos) => pieceAtExact(pos.x, pos.y) === null);
}

/** 裂隙内棋子的敌方攻击目标位置（等级 I 时为空数组）。 */
export function voidEnemyAttackPositions(piece: Piece): Position[] {
    if (!isVoidPiece(piece)) return [];
    if (crackLevel(piece) < 2) return [];
    const { x: px, y: py } = piece.position;
    const out: Position[] = [];
    for (const [dx, dy] of QUEEN_DIRS) {
        for (let k = 1; ; k++) {
            const cx = px + dx * k;
            const cy = py + dy * k;
            if (!inHalfBounds(cx, cy)) break;
            const occupant = pieceAtExact(cx, cy);
            if (occupant !== null) {
                if (occupant.team !== piece.team) out.push(new Position(cx, cy, true));
                break; // 被前方半整数棋子遮挡；整数棋子不在这条步进点上故天然穿过
            }
        }
    }
    for (const corner of adjacentIntegerCorners(piece.position)) {
        const occupant = pieceAtExact(corner.x, corner.y);
        if (occupant !== null && occupant.team !== piece.team) out.push(corner);
    }
    return out;
}

/** 友军换位目标：仅限相邻 4 个整数格点上的友军（方格内的己方棋子不能换位）。 */
export function voidSwapTargets(piece: Piece): Piece[] {
    if (!isVoidPiece(piece)) return [];
    const out: Piece[] = [];
    for (const corner of adjacentIntegerCorners(piece.position)) {
        const occupant = pieceAtExact(corner.x, corner.y);
        if (
            occupant !== null &&
            occupant !== piece &&
            occupant.team === piece.team &&
            !isVoidForbiddenPiece(occupant)
        ) {
            out.push(occupant);
        }
    }
    return out;
}

/**
 * 执行换位：A（方格内）与相邻格点上的友军 B 交换位置。
 * B 继承 A 当前的裂空等级；A 离开空之隙，失去裂空。保留等级、不造成伤害、不触发攻击效果。
 */
export function executeVoidSwap(a: Piece, b: Piece): boolean {
    if (!isVoidPiece(a) || b.dead || a.team !== b.team) return false;
    if (isVoidForbiddenPiece(b)) return false;
    if (crackLevel(a) < 1) return false;
    if (!voidSwapTargets(a).includes(b)) return false;

    const inheritedLevel = crackLevel(a);
    const posA = new Position(a.position.x, a.position.y, true);
    const posB = new Position(b.position.x, b.position.y, true);
    a.position = posB;
    b.position = posA;
    runAfterPieceMoveHooks(a, posA, true);
    runAfterPieceMoveHooks(b, posB, true);
    removeCrack(a);
    applyCrack(b, inheritedLevel);
    a.draw();
    b.draw();
    return true;
}

/* ------------------------------ 策略类（可随快照序列化） ------------------------------ */

@TypeRegistry.register()
export class CrackMovingStrategy extends PieceMovingStrategy {
    getPosition(piece: Piece): Position[] {
        if (!isVoidPiece(piece)) return [];
        return [...voidQueenHalfMoves(piece), ...voidGridExits(piece)];
    }
}

@TypeRegistry.register()
export class CrackAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece: Piece): Position[] {
        return voidEnemyAttackPositions(piece);
    }
}

const stayPut = (piece: Piece) => piece.position;
const stayTarget = (_source: Piece, target: Piece) => target.position;

@TypeRegistry.register()
export class CrackActionStrategy extends PieceActionStrategy {
    attack(piece: Piece, target: Piece): boolean {
        if (piece.dead || target.dead || piece.team === target.team) return false;
        if (!isVoidPiece(piece) || crackLevel(piece) < 2) return false;
        const damage = piece.SimulateAttack(target);
        damage.isAttack = true;
        damage.repelTarget = stayTarget;
        damage.quasiMoveTarget = stayPut;
        damage.apply();

        const effect = findCrackEffect(piece);
        if (effect && !piece.dead) {
            effect.setLevel(Math.max(1, (effect.level ?? 3) - 1));
            piece.draw();
        }
        return true;
    }
}

/* ------------------------------ 注入底层钩子 ------------------------------ */

registerExtraMoveDestinationsHook((piece) => {
    if (piece.dead || isVoidForbiddenPiece(piece)) return [];
    if (piece.position.isVoidInterior() || !piece.position.isIntegerGridPos()) return [];
    const gx = piece.position.x;
    const gy = piece.position.y;
    if (!isEntranceGridForTeam(gx, gy, piece.team)) return [];
    return adjacentSquareCenters(gx, gy).filter((pos) => pieceAtExact(pos.x, pos.y) === null);
});

registerExtraAttackTargetsHook((piece) => {
    if (piece.dead || piece.position.isVoidInterior() || !piece.position.isIntegerGridPos()) return [];
    const gx = piece.position.x;
    const gy = piece.position.y;
    if (!isActiveEntranceGrid(gx, gy)) return [];
    return adjacentSquareCenters(gx, gy)
        .map((pos) => pieceAtExact(pos.x, pos.y))
        .filter((target): target is Piece => target !== null && target.team !== piece.team)
        .map((target) => new Position(target.position.x, target.position.y, true));
});

registerSwapTargetsHook((piece) => voidSwapTargets(piece));
registerSwapExecutorHook((a, b) => executeVoidSwap(a, b));

/* ------------------------------ 入口场地层 ------------------------------ */

function clearEntranceLayer() {
    if (typeof document === "undefined") return;
    const gameboard = document.getElementById("gameboard");
    if (!gameboard) return;
    const old = gameboard.querySelector(".void-entrance-canvas");
    if (old && old.parentElement) old.parentElement.removeChild(old);
}

export function renderVoidEntranceLayer() {
    if (typeof document === "undefined") return;
    const gameboard = document.getElementById("gameboard");
    if (!gameboard) return;
    const entrances = activeEntrances();
    if (entrances.length === 0) {
        clearEntranceLayer();
        return;
    }

    let canvas = gameboard.querySelector(".void-entrance-canvas") as HTMLCanvasElement | null;
    if (!canvas) {
        canvas = document.createElement("canvas");
        if (typeof canvas.getContext !== "function") return;
        canvas.className = "void-entrance-canvas";
        canvas.style.cssText =
            "position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:0;";
        const piecesLayer = document.getElementById("pieces");
        if (piecesLayer && piecesLayer.parentElement === gameboard) {
            gameboard.insertBefore(canvas, piecesLayer);
        } else {
            gameboard.appendChild(canvas);
        }
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const refHost =
        (gameboard.offsetParent as HTMLElement | null) ??
        (document.getElementById("center-column") as HTMLElement | null) ??
        gameboard;
    const cssWidth = Math.max(1, refHost.clientWidth || window.innerWidth);
    const cssHeight = Math.max(1, refHost.clientHeight || window.innerHeight);
    const lowPerf = isLowPerformanceMode();
    const dpr = lowPerf ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
        canvas.width = Math.round(cssWidth * dpr);
        canvas.height = Math.round(cssHeight * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const origin = new Position(0, 0, true);
    const originScreen = { x: origin.screenX, y: origin.screenY };
    const unitX = new Position(1, 0, true).screenX - originScreen.x;
    const unitY = new Position(0, 1, true).screenY - originScreen.y;

    for (const entry of entrances) {
        const isRed = entry.team === "red";
        const minX = Math.max(0, entry.centerX - 1);
        const maxX = Math.min(8, entry.centerX + 1);
        const minY = Math.max(0, entry.centerY - 1);
        const maxY = Math.min(9, entry.centerY + 1);
        const topLeft = new Position(minX, maxY, true);
        const x0 = topLeft.screenX - unitX * 0.45;
        const y0 = topLeft.screenY + unitY * 0.45;
        const w = (maxX - minX + 0.9) * unitX;
        const h = (maxY - minY + 0.9) * Math.abs(unitY);

        ctx.save();
        ctx.fillStyle = isRed ? "rgba(220, 38, 38, 0.17)" : "rgba(37, 99, 235, 0.16)";
        ctx.strokeStyle = isRed ? "rgba(220, 38, 38, 0.85)" : "rgba(29, 78, 216, 0.85)";
        ctx.lineWidth = lowPerf ? 1.5 : 2.6;
        if (!lowPerf) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.rect(x0, y0, w, h);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // 低性能模式省略方格中心的小菱形装饰，只保留 3×3 入口范围（玩法关键信息）
        if (!lowPerf) for (let gx = minX; gx <= maxX; gx++) {
            for (let gy = minY; gy <= maxY; gy++) {
                for (const sq of adjacentSquareCenters(gx, gy)) {
                    const sx = originScreen.x + sq.x * unitX;
                    const sy = new Position(sq.x, sq.y, true).screenY;
                    const r = Math.min(unitX, Math.abs(unitY)) * 0.11;
                    ctx.fillStyle = isRed ? "rgba(220, 38, 38, 0.38)" : "rgba(29, 78, 216, 0.38)";
                    ctx.beginPath();
                    ctx.moveTo(sx, sy - r);
                    ctx.lineTo(sx + r, sy);
                    ctx.lineTo(sx, sy + r);
                    ctx.lineTo(sx - r, sy);
                    ctx.closePath();
                    ctx.fill();
                }
            }
        }
        ctx.restore();
    }
}

registerWorldRenderHook(() => renderVoidEntranceLayer());

registerRoundRulesHook(() => {
    const before = entranceList().length;
    const alive = activeEntrances();
    if (before !== alive.length) {
        world.voidEntrances = alive;
        renderVoidEntranceLayer();
    }
});

/* ------------------------------ 施放裂空入口 ------------------------------ */

export function castCrackEntrance(team: string, rawCenter: Position): boolean {
    const grid = rawCenter.integerGrid();
    if (!inGridBounds(grid.x, grid.y)) return false;
    const list = entranceList();
    const id = `${team}-void-${grid.x}-${grid.y}-r${round}-${list.length}`;
    list.push({
        id,
        centerX: grid.x,
        centerY: grid.y,
        team,
        expire: world.round + VOID_ENTRANCE_DURATION_ROUNDS - 1,
    });
    world.voidEntrances = list;
    renderVoidEntranceLayer();
    return true;
}

export class CrackPersonCard extends ActionCard {
    constructor() {
        super(
            "裂空之人",
            CRACK_CARD_ID,
            "撕裂空间，开辟裂隙之人……",
            "选择棋盘上的一个格点：以其为中心的 3×3 格点区域成为「空之隙」的入口，持续 5 回合（10 轮），入口带有施放方的颜色。" +
                "站在己方颜色入口格点上的棋子可主动走进相邻方格内部（进入「空之隙」，获得「裂空 III」）；" +
                "站在入口格点上的棋子也可额外攻击相邻方格内的敌方棋子（不能攻击友军）。红/黑入口各自限制同色棋子进入，多个入口可并存。" +
                "将 / 帅无论如何都不能进入「空之隙」，也不能通过友军换位进入。",
            "legendary",
            "crack"
        );
    }

    canTarget(target: Piece | Position | null): boolean {
        return (
            target instanceof Position &&
            Number.isInteger(target.x) &&
            Number.isInteger(target.y) &&
            inGridBounds(target.x, target.y)
        );
    }

    applyTarget(target: Piece | Position | null): void {
        if (this.canTarget(target) && target instanceof Position) {
            castCrackEntrance(getCurrentTeam(), target.integerGrid());
        }
    }

    onApply(): void {
        const currentSelection = getCurrentSelection();
        const targetSelection = new SelectionManager(
            new SingleSelection(
                [],
                ItemType.Grid,
                `请选择要开启「空之隙」入口的格点`,
                (item) => {
                    if (!(item.data instanceof Position)) return false;
                    return item.data.integerGrid().isIntegerGridPos() && this.canTarget(item.data.integerGrid());
                },
                null,
                false
            )
        )
            .once()
            .oncancel(() => {
                hideCardShowcase();
                returnCardById(this.id);
            })
            .replaceWithFinally(currentSelection)
            .final((results) => {
                const data = results[0]?.data;
                if (data instanceof Position) {
                    const team = getCurrentTeam();
                    const grid = data.integerGrid();
                    recordTrajectoryAction({
                        kind: "card",
                        cardId: this.id,
                        targetKind: "position",
                        x: grid.x,
                        y: grid.y,
                    });
                    castCardToTarget(this, screenPointOfGrid(grid), () => {
                        castCrackEntrance(team, grid);
                    });
                }
            });
        setCurrentSelection(targetSelection);
    }
}

registerActionCardType(CrackPersonCard, CRACK_CARD_ID);
