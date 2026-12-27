/**
 * 页面冒烟测试（不需要浏览器）。
 *
 * 用一个极简的假 DOM 加载 dist 下的页面脚本，跑一遍真实的入口逻辑，
 * 用来验证「元素 id 有没有写错」「回合循环有没有断」这类接线问题。
 *
 * 用法（先 tsc 编译）：
 *     node tools/page-smoke.mjs            # 人机对战：玩家走一步 → AI 自动行动
 *     node tools/page-smoke.mjs multiplayer # 多人对战：抽卡 → 悔棋
 *     node tools/page-smoke.mjs multiplayer --experimental
 *                                          # 预置首页「实验性功能」开关为开启
 *
 * 注意：不校验样式与视觉，只校验逻辑链路。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const page = (process.argv[2] ?? "ai").toLowerCase();
const experimental = process.argv.includes("--experimental");
const debug = process.argv.includes("--debug");
const EXPERIMENTAL_KEY = "qianning.experimental.v1";
const EXPERIMENTAL_ID = "timeSpaceMarks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-page-smoke");

try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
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
globalThis.location = { reload() {}, search: debug ? "?debug" : "" };
if (experimental) globalThis.localStorage.setItem(EXPERIMENTAL_KEY, "1");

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
const lifeMark = await import(moduleUrl("lifeMark.js"));
const tutorials = await import(moduleUrl("tutorials.js"));
await import(moduleUrl(`${page}.js`)); // 页面入口，模块顶层会注册事件并挂 window.onload

check(typeof window.onload === "function", "入口脚本注册了 window.onload");
window.onload();

check(pieces.length === 32, `棋盘上初始化了 ${pieces.length} 个棋子（期望 32）`);
check(roundModule.round === 0, `开局回合数为 ${roundModule.round}（期望 0）`);
check(roundModule.getCurrentTeam() === "red", `开局行动方为 ${roundModule.getCurrentTeam()}（期望 red）`);

// 调试模式只在多人模式带 ?debug 时出现；没有开关时面板保持隐藏。
if (page === "multiplayer") {
    const debugPanel = elementById("debug-panel");
    if (debug) {
        check(debugPanel.style.display === "block", "带 ?debug 打开多人模式时显示调试面板");
        check(
            elementById("debug-move-button").innerText.includes("自由移动") &&
                elementById("debug-kill-button").innerText.includes("杀死棋子") &&
                typeof elementById("debug-skip-button").onclick === "function",
            "调试面板按钮已初始化（含「跳过这个回合」）"
        );
    } else {
        check(debugPanel.style.display !== "block", "没带 ?debug 时不显示调试面板");
    }
}

// 实验性功能只由多人模式读取：开关开启时，仅 multiplayer 启用生/死之印实验并显示名牌；
// 人机模式即使 localStorage 里留着开启状态，也仍按标准规则运行。
const experimentActive = experimental && page === "multiplayer";
const initialProtected = pieces.every((piece) =>
    piece.statusEffects.some((effect) => effect.id === "initialProtection")
);
if (experimentActive) {
    check(initialProtected, "实验模式仍保留标准初始之护");
    check(
        pieces.every((piece) => piece.defense.result > 1000),
        `实验开局棋子带有初始之护防御（最低 ${Math.min(...pieces.map((piece) => piece.defense.result))}）`
    );
    const badge = elementById("experimental-badge");
    check(
        badge.style.display === "block" && badge.innerText.includes("四象印记"),
        `多人对战显示实验名牌（${badge.innerText}）`
    );
    check(badge.title.length > 0, "实验名牌带有说明提示");
} else {
    check(initialProtected, "标准规则下棋子带有初始之护");
    if (page === "multiplayer") {
        const badge = elementById("experimental-badge");
        check(
            badge.style.display !== "block" && !badge.innerText.includes("实验性功能"),
            "未开启实验性功能时不显示实验名牌"
        );
    }
}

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

    // 悔棋前先进入「位置选择模式」：点一下自己的棋子，选择器停在第二步。
    // 悔棋会换掉整个局面，这一步残留的棋子 / 可走格点都必须作废。
    const pawn = pieces.find((piece) => piece.team === "red" && piece.type === "pawn" && !piece.dead);
    const staleDestination = pawn.destinations.find((position) => position.integerGrid().owner === null);
    console.log = () => {};
    selection.onPieceClick(pawn);
    console.log = originalLog;
    check(
        selection.getCurrentSelection() === selection.mainSelection &&
            selection.getCurrentSelection().current.type === "grid",
        "点选棋子后主选择器进入选位置模式"
    );

    // 悔棋：应当一次退回自己上一步之前（红炮回到 B2，回合回到 0）
    console.log = () => {};
    elementById("recall-button").onclick();
    console.log = originalLog;
    check(roundModule.round === 0, `悔棋后回合数为 ${roundModule.round}（期望 0）`);
    check(
        gun.position.x === 1 && gun.position.y === 2,
        `悔棋后红炮回到 ${gun.position.toString()}（期望 B2）`
    );
    check(
        selection.getCurrentSelection() === selection.mainSelection &&
            selection.getCurrentSelection().current.type === "piece",
        `悔棋后主选择器被重置回「选棋子」模式（当前 ${selection.getCurrentSelection()?.current?.type}）`
    );
    check(
        document.querySelector("#action-bar span").innerText === "请选择要移动的棋子",
        `悔棋后提示条重置为选棋子（实际「${document.querySelector("#action-bar span").innerText}」）`
    );

    // 悔棋前记下的那个格点已经不该再被接受：点它既不能走子，也不能推进回合。
    const pawnBefore = { x: pawn.position.x, y: pawn.position.y };
    console.log = () => {};
    const staleHandled = selection.onGameboardClick(staleDestination);
    console.log = originalLog;
    check(
        staleHandled === false &&
            roundModule.round === 0 &&
            pawn.position.x === pawnBefore.x &&
            pawn.position.y === pawnBefore.y,
        `悔棋后点旧格点没有执行任何移动（回合 ${roundModule.round}，棋子仍在 ${pawn.position.toString()}）`
    );
    check(
        pieces.every((piece) => !piece.selected),
        "悔棋后没有棋子残留选中状态"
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

    // 存档写入实验标记；同标记可读，异标记（含标准 ↔ 实验混读）必须被忽略。
    console.log = () => {};
    elementById("store-button").onclick();
    console.log = originalLog;
    const rawSave = localStorage.getItem("save");
    let saved = null;
    try {
        saved = JSON.parse(rawSave);
    } catch {}
    const expectedExperiment = experimentActive ? EXPERIMENTAL_ID : null;
    check(
        saved !== null && (saved.experiment ?? null) === expectedExperiment,
        `存档记录了实验标记 ${expectedExperiment ?? "null"}（实际 ${
            saved ? ("experiment" in saved ? String(saved.experiment) : "缺失") : "无存档"
        }）`
    );

    let loadOk = true;
    console.log = () => {};
    try {
        elementById("load-button").onclick();
    } catch {
        loadOk = false;
    }
    console.log = originalLog;
    check(loadOk && roundModule.round === 0, "实验标记一致的存档可以正常读取");

    const beforeMismatchRound = roundModule.round;
    localStorage.setItem(
        "save",
        JSON.stringify({ ...saved, experiment: experimentActive ? null : EXPERIMENTAL_ID })
    );
    let mismatchOk = true;
    console.log = () => {};
    try {
        elementById("load-button").onclick();
    } catch {
        mismatchOk = false;
    }
    console.log = originalLog;
    check(
        mismatchOk && roundModule.round === beforeMismatchRound,
        "实验标记不一致的存档被忽略"
    );

    // 手动存档保存的是「此刻的局面」：推进到 round 2 后改一处状态再存，
    // 读档必须回到同一回合、同一行动方，并保留本回合内的改动。
    console.log = () => {};
    roundModule.nextRound(); // 0 -> 1
    roundModule.nextRound(); // 1 -> 2
    console.log = originalLog;
    const redPawn = pieces.find((piece) => piece.team === "red" && piece.type === "pawn" && !piece.dead);
    redPawn.health = 321;
    const saveRound = roundModule.round;
    const saveTeam = roundModule.getCurrentTeam();
    console.log = () => {};
    elementById("store-button").onclick();
    console.log = originalLog;
    const currentSave = JSON.parse(localStorage.getItem("save"));
    const savedPawn = currentSave.pieces.find((piece) => piece.id === redPawn.id);
    check(
        currentSave.round === saveRound && savedPawn?.health === 321,
        `存档记录此刻局面（round ${currentSave.round}，红兵生命 ${savedPawn?.health}）`
    );

    // 推进后再读档，回合 / 行动方 / 本回合改动都要回到存档那一刻。
    console.log = () => {};
    roundModule.nextRound(); // 2 -> 3
    console.log = originalLog;
    redPawn.health = 654;
    console.log = () => {};
    elementById("load-button").onclick();
    console.log = originalLog;
    check(
        roundModule.round === saveRound && roundModule.getCurrentTeam() === saveTeam && redPawn.health === 321,
        `读档回到存档回合与行动方（round ${roundModule.round}，${roundModule.getCurrentTeam()}，红兵生命 ${redPawn.health}）`
    );

    // 读档后走一回合再悔棋：回到读档时的局面，而不是读档前的旧时间线。
    console.log = () => {};
    roundModule.nextRound();
    console.log = originalLog;
    const advancedRound = roundModule.round;
    redPawn.health = 777;
    console.log = () => {};
    elementById("recall-button").onclick();
    console.log = originalLog;
    check(
        advancedRound === saveRound + 1 && roundModule.round === saveRound && redPawn.health === 321,
        `读档后的悔棋回到读档局面（round ${roundModule.round}，红兵生命 ${redPawn.health}）`
    );
    let recallAgainOk = true;
    console.log = () => {};
    try {
        elementById("recall-button").onclick();
    } catch {
        recallAgainOk = false;
    }
    console.log = originalLog;
    check(
        recallAgainOk && roundModule.round === saveRound && redPawn.health === 321,
        "读档前的旧历史不会泄漏到读档后的悔棋栈"
    );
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

/* ------------- 「生之印」与教程在两种模式下都真的跑起来了 -------------
 * 演出会锁输入，所以放在所有交互断言之后，直接调规则层（不动动画）。
 */
const defenseBefore = new Map(pieces.map((piece) => [piece, piece.defense.result]));
const triggerRound = 20;
const tick = lifeMark.tickLifeMarks(triggerRound);

check(tick !== null, `round ${triggerRound} 触发了印记机制`);
check(tick !== null && tick.grants.length === 6, `本次赋予 6 枚（实际 ${tick ? tick.grants.length : 0}）`);
check(
    lifeMark.totalLifeMarks(teamModule.Team.Red) === 3 && lifeMark.totalLifeMarks(teamModule.Team.Black) === 3,
    `双方各 3 枚（红 ${lifeMark.totalLifeMarks(teamModule.Team.Red)} / 黑 ${lifeMark.totalLifeMarks(teamModule.Team.Black)}）`
);

const marked = pieces.filter((piece) => !piece.dead && lifeMark.lifeMarkCount(piece) > 0);
check(marked.length === 6, `印记分散在 ${marked.length} 个棋子上（期望 6）`);
check(
    marked.every((piece) => piece.defense.result - defenseBefore.get(piece) === 200),
    "每个带印棋子防御力 +200"
);
check(
    marked.every((piece) => {
        const layer = piece.htmlElement?.children.find(
            (node) => String(node.className).startsWith("life-mark-icons")
        );
        return layer !== undefined && layer.innerHTML.includes("life-mark-icon quad-1");
    }),
    "印记图标真的画进了棋子元素（四角图标）"
);
check(
    tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK),
    "首次达到条件时解锁了「生之印」教程"
);
check(tutorials.isTutorialOpen(), "并且自动弹出了教程弹窗");

if (page === "multiplayer") {
    // 常规与实验模式：生之印结算都发「渎死之人」，并轮换为死之印（羽毛图标）。
    const tick2 = lifeMark.tickLifeMarks(34);
    check(
        tick2 !== null && tick2.settledKind === "life" && tick2.kind === "death",
        `round 34：结算生之印后改为赋予死之印（实验=${experimentActive}）`
    );
    check(
        tick2 !== null &&
            tick2.rewards.length >= 1 &&
            tick2.rewards.every((entry) => entry.cardId === "desecrationPerson"),
        "生之印结算发放「渎死之人」"
    );
    check(
        lifeMark.totalDeathMarks(teamModule.Team.Red) === 3 &&
            lifeMark.totalDeathMarks(teamModule.Team.Black) === 3,
        "双方各获得 3 枚死之印"
    );
}

if (experimentActive) {
    // 新实验模式四印记：死 → 时 → 空 → 生
    const t3 = lifeMark.tickLifeMarks(48);
    check(
        t3 !== null && t3.settledKind === "death" && t3.kind === "time",
        "四印记 round 48：结算死之印（发噬生之人）后轮换为时之印"
    );
    check(
        t3 !== null && t3.rewards.every((entry) => entry.cardId === "devourPerson"),
        "死之印结算发放「噬生之人」"
    );
    const timePieces = pieces.filter((p) => !p.dead && lifeMark.totalMarksOfKind(p.team, "time") > 0);
    const timeIconsOk = pieces.filter((p) => !p.dead).every((p) => {
        const count = lifeMark.markCountOf(p, "time");
        const layer = p.htmlElement?.children.find((n) => String(n.className).startsWith("life-mark-icons"));
        if (count === 0) return layer === undefined;
        return layer !== undefined && String(layer.className).includes("time-mark-layer");
    });
    check(timeIconsOk && timePieces.length > 0, "时之印图标层与沙漏标记正确渲染");

    const t4 = lifeMark.tickLifeMarks(62);
    check(
        t4 !== null && t4.settledKind === "time" && t4.kind === "space",
        "四印记 round 62：结算时之印发「逆时之人」并轮换为空之印"
    );
    check(
        t4 !== null && t4.rewards.every((entry) => entry.cardId === "retrogradePerson"),
        "时之印结算发放「逆时之人」"
    );

    const t5 = lifeMark.tickLifeMarks(76);
    check(
        t5 !== null && t5.settledKind === "space" && t5.kind === "life",
        "四印记 round 76：结算空之印发「裂空之人」并轮回为生之印"
    );
    check(
        t5 !== null && t5.rewards.every((entry) => entry.cardId === "crackPerson"),
        "空之印结算发放「裂空之人」"
    );
}

console.log = () => {};
try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
console.log = originalLog;

out(failed === 0 ? `\n✅ ${page} 页面冒烟测试通过` : `\n❌ ${page} 页面冒烟测试失败（${failed} 项）`);
process.exitCode = failed === 0 ? 0 : 1;
