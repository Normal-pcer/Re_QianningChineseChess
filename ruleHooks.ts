/**
 * 跨模块规则扩展钩子（零运行时依赖）。
 *
 * 用来让 `crackSpace.ts` / `retrograde.ts` 等规则模块向底层 `piece.ts`、`selection.ts`
 * 注入额外走法、额外攻击目标、友军换位与位置变化回调，而无需让底层模块反向 import 它们。
 */

import type { Piece } from "./piece.js";
import type { Position } from "./position.js";

type PositionHook = (piece: Piece) => Position[];
type PieceListHook = (piece: Piece) => Piece[];
type SyncHook = (piece: Piece) => void;
type AfterMoveHook = (piece: Piece, fromPosition?: Position, forced?: boolean) => void;

const extraMoveHooks: PositionHook[] = [];
const extraAttackHooks: PositionHook[] = [];
const swapTargetHooks: PieceListHook[] = [];
type SwapExecutorHook = (a: Piece, b: Piece) => boolean;
const swapExecutorHooks: SwapExecutorHook[] = [];

export function registerSwapExecutorHook(hook: SwapExecutorHook) {
    swapExecutorHooks.push(hook);
}

export function runSwapExecute(a: Piece, b: Piece): boolean {
    for (const hook of swapExecutorHooks.slice()) {
        const result = hook(a, b);
        if (result) return true;
    }
    return false;
}

const afterMoveHooks: AfterMoveHook[] = [];
const roundRulesHooks: Array<() => void> = [];
const preRoundRulesHooks: Array<(round: number) => void> = [];

export function registerPreRoundRulesHook(hook: (round: number) => void) {
    preRoundRulesHooks.push(hook);
}

export function runPreRoundRulesHooks(round: number) {
    for (const hook of preRoundRulesHooks.slice()) hook(round);
}
let scriptedInputBlocker: (() => boolean) | null = null;

export function registerRoundRulesHook(hook: () => void) {
    roundRulesHooks.push(hook);
}

export function runRoundRulesHooks() {
    for (const hook of roundRulesHooks.slice()) hook();
}

function dedupePositions(list: Position[]): Position[] {
    const seen = new Set<string>();
    const out: Position[] = [];
    for (const pos of list) {
        const key = `${pos.x},${pos.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(pos);
    }
    return out;
}

export function registerExtraMoveDestinationsHook(hook: PositionHook) {
    extraMoveHooks.push(hook);
}

export function runExtraMoveDestinations(piece: Piece): Position[] {
    const out: Position[] = [];
    for (const hook of extraMoveHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result)) out.push(...result);
    }
    return dedupePositions(out);
}

export function registerExtraAttackTargetsHook(hook: PositionHook) {
    extraAttackHooks.push(hook);
}

export function runExtraAttackTargets(piece: Piece): Position[] {
    const out: Position[] = [];
    for (const hook of extraAttackHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result)) out.push(...result);
    }
    return dedupePositions(out);
}

export function registerSwapTargetsHook(hook: PieceListHook) {
    swapTargetHooks.push(hook);
}

export function runSwapTargets(piece: Piece): Piece[] {
    const out: Piece[] = [];
    for (const hook of swapTargetHooks.slice()) {
        const result = hook(piece);
        if (Array.isArray(result)) {
            for (const item of result) {
                if (!out.includes(item)) out.push(item);
            }
        }
    }
    return out;
}

/**
 * 棋子位置变化（含击退、击杀追击、走子）后触发，用来同步空之隙/裂空状态。
 * fromPosition 为移动前的位置；forced 为 true 表示击退 / 追击 / 技能位移等被动位移（非主动走子）。
 */
export function registerAfterPieceMoveHook(hook: AfterMoveHook) {
    afterMoveHooks.push(hook);
}

export function runAfterPieceMoveHooks(piece: Piece, fromPosition?: Position, forced?: boolean) {
    for (const hook of afterMoveHooks.slice()) hook(piece, fromPosition, forced);
}

/** 追忆自动重演期间接管输入：返回 true 时拦截玩家手动点击/出牌/抽卡/悔棋。 */
export function setScriptedInputBlocker(blocker: (() => boolean) | null) {
    scriptedInputBlocker = blocker;
}

export function isScriptedInputBlocked(): boolean {
    return scriptedInputBlocker !== null ? scriptedInputBlocker() : false;
}

/* ------------------------------ 轨迹录制与用卡禁用 ------------------------------ */

export type TrajectoryActionRecord =
    | {
          kind: "card";
          cardId: string;
          targetKind: "piece" | "position" | "none";
          targetPieceId?: string;
          /** 需要两枚棋子的卡牌（如「移花接木」）的第二目标棋子 id。 */
          secondTargetPieceId?: string;
          x?: number;
          y?: number;
      }
    | { kind: "move"; pieceId: string; x: number; y: number }
    | { kind: "attack"; pieceId: string; targetPieceId: string; targetX: number; targetY: number }
    | { kind: "swap"; pieceId: string; targetPieceId: string }
    | { kind: "draw" }
    | { kind: "reconstruct"; sacrificedCardId: string; chosenCardId: string };

let trajectoryRecorder: ((rec: TrajectoryActionRecord) => void) | null = null;
const cardUseBanHooks: Array<(cardId: string) => boolean> = [];

export function setTrajectoryRecorder(fn: ((rec: TrajectoryActionRecord) => void) | null) {
    trajectoryRecorder = fn;
}

export function recordTrajectoryAction(rec: TrajectoryActionRecord) {
    if (trajectoryRecorder !== null) trajectoryRecorder(rec);
}

export function registerCardUseBanHook(fn: (cardId: string) => boolean) {
    cardUseBanHooks.push(fn);
}

export function isCardUseBanned(cardId: string): boolean {
    return cardUseBanHooks.some((fn) => fn(cardId));
}
