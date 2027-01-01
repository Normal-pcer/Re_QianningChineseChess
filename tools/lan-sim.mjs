/**
 * 联机自测用的「浏览器模拟客户端」（由 tools/lan-selftest.mjs 启动，一般不用手动运行）。
 *
 * 用极简假 DOM 加载 dist/online.js，像真实页面一样通过 SSE + POST 连到局域网服务器，
 * 按剧本行动并把每一步的 captureWorld() 与远端回放统计写到 --out 目录，
 * 由自测脚本比对两端是否一致、对手动作是否真的被逐条重演（而不是静默装载）。
 *
 * 剧本（红先）：
 *   红 走炮 (1,2)→(1,4)      → 黑 抽卡 → 红 抽卡 → 黑 出牌 → 黑 炮打红马 → 红 出牌 → 红 兵 (4,3)→(4,4)
 *
 * 参数：--team red|black --base http://127.0.0.1:PORT --out <目录>
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");

function arg(name, fallback = null) {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}

const team = arg("team", "red");
const BASE = (arg("base", "http://127.0.0.1:1949") ?? "").replace(/\/$/, "");
const outDir = arg("out", path.join(__dirname, ".tmp-lan-sim"));
fs.mkdirSync(outDir, { recursive: true });

const log = (...args) => process.stdout.write(`[sim:${team}] ${args.join(" ")}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------- 独立模块副本（每个模拟客户端一份） ------------------------- */

const tempDir = path.join(outDir, `_sim-${team}-${process.pid}`);
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

/* ------------------------- 极简假 DOM（与 page-smoke.mjs 同款） ------------------------- */

const originalLog = console.log;

class FakeElement {
    constructor(tag = "div") {
        this.tagName = tag;
        this.id = "";
        this.className = "";
        this._innerHTML = "";
        this.innerText = "";
        this.textContent = "";
        this.children = [];
        this.offsetWidth = 100;
        this.offsetHeight = 100;
        this.offsetLeft = 0;
        this.offsetTop = 0;
        this.width = 545;
        this.height = 603;
        this.isConnected = true;
        this.parentElement = null;
        this.style = new Proxy(
            {},
            {
                get: (target, key) => (key in target ? target[key] : ""),
                set: (target, key, value) => {
                    target[key] = value;
                    return true;
                },
            }
        );
        this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} };
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    get innerHTML() {
        return this._innerHTML;
    }
    set innerHTML(value) {
        this._innerHTML = value;
        if (value === "") this.children = [];
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        return child;
    }
    setAttribute() {}
    getAttribute() {
        return null;
    }
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    get offsetParent() {
        return this;
    }
}

globalThis.HTMLElement = FakeElement;
globalThis.HTMLSelectElement = class HTMLSelectElement extends FakeElement {};
globalThis.HTMLInputElement = class HTMLInputElement extends FakeElement {};

const elementsById = new Map();
const elementsBySelector = new Map();
const boardImage = new FakeElement("img");
function elementById(id) {
    if (!elementsById.has(id)) {
        const element = new FakeElement();
        element.id = id;
        elementsById.set(id, element);
    }
    return elementsById.get(id);
}
globalThis.document = {
    getElementById: (id) => elementById(id),
    querySelector: (selector) => {
        if (selector.includes("img")) return boardImage;
        if (!elementsBySelector.has(selector)) elementsBySelector.set(selector, new FakeElement());
        return elementsBySelector.get(selector);
    },
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag),
    addEventListener() {},
    body: new FakeElement("body"),
};
globalThis.window = globalThis;
const storage = () => ({
    store: new Map(),
    getItem(key) {
        return this.store.has(key) ? this.store.get(key) : null;
    },
    setItem(key, value) {
        this.store.set(key, String(value));
    },
    removeItem(key) {
        this.store.delete(key);
    },
});
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = {
    search: `?team=${team}`,
    href: `${BASE}/online.html?team=${team}`,
    origin: BASE,
    reload() {},
};

/* ------------------------- fetch / EventSource 基底地址补齐 + SSE 垫片 ------------------------- */

const realFetch = globalThis.fetch.bind(globalThis);
const resolveUrl = (input) => {
    const text = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new URL(text, `${BASE}/`).href;
};
globalThis.fetch = (input, init) => realFetch(resolveUrl(input), init);

class EventSourceLite {
    constructor(url) {
        this.url = resolveUrl(url);
        this.onopen = null;
        this.onerror = null;
        this.onmessage = null;
        this.closed = false;
        this.controller = new AbortController();
        this._connect();
    }
    async _connect() {
        try {
            const response = await realFetch(this.url, {
                headers: { Accept: "text/event-stream" },
                signal: this.controller.signal,
            });
            if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
            if (this.closed) return;
            if (this.onopen) this.onopen({});
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            while (!this.closed) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let index;
                while ((index = buffer.indexOf("\n\n")) >= 0) {
                    const block = buffer.slice(0, index);
                    buffer = buffer.slice(index + 2);
                    const dataLines = block
                        .split(/\r?\n/)
                        .filter((line) => line.startsWith("data:"))
                        .map((line) => line.slice(5).trimStart());
                    if (dataLines.length > 0 && !this.closed && this.onmessage) {
                        this.onmessage({ data: dataLines.join("\n") });
                    }
                }
            }
            if (!this.closed) this._fail();
        } catch {
            if (!this.closed) this._fail();
        }
    }
    _fail() {
        if (this.closed) return;
        if (this.onerror) this.onerror({});
        setTimeout(() => {
            if (!this.closed) this._connect();
        }, 400);
    }
    close() {
        this.closed = true;
        try {
            this.controller.abort();
        } catch {
            // 忽略
        }
    }
}
globalThis.EventSource = EventSourceLite;

/* ------------------------- 载入页面脚本 ------------------------- */

console.log = (...args) => log(args.join(" "));
process.on("unhandledRejection", (error) => log("unhandledRejection", error?.stack ?? error));

const { pieces } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const roundModule = await import(moduleUrl("round.js"));
const selection = await import(moduleUrl("selection.js"));
const interactionLock = await import(moduleUrl("interactionLock.js"));
const snapshot = await import(moduleUrl("snapshot.js"));
const teamModule = await import(moduleUrl("team.js"));
const onlineReplay = await import(moduleUrl("onlineReplay.js"));

await import(moduleUrl("online.js"));

try {
    window.onload();

    const writeJson = (name, value) => {
        fs.writeFileSync(path.join(outDir, `${team}-${name}.json`), JSON.stringify(value, null, 2));
    };
    const capture = () => JSON.parse(JSON.stringify(snapshot.captureWorld()));
    const replayStats = () => onlineReplay.getRemoteReplayStats();
    const connText = () => elementById("online-conn").innerText;
    const turnText = () => elementById("online-turn").innerText;
    const waitFor = async (label, predicate, timeoutMs = 30000) => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            try {
                if (predicate()) return;
            } catch {
                // 继续等
            }
            await sleep(40);
        }
        throw new Error(
            `等待超时：${label}（round=${roundModule.round}, team=${roundModule.getCurrentTeam()}, conn=${connText()}, turn=${turnText()}, replay=${JSON.stringify(replayStats())}）`
        );
    };
    const revOf = () => {
        const match = /同步版本\s+(\d+)/.exec(connText());
        return match ? Number(match[1]) : -1;
    };
    const pieceById = (id) => pieces.find((piece) => piece.id === id) ?? null;
    const quiet = async (label, fn) => {
        console.log = () => {};
        try {
            return await fn();
        } catch (error) {
            console.log = (...args) => log(args.join(" "));
            throw new Error(`${label}失败：${error?.message ?? error}`);
        } finally {
            console.log = (...args) => log(args.join(" "));
        }
    };

    /* ---------- 模拟真人的操作（与页面点击走同一条入口） ---------- */

    /** 点棋子 → 点目标格：走子 / 攻击都走这条路（会触发选子高亮、伤害预览、轨迹记录与结算）。 */
    const humanSelectAndClick = (piece, x, y) =>
        quiet(`操作 ${piece.id} → (${x},${y})`, () => {
            const selected = selection.onPieceClick(piece);
            const clicked = selection.onGameboardClick(new Position(x, y, true));
            if (!selected || !clicked) throw new Error(`入口返回 selected=${selected}, clicked=${clicked}`);
        });

    /** 鼠标走子前先确认这步是合法的，避免剧本自己走空。 */
    const assertMoveLegal = (piece, x, y) => {
        const target = new Position(x, y, true);
        const ok = piece.destinations.some((pos) => pos.integerGrid().equals(target));
        if (!ok) throw new Error(`${piece.id} 不能移动到 (${x},${y})`);
    };

    /** 模拟「手牌点两次 → 选目标」：card.apply() 建选目标 → 扣手牌重画 → 点目标棋子。 */
    const humanUseFirstCard = () =>
        quiet("出牌", () => {
            const currentTeam = roundModule.getCurrentTeam();
            const player = teamModule.getPlayerFromTeam(currentTeam);
            const card = player.actionCards[0];
            if (!card) throw new Error("手牌为空，无法模拟出牌");
            const target = pieces.find(
                (piece) => !piece.dead && typeof card.isValidTarget === "function" && card.isValidTarget(piece) && card.canTarget(piece)
            );
            if (!target) throw new Error(`找不到「${card.id}」的合法目标`);
            const handBefore = player.actionCards.length;
            card.apply();
            const index = player.actionCards.indexOf(card);
            if (index >= 0) player.actionCards.splice(index, 1);
            player.showActionCards();
            const ok = selection.onPieceClick(target);
            if (!ok) throw new Error(`选目标失败：${card.id} → ${target.id}`);
            return { cardId: card.id, targetId: target.id, handBefore, handAfter: player.actionCards.length };
        });

    const clickLoot = () =>
        quiet("抽卡", () => {
            elementById("loot-card-button").onclick();
        });

    /* ---------- 开局：在收到任何同步之前先记录「不是我的回合」 ---------- */

    const startLocked = team === "black" ? interactionLock.isInteractionLocked() : false;
    const startPieces = team === "black" ? JSON.stringify(capture()) : "";
    let startEarlyClick = false;
    if (team === "black") {
        const blackGunAtStart = pieceById("black-gun1");
        console.log = () => {};
        startEarlyClick = selection.onPieceClick(blackGunAtStart) === true;
        console.log = (...args) => log(args.join(" "));
    }
    const startUnchanged = team === "black" ? JSON.stringify(capture()) === startPieces && roundModule.round === 0 : false;

    // 首次同步完成（已连接且拿到 rev）
    await waitFor("首次同步", () => revOf() >= 1 && connText().includes("已连接"));

    if (team === "red") {
        log("READY"); // 红方先连上并推完开局快照后，自测脚本才启动黑方
        // 等黑方连上（并收到开局快照）再行动，保证后续每一步都是「远端回放」
        await waitFor("对手黑方已连接", () => elementById("online-opponent").innerText.includes("已连接"));
        await sleep(300);

        // 行动 1：红炮 (1,2) → (1,4)
        await waitFor("轮到红方", () => roundModule.round === 0 && turnText().includes("轮到你了"));
        const gun = pieceById("red-gun1");
        assertMoveLegal(gun, 1, 4);
        await humanSelectAndClick(gun, 1, 4);
        await waitFor("红方走子后进入第 1 回合", () => roundModule.round === 1);
        const lockedAfterMove = interactionLock.isInteractionLocked();
        console.log = () => {};
        const blockedWhileWaiting = selection.onPieceClick(gun) === true;
        console.log = (...args) => log(args.join(" "));
        writeJson("step1", {
            round: roundModule.round,
            lockedAfterMove,
            blockedWhileWaiting,
            snapshot: capture(),
            stats: replayStats(),
        });
        await waitFor("走子快照上传", () => revOf() >= 2);

        // 行动 2：等黑方抽卡后的局面同步回来（第 2 回合轮到红方），红方再抽卡
        await waitFor("收到黑方抽卡后的局面", () => roundModule.round === 2 && turnText().includes("轮到你了"));
        const lockedAfterRemote = interactionLock.isInteractionLocked();
        writeJson("step2", { round: roundModule.round, lockedAfterRemote, snapshot: capture(), stats: replayStats() });
        await clickLoot();
        await waitFor("红方抽卡后进入第 3 回合", () => roundModule.round === 3);
        await waitFor("红方抽卡快照上传", () => revOf() >= 4);

        // 行动 3：黑方出牌（不结束回合）后紧接着炮打红马（进入第 4 回合）；
        // 两份快照可能一前一后被连续处理，所以直接等第 4 回合轮到自己，再核对累计的回放统计。
        await waitFor("收到黑方出牌与攻击后的局面", () => revOf() >= 6 && roundModule.round === 4 && turnText().includes("轮到你了"));
        writeJson("step3", { round: roundModule.round, snapshot: capture(), stats: replayStats() });
        const redCard = await humanUseFirstCard();
        writeJson("step4", { round: roundModule.round, redCard, snapshot: capture(), stats: replayStats() });
        await waitFor("红方出牌快照上传", () => revOf() >= 7);

        // 行动 5：红兵 (4,3) → (4,4)，结束回合
        const pawn = pieceById("red-pawn3");
        assertMoveLegal(pawn, 4, 4);
        await humanSelectAndClick(pawn, 4, 4);
        await waitFor("红兵走动后进入第 5 回合", () => roundModule.round === 5);
        await waitFor("红兵走子快照上传", () => revOf() >= 8);
        writeJson("final", {
            round: roundModule.round,
            lockedAfterMyMove: interactionLock.isInteractionLocked(),
            snapshot: capture(),
            stats: replayStats(),
        });
    } else {
        // 等红方走子后的局面（第 1 回合轮到黑方，且回放结束后输入锁已释放）
        await waitFor("收到红方走子后的局面", () => roundModule.round === 1 && turnText().includes("轮到你了"));
        await waitFor("轮到黑方且交互锁已释放", () => !interactionLock.isInteractionLocked());
        writeJson("step1", {
            round: roundModule.round,
            lockedAtStart: startLocked,
            earlyClick: startEarlyClick,
            unchangedAtStart: startUnchanged,
            snapshot: capture(),
            stats: replayStats(),
        });

        // 行动 1：抽卡
        await clickLoot();
        await waitFor("黑方抽卡后进入第 2 回合", () => roundModule.round === 2);
        await waitFor("黑方抽卡快照上传", () => revOf() >= 3);
        writeJson("after-loot", { round: roundModule.round, snapshot: capture(), stats: replayStats() });

        // 行动 2：等红方抽卡后的局面（第 3 回合轮到黑方），黑方出牌
        await waitFor("收到红方抽卡后的局面", () => revOf() >= 4 && roundModule.round === 3 && turnText().includes("轮到你了"));
        await waitFor("再次轮到黑方且交互锁已释放", () => !interactionLock.isInteractionLocked());
        writeJson("step2", { round: roundModule.round, snapshot: capture(), stats: replayStats() });
        const blackCard = await humanUseFirstCard();
        await waitFor("黑方出牌快照上传", () => revOf() >= 5);
        writeJson("after-card", { round: roundModule.round, blackCard, snapshot: capture(), stats: replayStats() });

        // 行动 3：黑炮 (1,7) 打红马 (1,0)：中间隔着红炮 (1,4) 这门炮架
        const blackGun = pieceById("black-gun1");
        const redHorse = pieceById("red-horse1");
        const canHit = blackGun.attackTargets.some((pos) => pos.integerGrid().equals(new Position(1, 0, true)));
        if (!canHit) throw new Error("黑炮打不到红马 (1,0)，炮架不在预期位置");
        await humanSelectAndClick(blackGun, redHorse.position.x, redHorse.position.y);
        await waitFor("黑方攻击后进入第 4 回合", () => roundModule.round === 4);
        await waitFor("黑方攻击快照上传", () => revOf() >= 6);
        writeJson("after-attack", { round: roundModule.round, snapshot: capture(), stats: replayStats() });

        // 等红方出牌（第 4 回合不变，不结束回合）与红兵走动（进入第 5 回合轮到黑方）；
        // 红方出牌后紧接着走兵，两段回放可能连着处理，直接等第 5 回合轮到自己。
        await waitFor("收到红方出牌与走子后的局面", () => revOf() >= 8 && roundModule.round === 5 && turnText().includes("轮到你了"));
        await waitFor("最后轮到黑方且交互锁已释放", () => !interactionLock.isInteractionLocked());
        writeJson("final", { round: roundModule.round, snapshot: capture(), stats: replayStats() });
    }

    await sleep(200);
    log("OK");
    console.log = originalLog;
    try {
        fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    process.exit(0);
} catch (error) {
    console.log = originalLog;
    log("FAILED", error?.stack ?? String(error));
    process.exit(1);
}
