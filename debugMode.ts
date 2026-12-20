/**
 * 多人对战 · URL 调试模式（?debug）。
 *
 * 只由 multiplayer.ts 在开局后调用 initDebugMode()；人机入口不会加载这些工具。
 * 地址栏带上 ?debug（或 ?debug=1）后，右侧出现简易调试面板：
 *
 * - 跳转到指定回合：
 *   向前时逐回合补跑规则（延迟计划、生之印触发、状态效果持续动作都会照常结算），
 *   只在最后一回合播放生之印演出；向后时借助悔棋存档栈回到该回合的开始。
 * - 自由移动棋子：任意存活棋子都可以放到任意空格，不检查走法、不触发攻击/伤害/
 *   印记夺取，也不推进回合。
 * - 杀死棋子：直接让棋子阵亡（生命归零、隐藏、离开棋盘），同样不推进回合。
 * - 结算动画预览：手动播放终局结算动画（red赢了 / black赢了两个按钮），只播演出，不改局面。
 *
 * 自由移动与杀死棋子都不写存档，也不广播回合变化；点「恢复正常操作」即可退出工具。
 */

import type { Piece } from "./piece.js";
import { Position } from "./position.js";
import { round } from "./world.js";
import { advanceToRound, renderWorld, skipRound } from "./round.js";
import { restoreRound } from "./save.js";
import * as Selection from "./selection.js";
import { clearSelectedCard } from "./player.js";
import { Team } from "./team.js";
import { playSettlementAnimation } from "./settlementAnimation.js";

export const DEBUG_QUERY_KEY = "debug";

export type DebugTool = "none" | "move" | "kill";

/** 直接按当前地址栏读取：只要带上 ?debug 就启用（=0 / false / off / no 除外）。 */
export function isDebugUrlEnabled(
    search: string =
        typeof location !== "undefined" && typeof location.search === "string" ? location.search : ""
): boolean {
    if (!search) return false;
    try {
        const params = new URLSearchParams(search);
        if (!params.has(DEBUG_QUERY_KEY)) return false;
        const value = params.get(DEBUG_QUERY_KEY);
        if (value === null || value === "") return true;
        return !["0", "false", "off", "no"].includes(value.trim().toLowerCase());
    } catch {
        return false;
    }
}

function inBoard(position: Position) {
    return (
        Number.isInteger(position.x) &&
        Number.isInteger(position.y) &&
        0 <= position.x &&
        position.x <= 8 &&
        0 <= position.y &&
        position.y <= 9
    );
}

/** 调试动作：把任意存活棋子放到任意空格（忽略走法/阵营/回合；不推进回合）。 */
export function debugMovePiece(piece: Piece, target: Position): boolean {
    if (piece.dead) return false;
    const destination = target.integerGrid();
    if (!inBoard(destination)) return false;
    if (destination.x === piece.position.x && destination.y === piece.position.y) return false;
    const occupant = destination.owner;
    if (occupant !== null && occupant !== piece) return false;
    return piece.move(destination);
}

/** 调试动作：直接杀死一个棋子（不结算伤害/印记，不推进回合）。 */
export function debugKillPiece(piece: Piece): boolean {
    if (piece.dead) return false;
    piece.health = 0;
    piece.destroyed();
    return true;
}

/**
 * 调试动作：立即跳转到指定回合。
 * 向前逐回合补算规则；向后需要目标回合的快照仍在悔棋栈里。
 */
export function debugJumpToRound(target: number): boolean {
    if (!Number.isInteger(target) || target < 0) return false;
    const targetRound = target;
    if (targetRound === round) {
        renderWorld();
        return true;
    }
    if (targetRound > round) return advanceToRound(targetRound);
    return restoreRound(targetRound);
}

/**
 * 调试动作：跳过当前回合（当前行动方直接结束回合，进入下一回合）。
 * 与「跳到回合」同源：存档、推进一回合，并照常结算延迟计划、生之印、状态效果与实验规则。
 */
export function debugSkipRound(): boolean {
    clearMoveSource();
    const from = round;
    skipRound();
    Selection.resetMainSelection();
    syncRoundInput();
    setStatus(`已跳过第 ${from} 回合，现在是第 ${round} 回合（规则已结算）`);
    return true;
}

/* ------------------------------ 调试面板交互 ------------------------------ */

const TYPE_NAMES: { [type: string]: string } = {
    master: "将/帅",
    guard: "士/仕",
    elephant: "象/相",
    horse: "马",
    chariot: "车",
    gun: "炮",
    pawn: "兵/卒",
};

function pieceLabel(piece: Piece) {
    const teamName = piece.team === "red" ? "红" : piece.team === "black" ? "黑" : piece.team;
    return `${teamName}${TYPE_NAMES[piece.type] ?? piece.type}(${piece.id})`;
}

let initialized = false;
let currentTool: DebugTool = "none";
let moveSource: Piece | null = null;

function setStatus(text: string) {
    const el = document.getElementById("debug-status") as HTMLElement | null;
    if (el) el.innerText = text;
}

function syncRoundInput() {
    const input = document.getElementById("debug-round-input") as HTMLInputElement | null;
    if (input) input.value = String(round);
}

function clearMoveSource() {
    if (moveSource !== null) {
        moveSource.selected = false;
        moveSource = null;
    }
}

function refreshToolButtons() {
    const moveButton = document.getElementById("debug-move-button") as HTMLElement | null;
    if (moveButton) {
        moveButton.innerText = `自由移动：${currentTool === "move" ? "开" : "关"}`;
        moveButton.classList.toggle("debug-active", currentTool === "move");
    }
    const killButton = document.getElementById("debug-kill-button") as HTMLElement | null;
    if (killButton) {
        killButton.innerText = `杀死棋子：${currentTool === "kill" ? "开" : "关"}`;
        killButton.classList.toggle("debug-active", currentTool === "kill");
    }
}

/** 切换调试工具；切到工具时先收掉正在进行的正常选子 / 卡牌瞄准。 */
export function setDebugTool(tool: DebugTool) {
    if (tool !== "none" && tool !== currentTool) {
        // 对局结束后 selection 可能已经是 null，这种情况下不要再把主选择器塞回来。
        Selection.cancelCurrentSelection(Selection.getCurrentSelection() !== null);
        clearSelectedCard();
    }
    clearMoveSource();
    currentTool = tool;
    refreshToolButtons();
    if (!initialized) return;
    if (tool === "none") setStatus("已恢复正常操作");
    else if (tool === "move") setStatus("自由移动：先点一个棋子，再点目标空格（不推进回合）");
    else setStatus("杀死棋子：点击要杀死的棋子（不推进回合）");
}

export function getDebugTool(): DebugTool {
    return currentTool;
}

export function isDebugModeActive() {
    return initialized;
}

function handleDebugPieceClick(piece: Piece): boolean {
    if (currentTool === "none") return false;
    if (currentTool === "kill") {
        const ok = debugKillPiece(piece);
        if (ok) {
            if (moveSource === piece) moveSource = null;
            setStatus(`已杀死 ${pieceLabel(piece)}（回合未推进）`);
        } else {
            setStatus(`${pieceLabel(piece)} 已经阵亡`);
        }
        return true;
    }

    // move
    if (piece.dead) {
        setStatus("阵亡棋子不能移动");
        return true;
    }
    if (moveSource === piece) {
        clearMoveSource();
        setStatus("已取消选中棋子");
        return true;
    }
    clearMoveSource();
    moveSource = piece;
    piece.selected = true;
    setStatus(`已选中 ${pieceLabel(piece)}（${piece.position.toString()}），点击目标空格`);
    return true;
}

function handleDebugBoardClick(position: Position): boolean {
    if (currentTool === "move") {
        if (moveSource === null) {
            setStatus("先点一个棋子，再点目标空格");
            return true;
        }
        const target = position.integerGrid();
        const sourceLabel = pieceLabel(moveSource);
        const ok = debugMovePiece(moveSource, target);
        if (ok) {
            setStatus(`已把 ${sourceLabel} 移到 ${target.toString()}（回合未推进）`);
            clearMoveSource();
        } else {
            setStatus(`不能移动到 ${target.toString()}（格子被占用或超出棋盘）`);
        }
        return true;
    }
    if (currentTool === "kill") return true;
    return false;
}

/** 调试面板的结算动画预览按钮：只播演出，不改动局面（测试功能）。 */
function bindSettlementPreview(id: string, victor: string) {
    const button = document.getElementById(id) as HTMLElement | null;
    if (!button) return;
    button.onclick = () => {
        const label = victor === Team.Black ? "black赢了" : "red赢了";
        const played = playSettlementAnimation({ victor });
        setStatus(played ? `已播放结算动画（${label}），点击画面任意处关闭` : "当前环境无法播放结算动画");
    };
}

/** 在多人对战开局后调用一次。地址栏没有 ?debug 时什么都不做。 */
export function initDebugMode(search?: string): boolean {
    if (initialized) return true;
    if (!isDebugUrlEnabled(search)) return false;
    initialized = true;
    currentTool = "none";
    moveSource = null;

    const panel = document.getElementById("debug-panel") as HTMLElement | null;
    if (panel) panel.style.display = "block";

    const jumpButton = document.getElementById("debug-jump-button") as HTMLElement | null;
    if (jumpButton) {
        jumpButton.onclick = () => {
            const input = document.getElementById("debug-round-input") as HTMLInputElement | null;
            const raw = input ? input.value : "";
            const target = Number(raw);
            if (raw.trim() === "" || !Number.isFinite(target) || !Number.isInteger(target) || target < 0) {
                setStatus("请输入非负整数回合数");
                return;
            }
            const from = round;
            clearMoveSource();
            const ok = debugJumpToRound(target);
            if (!ok) {
                setStatus(`无法跳转到回合 ${target}（只能回退到存档栈里仍保留的回合）`);
                return;
            }
            Selection.resetMainSelection();
            syncRoundInput();
            if (from === round) setStatus(`当前已经是第 ${round} 回合`);
            else if (target > from) setStatus(`已从第 ${from} 回合推进到第 ${round} 回合（规则已结算）`);
            else setStatus(`已从第 ${from} 回合回溯到第 ${round} 回合`);
        };
    }

    const skipButton = document.getElementById("debug-skip-button") as HTMLElement | null;
    if (skipButton) {
        skipButton.onclick = () => {
            debugSkipRound();
        };
    }

    const moveButton = document.getElementById("debug-move-button") as HTMLElement | null;
    if (moveButton) moveButton.onclick = () => setDebugTool(currentTool === "move" ? "none" : "move");

    const killButton = document.getElementById("debug-kill-button") as HTMLElement | null;
    if (killButton) killButton.onclick = () => setDebugTool(currentTool === "kill" ? "none" : "kill");

    const cancelButton = document.getElementById("debug-cancel-button") as HTMLElement | null;
    if (cancelButton) cancelButton.onclick = () => setDebugTool("none");

    bindSettlementPreview("debug-settlement-red", Team.Red);
    bindSettlementPreview("debug-settlement-black", Team.Black);

    Selection.setDebugClickHandler({
        onPieceClick: handleDebugPieceClick,
        onGameboardClick: handleDebugBoardClick,
    });

    refreshToolButtons();
    syncRoundInput();
    setStatus("调试模式已启用：跳转回合 / 跳过回合 / 自由移动 / 杀死棋子 / 结算动画预览");
    return true;
}
