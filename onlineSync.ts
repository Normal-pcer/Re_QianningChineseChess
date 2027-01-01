/**
 * 局域网联机的同步逻辑（与页面 DOM 无关的部分）。
 *
 * 设计：两端各自跑完整的原版游戏逻辑，谁操作谁就在本地正常结算；
 * 本地局面一变化，就把 captureWorld() 的整份快照 POST 给 A 电脑上的 server；
 * server 只保存最新快照并递增 rev、用 SSE 广播。
 *
 * 对端收到快照后**不直接替换世界**：先比较本地与快照里的 world.actionHistory，
 * 推导出自己还没执行过的真人动作，交给 onlineReplay 用原版入口逐个重演
 * （选子 / 走子 / 攻击 / 出牌 / 抽卡…… 所有动画照常播放），再校验重演结果与快照
 * 是否逐字节一致；一致就采用重演结果，不一致或无法重演（首次加入、断线太久）
 * 才退回 installWorld() 静默装载兜底。
 *
 * 本文件负责：
 * - 轮询比对本端 captureWorld() 与上次已知的「服务端局面」，变了就上传；
 * - 本端有动作处于过渡态（选目标 / 卡牌施放飞行 / 重构选牌）时暂不上传半截状态；
 * - 订阅 SSE：首帧 sync、snapshot 广播、presence 在线状态；
 * - 回声抑制（origin 是自己只记 rev）、rev 去重、重连后重新对齐、回放期间到达的快照排队；
 * - 装载远端快照后按将/帅是否阵亡推导胜负（victory 是模块级状态，不在快照里）。
 */

import { SNAPSHOT_VERSION, captureWorld, type WorldData } from "./snapshot.js";
import { installWorld } from "./save.js";
import { PieceType, pieces } from "./piece.js";
import { Team } from "./team.js";
import { world } from "./world.js";
import { emitGameOver, getVictory, resetGameOver } from "./turnEvents.js";
import type { TrajectoryActionRecord } from "./ruleHooks.js";
import { recordReplayFallback, replayRemoteActions } from "./onlineReplay.js";

export type OnlineSeat = "red" | "black";

export interface OnlineSeats {
    red: boolean;
    black: boolean;
}

export interface OnlineStatus {
    /** 与服务器的 SSE 连接是否正常。 */
    connected: boolean;
    /** 当前已知的服务端快照版本号。 */
    rev: number;
    /** 两个座位是否各有浏览器在线。 */
    seats: OnlineSeats;
    /** 致命错误（座位被占）：UI 应停止操作并提示。 */
    fatal: string | null;
    /** 最近一次非致命错误（装载 / 上传失败），下次成功时清空。 */
    lastError: string | null;
}

export interface OnlineChatMessage {
    /** 服务端自增的消息 id（用于去重：POST 返回与 SSE 广播会各到一次）。 */
    id: number;
    /** 发送方座位。 */
    team: OnlineSeat;
    /** 单行纯文本。 */
    text: string;
    /** 服务端时间戳（毫秒）。 */
    ts: number;
}

export interface ChatSendResult {
    ok: boolean;
    error?: string;
}

export interface OnlineSyncOptions {
    /** 自己执哪一方。 */
    team: OnlineSeat;
    /** 浏览器标签页级别的客户端 id（同一标签页刷新保持不变）。 */
    clientId: string;
    /** 服务器根地址；留空表示与页面同源。 */
    baseUrl?: string;
    /** 本地局面轮询间隔（毫秒），默认 200。 */
    pollIntervalMs?: number;
    /** 状态变化回调（连接、在线座位、rev、错误）。 */
    onStatus?: (status: OnlineStatus) => void;
    /**
     * 本端是否有「正在进行的动作」处于过渡态（正在选目标、卡牌正在飞行、正在重构选牌）。
     * 返回 true 时暂不上传：避免把「手牌已扣但效果还没结算」这类半截状态发给对面。
     */
    shouldDeferPush?: () => boolean;
    /**
     * 收到一条新的聊天消息（包括首帧 sync 带来的历史、自己的消息、重连后的补发）。
     * sync 层已按消息 id 去重，回调里每条消息只会出现一次。
     */
    onChat?: (message: OnlineChatMessage) => void;
}

export interface OnlineSyncHandle {
    /** 停止同步（关闭 SSE 与轮询）。 */
    stop(): void;
    /** 当前已知的服务端 rev。 */
    getRev(): number;
    /** SSE 是否已连接。 */
    isConnected(): boolean;
    /** 发送一条聊天消息；失败时返回错误文案（不会抛出）。 */
    sendChat(text: string): Promise<ChatSendResult>;
}

/** 单份快照里一次最多连续重演多少个动作；超过视为长时间断线后的追赶，直接静默装载。 */
const MAX_REPLAY_ACTIONS = 12;
/** 本地与远端回合差超过这个数就不再逐个重演（直接装载）。 */
const MAX_REPLAY_ROUND_GAP = 2;

/**
 * 按当前世界里的将/帅存活情况推导胜者。
 * 正常对局里本地结算时已经触发过 emitGameOver；这里用于静默装载快照与刷新后重连。
 */
function deriveVictory(): string | null {
    const redMaster = pieces.find((piece) => piece.team === Team.Red && piece.type === PieceType.Master);
    const blackMaster = pieces.find((piece) => piece.team === Team.Black && piece.type === PieceType.Master);
    if (!redMaster && !blackMaster) return null;
    const redDead = !redMaster || redMaster.dead;
    const blackDead = !blackMaster || blackMaster.dead;
    if (redDead && !blackDead) return Team.Black;
    if (blackDead && !redDead) return Team.Red;
    // 同归于尽（极罕见）：取一个确定的答案，保证两端一致。
    if (redDead && blackDead) return Team.Black;
    return null;
}

/** 让本地的「对局结束」状态与当前世界一致。 */
function syncVictoryFromWorld() {
    const victor = deriveVictory();
    if (victor !== null) {
        // emitGameOver 只在第一次调用时生效，本地已经结算过终局时不会重复播放。
        if (getVictory() === null) emitGameOver(victor);
        return;
    }
    if (getVictory() !== null) {
        resetGameOver();
        const tip = document.querySelector("#victor-tip span") as HTMLElement | null;
        if (tip !== null) tip.innerHTML = "";
    }
}

/**
 * 从「本地动作日志」与「远端快照里的动作日志」推导出本端还缺哪些动作。
 * 返回 null 表示无法安全推导（记录被裁剪 / 分叉 / 回退），应直接静默装载。
 */
function diffTrajectoryActions(localHistory: any[], incomingHistory: any[]): TrajectoryActionRecord[] | null {
    const keyOf = (entry: any) => `${entry.round}:${entry.team}`;
    const localMap = new Map<string, any[]>();
    for (const entry of Array.isArray(localHistory) ? localHistory : []) {
        if (!entry || typeof entry !== "object") continue;
        localMap.set(keyOf(entry), Array.isArray(entry.actions) ? entry.actions : []);
    }
    const incoming = Array.isArray(incomingHistory) ? incomingHistory : [];
    const incomingMap = new Map<string, any[]>();
    let minIncomingRound = Infinity;
    for (const entry of incoming) {
        if (!entry || typeof entry !== "object") continue;
        incomingMap.set(keyOf(entry), Array.isArray(entry.actions) ? entry.actions : []);
        if (typeof entry.round === "number" && entry.round < minIncomingRound) minIncomingRound = entry.round;
    }

    // 本地有、远端完全没有的近轮记录：说明两边日志已经对不上（发送方只会裁剪更早的旧轮次）。
    for (const [key, localActions] of localMap) {
        if (localActions.length === 0 || incomingMap.has(key)) continue;
        const round = Number(key.slice(0, key.indexOf(":")));
        if (!(round < minIncomingRound)) return null;
    }

    const out: TrajectoryActionRecord[] = [];
    for (const entry of incoming) {
        if (!entry || typeof entry !== "object") continue;
        const incActions: any[] = Array.isArray(entry.actions) ? entry.actions : [];
        const base = localMap.get(keyOf(entry)) ?? [];
        if (incActions.length < base.length) return null;
        for (let i = 0; i < base.length; i++) {
            if (JSON.stringify(base[i]) !== JSON.stringify(incActions[i])) return null;
        }
        for (let i = base.length; i < incActions.length; i++) out.push(incActions[i] as TrajectoryActionRecord);
    }
    return out;
}

export function startOnlineSync(options: OnlineSyncOptions): OnlineSyncHandle {
    const { team, clientId } = options;
    const baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
    const pollIntervalMs = options.pollIntervalMs ?? 200;

    let stopped = false;
    let connected = false;
    let fatal: string | null = null;
    let lastError: string | null = null;
    let knownRev = 0;
    let hasSynced = false;
    let baseline: string | null = null;
    let pushing = false;
    let remoteAppliedWhilePushing = false;
    let seats: OnlineSeats = { red: false, black: false };
    let stream: EventSource | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    /**
     * 本端是否已经与房间对齐过（自己成功推过一份快照，或装载过一份远端快照）。
     * 首次加入房间（还没对齐）时只静默装载，不回放历史动作；对齐之后的增量才逐条重演。
     */
    let aligned = false;
    /** 正在处理（含动作回放）一份远端快照；期间新到的快照排队。 */
    let applying = false;
    let queuedSnapshot: { snapshot: WorldData; rev: number } | null = null;

    const snapshotStatus = (): OnlineStatus => ({
        connected,
        rev: knownRev,
        seats: { ...seats },
        fatal,
        lastError,
    });

    const notify = () => {
        if (!options.onStatus) return;
        try {
            options.onStatus(snapshotStatus());
        } catch (error) {
            console.warn("联机状态回调出错", error);
        }
    };

    const matchesSnapshot = (snapshot: WorldData) => JSON.stringify(captureWorld()) === JSON.stringify(snapshot);

    /** 已经展示过的聊天消息 id：POST 返回与 SSE 广播、重连补发的历史都要去重。 */
    const seenChatIds = new Set<number>();
    const deliverChat = (raw: any) => {
        if (!raw || typeof raw !== "object") return;
        const id = Number(raw.id);
        const text = typeof raw.text === "string" ? raw.text : "";
        if (!Number.isFinite(id) || !text) return;
        if (seenChatIds.has(id)) return;
        if (seenChatIds.size > 1000) seenChatIds.clear();
        seenChatIds.add(id);
        const message: OnlineChatMessage = {
            id,
            team: raw.team === "black" ? "black" : "red",
            text,
            ts: Number(raw.ts) || Date.now(),
        };
        try {
            options.onChat?.(message);
        } catch (error) {
            console.warn("聊天回调出错", error);
        }
    };

    /**
     * 处理一份比已知 rev 更新的远端快照：
     * 能回放就回放（带动画），否则静默装载；最后把基线重设为对齐后的规范快照。
     */
    const applySnapshot = async (snapshot: WorldData, rev: number) => {
        void rev;
        if (pushing) remoteAppliedWhilePushing = true;

        let replayed = false;
        if (aligned && snapshot && snapshot.version === SNAPSHOT_VERSION) {
            const roundGap = snapshot.round - world.round;
            if (roundGap >= 0 && roundGap <= MAX_REPLAY_ROUND_GAP) {
                const actions = diffTrajectoryActions(world.actionHistory ?? [], snapshot.actionHistory ?? []);
                if (actions !== null && actions.length > 0 && actions.length <= MAX_REPLAY_ACTIONS) {
                    const ok = await replayRemoteActions(actions);
                    replayed = ok && matchesSnapshot(snapshot);
                    if (!replayed) recordReplayFallback();
                }
            }
        }
        if (!replayed) {
            try {
                installWorld(snapshot);
            } catch (error) {
                lastError = `收到无法装载的快照：${String((error as any)?.message ?? error)}`;
                baseline = JSON.stringify(captureWorld());
                aligned = true;
                return;
            }
        }
        lastError = null;
        syncVictoryFromWorld();
        // 对齐后以本端的规范快照作为基线，避免键序差异导致两端反复互推。
        baseline = JSON.stringify(captureWorld());
        aligned = true;
    };

    const processSnapshot = async (snapshot: WorldData, rev: number) => {
        if (applying) {
            if (queuedSnapshot === null || rev > queuedSnapshot.rev) queuedSnapshot = { snapshot, rev };
            return;
        }
        applying = true;
        try {
            await applySnapshot(snapshot, rev);
        } finally {
            applying = false;
        }
        notify();
        const pending = queuedSnapshot;
        queuedSnapshot = null;
        if (pending !== null) void processSnapshot(pending.snapshot, pending.rev);
    };

    const handleSync = (msg: any) => {
        if (msg.seats && typeof msg.seats === "object") {
            seats = { red: !!msg.seats.red, black: !!msg.seats.black };
        }
        // 首帧 / 重连时带上服务端保留的聊天历史；已展示过的消息按 id 跳过。
        if (Array.isArray(msg.chat)) {
            for (const raw of msg.chat) deliverChat(raw);
        }
        const rev = Number(msg.rev) || 0;
        const snapshot = msg.snapshot ?? null;
        hasSynced = true;
        if (snapshot && rev > knownRev) {
            knownRev = rev;
            if (snapshot.version !== SNAPSHOT_VERSION) {
                lastError = `对手的页面版本不同（快照 v${snapshot.version}，本端 v${SNAPSHOT_VERSION}）`;
            } else {
                void processSnapshot(snapshot as WorldData, rev);
            }
        } else if (!snapshot) {
            // 房间里还没有局面（服务器刚启动 / 第一局）：下一次轮询把本地当前局面推上去。
            if (!applying) {
                knownRev = 0;
                baseline = null;
            }
        } else if (rev > knownRev) {
            knownRev = rev;
        }
        notify();
    };

    const handleSnapshot = (msg: any) => {
        const rev = Number(msg.rev) || 0;
        if (typeof msg.origin === "string" && msg.origin === clientId) {
            // 自己推上去的回声：只记 rev，不再装载。
            if (rev > knownRev) knownRev = rev;
            return;
        }
        if (rev <= knownRev) return;
        knownRev = rev;
        if (msg.snapshot && msg.snapshot.version === SNAPSHOT_VERSION) {
            void processSnapshot(msg.snapshot as WorldData, rev);
            notify();
        } else if (msg.snapshot) {
            lastError = `对手的页面版本不同（快照 v${msg.snapshot.version}，本端 v${SNAPSHOT_VERSION}）`;
            notify();
        }
    };

    const stopStream = () => {
        if (stream !== null) {
            stream.onopen = null;
            stream.onerror = null;
            stream.onmessage = null;
            try {
                stream.close();
            } catch {
                // 忽略
            }
            stream = null;
        }
    };

    const connect = () => {
        if (stopped) return;
        const url = `${baseUrl}/api/stream?clientId=${encodeURIComponent(clientId)}&team=${encodeURIComponent(team)}`;
        let source: EventSource;
        try {
            source = new EventSource(url);
        } catch (error) {
            connected = false;
            lastError = `无法连接联机服务器：${String((error as any)?.message ?? error)}`;
            notify();
            return;
        }
        stream = source;
        source.onopen = () => {
            if (stopped || stream !== source) return;
            connected = true;
            hasSynced = false; // 等这一轮的 sync 到达后再允许上传
            lastError = null;
            notify();
        };
        source.onerror = () => {
            if (stopped || stream !== source) return;
            const changed = connected;
            connected = false;
            hasSynced = false;
            if (changed) notify();
        };
        source.onmessage = (event) => {
            if (stopped || stream !== source) return;
            let msg: any;
            try {
                msg = JSON.parse(event.data);
            } catch {
                return;
            }
            if (!msg || typeof msg !== "object") return;
            if (msg.type === "sync") handleSync(msg);
            else if (msg.type === "snapshot") handleSnapshot(msg);
            else if (msg.type === "presence") {
                seats = { red: !!msg.seats?.red, black: !!msg.seats?.black };
                notify();
            } else if (msg.type === "chat") {
                if (msg.message) deliverChat(msg.message);
            } else if (msg.type === "seat-taken") {
                const label = msg.team === "black" ? "黑方" : "红方";
                fatal = `${label}座位已有其他玩家连接，请刷新后换一个座位，或关闭多余的同座位页面`;
                connected = false;
                hasSynced = false;
                stopStream();
                notify();
                return;
            }
        };
    };

    const finishPush = (ok: boolean, rev: number, pushedJson: string, errorText?: string) => {
        pushing = false;
        if (stopped) return;
        if (!ok) {
            lastError = `上传局面失败：${errorText ?? "网络错误"}（稍后自动重试）`;
            // 基线不变：下一次轮询会再次尝试上传。
            notify();
            return;
        }
        lastError = null;
        // 自己推成功：房间此刻的最新局面就是本端这份，算作已对齐（之后收到的远端增量可回放）。
        aligned = true;
        if (rev > knownRev) knownRev = rev;
        if (remoteAppliedWhilePushing) {
            // 推送途中收到了对方的更新并已装载：本地局面已变，强制再推一次让房间追上本地。
            remoteAppliedWhilePushing = false;
            baseline = null;
        } else {
            baseline = pushedJson;
        }
        notify();
    };

    const tick = () => {
        if (stopped || !hasSynced || !connected || fatal !== null || pushing || applying) return;
        // 本端正处于「选目标 / 卡牌飞行 / 重构选牌」的过渡态：先不上传半截状态。
        try {
            if (options.shouldDeferPush?.()) return;
        } catch {
            // 查询失败不阻塞同步
        }
        const json = JSON.stringify(captureWorld());
        if (json === baseline) return;
        pushing = true;
        remoteAppliedWhilePushing = false;
        const pushedJson = json;
        fetch(`${baseUrl}/api/push`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clientId, team, snapshot: JSON.parse(json) }),
        })
            .then(async (response) => {
                let data: any = null;
                try {
                    data = await response.json();
                } catch {
                    data = null;
                }
                if (!response.ok || !data || data.ok !== true) {
                    finishPush(false, 0, pushedJson, data?.error ?? `HTTP ${response.status}`);
                    return;
                }
                finishPush(true, Number(data.rev) || 0, pushedJson);
            })
            .catch((error) => {
                finishPush(false, 0, pushedJson, String(error?.message ?? error));
            });
    };

    notify();
    connect();
    timer = setInterval(tick, pollIntervalMs);

    return {
        stop() {
            if (stopped) return;
            stopped = true;
            if (timer !== null) {
                clearInterval(timer);
                timer = null;
            }
            stopStream();
            connected = false;
        },
        getRev: () => knownRev,
        isConnected: () => connected,
        async sendChat(text: string): Promise<ChatSendResult> {
            const cleaned = String(text ?? "").replace(/\s+/g, " ").trim();
            if (!cleaned) return { ok: false, error: "消息不能为空" };
            try {
                const response = await fetch(`${baseUrl}/api/chat`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ clientId, team, text: cleaned }),
                });
                let data: any = null;
                try {
                    data = await response.json();
                } catch {
                    data = null;
                }
                if (!response.ok || !data || data.ok !== true) {
                    return { ok: false, error: String(data?.error ?? `发送失败（HTTP ${response.status}）`) };
                }
                // 不等 SSE 回声：拿到服务端消息立刻交给 UI；广播到达时按 id 去重。
                if (data.message) deliverChat(data.message);
                return { ok: true };
            } catch (error) {
                return { ok: false, error: `发送失败：${String((error as any)?.message ?? error)}` };
            }
        },
    };
}

/** 读取 / 生成当前标签页的客户端 id：用 sessionStorage，刷新保持、多个标签页互不相同。 */
export function getClientId(): string {
    const KEY = "qianning.lan.clientId";
    try {
        const existing = sessionStorage.getItem(KEY);
        if (existing) return existing;
        const created =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        sessionStorage.setItem(KEY, created);
        return created;
    } catch {
        return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
}
