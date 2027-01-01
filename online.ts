/**
 * 联机对战入口（online.html）。
 *
 * 与多人对战（multiplayer.ts）的差别只有：
 * - 不启用实验性功能（实验模式有模块级状态，不随快照同步）；
 * - 隐藏存档 / 读档 / 悔棋（它们只作用于本机，双端会分叉）；
 * - 座位由 URL 的 ?team=red|black 决定，缺省时向服务器查询空座位；
 * - 不是自己的回合时持有一把交互锁，棋盘 / 手牌 / 抽卡全部不响应；
 * - 通过 onlineSync.ts 与服务端同步整份世界快照；收到对手的动作时由 onlineReplay.ts
 *   用原版入口把对手的动作在本机重演一遍（动画全部保留，仿如真人操作）；
 * - 右栏带一个简易聊天室：消息由服务器转发（/api/chat），最近 50 条随首帧 sync 补发。
 * 规则代码不改动。
 */

import * as Selection from "./selection.js";
import { getCurrentTeam } from "./round.js";
import { lootCard } from "./cardLooting.js";
import { getPlayerFromTeam } from "./team.js";
import { clearSelectedCard } from "./player.js";
import { initGameModules, registerResizeHandler, setupGame } from "./gameSetup.js";
import { getVictory, isGameOver, onGameOver, onTurnChange } from "./turnEvents.js";
import { isScriptedInputBlocked } from "./ruleHooks.js";
import { showTransientNotice } from "./uiNotice.js";
import { acquireInteractionLock, isInteractionLocked } from "./interactionLock.js";
import { playSettlementAnimation } from "./settlementAnimation.js";
import { isCardCastActive } from "./cardShowcase.js";
import { isReconstructActive } from "./reconstruct.js";
import { isRemoteReplayActive, onRemoteReplayActiveChange } from "./onlineReplay.js";
import {
    getClientId,
    startOnlineSync,
    type OnlineChatMessage,
    type OnlineSeat,
    type OnlineStatus,
    type OnlineSyncHandle,
} from "./onlineSync.js";

// 初始化模块（不调用 initExperimental：联机模式固定使用标准规则）
initGameModules();

/** 本端座位；房间满员时为 null。 */
let team: OnlineSeat | null = null;
let latestStatus: OnlineStatus | null = null;
let turnGateRelease: (() => void) | null = null;
/** 同步句柄（发送聊天要用）；座位未分配或页面正在关闭时为 null。 */
let syncHandle: OnlineSyncHandle | null = null;
/** 聊天面板最多保留多少条 DOM 节点（服务端历史最多 50 条，这里放宽一点）。 */
const CHAT_DOM_LIMIT = 80;

function enemyOf(seat: OnlineSeat): OnlineSeat {
    return seat === "red" ? "black" : "red";
}

function isMyTurn(): boolean {
    return team !== null && getCurrentTeam() === team;
}

/**
 * 输入闸门：不是自己的回合时占住交互锁。
 * 选子、棋盘点击、手牌点击都会检查 isInteractionLocked()，无需逐个改造入口。
 *
 * 回放对手动作期间不占这把锁（回放要调用选子 / 落子入口，入口自己会检查交互锁），
 * 改由 onlineReplay 的 scriptedInputBlocker 拦下真人操作，回放结束后再重新评估。
 */
function syncTurnGate() {
    const hold = !isRemoteReplayActive() && !isMyTurn();
    if (hold && turnGateRelease === null) {
        turnGateRelease = acquireInteractionLock();
    } else if (!hold && turnGateRelease !== null) {
        turnGateRelease();
        turnGateRelease = null;
    }
    renderStatus();
}

/**
 * 本端动作进行中的过渡态（正在选目标、卡牌施放飞行中、重构选牌中）：
 * 此时世界上有「半截状态」（手牌已扣但效果未结算），先不上传，等动作落定再推。
 */
function localActionInFlight(): boolean {
    if (Selection.getCurrentSelection() !== Selection.mainSelection) return true;
    if (isCardCastActive()) return true;
    if (isReconstructActive()) return true;
    return false;
}

function notifyWaitTurn() {
    if (isGameOver()) return;
    showTransientNotice("等待对方行动…", 1200);
}

/* ------------------------------ 简易聊天室 ------------------------------ */

function formatChatTime(ts: number): string {
    const date = new Date(ts);
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
}

function getChatListEl(): HTMLElement | null {
    return document.getElementById("chat-messages");
}

/** 追加一条聊天消息；文本只用 textContent 写入，不做任何 HTML 解析。 */
function appendChatMessage(message: OnlineChatMessage) {
    const list = getChatListEl();
    if (list === null) return;
    const mine = team !== null && message.team === team;
    const row = document.createElement("div");
    row.className = `chat-message ${message.team}${mine ? " mine" : ""}`;
    const meta = document.createElement("span");
    meta.className = "chat-meta";
    meta.textContent = `${mine ? "我" : message.team === "red" ? "红方" : "黑方"} ${formatChatTime(message.ts)}`;
    const text = document.createElement("span");
    text.className = "chat-text";
    text.textContent = message.text;
    row.appendChild(meta);
    row.appendChild(text);
    list.appendChild(row);
    while (list.children.length > CHAT_DOM_LIMIT) {
        list.removeChild(list.children[0]);
    }
    list.scrollTop = list.scrollHeight;
}

/** 聊天区的本地提示（发送失败、限频等），不会发到对端。 */
function appendChatNotice(text: string) {
    const list = getChatListEl();
    if (list === null) return;
    const row = document.createElement("div");
    row.className = "chat-notice";
    row.textContent = text;
    list.appendChild(row);
    while (list.children.length > CHAT_DOM_LIMIT) {
        list.removeChild(list.children[0]);
    }
    list.scrollTop = list.scrollHeight;
}

function renderStatus() {
    const status = latestStatus;
    const seatEl = document.getElementById("online-seat");
    const turnEl = document.getElementById("online-turn");
    const opponentEl = document.getElementById("online-opponent");
    const connEl = document.getElementById("online-conn");
    const banner = document.getElementById("online-banner");
    if (!seatEl || !turnEl || !opponentEl || !connEl || !banner) return;

    // 座位
    if (team === null) {
        seatEl.className = "online-seat";
        seatEl.innerText = "我的座位：未分配";
    } else {
        seatEl.className = `online-seat ${team}`;
        seatEl.innerText = `我的座位：${team === "red" ? "红方（先手）" : "黑方（后手）"}`;
    }

    // 当前该谁行动
    if (status?.fatal) {
        turnEl.className = "online-turn waiting";
        turnEl.innerText = "联机不可用";
    } else if (team === null) {
        turnEl.className = "online-turn waiting";
        turnEl.innerText = "房间已满，无法落座";
    } else if (status === null || !status.connected) {
        turnEl.className = "online-turn waiting";
        turnEl.innerText = "尚未连接到服务器，正在重连…";
    } else if (isGameOver()) {
        const victor = getVictory();
        turnEl.className = "online-turn";
        turnEl.innerText = `对局结束：${victor === "red" ? "红方" : "黑方"}获胜`;
    } else if (isRemoteReplayActive()) {
        turnEl.className = "online-turn waiting";
        turnEl.innerText = "对手正在行动…";
    } else if (isMyTurn()) {
        turnEl.className = "online-turn mine";
        turnEl.innerText = "轮到你了，请行动";
    } else {
        turnEl.className = "online-turn waiting";
        turnEl.innerText = "等待对方行动…";
    }

    // 对手在线状态
    if (team !== null && status !== null) {
        const enemy = enemyOf(team);
        const enemyOnline = status.seats[enemy];
        opponentEl.innerText = enemyOnline
            ? `对手（${enemy === "red" ? "红方" : "黑方"}）：已连接`
            : `对手（${enemy === "red" ? "红方" : "黑方"}）：未连接，等待加入…`;
    } else {
        opponentEl.innerText = "对手：—";
    }

    // 连接与同步信息
    const messages: string[] = [];
    if (status !== null) messages.push(status.connected ? `已连接 · 同步版本 ${status.rev}` : "连接已断开");
    if (status?.lastError) messages.push(status.lastError);
    connEl.innerText = messages.join(" · ");
    connEl.className = `online-conn${status !== null && (!status.connected || status.lastError) ? " bad" : ""}`;

    // 致命错误横幅
    const fatalText = status?.fatal ?? null;
    if (fatalText !== null) {
        banner.innerText = fatalText;
        banner.style.display = "block";
    } else {
        banner.style.display = "none";
        banner.innerText = "";
    }

    // 聊天输入框：未入座 / 房间满员时禁用
    const chatDisabled = team === null || fatalText !== null;
    const chatInput = document.getElementById("chat-input") as HTMLInputElement | null;
    const chatSend = document.getElementById("chat-send") as HTMLButtonElement | null;
    if (chatInput !== null) {
        chatInput.disabled = chatDisabled;
        chatInput.placeholder = chatDisabled
            ? "未入座，无法聊天"
            : status !== null && !status.connected
              ? "正在重连，消息可能发不出去…"
              : "和对手说点什么…（Enter 发送）";
    }
    if (chatSend !== null) chatSend.disabled = chatDisabled;
}

/** 游戏结束：停止选择，显示胜利者并播放结算动画（与多人对战一致）。 */
onGameOver((victor) => {
    Selection.setCurrentSelection(null);
    const victorTipBar = document.querySelector("#victor-tip span");
    if (victorTipBar !== null) victorTipBar.innerHTML = victor + "赢了";
    playSettlementAnimation({ victor });
    syncTurnGate();
});

onTurnChange(() => {
    syncTurnGate();
});

// 回放开始 / 结束：松开或重新占住交互锁，并刷新状态栏
onRemoteReplayActiveChange(() => {
    syncTurnGate();
});

/** 缺省座位：先问服务器哪一边空着；都满了返回 null。 */
async function resolveTeam(): Promise<OnlineSeat | null> {
    let requested: string | null = null;
    try {
        requested = new URLSearchParams(window.location.search).get("team");
    } catch {
        requested = null;
    }
    if (requested === "red" || requested === "black") return requested;
    try {
        const response = await fetch("/api/room", { cache: "no-store" });
        const data: any = await response.json();
        if (!data?.seats?.red) return "red";
        if (!data?.seats?.black) return "black";
        return null;
    } catch {
        // 拿不到房间信息时先按红方连接，后面的同步状态会提示连接失败
        return "red";
    }
}

window.onload = () => {
    const container = document.getElementById("game-container");
    if (container !== null) container.style.display = "block";

    // 固定标准规则：不调用 initExperimental
    Selection.setCurrentSelection(Selection.mainSelection);

    setupGame({
        onBoardClick: (position) => {
            if (isRemoteReplayActive()) return;
            if (!isMyTurn()) {
                notifyWaitTurn();
                return;
            }
            Selection.onGameboardClick(position);
        },
    });
    registerResizeHandler();
    syncTurnGate();

    const humanInputBlocked = () =>
        isRemoteReplayActive() ||
        isInteractionLocked() ||
        isScriptedInputBlocked() ||
        isGameOver() ||
        !isMyTurn();

    const lootButton = document.getElementById("loot-card-button");
    if (lootButton) {
        lootButton.onclick = () => {
            if (isGameOver() || isRemoteReplayActive()) return;
            if (!isMyTurn()) {
                notifyWaitTurn();
                return;
            }
            if (isInteractionLocked() || isScriptedInputBlocked()) return;
            lootCard();
            getPlayerFromTeam(getCurrentTeam()).showActionCards();
        };
    }

    const actionBar = document.getElementById("action-bar");
    if (actionBar) {
        actionBar.onclick = () => {
            if (humanInputBlocked()) return;
            Selection.cancelCurrentSelection();
            clearSelectedCard();
        };
    }

    // 聊天：Enter 或点「发送」都会触发 form 的 submit；失败时把原文放回输入框方便重试。
    const chatForm = document.getElementById("chat-form") as HTMLFormElement | null;
    const chatInput = document.getElementById("chat-input") as HTMLInputElement | null;
    const submitChat = () => {
        if (chatInput === null) return;
        const text = chatInput.value.replace(/\s+/g, " ").trim();
        if (!text) return;
        if (team === null) {
            appendChatNotice("尚未入座，无法发送");
            return;
        }
        if (syncHandle === null) {
            appendChatNotice("尚未连接服务器，无法发送");
            return;
        }
        chatInput.value = "";
        void syncHandle.sendChat(text).then((result) => {
            if (result.ok) return;
            appendChatNotice(result.error ?? "发送失败");
            // 等待期间如果用户没有输入新内容，就把原文放回去
            if (team !== null && chatInput.value === "") chatInput.value = text;
        });
    };
    if (chatForm !== null) {
        chatForm.addEventListener("submit", (event) => {
            event.preventDefault();
            submitChat();
        });
    }

    // 自动选座异步完成后再启动同步；这之前交互锁保持占位（team 为 null 时 isMyTurn 为假）
    void resolveTeam().then((resolved) => {
        team = resolved;
        if (team === null) return;
        syncTurnGate();
        const clientId = getClientId();
        syncHandle = startOnlineSync({
            team,
            clientId,
            shouldDeferPush: localActionInFlight,
            onChat: (message) => {
                appendChatMessage(message);
            },
            onStatus: (status) => {
                latestStatus = status;
                renderStatus();
            },
        });
    });
};
