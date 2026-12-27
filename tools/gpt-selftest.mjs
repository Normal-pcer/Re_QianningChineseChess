/**
 * 与 GPT 对战（本地对局桥）无头自测。
 *
 * 用法（先 tsc 编译）：
 *     node tools/gpt-selftest.mjs
 *
 * 做的事：在临时端口启动对局桥，用假 DOM 加载真实的 dist/gpt.js 入口，然后
 *   1. 模拟玩家（红方）走子 → 桥收到 waiting 回合；
 *   2. 提交一份非法计划 → 页面回报失败并重新发布局面 → 再提交合法计划（抽卡）→ 回合推进；
 *   3. 出牌（不耗回合）→ 只出牌时页面重新发布 → 再走子（出牌 + 走子同一份计划）；
 *   4. 攻击（把红兵挪到能被黑方打到的位置）→ 生命值下降 / 阵亡；
 *   5. 悔棋 → 回合回退、桥同步新回合。
 * 规则全部由游戏引擎判定，桥与页面只负责搬运局面和动作。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startRelay } from "./gpt-relay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-gpt-selftest");

/* ------------------------- 准备临时模块目录 ------------------------- */

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------- 极简 DOM 桩 ------------------------- */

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
    getElementsByClassName() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    get offsetParent() {
        return this;
    }
}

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
globalThis.HTMLElement = FakeElement;
globalThis.HTMLSelectElement = class HTMLSelectElement extends FakeElement {};
globalThis.HTMLInputElement = class HTMLInputElement extends FakeElement {};
globalThis.document = {
    getElementById: elementById,
    querySelector: (selector) => {
        if (String(selector).includes("img")) return boardImage;
        if (!elementsBySelector.has(selector)) elementsBySelector.set(selector, new FakeElement());
        return elementsBySelector.get(selector);
    },
    querySelectorAll: () => [],
    getElementsByClassName: () => [],
    createElement: (tag) => new FakeElement(tag),
    addEventListener() {},
    body: new FakeElement("body"),
};
globalThis.window = globalThis;
globalThis.localStorage = {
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
};

/* ------------------------- 断言工具 ------------------------- */

let failed = 0;
const out = (text) => process.stdout.write(text + "\n");
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

const originalLog = console.log;
const quiet = () => {
    console.log = () => {};
};
const unquiet = () => {
    console.log = originalLog;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, message) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        try {
            const value = await predicate();
            if (value) return value;
        } catch {
            // 继续等
        }
        await sleep(100);
    }
    throw new Error(`等待超时：${message}`);
}

/* ------------------------- 启动对局桥 ------------------------- */

const relayDataFile = path.join(tempDir, "relay.json");
const relay = await startRelay({ port: 0, dataFile: relayDataFile, quiet: true });
const baseUrl = `http://127.0.0.1:${relay.port}`;
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
    const url = typeof input === "string" && input.startsWith("/") ? baseUrl + input : input;
    return realFetch(url, init);
};

async function api(method, endpoint, body) {
    const response = await realFetch(baseUrl + endpoint, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
}
const getStatus = async () => (await api("GET", "/api/status")).data;
const getState = async () => (await api("GET", "/api/state")).data;
const submitPlan = (turnId, plan) => api("POST", "/api/plan", { turnId, plan });

/* ------------------------- 载入页面脚本 ------------------------- */

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

quiet();
const { pieces } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const roundModule = await import(moduleUrl("round.js"));
const selection = await import(moduleUrl("selection.js"));
const { getPlayerFromTeam } = await import(moduleUrl("team.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
await import(moduleUrl("gpt.js"));
unquiet();

check(typeof window.onload === "function", "gpt.js 注册了 window.onload");
quiet();
window.onload();
unquiet();
check(roundModule.round === 0 && roundModule.getCurrentTeam() === "red", "开局第 0 回合，轮到红方（玩家）");
check(elementById("ai-status").textContent === "轮到你行动", `开局状态栏：${elementById("ai-status").textContent}`);

await waitFor(async () => {
    const s = await getStatus();
    return s.hasState && s.round === 0 && s.turn === null;
}, 3000, "页面开局把初始局面同步给对局桥");
check(true, "页面开局已把初始局面同步给对局桥（第 0 回合）");

// 还没轮到 GPT 时提交计划应当被拒绝
{
    const rejected = await submitPlan(1, { steps: [{ type: "draw" }] });
    check(rejected.status === 409 && rejected.data.ok === false, "没有等待中的 GPT 回合时，提交计划被 409 拒绝");
}

function anyRedMove() {
    const before = roundModule.round;
    for (const piece of pieces) {
        if (piece.team !== "red" || piece.dead) continue;
        const dest = piece.destinations.find((pos) => pos.integerGrid().owner === null);
        if (!dest) continue;
        quiet();
        selection.onPieceClick(piece);
        selection.onGameboardClick(dest);
        unquiet();
        if (roundModule.round === before + 1) return { piece, dest };
        quiet();
        selection.resetMainSelection();
        unquiet();
    }
    throw new Error("红方没有任何合法移动");
}

function blackMoveCandidate(excludeIds = []) {
    for (const piece of pieces) {
        if (piece.team !== "black" || piece.dead || excludeIds.includes(piece.id)) continue;
        const dest = piece.destinations.find((pos) => pos.integerGrid().owner === null);
        if (!dest) continue;
        return { piece, x: dest.integerGrid().x, y: dest.integerGrid().y };
    }
    throw new Error("黑方没有任何合法移动");
}

/* ------------------------- 1. 非法计划被拒绝并重新等待 ------------------------- */

out("\n=== 1. 红方走子 → 桥等待 → 非法计划被退回 → 合法计划（抽卡）执行 ===");
{
    const redMove = anyRedMove();
    check(roundModule.round === 1 && roundModule.getCurrentTeam() === "black", `红方走子（${redMove.piece.id} → ${redMove.dest.integerGrid().toString()}）后第 1 回合，轮到黑方`);

    const waited = await api("GET", "/api/wait?timeout=5000");
    check(waited.data.waiting === true && waited.data.turn?.turnId === 1 && waited.data.turn?.status === "waiting", "GET /api/wait 等到第 1 回合在等 GPT 提交");
    const stateAtTurn = (await getState()).state;
    check(stateAtTurn.round === 1, `对局桥持有的局面是第 ${stateAtTurn.round} 回合`);

    // 非法计划：黑车不可能一步走到 A0
    const bad = await submitPlan(1, { summary: "非法移动", steps: [{ type: "move", pieceId: "black-chariot1", x: 0, y: 0 }] });
    check(bad.data.ok === true, "非法计划能被提交（合法性由页面执行时用引擎校验）");

    await waitFor(async () => {
        const s = await getStatus();
        return s.last && s.last.ok === false && s.turn && s.turn.status === "waiting" && s.turn.turnId === 1;
    }, 8000, "非法计划被页面退回、同一回合重新等待");
    const afterBad = await getStatus();
    check(afterBad.last.ok === false && typeof afterBad.last.error === "string" && afterBad.last.error.length > 0, `页面回报执行失败：${afterBad.last.error}`);
    check(afterBad.round === 1 && afterBad.team === "black", "局面没有被非法计划改变，仍在第 1 回合");

    // 合法计划：抽卡
    const beforeHand = getPlayerFromTeam("black").actionCards.length;
    const good = await submitPlan(1, { summary: "抽一张卡", steps: [{ type: "draw" }] });
    check(good.data.ok === true, "修正后的计划提交成功");
    await waitFor(async () => roundModule.round === 2, 8000, "页面执行抽卡并推进到第 2 回合");
    check(roundModule.getCurrentTeam() === "red", "抽卡后轮到红方");
    check(getPlayerFromTeam("black").actionCards.length === beforeHand + 1, `黑方手牌从 ${beforeHand} 张变为 ${getPlayerFromTeam("black").actionCards.length} 张`);
    const statusAfterDraw = await getStatus();
    check(statusAfterDraw.last?.ok === true && statusAfterDraw.round === 2, `对局桥记录抽卡成功，当前第 ${statusAfterDraw.round} 回合`);
    check(elementById("ai-status").textContent === "轮到你行动", `页面回到玩家操作提示：${elementById("ai-status").textContent}`);
}

/* ------------------------- 2. 出牌 + 走子（同一份计划） ------------------------- */

out("\n=== 2. 出牌（不消耗回合）+ 走子（同一份计划） ===");
{
    const black = getPlayerFromTeam("black");
    black.actionCards.push(createActionCard("highGun"));
    const handBefore = black.actionCards.length;

    anyRedMove();
    await waitFor(async () => {
        const s = await getStatus();
        return s.turn && s.turn.status === "waiting" && s.turn.turnId === 3;
    }, 5000, "第 3 回合进入等待");

    const candidate = blackMoveCandidate(["black-gun1"]);
    const submitted = await submitPlan(3, {
        summary: "高射炮 + 走子",
        steps: [
            { type: "card", cardId: "highGun", targetId: "black-gun1" },
            { type: "move", pieceId: candidate.piece.id, x: candidate.x, y: candidate.y },
        ],
    });
    check(submitted.data.ok === true, "提交「出牌 + 走子」计划");
    await waitFor(async () => roundModule.round === 4, 10000, "页面执行出牌与走子并推进到第 4 回合");

    const gun = pieces.find((piece) => piece.id === "black-gun1");
    check(
        gun.statusEffects.some((effect) => effect.id === "highGun" && effect.available),
        "黑炮身上挂上了「高射炮」效果"
    );
    check(
        candidate.piece.position.x === candidate.x && candidate.piece.position.y === candidate.y,
        `${candidate.piece.id} 已移动到 (${candidate.x}, ${candidate.y})`
    );
    check(black.actionCards.length === handBefore - 1, `出牌后黑方手牌从 ${handBefore} 张变为 ${black.actionCards.length} 张`);
    const s = await getStatus();
    check(s.last?.ok === true && s.round === 4 && s.team === "red", "对局桥记录本轮执行成功，轮到红方");
}

/* ------------------------- 3. 只出牌 → 重新发布 → 再走子 ------------------------- */

out("\n=== 3. 只出牌的计划：页面重新发布局面，继续等下一步 ===");
{
    const black = getPlayerFromTeam("black");
    black.actionCards.push(createActionCard("streangthPotion"));
    const handBefore = black.actionCards.length;

    anyRedMove();
    await waitFor(async () => {
        const s = await getStatus();
        return s.turn && s.turn.status === "waiting" && s.turn.turnId === 5;
    }, 5000, "第 5 回合进入等待");

    const seqBeforePlan = (await getStatus()).seq;
    const plan1 = await submitPlan(5, {
        summary: "只喝一瓶力量药水",
        steps: [{ type: "card", cardId: "streangthPotion", targetId: "black-horse1" }],
    });
    check(plan1.data.ok === true, "提交只出牌的计划");

    // 页面执行完牌后应当把新局面重新发布为 waiting（同一 turnId，seq 增长）
    await waitFor(async () => {
        const s = await getStatus();
        return s.turn && s.turn.turnId === 5 && s.turn.status === "waiting" && s.turn.hasPlan === false && s.seq > seqBeforePlan + 1;
    }, 10000, "只出牌后页面重新发布局面并再次等待");

    check(roundModule.round === 5 && roundModule.getCurrentTeam() === "black", "只出牌不消耗回合，仍是第 5 回合黑方行动");
    const horse = pieces.find((piece) => piece.id === "black-horse1");
    check(horse.statusEffects.some((effect) => effect.id === "strength" && effect.available), "黑马获得了「力量」效果");
    check(black.actionCards.length === handBefore - 1, "手牌减少了一张");
    const relayState = (await getState()).state;
    const horseData = relayState.pieces.find((piece) => piece.id === "black-horse1");
    check(
        horseData?.statusEffects?.some((effect) => effect.id === "strength"),
        "重新发布的局面里包含刚打出的力量药水效果"
    );

    const candidate = blackMoveCandidate([]);
    const plan2 = await submitPlan(5, {
        summary: "再走一步",
        steps: [{ type: "move", pieceId: candidate.piece.id, x: candidate.x, y: candidate.y }],
    });
    check(plan2.data.ok === true, "提交续走的计划");
    await waitFor(async () => roundModule.round === 6, 8000, "页面执行走子并推进到第 6 回合");
    check(
        candidate.piece.position.x === candidate.x && candidate.piece.position.y === candidate.y,
        `${candidate.piece.id} 续走成功`
    );
}

/* ------------------------- 4. 攻击 ------------------------- */

out("\n=== 4. 攻击：黑方棋子按计划攻击红兵 ===");
{
    // 把红兵挪到一个能被黑方（非将帅）打到的空位
    const pawn = pieces.find((piece) => piece.id === "red-pawn1");
    const pawnOrigin = { x: pawn.position.x, y: pawn.position.y };
    let pair = null;
    outer: for (let y = 0; y <= 9 && !pair; y++) {
        for (let x = 0; x <= 8; x++) {
            if (x === 4 && y === 9) continue;
            const occupied = pieces.some((piece) => !piece.dead && piece !== pawn && piece.position.x === x && piece.position.y === y);
            if (occupied) continue;
            pawn.position = new Position(x, y, true);
            for (const attacker of pieces) {
                if (attacker.dead || attacker.team !== "black" || attacker.type === "master") continue;
                if (attacker.attackTargets.some((pos) => pos.integerGrid().owner === pawn)) {
                    pair = { attacker, x, y };
                    break outer;
                }
            }
        }
    }
    if (!pair) {
        pawn.position = new Position(pawnOrigin.x, pawnOrigin.y, true);
        check(false, "找不到能让黑方攻击红兵的位置（测试布置失败）");
    } else {
        check(true, `把红兵 ${pawn.id} 挪到 (${pair.x}, ${pair.y})，可由 ${pair.attacker.id} 攻击`);
        const healthBefore = pawn.health;

        // 红方用别的棋子走一步
        let redMoved = false;
        for (const piece of pieces) {
            if (piece.team !== "red" || piece.dead || piece === pawn) continue;
            const dest = piece.destinations.find((pos) => pos.integerGrid().owner === null);
            if (!dest) continue;
            quiet();
            selection.onPieceClick(piece);
            selection.onGameboardClick(dest);
            unquiet();
            if (roundModule.round === 7) {
                redMoved = true;
                break;
            }
            quiet();
            selection.resetMainSelection();
            unquiet();
        }
        check(redMoved, "红方用其它棋子走了一步，进入第 7 回合");

        await waitFor(async () => {
            const s = await getStatus();
            return s.turn && s.turn.status === "waiting" && s.turn.turnId === 7;
        }, 5000, "第 7 回合进入等待");

        const submitted = await submitPlan(7, {
            summary: "攻击红兵",
            steps: [{ type: "attack", pieceId: pair.attacker.id, targetId: pawn.id }],
        });
        check(submitted.data.ok === true, "提交攻击计划");
        await waitFor(async () => roundModule.round === 8, 10000, "页面执行攻击并推进到第 8 回合");
        check(
            pawn.dead || pawn.health < healthBefore,
            `红兵受到伤害：生命 ${healthBefore} → ${pawn.dead ? "阵亡" : pawn.health}`
        );
        const s = await getStatus();
        check(s.last?.ok === true && s.round === 8 && s.team === "red", "对局桥记录攻击执行成功");
    }
}

/* ------------------------- 5. 悔棋同步 ------------------------- */

out("\n=== 5. 悔棋：回合回退，局面同步回对局桥 ===");
{
    const roundBefore = roundModule.round;
    quiet();
    elementById("recall-button").onclick();
    unquiet();
    check(roundModule.round === roundBefore - 2 && roundModule.getCurrentTeam() === "red", `悔棋后回到第 ${roundModule.round} 回合（原第 ${roundBefore} 回合）`);
    check(elementById("ai-status").textContent === "已悔棋，轮到你行动", `状态栏提示：${elementById("ai-status").textContent}`);

    await waitFor(async () => {
        const s = await getStatus();
        return s.hasState && s.round === roundModule.round;
    }, 3000, "悔棋后的局面同步到对局桥");
    const s = await getStatus();
    check(s.round === roundModule.round && s.team === "red", `对局桥同步到第 ${s.round} 回合红方行动`);
    check(s.turn === null, "旧的 GPT 回合记录随悔棋作废");

    // 悔棋后还能继续正常下：红方再走一步，桥重新进入等待
    anyRedMove();
    await waitFor(async () => {
        const s = await getStatus();
        return s.turn && s.turn.status === "waiting" && s.turn.turnId === roundModule.round;
    }, 5000, "悔棋后再次进入 GPT 等待");
    check(true, "悔棋后再走一步，对局桥正常进入新的等待回合");
}

/* ------------------------- 收尾 ------------------------- */

await relay.close();
fs.rmSync(tempDir, { recursive: true, force: true });
out("");
if (failed > 0) {
    out(`❌ 失败 ${failed} 项`);
    process.exit(1);
}
out("🎉 对局桥自测全部通过");
process.exit(0);
