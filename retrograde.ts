/**
 * 「逆时之人」、全局「追忆」状态与将/帅身上的「逆时」效果（实验模式）。
 *
 * 规则要点（已确认）：
 * - 3 回合 = 6 轮。
 * - 「逆时之人」：立即回溯 3 回合（6 轮）进度，游戏进入全局「追忆」状态（独立计时，持续 6 轮），
 *   并为自己方「将/帅」赋予 6 轮「逆时」。
 * - 「追忆」期间：
 *   - 若一方将/帅有「逆时」→ 该方整方所有棋子自由行动（可正常出多张牌，也可选择抽卡；
 *     但移动/攻击/抽卡任意一个执行后立即结束本轮进入下一轮，和平时一致）。
 *   - 若一方将/帅没有「逆时」→ 该方在本轮按「既定轨迹」自动重演，重演动画一切照常
 *     （悬浮卡粒子施放、伤害飘字、血条变化等），并用悬浮文字提示「接受「命运」的指引……」。
 *   - 轨迹记录整轮行动序列：先依次用卡（0..N 张），再移动/攻击/抽卡。
 *     卡牌绑定棋子 id（选格点卡牌记目标格点坐标）。
 *   - 卡牌被忽略（不消耗该卡、留在手牌里，不影响后续其他动作）的情形：
 *     ① 当前手牌里已无该卡（本该使用的技能卡不再存在）；
 *     ② 应施加卡牌的目标棋子已死亡；
 *     ③ 卡在、目标也未死，但卡牌自身的目标条件校验（card.canTarget）不通过。
 *     「追忆」期间双方也不能使用「逆时之人」（其出现在轨迹中时同样忽略）。
 *   - 以下情况「判定失败」→ break 后续所有动作，直接跳过本轮（nextRound，规则与持续时间照常扣除）：
 *     ① 本应移动或攻击的棋子已经死亡；
 *     ② 本应「抽卡」但当前手牌已满（达到 6 张上限）；
 *     ③ 兜底：上述特例外任何原因导致轨迹无法合法执行（如目标点非合法移动/攻击点等）。
 *     特例复判（均以原计划棋子 P 当前位置查 P.attackTargets / P.destinations）：
 *     - 本应移动到的点位现成为 P 的合法攻击目标（有敌方棋子）→ 改为攻击；
 *     - 本应攻击的位置现变为 P 的合法空位（可移动）→ 改为移动。
 *   - 「追忆」期间双方均不能使用其他「逆时之人」；悔棋按钮置灰不可用，且不能从其他时刻跳入追忆轮次。
 *   - 「追忆」恰好结束后，悔棋按钮恢复可点；但若此次悔棋目标会回到「追忆」内轮次，
 *     提示「无法重新回到追忆之中……」且不执行（等追忆后再走出新轮次后即可正常悔新轮次）。
 * - 将/帅死亡无论什么时候都直接判定游戏结束（piece.destroyed 原有 emitGameOver 逻辑），
 *   游戏结束后不再进行任何操作，重演立即中止。
 */

import { ActionCard, createActionCard, registerActionCardType } from "./actionCard.js";
import { lootCard } from "./cardLooting.js";
import {
    castCardToTarget,
    hideCardShowcase,
    screenPointOfGrid,
    screenPointOfPiece,
    showCardShowcase,
} from "./cardShowcase.js";
import { StatusEffect } from "./effect.js";
import { Piece, PieceType, pieces } from "./piece.js";
import { Position } from "./position.js";
import { resetMainSelection, setCurrentSelection, mainSelection } from "./selection.js";
import {
    nextRound,
    getCurrentTeam,
    newRound,
    renderWorld,
    runRoundRules,
    roundMap,
    skipRound,
} from "./round.js";
import { rebaseStrictSavesAtCurrentTurn } from "./save.js";
import {
    captureWorld,
    worldFromData,
    type WorldData,
} from "./snapshot.js";
import { resetGeneratorFromWorld } from "./random.js";
import { onWorldRestored, replaceWorld, world, notifyWorldRestored } from "./world.js";
import { isGameOver, onGameOver } from "./turnEvents.js";
import { waitUntilInteractable } from "./interactionLock.js";
import { getPlayerFromTeam } from "./team.js";
import {
    registerCardUseBanHook,
    registerPreRoundRulesHook,
    registerRoundRulesHook,
    setScriptedInputBlocker,
    setTrajectoryRecorder,
    runSwapExecute,
    type TrajectoryActionRecord,
} from "./ruleHooks.js";
import { setFateGuidanceBanner } from "./uiNotice.js";
import { PLAYER_CARD_COUNT_LIMIT, RETROGRADE_CARD_ID } from "./specialCardIds.js";

export const RETROGRADE_ID = "retrograde";
export const RETROGRADE_ROUNDS = 6; // 3 回合 = 6 轮
export const RETROGRADE_DURATION_TEXT = "持续 3 回合";

interface TrajectorySlot {
    round: number;
    team: string;
    actions: TrajectoryActionRecord[];
}

interface RetrogradeWorldState {
    active: boolean;
    casterTeam: string;
    startRound: number;
    /** 追忆最后有效的一轮（含）；world.round 超过它时追忆结束。独立计时。 */
    expireRound: number;
    trajectory: TrajectorySlot[];
}

/* ------------------------------ 基础查询 ------------------------------ */

export function isRetrogradeActive(): boolean {
    return !!(world.retrograde && (world.retrograde as RetrogradeWorldState).active);
}

export function findRetrogradeEffect(piece: Piece): StatusEffect | null {
    return piece.statusEffects.find((e) => e.id === RETROGRADE_ID && e.available) ?? null;
}

function masterOfTeam(team: string): Piece | null {
    return pieces.find((p) => !p.dead && p.team === team && p.type === PieceType.Master) ?? null;
}

/** 当前轮是否属于「自由方」（己方将/帅持有逆时）。 */
export function isCurrentSideFree(): boolean {
    if (!isRetrogradeActive()) return false;
    const master = masterOfTeam(getCurrentTeam());
    return master !== null && findRetrogradeEffect(master) !== null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let fastMode = false;
/** 自测专用：跳过重演里的表现等待与演出延迟，规则逻辑与动画调用路径完全一致。 */
export function setRetrogradeFastMode(value: boolean) {
    fastMode = value;
}

function nearExact(a: Position, b: Position): boolean {
    return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
}

/* ------------------------------ 轨迹录制与开局快照缓存 ------------------------------ */

/** 按轮号缓存「该轮回合规则结算前」的精确快照（不进快照本身，避免嵌套膨胀）。 */
const preRuleSnapshots = new Map<number, WorldData>();

export function seedRetrogradeInitialSnapshot() {
    preRuleSnapshots.clear();
    preRuleSnapshots.set(world.round, captureWorld());
}

/** 测试 / 重开对局时清空轨迹与预规则快照缓存并种入当前轮快照。 */
export function resetRetrogradeBuffers() {
    loopRunning = false;
    replayRunning = false;
    preRuleSnapshots.clear();
    preRuleSnapshots.set(world.round, captureWorld());
    setFateGuidanceBanner(false);
}

function historyEntryForCurrentRound() {
    if (!Array.isArray(world.actionHistory)) world.actionHistory = [];
    const r = world.round;
    const team = getCurrentTeam();
    let entry = world.actionHistory.find((e: any) => e.round === r && e.team === team);
    if (!entry) {
        entry = { round: r, team, actions: [] };
        world.actionHistory.push(entry);
        // 只保留最近 16 轮的意图记录
        world.actionHistory = world.actionHistory.filter((e: any) => e.round >= r - 16);
    }
    return entry;
}

setTrajectoryRecorder((rec: TrajectoryActionRecord) => {
    if (replayRunning) return; // 自动重演产生的动作不写回轨迹意图记录
    const entry = historyEntryForCurrentRound();
    entry.actions.push(rec);
});

registerPreRoundRulesHook((r) => {
    preRuleSnapshots.set(r, captureWorld());
    for (const key of Array.from(preRuleSnapshots.keys())) {
        if (key < r - 14 || key > r) preRuleSnapshots.delete(key);
    }
});

registerRoundRulesHook(() => {
    // 追忆独立计时到期后自动结束（world.round 已超过最后有效轮）
    const st = world.retrograde as RetrogradeWorldState | null;
    if (st && world.round > st.expireRound) {
        endRetrogradeState();
    }
});

onWorldRestored(() => {
    // 世界被整体替换（读档、悔棋或回溯本身）时，丢弃晚于当前轮的未来预规则快照缓存。
    for (const key of Array.from(preRuleSnapshots.keys())) {
        if (key > world.round) preRuleSnapshots.delete(key);
    }
    if (!isRetrogradeActive()) setFateGuidanceBanner(false);
});

onGameOver(() => {
    // 将帅死亡立即结束游戏，重演循环通过 isGameOver() 立即停下。
    setFateGuidanceBanner(false);
});

/* ------------------------------ 逆时状态与卡牌 ------------------------------ */

const RETROGRADE_SHORT_DESC = "在「追忆」期间摆脱「轨迹」束缚，自由行动";
const RETROGRADE_FULL_DESC =
    "「逆时」持续 3 回合（6 轮）：处于「追忆」期间，持有者所属阵营的所有棋子摆脱既定轨迹束缚，" +
    "可自由出卡、移动、攻击或抽卡（一次移动/攻击/抽卡结束当前轮）。" +
    "若己方将/帅没有「逆时」效果，则该方在对应轮次按既定轨迹自动行动。";

function grantRetrogradeEffect(master: Piece) {
    if (master.dead) return;
    const effect = new StatusEffect(
        "逆时",
        RETROGRADE_ID,
        RETROGRADE_SHORT_DESC,
        [],
        null,
        world.round + RETROGRADE_ROUNDS - 1,
        null,
        RETROGRADE_FULL_DESC
    );
    master.pushEffects(effect);
    master.draw();
}

registerCardUseBanHook((cardId) => cardId === RETROGRADE_CARD_ID && isRetrogradeActive());
setScriptedInputBlocker(() => {
    if (!isRetrogradeActive()) return false;
    if (isGameOver()) return true;
    return !isCurrentSideFree();
});

export class RetrogradePersonCard extends ActionCard {
    constructor() {
        super(
            "逆时之人",
            RETROGRADE_CARD_ID,
            "逆转时间之人……",
            "立即回溯 3 回合（6 轮）的进度，游戏进入持续 6 轮的全局「追忆」状态，并为自己的「将（帅）」赋予 6 轮「逆时」。" +
                "「追忆」期间：己方将帅有「逆时」时整方可自由行动（含出卡与抽卡）；将帅无「逆时」的一方按既定轨迹重演。" +
                "期间双方不能使用「逆时之人」，悔棋禁用。",
            "legendary",
            "retrograde"
        );
    }

    onApply(): void {
        castRetrograde(getCurrentTeam());
    }

    applyTarget(): void {
        this.onApply();
    }
}

registerActionCardType(RetrogradePersonCard, RETROGRADE_CARD_ID);

/* ------------------------------ 回溯入口 ------------------------------ */

export function castRetrograde(casterTeam: string): boolean {
    if (isRetrogradeActive() || isGameOver()) return false;
    const originalRound = world.round;
    const T = Math.max(0, originalRound - RETROGRADE_ROUNDS);

    // 1. 在回溯前提取原时间线的既定轨迹（每轮一槽，按轮号精确对齐）。
    const history: Array<{ round: number; team: string; actions: TrajectoryActionRecord[] }> =
        Array.isArray(world.actionHistory) ? world.actionHistory : [];
    const trajectory: TrajectorySlot[] = [];
    for (let r = T; r < originalRound; r++) {
        const entry = history.find((e: any) => e.round === r);
        trajectory.push({
            round: r,
            team: entry?.team ?? roundMap[r % 2] ?? "red",
            actions: entry?.actions ? (JSON.parse(JSON.stringify(entry.actions)) as TrajectoryActionRecord[]) : [],
        });
    }

    const snapshot = preRuleSnapshots.get(T);
    if (!snapshot) {
        console.warn(`逆时：找不到第 ${T} 轮的预规则快照，无法回溯`);
        return false;
    }

    // 2. 克隆一份预规则快照并直接物化替换世界（不重跑旧时间线规则、不弹悔棋栈）。
    const restored = worldFromData(JSON.parse(JSON.stringify(snapshot)) as WorldData);
    replaceWorld(restored);
    resetGeneratorFromWorld();
    notifyWorldRestored();

    // 新世界此刻 round === T（规则未跑）。设置独立的追忆全局状态与起始轮。
    const state: RetrogradeWorldState = {
        active: true,
        casterTeam,
        startRound: T,
        expireRound: T + RETROGRADE_ROUNDS - 1,
        trajectory,
    };
    world.retrograde = state;
    world.actionHistory = [];

    // 3. 正常结算起始轮 T 的回合开始规则（演出照常，lastTickedRound 保证幂等）。
    newRound({ animateLifeMarks: !fastMode });

    // 3.5 消耗本次施放的「逆时之人」：回溯会把 T 轮快照中的手牌一并还原，必须把这张已打出的卡从新时间线手牌中扣除。
    // 注意不能依赖 player.ts 里对旧 Player 实例的 splice（replaceWorld 后 world.players 已是新实例）。
    const casterPlayer = getPlayerFromTeam(casterTeam);
    const consumedCardIndex = casterPlayer.actionCards.findIndex((card) => card.id === RETROGRADE_CARD_ID);
    if (consumedCardIndex >= 0) casterPlayer.actionCards.splice(consumedCardIndex, 1);

    // 4. 给施法方的将/帅赋予 6 轮「逆时」。
    const master = masterOfTeam(casterTeam);
    if (master) grantRetrogradeEffect(master);

    // 5. 重建严格悔棋栈基线（追忆期间的快照都打上 inRetrograde 标记）。
    rebaseStrictSavesAtCurrentTurn();
    renderWorld();

    // 6. 启动追忆总控循环。
    void runRetrogradeLoop();
    return true;
}

function endRetrogradeState() {
    if (!world.retrograde) return;
    world.retrograde = null;
    setFateGuidanceBanner(false);
    setScriptedInputBlocker(() => (isRetrogradeActive() ? !isCurrentSideFree() || isGameOver() : false));
    if (!isGameOver()) {
        resetMainSelection();
        renderWorld();
        getPlayerFromTeam(getCurrentTeam()).showActionCards(true);
    }
}

/* ------------------------------ 轨迹重放执行 ------------------------------ */

let replayRunning = false;

function pieceById(id: string | undefined): Piece | null {
    if (!id) return null;
    return pieces.find((p) => p.id === id) ?? null;
}

/** 两个屏幕坐标的中点（任一缺失时退回另一个），用于双目标卡牌的施放演出落点。 */
function midpointOfPoints(
    a: { x: number; y: number } | null,
    b: { x: number; y: number } | null
): { x: number; y: number } | null {
    if (a === null || b === null) return a ?? b;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** 复判「某格点是否是 P 当前合法的攻击目标位置（上有敌子）」。 */
function isLegalAttackPositionFor(p: Piece, dest: Position): { ok: boolean; target: Piece | null } {
    const occ = dest.exactOwner;
    if (!occ || occ.team === p.team) return { ok: false, target: null };
    const legal = p.attackTargets.some((pos) => nearExact(pos, dest));
    return { ok: legal, target: occ };
}

function isLegalMovePositionFor(p: Piece, dest: Position): boolean {
    if (dest.exactOwner !== null) return false;
    return p.destinations.some((pos) => nearExact(pos, dest));
}

/** 重演用卡：返回是否实际施放（被忽略时返回 false，调用方继续后续动作，不判失败）。 */
async function replayCardAction(act: Extract<TrajectoryActionRecord, { kind: "card" }>): Promise<void> {
    const player = getPlayerFromTeam(getCurrentTeam());
    const cardIndex = player.actionCards.findIndex((c) => c.id === act.cardId);
    // ① 本该使用的技能卡不再存在 -> 不使用（留手牌语义下直接 continue）
    if (cardIndex < 0) return;
    const card: ActionCard = player.actionCards[cardIndex];
    // 追忆期间禁用逆时之人 -> 忽略
    if (card.id === RETROGRADE_CARD_ID) return;

    // 还原目标：棋子绑 id，格点记坐标
    let target: Piece | Position | null = null;
    if (act.targetKind === "piece") {
        target = pieceById(act.targetPieceId);
        // ② 目标已死 -> 不再施加，留手牌继续
        if (target === null || target.dead) return;
    } else if (act.targetKind === "position") {
        target = new Position(act.x ?? 0, act.y ?? 0, true);
    }
    // 双目标卡牌（如「移花接木」）的第二枚棋子：缺失或已死同样忽略该卡
    let secondTarget: Piece | null = null;
    if (act.secondTargetPieceId !== undefined) {
        secondTarget = pieceById(act.secondTargetPieceId);
        if (secondTarget === null || secondTarget.dead) return;
    }

    // ③ 卡自身目标条件校验不通过 -> 忽略该卡
    if (!card.canTarget(target, secondTarget)) return;

    // 移除手牌并执行（与手动点卡一致的悬浮展示 + 粒子施放命中回调）
    player.actionCards.splice(cardIndex, 1);
    player.showActionCards();

    const point =
        target instanceof Piece && secondTarget !== null
            ? midpointOfPoints(screenPointOfPiece(target), screenPointOfPiece(secondTarget))
            : target instanceof Piece
              ? screenPointOfPiece(target)
              : target instanceof Position
                ? screenPointOfGrid(target)
                : null;

    await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(finish, fastMode ? 200 : 4500);
        try {
            showCardShowcase(card, () => {
                // 自动重演期间点击背景不取消出牌
            }, { allowReconstruct: false });
            castCardToTarget(card, point, () => {
                try {
                    card.applyTarget(target, secondTarget);
                } catch (error) {
                    console.error("重演卡牌结算异常（视为忽略）", error);
                }
                finish();
            });
        } catch (error) {
            console.error("重演卡牌施放异常", error);
            finish();
        }
    });

    hideCardShowcase();
    if (!fastMode) await sleep(120);
}

/** 重演整轮轨迹槽：返回是否触发了失败 break。 */
async function runScriptedHalfTurn(slot: TrajectorySlot, startingRound: number): Promise<void> {
    replayRunning = true;
    let turnAdvanced = false;
    let failed = false;
    try {
        for (const act of slot.actions) {
            if (!isRetrogradeActive() || isGameOver()) return;
            await waitUntilInteractable();
            if (!isRetrogradeActive() || isGameOver()) return;

            if (act.kind === "card") {
                await replayCardAction(act);
                // 消耗一轮行动的卡牌（如「幻影」）在结算时已推进轮次：本轮后续动作不再重放。
                if (world.round !== startingRound) {
                    turnAdvanced = true;
                    break;
                }
                continue;
            }

            // 主行动（移动/攻击/换位/抽卡）：一旦处理完即结束本轮动作序列
            if (act.kind === "draw") {
                const player = getPlayerFromTeam(getCurrentTeam());
                if (player.actionCards.length >= PLAYER_CARD_COUNT_LIMIT) {
                    // 抽卡但手牌已满 -> 判定失败 break（由统一出口跳过本轮）
                    failed = true;
                    break;
                }
                lootCard(); // 正常抽卡，内部会推进一次回合（nextRound）
                turnAdvanced = world.round !== startingRound;
                break;
            }

            if (act.kind === "reconstruct") {
                const player = getPlayerFromTeam(getCurrentTeam());
                const idx = player.actionCards.findIndex((c) => c.id === act.sacrificedCardId);
                if (idx < 0) {
                    // 手牌里已没有本该牺牲的卡牌：与「卡不存在则忽略」一致，跳过该动作继续后续动作。
                    continue;
                }
                player.actionCards.splice(idx, 1);
                player.actionCards.push(createActionCard(act.chosenCardId));
                player.showActionCards();
                nextRound();
                turnAdvanced = world.round !== startingRound;
                break;
            }

            const P = pieceById(act.pieceId);
            if (!P || P.dead) {
                // 本应移动或攻击的棋子死亡 -> 判定失败 break
                failed = true;
                break;
            }

            if (act.kind === "move") {
                const dest = new Position(act.x, act.y, true);
                const attackCheck = isLegalAttackPositionFor(P, dest);
                P.selected = true;
                await sleep(fastMode ? 5 : 220);
                P.selected = false;
                if (attackCheck.ok && attackCheck.target) {
                    // 特例 4：移动点位变为合法攻击目标 -> 攻击
                    P.attack(attackCheck.target);
                } else if (isLegalMovePositionFor(P, dest)) {
                    P.move(dest);
                } else {
                    // 兜底无效 -> 判定失败（不执行任何移动/攻击）
                    failed = true;
                }
                P.draw();
                if (!failed && !fastMode) await sleep(220);
                break;
            }

            if (act.kind === "attack") {
                const dest = new Position(act.targetX, act.targetY, true);
                const occ = dest.exactOwner;
                P.selected = true;
                await sleep(fastMode ? 5 : 220);
                P.selected = false;

                if (occ === null) {
                    // 特例 5：本应攻击的位置变为合法空位 -> 移动
                    if (isLegalMovePositionFor(P, dest)) {
                        P.move(dest);
                    } else {
                        failed = true; // 空但走不到 -> 判定失败
                    }
                } else {
                    const attackCheck = isLegalAttackPositionFor(P, dest);
                    if (!attackCheck.ok || !attackCheck.target) {
                        failed = true; // 不是合法攻击目标（如友军占位）-> 判定失败
                    } else {
                        P.attack(attackCheck.target);
                    }
                }
                P.draw();
                if (!failed && !fastMode) await sleep(220);
                break;
            }

            if (act.kind === "swap") {
                const partner = pieceById(act.targetPieceId);
                if (!partner || partner.dead || !runSwapExecute(P, partner)) {
                    failed = true;
                }
                if (!failed && !fastMode) await sleep(220);
                break;
            }
        }
    } finally {
        replayRunning = false;
        deselectAllPieces();
    }

    // 统一收尾：若这一轮尚未推进（正常结束或「判定失败」跳过），直接 nextRound 跳过本轮，持续时间照扣。
    void failed; // failed 的语义即「停止本轮后续动作，仅推进轮次」，与正常结束共用下方出口
    if (isRetrogradeActive() && !isGameOver() && world.round === startingRound && !turnAdvanced) {
        advanceRetrogradeRound();
    }
}

function deselectAllPieces() {
    pieces.forEach((p) => {
        p.selected = false;
    });
}

function advanceRetrogradeRound() {
    if (fastMode) skipRound({ animateLifeMarks: false });
    else nextRound();
}

/* ------------------------------ 追忆总控循环 ------------------------------ */

let loopRunning = false;

async function waitForCondition(pred: () => boolean, intervalMs = 60): Promise<void> {
    if (pred()) return;
    await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
            if (pred()) {
                clearInterval(timer);
                resolve();
            }
        }, intervalMs);
    });
}

async function runRetrogradeLoop(): Promise<void> {
    if (loopRunning) return;
    loopRunning = true;
    try {
        while (isRetrogradeActive() && !isGameOver()) {
            // 等待当前正在进行的演出（生之印/卡牌飞行等）结束再进入下一步
            await Promise.race([
                waitUntilInteractable(),
                sleep(fastMode ? 200 : 3000),
            ]);
            if (!isRetrogradeActive() || isGameOver()) break;

            const st = world.retrograde as RetrogradeWorldState;
            if (world.round > st.expireRound) {
                endRetrogradeState();
                break;
            }

            if (isCurrentSideFree()) {
                // 自由方：整方手动操作。UI 交给正常 mainSelection / 手牌点击 / 抽卡按钮。
                setFateGuidanceBanner(false);
                if (world.retrograde) {
                    // 确保当前行动方手牌处于可操作渲染状态
                    getPlayerFromTeam(getCurrentTeam()).showActionCards(true);
                }
                const roundAtFreeStart = world.round;
                const generationAtFreeStart = world.generation;
                await waitForCondition(
                    () =>
                        world.round !== roundAtFreeStart ||
                        world.generation !== generationAtFreeStart ||
                        !isRetrogradeActive() ||
                        isGameOver()
                );
                continue;
            }

            // 非自由方（己方将帅无逆时）：显示悬浮提示，按既定轨迹自动重演
            setFateGuidanceBanner(true);
            resetMainSelection();
            const startingRound = world.round;
            const slot: TrajectorySlot = st.trajectory.find((s) => s.round === startingRound) ?? {
                round: startingRound,
                team: getCurrentTeam(),
                actions: [],
            };

            await runScriptedHalfTurn(slot, startingRound);

            if (isGameOver() || !isRetrogradeActive()) {
                setFateGuidanceBanner(false);
                break;
            }
            if (world.round === startingRound) {
                // 防御兜底：正常路径在 finally 外已推进；若因抽卡异常未推进则跳过本轮
                advanceRetrogradeRound();
            }
        }
    } finally {
        loopRunning = false;
        if (!isRetrogradeActive() || isGameOver()) {
            setFateGuidanceBanner(false);
        }
        if (!isRetrogradeActive() && !isGameOver()) {
            renderWorld();
            getPlayerFromTeam(getCurrentTeam()).showActionCards(true);
        }
    }
}
