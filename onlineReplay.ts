/**
 * 远端动作回放（联机模式）。
 *
 * 服务器只转发「整份世界快照」，而快照里的 world.actionHistory 本来就带着每一轮双方
 * 真人做过的动作记录（出牌 / 走子 / 攻击 / 换位 / 抽卡 / 重构）。收到远端快照时，
 * 本端不直接静默替换世界，而是把本端还缺的动作按顺序用与真人完全相同的入口重演一遍：
 * 选子高亮与伤害预览、卡牌悬浮大卡与粒子施放、走子 / 攻击、伤害数字、生之印与浴火演出、
 * 结算动画……全部由原版逻辑自然产生，就好像「对面那个人坐在这台电脑前操作」。
 *
 * 重演结束后由 onlineSync 校验 captureWorld() 是否与远端快照逐字节一致：
 * - 一致：采用重演结果（双方动作日志也一致，后续增量还能继续回放）；
 * - 不一致或重演出错：退回 installWorld() 静默装载，保证最终一致。
 *
 * 输入隔离：重演期间通过 scriptedInputBlocker 拦下真人的棋盘 / 手牌 / 抽卡操作；
 * 重演自己调用入口时临时放行（只在一次同步调用内放行，真人事件不可能插进来）。
 */

import { world } from "./world.js";
import { Piece, pieces } from "./piece.js";
import { Position } from "./position.js";
import { getPlayerFromTeam } from "./team.js";
import { createActionCard } from "./actionCard.js";
import { lootCard } from "./cardLooting.js";
import { getCurrentTeam, nextRound } from "./round.js";
import {
    getCurrentSelection,
    mainSelection,
    onGameboardClick,
    onPieceClick,
    resetMainSelection,
} from "./selection.js";
import {
    castCardToTarget,
    hideCardShowcase,
    screenPointOfGrid,
    screenPointOfPiece,
    showCardShowcase,
} from "./cardShowcase.js";
import { isInteractionLocked } from "./interactionLock.js";
import { isGameOver } from "./turnEvents.js";
import { recordTrajectoryAction, setScriptedInputBlocker, type TrajectoryActionRecord } from "./ruleHooks.js";

export interface RemoteReplayStats {
    /** 回放批次（一次远端快照的增量动作合集） */
    batches: number;
    /** 成功重演的动作总数 */
    actions: number;
    cards: number;
    moves: number;
    attacks: number;
    swaps: number;
    draws: number;
    reconstructs: number;
    /** 重演失败 / 校验不一致而退回静默装载的次数 */
    fallbacks: number;
    failures: number;
}

const stats: RemoteReplayStats = {
    batches: 0,
    actions: 0,
    cards: 0,
    moves: 0,
    attacks: 0,
    swaps: 0,
    draws: 0,
    reconstructs: 0,
    fallbacks: 0,
    failures: 0,
};

/** 自测 / 调试：查看回放统计（副本）。 */
export function getRemoteReplayStats(): RemoteReplayStats {
    return { ...stats };
}

/** 校验不一致退回静默装载时由 onlineSync 记账。 */
export function recordReplayFallback() {
    stats.fallbacks++;
}

/* ------------------------------ 输入隔离 ------------------------------ */

let replaying = false;
let programmatic = false;
const activeListeners: Array<(active: boolean) => void> = [];

/** 当前是否正在回放远端动作（真人输入应被拦下）。 */
export function isRemoteReplayActive(): boolean {
    return replaying;
}

/** 订阅回放开始 / 结束（online.ts 据此松开或重新占住交互锁）。 */
export function onRemoteReplayActiveChange(listener: (active: boolean) => void) {
    activeListeners.push(listener);
}

function notifyActive(active: boolean) {
    for (const listener of activeListeners.slice()) {
        try {
            listener(active);
        } catch (error) {
            console.warn("回放状态回调出错", error);
        }
    }
}

// 全局的「脚本化输入拦截」：追忆自动重演用的也是同一个钩子；联机模式固定标准规则，不会与追忆同时启用。
// 回放期间拦截真人点击；回放自己调用入口的同步瞬间放行。
setScriptedInputBlocker(() => replaying && !programmatic);

function withProgrammatic<T>(fn: () => T): T {
    programmatic = true;
    try {
        return fn();
    } finally {
        programmatic = false;
    }
}

/* ------------------------------ 节奏 ------------------------------ */

/** 选中棋子 / 进入选目标后停留一下再点目标，让「选子高亮 → 落子」看起来像人在操作。 */
const SELECT_PREVIEW_MS = 240;
/** 每个动作结束后留一点余韵再接下一条。 */
const AFTER_ACTION_MS = 300;
/** 卡牌施放动画的安全超时：正常命中（约 720ms）就会返回，超时视为失败走静默装载兜底。 */
const CAST_TIMEOUT_MS = 8000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 等当前正在播放的演出（生之印、浴火、结算动画等）放完再继续。
 * 终局结算的浮层会一直持有交互锁直到玩家点掉，所以游戏结束时不再等待。
 */
async function waitForAnimations(): Promise<void> {
    while (isInteractionLocked() && !isGameOver()) {
        await sleep(40);
    }
}

/* ------------------------------ 单个动作 ------------------------------ */

/** 走子 / 攻击 / 换位：走真人的「点棋子 → 点目标格」入口，选子、提示、伤害预览与结算全由原版流程产生。 */
async function replayBoardAction(
    act: Extract<TrajectoryActionRecord, { kind: "move" | "attack" | "swap" }>
): Promise<void> {
    const piece = pieces.find((candidate) => candidate.id === act.pieceId);
    if (!piece || piece.dead) throw new Error(`找不到棋子 ${act.pieceId}`);
    if (piece.team !== getCurrentTeam()) throw new Error(`棋子 ${act.pieceId} 不属于当前行动方`);

    resetMainSelection();
    if (getCurrentSelection() !== mainSelection) throw new Error("选择器当前不可用");
    const selected = withProgrammatic(() => onPieceClick(piece));
    if (!selected) throw new Error(`无法选中棋子 ${act.pieceId}`);
    await sleep(SELECT_PREVIEW_MS);

    let target: Position;
    if (act.kind === "move") {
        target = new Position(act.x, act.y, true);
    } else if (act.kind === "attack") {
        target = new Position(act.targetX, act.targetY, true);
    } else {
        const partner = pieces.find((candidate) => candidate.id === act.targetPieceId);
        if (!partner || partner.dead) throw new Error(`找不到换位目标 ${act.targetPieceId}`);
        target = new Position(partner.position.x, partner.position.y, true);
    }

    const clicked = withProgrammatic(() => onGameboardClick(target));
    if (!clicked) throw new Error(`${act.kind} 的目标位置 ${target.toString()} 不可用`);
    await waitForAnimations();
}

/** 出牌：与手动出牌一致——记入轨迹、从手牌移除并重画手牌、展示悬浮大卡、播消散→粒子→命中演出，命中时结算效果。 */
async function replayCardAction(act: Extract<TrajectoryActionRecord, { kind: "card" }>): Promise<void> {
    const player = getPlayerFromTeam(getCurrentTeam());
    const index = player.actionCards.findIndex((candidate) => candidate.id === act.cardId);
    if (index < 0) throw new Error(`手牌里没有「${act.cardId}」`);
    const card = player.actionCards[index];

    let target: Piece | Position | null = null;
    if (act.targetKind === "piece") {
        const found = pieces.find((candidate) => candidate.id === act.targetPieceId);
        if (!found || found.dead) throw new Error(`卡牌目标 ${act.targetPieceId} 不在场`);
        target = found;
    } else if (act.targetKind === "position") {
        target = new Position(act.x ?? 0, act.y ?? 0, true);
    }
    let secondTarget: Piece | null = null;
    if (act.secondTargetPieceId !== undefined) {
        const found = pieces.find((candidate) => candidate.id === act.secondTargetPieceId);
        if (!found || found.dead) throw new Error(`卡牌第二目标 ${act.secondTargetPieceId} 不在场`);
        secondTarget = found;
    }
    if (!card.canTarget(target, secondTarget)) throw new Error(`卡牌「${act.cardId}」无法作用于该目标`);

    // 与真人操作同序：记录动作意图 → 扣手牌并重画 → 悬浮卡 → 施放动画命中时结算。
    recordTrajectoryAction(act);
    player.actionCards.splice(index, 1);
    player.showActionCards();

    const point = (() => {
        if (target instanceof Piece) {
            const a = screenPointOfPiece(target);
            const b = secondTarget !== null ? screenPointOfPiece(secondTarget) : null;
            if (a === null || b === null) return a ?? b;
            return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        }
        if (target instanceof Position) return screenPointOfGrid(target);
        return null;
    })();
    const generation = world.generation;

    await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (error?: unknown) => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            if (error !== undefined) reject(error instanceof Error ? error : new Error(String(error)));
            else resolve();
        };
        timer = setTimeout(() => finish(new Error(`卡牌「${act.cardId}」施放超时`)), CAST_TIMEOUT_MS);

        try {
            showCardShowcase(
                card,
                () => {
                    // 回放期间输入已被拦截，点背景不会发生；即便发生也不取消出牌。
                },
                { allowReconstruct: false } // 不给真人在回放途中点「重构」的机会
            );
        } catch (error) {
            // 悬浮卡只是展示层：构建失败时仍然继续播施放 / 结算，不能因 UI 问题放弃回放。
            console.warn("回放出牌：悬浮卡展示失败，直接施放", error);
        }
        try {
            castCardToTarget(card, point, () => {
                try {
                    // 世界若已被整体替换（例如超时后兜底装载），旧动画的命中回调不得再改新世界。
                    if (world.generation === generation) card.applyTarget(target, secondTarget);
                    finish();
                } catch (error) {
                    finish(error);
                }
            });
        } catch (error) {
            finish(error);
        }
    });

    hideCardShowcase();
    await waitForAnimations();
}

/** 抽卡：等同于点「抽卡」按钮（lootCard 自己会记轨迹、发牌并进入下一回合）。 */
async function replayDrawAction(): Promise<void> {
    lootCard();
    await waitForAnimations();
}

/** 重构：牺牲卡已从手牌移除，这里补记轨迹、换入所选产物并结束本回合。 */
async function replayReconstructAction(act: Extract<TrajectoryActionRecord, { kind: "reconstruct" }>): Promise<void> {
    const player = getPlayerFromTeam(getCurrentTeam());
    const index = player.actionCards.findIndex((candidate) => candidate.id === act.sacrificedCardId);
    if (index < 0) throw new Error(`手牌里没有要重构的「${act.sacrificedCardId}」`);
    recordTrajectoryAction(act);
    player.actionCards.splice(index, 1);
    player.actionCards.push(createActionCard(act.chosenCardId));
    player.showActionCards();
    nextRound();
    await waitForAnimations();
}

/* ------------------------------ 批次入口 ------------------------------ */

/**
 * 依次回放一批远端动作。返回 true 表示整批都执行完毕（状态是否与快照一致由调用方校验）；
 * 返回 false 表示中途失败，调用方应静默装载远端快照兜底。
 */
export async function replayRemoteActions(actions: TrajectoryActionRecord[]): Promise<boolean> {
    if (replaying || actions.length === 0) return false;
    replaying = true;
    notifyActive(true);

    let ok = true;
    let executed = 0;
    try {
        resetMainSelection();
        for (const act of actions) {
            if (isGameOver()) {
                // 对局已结束却还有后续动作：状态对不上，交给兜底。
                ok = false;
                break;
            }
            if (!act || typeof act !== "object" || typeof (act as any).kind !== "string") {
                ok = false;
                break;
            }
            await waitForAnimations();
            if (act.kind === "card") {
                await replayCardAction(act);
                stats.cards++;
            } else if (act.kind === "draw") {
                await replayDrawAction();
                stats.draws++;
            } else if (act.kind === "reconstruct") {
                await replayReconstructAction(act);
                stats.reconstructs++;
            } else if (act.kind === "move" || act.kind === "attack" || act.kind === "swap") {
                await replayBoardAction(act);
                if (act.kind === "move") stats.moves++;
                else if (act.kind === "attack") stats.attacks++;
                else stats.swaps++;
            } else {
                ok = false;
                break;
            }
            executed++;
            if (!isGameOver()) await sleep(AFTER_ACTION_MS);
        }
    } catch (error) {
        console.warn("回放远端动作失败，将改为整份装载快照：", error);
        ok = false;
    } finally {
        programmatic = false;
        try {
            hideCardShowcase();
        } catch {
            // 忽略展示层清理异常
        }
        try {
            resetMainSelection();
        } catch {
            // 忽略选择器清理异常
        }
        stats.batches++;
        stats.actions += executed;
        if (!ok) stats.failures++;
        replaying = false;
        notifyActive(false);
    }
    return ok;
}
