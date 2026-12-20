/**
 * 多人模式 URL 调试模式（?debug）自测。
 * 无浏览器：用极简假 DOM 加载 dist 模块，逐条验证跳回合、自由移动、杀死棋子与面板交互。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-debugmode");
const EXPERIMENTAL_KEY = "qianning.experimental.v1";

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 假 DOM ------------------------------ */

globalThis.HTMLElement = class HTMLElement {};

class FakeClassList {
    constructor() {
        this.names = new Set();
    }
    add(name) {
        this.names.add(name);
    }
    remove(name) {
        this.names.delete(name);
    }
    contains(name) {
        return this.names.has(name);
    }
    toggle(name, force) {
        const want = force === undefined ? !this.names.has(name) : force;
        if (want) this.names.add(name);
        else this.names.delete(name);
        return want;
    }
}

class FakeElement extends HTMLElement {
    constructor() {
        super();
        const own = {
            id: "",
            className: "",
            textContent: "",
            innerText: "",
            value: "",
            title: "",
            children: [],
            parentElement: null,
            offsetWidth: 100,
            offsetHeight: 100,
            offsetLeft: 0,
            offsetTop: 0,
            width: 545,
            height: 603,
            isConnected: true,
            _innerHTML: "",
            classList: new FakeClassList(),
            style: new Proxy(
                {},
                {
                    get: (t, k) => (k in t ? t[k] : ""),
                    set: (t, k, v) => {
                        t[k] = v;
                        return true;
                    },
                }
            ),
        };
        for (const [key, value] of Object.entries(own)) {
            Object.defineProperty(this, key, { value, writable: true, enumerable: false, configurable: true });
        }
    }
    get innerHTML() {
        return this._innerHTML;
    }
    set innerHTML(value) {
        this._innerHTML = value;
        if (value === "") this.children.length = 0;
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        return child;
    }
    remove() {
        this.parentElement?.removeChild(this);
    }
    setAttribute() {}
    getAttribute() {
        return null;
    }
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector(selector) {
        if (!selector.startsWith(".")) return null;
        const name = selector.slice(1);
        return this.children.find((child) => String(child.className).split(/\s+/).includes(name)) ?? null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

const elementsById = new Map();
function elementById(id) {
    if (!elementsById.has(id)) {
        const element = new FakeElement();
        element.id = id;
        elementsById.set(id, element);
    }
    return elementsById.get(id);
}

globalThis.document = {
    getElementById: (id) => {
        // 让 lifeMarkAnimation.canAnimate() 返回 false：无头自测跳过演出，避免挂起定时器。
        if (id === "effects") return null;
        return elementById(id);
    },
    querySelector: (selector) => {
        if (selector === "#gameboard .background img") return elementById("__board_img");
        return elementById(selector);
    },
    querySelectorAll: () => [],
    createElement: (tag) => {
        const element = new FakeElement();
        element.tagName = tag;
        return element;
    },
    addEventListener() {},
    body: new FakeElement(),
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

/* ------------------------------ 载入模块 ------------------------------ */

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const out = (text) => process.stdout.write(text + "\n");
let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

const originalLog = console.log;
const silence = () => {
    console.log = () => {};
};
const restore = () => {
    console.log = originalLog;
};

const { pieces } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const worldModule = await import(moduleUrl("world.js"));
const roundModule = await import(moduleUrl("round.js"));
const { setRound, getCurrentTeam } = roundModule;
const currentRound = () => roundModule.round;
const teamModule = await import(moduleUrl("team.js"));
const { Team, getPlayerFromTeam } = teamModule;
const turnEvents = await import(moduleUrl("turnEvents.js"));
const experimental = await import(moduleUrl("experimental.js"));
const { initGameModules, putPieces, registerGameTriggers } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { clearSaves, recall } = await import(moduleUrl("save.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const tutorials = await import(moduleUrl("tutorials.js"));
const selection = await import(moduleUrl("selection.js"));
const debugMode = await import(moduleUrl("debugMode.js"));

let turnChanges = 0;
turnEvents.onTurnChange(() => turnChanges++);

function cleanPiece(piece) {
    piece.statusEffects.forEach((effect) => effect.disable());
    piece.statusEffects = [];
    piece.pruneModifiers();
    piece.health = piece.maxHealth.result;
    piece.draw();
}

/** 重置为一局新棋（不初始化教程 DOM，避免弹窗锁输入）。 */
function resetGame(experimentalEnabled = false) {
    silence();
    debugMode.setDebugTool("none");
    pieces.length = 0;
    worldModule.setSchedulesList([]);
    worldModule.world.players = {};
    worldModule.world.markKind = null;
    worldModule.setWorldRound(0);
    turnEvents.resetGameOver();
    initGameModules();
    setRound(0);
    lifeMark.setLastTickedRound(-Infinity);
    lifeMark.resetLifeMarkStats();
    clearSaves();
    tutorials.resetTutorialProgress();
    if (experimentalEnabled) localStorage.setItem(EXPERIMENTAL_KEY, "1");
    else localStorage.removeItem(EXPERIMENTAL_KEY);
    experimental.initExperimental();
    putPieces();
    experimental.applyExperimentalSetup();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    pieces.forEach(cleanPiece);
    turnChanges = 0;
    restore();
}

function alive(team, type, index = 0) {
    return pieces.filter((piece) => !piece.dead && piece.team === team && piece.type === type)[index];
}

/* ============================== 1. URL 开关 ============================== */

out("=== 1. URL 开关解析 ===");
check(!debugMode.isDebugUrlEnabled(""), "无查询参数时不启用");
check(!debugMode.isDebugUrlEnabled("?foo=1"), "其他参数不启用");
check(debugMode.isDebugUrlEnabled("?debug"), "?debug 启用");
check(debugMode.isDebugUrlEnabled("?debug=1"), "?debug=1 启用");
check(debugMode.isDebugUrlEnabled("?foo=1&debug"), "与其他参数并存时启用");
check(!debugMode.isDebugUrlEnabled("?debug=0"), "?debug=0 禁用");
check(!debugMode.isDebugUrlEnabled("?debug=false"), "?debug=false 禁用");
check(!debugMode.isDebugUrlEnabled("?debug=off"), "?debug=off 禁用");

/* ============================== 2. 自由移动棋子 ============================== */

out("\n=== 2. 自由移动棋子（不推进回合） ===");
resetGame(false);
const redHorse = alive(Team.Red, "horse");
const horseStart = redHorse.position.toString();
check(debugMode.debugMovePiece(redHorse, new Position(4, 4, true)), "任意棋子可以移动到任意空格（忽略走法）");
check(redHorse.position.x === 4 && redHorse.position.y === 4, `红马从 ${horseStart} 移到 D5(4,4)`);
check(currentRound() === 0 && turnChanges === 0, "移动后回合数与行动方都没有变化（没有触发回合更替）");
check(redHorse.health === redHorse.maxHealth.result, "自由移动不造成伤害");

const pawn = alive(Team.Red, "pawn");
check(
    !debugMode.debugMovePiece(redHorse, new Position(pawn.position.x, pawn.position.y, true)),
    "不能移动到已有棋子的格子"
);
check(redHorse.position.x === 4 && redHorse.position.y === 4, "被拒绝的移动不会改变棋子位置");
check(!debugMode.debugMovePiece(redHorse, new Position(9, 0, true)), "不能移到棋盘外");
check(!debugMode.debugMovePiece(redHorse, new Position(4, 4, true)), "移到原地视为无效");

/* ============================== 3. 杀死棋子 ============================== */

out("\n=== 3. 杀死棋子（不推进回合） ===");
const blackHorse = alive(Team.Black, "horse");
check(debugMode.debugKillPiece(blackHorse), "可以直接杀死棋子");
check(blackHorse.dead === true && blackHorse.health === 0, "被杀死棋子阵亡且生命归零");
check(blackHorse.position.x === -10 && blackHorse.position.y === -10, "被杀死棋子离开棋盘");
check(blackHorse.htmlElement?.style.display === "none", "被杀死棋子从界面上隐藏");
check(currentRound() === 0 && turnChanges === 0, "杀死棋子不推进回合、不广播回合变化");
check(!debugMode.debugKillPiece(blackHorse), "重复杀死同一个棋子返回 false");
check(!debugMode.debugMovePiece(blackHorse, new Position(4, 5, true)), "阵亡棋子不能被移动");

// 杀死将/帅仍按正常规则结束对局
const redMaster = alive(Team.Red, "master");
debugMode.debugKillPiece(redMaster);
check(turnEvents.isGameOver() && turnEvents.getVictory() === Team.Black, "杀死将/帅会正常触发对局结束（黑胜）");

/* ============================== 4. 跳转回合 ============================== */

out("\n=== 4. 跳转回合：向前结算规则，向后利用存档栈 ===");
resetGame(true);
// 实验规则：第 10 回合 = round 20 首次赋予生之印
check(!debugMode.debugJumpToRound(-1), "负数回合被拒绝");
check(!debugMode.debugJumpToRound(1.5), "非整数回合被拒绝");
check(!debugMode.debugJumpToRound(Number.NaN), "NaN 被拒绝");

check(debugMode.debugJumpToRound(20), "可以从 round 0 直接跳到 round 20");
check(currentRound() === 20, `当前回合为 ${currentRound()}（期望 20）`);
check(getCurrentTeam() === Team.Red, "偶数回合轮到红方");
check(worldModule.world.lastTickedRound === 20, "跳转过程中真正结算了 round 20 的生之印触发");
check(
    lifeMark.totalLifeMarks(Team.Red) === 3 && lifeMark.totalLifeMarks(Team.Black) === 3,
    "跳转后双方各持有 3 枚生之印"
);
check(worldModule.world.markKind === "life", "实验轮换状态记录为生之印");

check(debugMode.debugJumpToRound(20), "跳转到当前回合是允许的空操作");
check(currentRound() === 20 && lifeMark.totalLifeMarks(Team.Red) === 3, "空操作不会重复结算规则");

check(debugMode.debugJumpToRound(34), "继续跳到 round 34（下一次触发）");
check(currentRound() === 34, `当前回合为 ${currentRound()}（期望 34）`);
check(worldModule.world.lastTickedRound === 34, "round 34 的触发也被结算");
check(worldModule.world.markKind === "death", "轮换为死之印");
check(lifeMark.totalDeathMarks(Team.Red) === 3 && lifeMark.totalDeathMarks(Team.Black) === 3, "双方各持有 3 枚死之印");
check(
    getPlayerFromTeam(Team.Red).actionCards.length >= 1 && getPlayerFromTeam(Team.Black).actionCards.length >= 1,
    "生之印结算按实验规则发放了奖励卡"
);

check(debugMode.debugJumpToRound(10), "可以从 round 34 回退到 round 10");
check(currentRound() === 10, `回退后当前回合为 ${currentRound()}（期望 10）`);
check(worldModule.world.lastTickedRound === -Infinity, "回退到触发前的快照后触发记录也复原");
check(
    pieces.every((piece) => !piece.dead && lifeMark.anyMarkCount(piece) === 0),
    "回退到 round 10 后全员存活且没有印记"
);

check(debugMode.debugJumpToRound(12), "回退后还能继续向前跳转");
check(currentRound() === 12, `当前回合为 ${currentRound()}（期望 12）`);
silence();
recall();
restore();
check(currentRound() === 11, `跳转产生的存档与悔棋栈对齐（悔棋后 round ${currentRound()}，期望 11）`);

/* ============================== 5. 跳过当前回合 ============================== */

out("\n=== 5. 跳过这个回合：规则照常结算，跳转 = 连续多次跳过 ===");
resetGame(true);
silence();
check(debugMode.debugSkipRound(), "可以从当前回合跳过（round 0 → 1）");
check(currentRound() === 1, `跳过后回合为 ${currentRound()}（期望 1）`);
check(getCurrentTeam() === Team.Black, "跳过一回合后轮到黑方行动");
check(turnChanges === 1, "每跳过一回合广播一次回合变化");
check(worldModule.world.lastTickedRound === -Infinity, "未到触发回合时不结算生之印");

for (let i = 0; i < 19; i++) debugMode.debugSkipRound();
check(currentRound() === 20, `连续跳过 20 次后回合为 ${currentRound()}（期望 20）`);
check(turnChanges === 20, "连续跳过 20 次广播了 20 次回合变化");
check(worldModule.world.lastTickedRound === 20, "连续跳过累计到 round 20 时触发了生之印结算");
check(
    lifeMark.totalLifeMarks(Team.Red) === 3 && lifeMark.totalLifeMarks(Team.Black) === 3,
    "累计跳过同样触发第一次生之印赋予（双方各 3 枚）"
);
check(worldModule.world.markKind === "life", "实验轮换记录为生之印");

// 跳转等价于连续多次跳过
resetGame(true);
silence();
check(debugMode.debugJumpToRound(20), "跳到 round 20 等价于连续跳过 20 次");
check(currentRound() === 20, `跳转后回合为 ${currentRound()}（期望 20）`);
check(turnChanges === 20, "跳转逐回合跳过，每回合都广播了回合变化");
check(worldModule.world.lastTickedRound === 20, "跳转过程中照常结算 round 20 的生之印触发");
check(
    lifeMark.totalLifeMarks(Team.Red) === 3 && lifeMark.totalLifeMarks(Team.Black) === 3,
    "跳转结果与连续跳过一致：双方各 3 枚生之印"
);

/* ============================== 6. 面板与点击拦截 ============================== */

out("\n=== 6. 面板按钮与点击拦截 ===");
resetGame(false);
check(!debugMode.isDebugModeActive(), "默认未开启调试模式");
check(!debugMode.initDebugMode(""), "地址栏没有 ?debug 时不初始化调试模式");
check(debugMode.initDebugMode("?debug"), "?debug 下初始化调试模式");
check(debugMode.isDebugModeActive(), "调试模式处于启用状态");
check(elementById("debug-panel").style.display === "block", "调试面板显示出来");

// 交互过程会打印大量引擎日志，这里静音
silence();

// 自由移动工具：按钮切换 -> 点棋子 -> 点空格
elementById("debug-move-button").onclick();
check(debugMode.getDebugTool() === "move", "点击按钮开启自由移动工具");
check(elementById("debug-move-button").innerText.includes("开"), "自由移动按钮文案显示为开");

const uiHorse = alive(Team.Red, "horse");
const beforeUiRound = currentRound();
const pieceHandled = selection.onPieceClick(uiHorse);
const boardHandled = selection.onGameboardClick(new Position(4, 4, true));
check(pieceHandled && boardHandled, "调试工具吃掉了选棋子与点格点两次点击");
check(uiHorse.position.x === 4 && uiHorse.position.y === 4, "通过点击把棋子自由移动到 D5");
check(currentRound() === beforeUiRound && turnChanges === 0, "点击移动同样不推进回合");

// 点击被占用的格子不移动
selection.onPieceClick(uiHorse);
selection.onGameboardClick(new Position(4, 3, true));
check(uiHorse.position.x === 4 && uiHorse.position.y === 4, "点击被占用的格子不会移动棋子");
check(elementById("debug-status").innerText.includes("不能"), "状态栏提示目标格不可用");

// 杀死棋子工具
elementById("debug-kill-button").onclick();
check(debugMode.getDebugTool() === "kill", "点击按钮切换到杀死棋子工具");
const uiVictim = alive(Team.Black, "gun");
check(selection.onPieceClick(uiVictim) === true, "杀死棋子工具拦截棋子点击");
check(uiVictim.dead === true && currentRound() === beforeUiRound, "点击棋子直接杀死且不推进回合");

// 恢复正常操作
elementById("debug-cancel-button").onclick();
check(debugMode.getDebugTool() === "none", "恢复正常操作工具关闭");
const normalPawn = alive(Team.Red, "pawn");
selection.onPieceClick(normalPawn);
check(
    selection.getCurrentSelection() === selection.mainSelection &&
        selection.getCurrentSelection().current?.type === "grid",
    "关闭调试工具后恢复正常选子流程"
);
selection.cancelCurrentSelection();

// 跳回合按钮
const input = elementById("debug-round-input");
input.value = "abc";
elementById("debug-jump-button").onclick();
check(currentRound() === beforeUiRound, "非法回合输入不会跳转");
check(elementById("debug-status").innerText.includes("非负整数"), "非法输入有提示");
input.value = "4";
elementById("debug-jump-button").onclick();
check(currentRound() === 4, `面板跳转按钮把回合推进到 ${currentRound()}（期望 4）`);
input.value = "1";
elementById("debug-jump-button").onclick();
check(currentRound() === 1, `面板跳转按钮可以回退到 ${currentRound()}（期望 1）`);

// 跳过当前回合按钮
const beforeButtonSkip = currentRound();
const beforeButtonTurn = turnChanges;
elementById("debug-skip-button").onclick();
check(
    currentRound() === beforeButtonSkip + 1,
    `跳过按钮把回合推进到 ${currentRound()}（期望 ${beforeButtonSkip + 1}）`
);
check(turnChanges === beforeButtonTurn + 1, "跳过按钮广播了一次回合变化");
check(elementById("debug-status").innerText.includes("跳过"), "状态栏提示已跳过回合");
check(elementById("debug-round-input").value === String(currentRound()), "跳过后输入框同步为当前回合");

// 结算动画预览（测试功能）：按钮已接线；假 DOM 没有 canvas，播放会被安全跳过而不是抛错
const redPreview = elementById("debug-settlement-red");
const blackPreview = elementById("debug-settlement-black");
check(
    typeof redPreview.onclick === "function" && typeof blackPreview.onclick === "function",
    "调试面板绑定「结算动画：red赢了 / black赢了」预览按钮"
);
const beforePreviewRound = currentRound();
let previewThrew = false;
try {
    redPreview.onclick();
    blackPreview.onclick();
} catch {
    previewThrew = true;
}
check(!previewThrew && currentRound() === beforePreviewRound, "预览结算动画不抛错也不改动局面");
check(elementById("debug-status").innerText.includes("结算动画"), "预览后状态栏给出结算动画提示");

fs.rmSync(tempDir, { recursive: true, force: true });
out(failed === 0 ? "\n✅ 调试模式自测全部通过" : `\n❌ 有 ${failed} 项未通过`);
process.exitCode = failed === 0 ? 0 : 1;
