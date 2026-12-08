/**
 * 页面冒烟测试（不需要浏览器）。
 *
 * 用一个极简的假 DOM 加载 dist 下的页面脚本，跑一遍真实的入口逻辑，
 * 用来验证「元素 id 有没有写错」「回合循环有没有断」这类接线问题。
 *
 * 用法（先 tsc 编译）：
 *     node tools/page-smoke.mjs            # 人机对战：玩家走一步 → AI 自动行动
 *     node tools/page-smoke.mjs multiplayer # 多人对战：抽卡 → 悔棋
 *
 * 注意：不校验样式与视觉，只校验逻辑链路。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const page = (process.argv[2] ?? "ai").toLowerCase();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-page-smoke");

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------- 极简 DOM ------------------------- */

const out = (text) => process.stdout.write(text + "\n");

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
        // 棋盘图片的尺寸（Position 用它换算格点坐标）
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
        this.classList = {
            add() {},
            remove() {},
            contains: () => false,
            toggle() {},
        };
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    // 与真实 DOM 保持一致：innerHTML 置空时子节点一起清空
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
globalThis.location = { reload() {} };

/* ------------------------- 断言工具 ------------------------- */

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

/* ------------------------- 载入页面脚本 ------------------------- */

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

const originalLog = console.log;
console.log = () => {}; // 引擎里逐次伤害都会打日志，这里静音

const { pieces } = await import(moduleUrl("piece.js"));
const roundModule = await import(moduleUrl("round.js"));
const selection = await import(moduleUrl("selection.js"));
const teamModule = await import(moduleUrl("team.js"));
await import(moduleUrl(`${page}.js`)); // 页面入口，模块顶层会注册事件并挂 window.onload

check(typeof window.onload === "function", "入口脚本注册了 window.onload");
window.onload();

check(pieces.length === 32, `棋盘上初始化了 ${pieces.length} 个棋子（期望 32）`);
check(roundModule.round === 0, `开局回合数为 ${roundModule.round}（期望 0）`);
check(roundModule.getCurrentTeam() === "red", `开局行动方为 ${roundModule.getCurrentTeam()}（期望 red）`);

const tutorialDock = document.body.children.find((node) => node.id === "tutorial-dock");
check(tutorialDock !== undefined, "左下角常驻教程入口已建立");
check(
    tutorialDock !== undefined &&
        tutorialDock.children.length === 1 &&
        tutorialDock.children[0].className.includes("tutorial-toggle"),
    "教程入口里有一个 .tutorial-toggle 按钮"
);
check(
    document.body.children.some((node) => node.id === "tutorial-modal"),
    "教程弹窗已建立（首次解锁时才有地方弹）"
);

if (page === "ai") {
    check(
        elementById("ai-status").textContent.includes("轮到你"),
        `AI 面板提示：${elementById("ai-status").textContent}`
    );

    // 模拟玩家走一步：选中红炮，走到第一个可走的空格
    const gun = pieces.find((piece) => piece.team === "red" && piece.type === "gun");
    const destination = gun.destinations.find((position) => position.integerGrid().owner === null);
    check(Boolean(destination), `红炮可以移动到 ${destination ? destination.toString() : "（无）"}`);

    // 走子会打印大量调试信息，这里临时静音
    console.log = () => {};
    selection.onPieceClick(gun);
    selection.onGameboardClick(destination);
    console.log = originalLog;

    check(roundModule.round === 1, `玩家行动后回合数变为 ${roundModule.round}（期望 1）`);
    check(roundModule.getCurrentTeam() === "black", `现在轮到 ${roundModule.getCurrentTeam()}（期望 black）`);

    // 等待 AI 自动行动，直到回合回到红方（或超时）
    console.log = () => {};
    const startedAt = Date.now();
    while (roundModule.round < 2 && Date.now() - startedAt < 30000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    console.log = originalLog;
    const elapsed = Date.now() - startedAt;

    check(roundModule.round >= 2, `AI 在 ${elapsed}ms 内完成行动（回合并推进到 ${roundModule.round}）`);
    check(elementById("ai-status").textContent.length > 0, `AI 面板最终提示：${elementById("ai-status").textContent}`);

    // 悔棋：应当一次退回自己上一步之前（红炮回到 B2，回合回到 0）
    console.log = () => {};
    elementById("recall-button").onclick();
    console.log = originalLog;
    check(roundModule.round === 0, `悔棋后回合数为 ${roundModule.round}（期望 0）`);
    check(
        gun.position.x === 1 && gun.position.y === 2,
        `悔棋后红炮回到 ${gun.position.toString()}（期望 B2）`
    );
} else {
    // 多人对战：抽卡应当消耗一个回合并给红方一张卡
    console.log = () => {};
    elementById("loot-card-button").onclick();
    console.log = originalLog;

    const red = teamModule.getPlayerFromTeam("red");
    check(roundModule.round === 1, `抽卡后回合数为 ${roundModule.round}（期望 1）`);
    check(red.actionCards.length === 1, `红方手牌 ${red.actionCards.length} 张（期望 1）`);
    check(
        elementById("red-action-cards-list").children.length === 1,
        `红方手牌列表渲染了 ${elementById("red-action-cards-list").children.length} 项`
    );

    // 反悔一手：应当回到红方的回合
    console.log = () => {};
    elementById("recall-button").onclick();
    console.log = originalLog;

    check(roundModule.round === 0, `悔棋后回合数为 ${roundModule.round}（期望 0）`);
    check(roundModule.getCurrentTeam() === "red", `悔棋后轮到 ${roundModule.getCurrentTeam()}（期望 red）`);
}

// 棋盘状态必须仍然自洽：存活棋子不能挤在同一个格点上
const occupied = new Set();
let overlap = 0;
for (const piece of pieces) {
    if (piece.dead) continue;
    const key = `${piece.position.x},${piece.position.y}`;
    if (occupied.has(key)) overlap++;
    occupied.add(key);
}
check(overlap === 0, `存活棋子位置没有重叠（重叠 ${overlap} 处）`);
check(pieces.every((piece) => piece.dead || piece.health > 0), "所有存活棋子生命值都大于 0");

console.log = () => {};
fs.rmSync(tempDir, { recursive: true, force: true });
console.log = originalLog;

out(failed === 0 ? `\n✅ ${page} 页面冒烟测试通过` : `\n❌ ${page} 页面冒烟测试失败（${failed} 项）`);
process.exitCode = failed === 0 ? 0 : 1;
