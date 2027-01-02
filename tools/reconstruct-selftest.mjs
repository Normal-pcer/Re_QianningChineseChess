/**
 * 「重构」功能自测（不依赖浏览器）。
 *
 * 覆盖：
 *   1. 候选抽取：4 张卡 id 互不相同、效果族互不相同，均来自常规权重 > 0 卡池（不含权重 0 传说卡），
 *      且不含与牺牲卡完全相同或同效果族的卡
 *   2. 入口与动画前提示：选中手牌两次进入悬浮大卡，下方出现「点击此处重构」，CSS 带背景渐变黑与文字慢闪
 *   3. 牺牲与不退卡：点击「点击此处重构」后静默退出选目标（不触发 oncancel 返还），手牌保持已扣除状态
 *   4. 演出与四卡浮现：粒子画布绘制、大卡逐渐消散、粒子按 2×2 四团分布，随后在 2×2 网格浮现 4 张
 *      「大卡」样式卡牌（`.action-card-frame.card-showcase-card`，含标题/完整描述/故事），提示为「选择「重构」的产物。」
 *   5. 不可取消：点击遮罩背景/空白处、右键 contextmenu 均不能取消；交互锁持续持有，棋盘与手牌不可操作；
 *      选择前回合号不变，选中一张后才结束本回合（round +1 且只推进一次）并把手牌补齐
 *   6. 满手牌（6 张）边界：先牺牲变 5 张，选完回到 6 张
 *   7. 低性能模式降级：立即出现四张大卡、不创建粒子画布，选择后正常推进回合
 *   8. 世界整体还原清理：重构中触发 world restore 回调会清理遮罩并释放交互锁，不误发牌/不推进回合
 *   9. 轨迹记录：选择产物时写入 `{ kind: "reconstruct", sacrificedCardId, chosenCardId }`
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-reconstruct-test-"));
const EXPERIMENTAL_KEY = "qianning.experimental.v1";

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 假 DOM（支持冒泡与阻止冒泡） ------------------------------ */
globalThis.HTMLElement = class HTMLElement {};
class FakeClassList {
    constructor(owner) { this.owner = owner; }
    names() { return new Set(String(this.owner.className || "").split(/\s+/).filter(Boolean)); }
    write(set) { this.owner.className = [...set].join(" "); }
    add(...ns) { const s = this.names(); ns.forEach((n) => s.add(n)); this.write(s); }
    remove(...ns) { const s = this.names(); ns.forEach((n) => s.delete(n)); this.write(s); }
    contains(n) { return this.names().has(n); }
    toggle(n, f) { const s = this.names(); const on = f === undefined ? !s.has(n) : f; if (on) s.add(n); else s.delete(n); this.write(s); return on; }
}

let canvasSupported = true;

function makeFakeContext(canvas) {
    const arcs = [];
    canvas.arcs = arcs;
    return {
        globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1,
        setTransform() {},
        clearRect() { arcs.length = 0; },
        save() {}, restore() {}, beginPath() {}, closePath() {},
        rect() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {},
        arc(x, y, r) { arcs.push({ x, y, r }); },
    };
}

class FakeElement extends HTMLElement {
    constructor(tag = "div") {
        super();
        this.tagName = String(tag).toUpperCase();
        const own = {
            id: "", className: "", textContent: "", innerText: "",
            children: [], parentElement: null,
            offsetWidth: 240, offsetHeight: 300, offsetLeft: 0, offsetTop: 0,
            clientWidth: 240, clientHeight: 300,
            width: 545, height: 603, isConnected: true, _innerHTML: "",
            _listeners: {}, _rect: null, _attrs: {},
            classList: new FakeClassList(this),
            style: new Proxy({}, {
                get: (t, k) => (k in t ? t[k] : ""),
                set: (t, k, v) => { t[k] = v; return true; },
            }),
        };
        for (const [k, v] of Object.entries(own)) {
            Object.defineProperty(this, k, { value: v, writable: true, enumerable: false, configurable: true });
        }
        if (this.tagName === "CANVAS") {
            this.getContext = () => (canvasSupported ? (this._ctx ||= makeFakeContext(this)) : null);
        }
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = v; if (v === "") this.children.length = 0; }
    appendChild(c) { if (c.parentElement) c.parentElement.removeChild(c); this.children.push(c); c.parentElement = this; return c; }
    insertBefore(c, ref) { const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentElement = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentElement = null; return c; }
    remove() { this.parentElement?.removeChild(this); }
    setAttribute(k, v) { this._attrs[k] = String(v); }
    getAttribute(k) { return this._attrs[k] ?? null; }
    removeAttribute(k) { delete this._attrs[k]; }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn); }
    dispatch(type, overrides = {}) {
        const ev = {
            type, target: this, currentTarget: null,
            defaultPrevented: false, _stopped: false,
            preventDefault() { this.defaultPrevented = true; },
            stopPropagation() { this._stopped = true; },
            ...overrides,
        };
        let node = this;
        while (node && !ev._stopped) {
            ev.currentTarget = node;
            for (const fn of [...(node._listeners[type] || [])]) fn(ev);
            if (overrides.bubble === false) break;
            node = node.parentElement;
        }
        return ev;
    }
    click() { return this.dispatch("click"); }
    querySelector(sel) {
        const all = this.querySelectorAll(sel);
        return all.length > 0 ? all[0] : null;
    }
    querySelectorAll(sel) {
        const parts = String(sel).trim().split(/\s+/);
        const last = parts[parts.length - 1];
        const names = last.startsWith(".") ? last.slice(1).split(".") : [];
        const out = [];
        const stack = [...this.children];
        while (stack.length) {
            const cur = stack.shift();
            const cls = String(cur.className || "").split(/\s+/);
            if (names.length && names.every((n) => cls.includes(n))) out.push(cur);
            if (cur.children) stack.push(...cur.children);
        }
        return out;
    }
    getBoundingClientRect() {
        const r = this._rect ?? { left: 0, top: 0, width: 90, height: 120 };
        return { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height, width: r.width, height: r.height };
    }
}

const elementsById = new Map();
globalThis.document = {
    getElementById(id) {
        if (!elementsById.has(id)) { const e = new FakeElement(); e.id = id; elementsById.set(id, e); }
        return elementsById.get(id);
    },
    querySelector() { return null; },
    querySelectorAll(sel) { return document.body.querySelectorAll(sel); },
    createElement(tag) { return new FakeElement(tag); },
    addEventListener() {},
    removeEventListener() {},
    body: new FakeElement("body"),
    documentElement: new FakeElement("html"),
    activeElement: null,
};
globalThis.window = globalThis;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.devicePixelRatio = 1;
globalThis.localStorage = {
    store: new Map(),
    getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
    setItem(k, v) { this.store.set(k, String(v)); },
    removeItem(k) { this.store.delete(k); },
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
localStorage.setItem(EXPERIMENTAL_KEY, "0");

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const originalLog = console.log;
const silence = () => { console.log = () => {}; };
const restoreLog = () => { console.log = originalLog; };
const out = (s) => process.stdout.write(s + "\n");

/* ------------------------------ 受控时钟 / 定时器 / rAF ------------------------------ */
let fakeNow = 0;
let timerSeq = 0;
let rafSeq = 0;
const timers = new Map();
let rafQueue = new Map();
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);

function installFakeClock() {
    fakeNow = 0;
    timers.clear();
    rafQueue = new Map();
    globalThis.performance = { now: () => fakeNow };
    globalThis.setTimeout = (fn, ms = 0) => { const id = ++timerSeq; timers.set(id, { fn, due: fakeNow + Math.max(0, ms) }); return id; };
    globalThis.window.setTimeout = globalThis.setTimeout;
    globalThis.clearTimeout = (id) => { timers.delete(id); };
    globalThis.window.clearTimeout = globalThis.clearTimeout;
    globalThis.setInterval = () => ++timerSeq;
    globalThis.window.setInterval = globalThis.setInterval;
    globalThis.clearInterval = () => {};
    globalThis.window.clearInterval = globalThis.clearInterval;
    globalThis.requestAnimationFrame = (fn) => { const id = ++rafSeq; rafQueue.set(id, fn); return id; };
    globalThis.cancelAnimationFrame = (id) => { rafQueue.delete(id); };
}

function advance(ms) {
    const target = fakeNow + ms;
    while (true) {
        // 推进到下一个到期定时器或目标时刻，分小步跑 rAF 以便绘制多帧粒子位置
        let nextDue = target;
        for (const [, t] of timers) if (t.due < nextDue) nextDue = t.due;
        fakeNow = nextDue;
        const pendingRaf = [...rafQueue.entries()];
        rafQueue = new Map();
        for (const [, fn] of pendingRaf) fn(fakeNow);
        const dueTimers = [...timers.entries()].filter(([, t]) => t.due <= fakeNow);
        for (const [id, t] of dueTimers.sort((a, b) => a[1].due - b[1].due)) {
            if (!timers.has(id)) continue;
            timers.delete(id);
            t.fn();
        }
        if (fakeNow >= target) break;
    }
}

function findByClass(root, cls) {
    const matches = [];
    const stack = [root];
    while (stack.length) {
        const cur = stack.shift();
        const clsName = String(cur.className || "");
        if (clsName.split(/\s+/).includes(cls)) matches.push(cur);
        if (cur.children) stack.push(...cur.children);
    }
    return matches;
}

function findInDoc(cls) { return findByClass(document.body, cls); }

/* ------------------------------ 模块导入与世界初始化 ------------------------------ */
const { pieces, PieceType } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const { Team, getPlayerFromTeam } = await import(moduleUrl("team.js"));
const roundModule = await import(moduleUrl("round.js"));
const worldModule = await import(moduleUrl("world.js"));
const experimental = await import(moduleUrl("experimental.js"));
const { initGameModules, putPieces, registerGameTriggers } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { clearSaves } = await import(moduleUrl("save.js"));
const { resetGameOver, isGameOver } = await import(moduleUrl("turnEvents.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const cardLooting = await import(moduleUrl("cardLooting.js"));
const cardShowcase = await import(moduleUrl("cardShowcase.js"));
const reconstruct = await import(moduleUrl("reconstruct.js"));
const lowPerf = await import(moduleUrl("lowPerf.js"));
const selection = await import(moduleUrl("selection.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const ruleHooks = await import(moduleUrl("ruleHooks.js"));
const interactionLock = await import(moduleUrl("interactionLock.js"));
const { SPECIAL_CARD_IDS } = await import(moduleUrl("specialCardIds.js"));

installFakeClock();

let failed = 0;
function check(cond, msg) {
    out(`${cond ? "✅" : "❌"} ${msg}`);
    if (!cond) failed++;
}

function resetWorld() {
    silence();
    cancelAllLocks();
    reconstruct.cancelReconstructEffects();
    cardShowcase.cancelCardShowcaseEffects();
    selection.setCurrentSelection(null);
    document.body.children.slice().forEach((c) => { if (c.className.includes("reconstruct-overlay")) document.body.removeChild(c); });
    pieces.length = 0;
    localStorage.setItem(EXPERIMENTAL_KEY, "0");
    experimental.initExperimental();
    resetGameOver();
    roundModule.setRound(10); // 偶数轮 = 红方回合
    worldModule.world.markKind = null;
    worldModule.world.retrograde = null;
    worldModule.world.voidEntrances = [];
    worldModule.world.actionHistory = [];
    lifeMark.setLastTickedRound(-Infinity);
    clearSaves();
    initGameModules();
    putPieces();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    lowPerf.setLowPerformanceMode(false, false);
    selection.resetMainSelection();
    restoreLog();
    ruleHooks.setTrajectoryRecorder(null);
    canvasSupported = true;
}

// 测试之间残留的交互锁计数（理论应为 0，先记录用于断言清理）
function cancelAllLocks() {
    // 每个模块的释放函数都是幂等的；正常测试路径都会主动释放，这里无需额外接口。
}

function styleTextOfId() {
    return fs.readFileSync(path.join(projectRoot, "style.css"), "utf8");
}

/* ============================== 1. 候选抽取规则 ============================== */
out("=== 1. 候选抽取：四张不同卡 · 效果族不重复 · 不含与牺牲卡相同的卡 ===");
{
    const OPTION_COUNT = 4;
    check(reconstruct.RECONSTRUCT_OPTION_COUNT === OPTION_COUNT, "重构产物数量常量为 4");
    let allDistinctIds = true;
    let allDistinctEffects = true;
    let noSpecial = true;
    for (let r = 0; r < 40; r++) {
        roundModule.setRound(r * 2);
        const ids = cardLooting.rollDistinctCardIds(OPTION_COUNT, `test-${r}`);
        if (ids.length !== OPTION_COUNT || new Set(ids).size !== OPTION_COUNT) allDistinctIds = false;
        const effects = ids.map((id) => cardLooting.effectKeyOfCard(id));
        if (new Set(effects).size !== OPTION_COUNT) allDistinctEffects = false;
        if (ids.some((id) => SPECIAL_CARD_IDS.includes(id))) noSpecial = false;
    }
    check(allDistinctIds, "连续 40 次抽取均得到 4 张 id 互不相同的卡牌");
    check(allDistinctEffects, "连续 40 次抽取均得到 4 张效果族互不相同的卡牌（同族变体不会同时出现）");
    check(noSpecial, "重构候选只来自权重 > 0 的常规卡池，不包含四张权重 0 传说卡");

    // 对卡池里每一张常规卡都验证：以它为牺牲卡时，候选既不包含它本身，也不包含同效果族的其它变体
    const regularIds = cardLooting
        .listCardPoolIds()
        .filter((id) => !SPECIAL_CARD_IDS.includes(id));
    let excludesSelf = true;
    let excludesSameEffect = true;
    let lengthAlwaysFour = true;
    for (const id of regularIds) {
        const effect = cardLooting.effectKeyOfCard(id);
        for (let r = 0; r < 15; r++) {
            roundModule.setRound(r * 2);
            const ids = cardLooting.rollDistinctCardIds(OPTION_COUNT, `excl-${id}-${r}`, effect);
            if (!Array.isArray(ids) || ids.length !== OPTION_COUNT) lengthAlwaysFour = false;
            if (ids.includes(id)) excludesSelf = false;
            if (ids.some((option) => cardLooting.effectKeyOfCard(option) === effect)) excludesSameEffect = false;
        }
    }
    check(lengthAlwaysFour, "排除牺牲卡效果族后仍能稳定抽出 4 张候选");
    check(excludesSelf, "候选永远不包含与牺牲卡完全相同的卡");
    check(excludesSameEffect, "候选永远不包含与牺牲卡同效果族的卡（力量/剧毒药水及其变体）");

    // 明确验证药水变体族：牺牲普通力量药水，加强/延长版也不会出现在候选里
    const strengthFamily = ["streangthPotion", "strengthPotionEnhanced", "strengthPotionExtended"];
    let strengthBattleOk = true;
    for (let r = 0; r < 20; r++) {
        roundModule.setRound(40 + r * 2);
        const ids = cardLooting.rollDistinctCardIds(
            OPTION_COUNT,
            `strength-${r}`,
            cardLooting.effectKeyOfCard("streangthPotion")
        );
        if (ids.some((id) => strengthFamily.includes(id))) strengthBattleOk = false;
    }
    check(strengthBattleOk, "牺牲力量药水时，力量药水及其加强/延长版都不会出现在候选中");
    roundModule.setRound(10);
}

/* ============================== 2 & 3 & 4 & 5. 手动完整流程 ============================== */
out("=== 2~5. 悬浮大卡入口、牺牲不退卡、粒子四团、2×2 大卡四选一不可取消 ===");
resetWorld();
{
    const red = getPlayerFromTeam(Team.Red);
    red.actionCards = [createActionCard("rampage"), createActionCard("highGun")];
    red.showActionCards(true);
    const listEl = document.getElementById("red-action-cards-list");
    const firstLi = listEl.children[0];

    // 第一次点击：抬起选中；第二次点击：进入选目标与悬浮大卡
    silence();
    firstLi.click();
    restoreLog();
    check(cardShowcase && findByClass(document.getElementById("right-column"), "card-showcase").length === 0, "第一次点击手牌只是选中抬起，尚未弹出悬浮大卡");
    firstLi.click();
    restoreLog();
    const host = document.getElementById("right-column");
    const showcaseRoot = findByClass(host, "card-showcase")[0];
    check(showcaseRoot !== undefined && red.actionCards.length === 1, "第二次点击后进入选目标并展示悬浮大卡（该卡已暂从手牌移除）");
    const entry = findByClass(host, "card-reconstruct-entry")[0];
    check(entry !== undefined && entry.textContent === "点击此处重构", "悬浮大卡下方显示「点击此处重构」入口");
    const css = styleTextOfId();
    check(css.includes("reconstruct-entry-blink") && css.includes("2.8s") && css.includes("card-showcase.is-shown::before"), "CSS 配置了背景渐变黑过渡与文字慢闪烁动画");

    // 在触发重构前，点击背景仍是正常的取消退卡行为（对照验证）
    silence();
    showcaseRoot.click();
    restoreLog();
    check(red.actionCards.length === 2 && findByClass(host, "card-showcase").length === 0, "未开始重构前点击背景仍按原逻辑取消选目标并退回手牌");

    // 再次进入横冲直撞悬浮大卡，这次点击「重构」
    const rampageIdx = red.actionCards.findIndex((c) => c.id === "rampage");
    const rampageLi = document.getElementById("red-action-cards-list").children[rampageIdx];
    silence();
    rampageLi.click();
    rampageLi.click();
    restoreLog();
    check(red.actionCards.length === 1 && red.actionCards[0].id !== "rampage", "再次点击横冲直撞后手牌暂时为 1 张");

    const root2 = findByClass(host, "card-showcase")[0];
    const bigCardEl = findByClass(root2, "card-showcase-card")[0];
    bigCardEl._rect = { left: 620, top: 170, width: 240, height: 300 };
    const entry2 = findByClass(root2, "card-reconstruct-entry")[0];
    entry2.click();

    check(reconstruct.isReconstructActive() && interactionLock.isInteractionLocked(), "点击「点击此处重构」后立即进入重构并持有交互锁");
    check(red.actionCards.length === 1, "牺牲后没有触发 oncancel 退卡返还（手牌仍为 1 张，而不是 2 张）");
    check(selection.getCurrentSelection() === selection.mainSelection, "原来的卡牌选目标已静默退出并回到主选择器");
    check(roundModule.round === 10, "重构动画期间尚未结束回合（round 仍为 10）");
    check(findByClass(document.body, "card-showcase").length === 0, "旧悬浮大卡已收起");

    // 粒子动画中段：t=540ms
    const overlay = findByClass(document.body, "reconstruct-overlay")[0];
    check(overlay !== undefined && overlay.querySelector(".reconstruct-particles-canvas") !== null, "已创建全屏重构遮罩与粒子画布");
    advance(540);
    const sourceClone = findByClass(document.body, "reconstruct-source-card")[0];
    check(sourceClone !== undefined && Number(sourceClone.style.opacity) < 1, "t=540ms 时源卡牌正在逐渐消散（透明度 < 1）");

    // 推进到接近聚拢完成（t=1050ms）检查 2×2 四团分布
    advance(510); // fakeNow = 1050
    const canvas = overlay.querySelector(".reconstruct-particles-canvas");
    advance(20); // 确保一帧绘制
    const arcs = canvas.arcs || [];
    check(arcs.length >= 80, `粒子画布正在大量绘制粒子（当前活跃粒子 ${arcs.length} 个）`);

    // 理论团中心（W=1440, H=900 -> 卡宽 225、卡高 315、列距 21.6、行距 18、cy=480.6）
    const h = 900;
    const cardW = h * 0.25;
    const cardH = h * 0.35;
    const dx = (cardW + h * 0.024) / 2;
    const dy = (cardH + h * 0.02) / 2;
    const centers = [
        { x: 720 - dx, y: h * 0.534 - dy }, // 左上
        { x: 720 + dx, y: h * 0.534 - dy }, // 右上
        { x: 720 - dx, y: h * 0.534 + dy }, // 左下
        { x: 720 + dx, y: h * 0.534 + dy }, // 右下
    ];
    let groupsOk = true;
    const counts = [0, 0, 0, 0];
    for (const a of arcs) {
        let best = 0;
        let bestDist = Infinity;
        centers.forEach((center, idx) => {
            const d = Math.hypot(a.x - center.x, a.y - center.y);
            if (d < bestDist) { bestDist = d; best = idx; }
        });
        counts[best]++;
        if (bestDist > 64) groupsOk = false;
    }
    check(groupsOk && counts.every((c) => c >= 30), `粒子分成左上/右上/左下/右下四团聚拢（各团粒子数 ${counts.join("/")}）`);

    // 到达 REVEAL_MS（1080ms）后浮现 2×2 四张大卡
    advance(80);
    check(!reconstruct.isReconstructActive() === false, "仍在重构中等待四选一");
    const prompt = findByClass(overlay, "reconstruct-prompt")[0];
    check(prompt !== undefined && prompt.textContent === "选择「重构」的产物。" && prompt.style.display === "block", "提示文字为「选择「重构」的产物。」且已显示");

    const choicesEl = findByClass(overlay, "reconstruct-choices")[0];
    check(choicesEl !== undefined && choicesEl.style.display === "grid", "候选容器以 grid 布局显示（2×2 网格）");
    check(
        css.includes("grid-template-columns: repeat(2, 25vh)") &&
            css.includes("grid-template-rows: repeat(2, 35vh)") &&
            css.includes("column-gap: 2.4vh") &&
            css.includes("row-gap: 2vh"),
        "CSS 将 .reconstruct-choices 定义为 2×2 网格（两列 25vh、两行 35vh、列距 2.4vh、行距 2vh）"
    );
    check(
        css.includes(".reconstruct-choices .action-card-frame.card-showcase-card") &&
            css.includes("reconstruct-card-emerge") &&
            css.includes("nth-child(4)"),
        "CSS 为大卡类名提供 2×2 产物样式与四张卡的依次浮现动画"
    );

    const productCards = findByClass(overlay, "reconstruct-product-card");
    const hasClasses = (el, names) => {
        const cls = String(el.className).split(/\s+/);
        return names.every((name) => cls.includes(name));
    };
    check(
        productCards.length === 4 && productCards.every((c) => hasClasses(c, ["action-card-frame", "card-showcase-card"])),
        "浮现 4 张卡牌，均使用与悬浮大卡相同的 .card-showcase-card「大卡」样式"
    );
    check(
        productCards.every(
            (c) =>
                c.querySelector(".action-card-title") !== null &&
                c.querySelector(".action-card-description") !== null &&
                c.querySelector(".action-card-story") !== null
        ),
        "四张大卡均包含标题、完整效果描述与卡牌故事"
    );
    const optionIds = productCards.map((c) => c.getAttribute("data-card-id"));
    check(new Set(optionIds).size === 4, "四张产物卡 id 各不相同");
    const optionEffects = optionIds.map((id) => cardLooting.effectKeyOfCard(id));
    check(new Set(optionEffects).size === 4, "四张产物卡效果族互不相同");
    check(
        !optionIds.includes("rampage") &&
            !optionIds.some((id) => cardLooting.effectKeyOfCard(id) === cardLooting.effectKeyOfCard("rampage")),
        "牺牲「横冲直撞」后，候选不包含与牺牲卡完全相同的卡"
    );

    // 不可取消验证：点背景、点提示文字、右键均不取消
    overlay.dispatch("click", { target: overlay });
    prompt.dispatch("click");
    overlay.dispatch("contextmenu");
    check(reconstruct.isReconstructActive() && findByClass(overlay, "reconstruct-product-card").length === 4, "点击背景/文字/右键均不能取消重构四选一");
    check(roundModule.round === 10, "未选产物前回合仍未推进");

    // 交互锁拦截棋盘点击
    const somePiece = pieces.find((p) => !p.dead);
    const boardClickResult = selection.onPieceClick(somePiece);
    check(boardClickResult === false, "重构期间棋盘棋子点击被交互锁拦截");

    // 记录轨迹并选择第 2 张卡
    const trajectoryRecords = [];
    ruleHooks.setTrajectoryRecorder((rec) => trajectoryRecords.push(rec));
    const chosenId = optionIds[1];
    const handBeforePick = red.actionCards.map((c) => c.id);
    silence();
    productCards[1].click();
    restoreLog();
    check(roundModule.round === 10, "点击产物后先播放确认高亮，尚未立即跳回合");
    silence();
    advance(300);
    restoreLog();

    const handAfter = getPlayerFromTeam(Team.Red).actionCards.map((c) => c.id);
    check(!reconstruct.isReconstructActive() && !interactionLock.isInteractionLocked(), "选完产物后遮罩清理且交互锁释放");
    check(roundModule.round === 11, "选完产物后回合恰好推进 1 轮（round 10 → 11）");
    check(handAfter.length === 2 && handAfter.includes(chosenId) && handAfter.filter((id) => id === "rampage").length <= handBeforePick.filter((id) => id === "rampage").length, "牺牲卡未回手，选中的产物卡已加入手牌，总手牌数不变");
    check(trajectoryRecords.some((r) => r.kind === "reconstruct" && r.chosenCardId === chosenId && r.sacrificedCardId === "rampage"), "轨迹中记录了 reconstruct 动作（含牺牲卡 id 与所选产物 id）");
    ruleHooks.setTrajectoryRecorder(null);
}

/* ============================== 6. 满手牌（6 张）重构 ============================== */
out("=== 6. 满手牌 6 张重构边界 ===");
resetWorld();
{
    const red = getPlayerFromTeam(Team.Red);
    red.actionCards = ["streangthPotion", "weaknessPotion", "highGun", "rampage", "areaGun", "superLaughing"].map(createActionCard);
    red.showActionCards(true);
    const sacrificed = red.actionCards[2]; // 仍在手牌中直接发起，测试兜底 splice 分支
    const ok = reconstruct.startReconstruct(sacrificed, { left: 500, top: 200, width: 200, height: 260 });
    check(ok && red.actionCards.length === 5 && !red.actionCards.includes(sacrificed), "手牌满 6 张时牺牲 1 张后变 5 张（未重复扣除）");
    advance(1150); // 先等到四张大卡浮现进入 choosing 阶段
    silence();
    reconstruct.chooseReconstructProduct(0);
    restoreLog();
    advance(300);
    check(getPlayerFromTeam(Team.Red).actionCards.length === 6 && roundModule.round === 11, "选完产物后手牌回到 6 张上限且回合推进一轮");
    check(!interactionLock.isInteractionLocked(), "满手牌重构后交互锁已释放");
}

/* ============================== 7. 低性能模式降级 ============================== */
out("=== 7. 低性能模式降级 ===");
resetWorld();
{
    lowPerf.setLowPerformanceMode(true, false);
    const red = getPlayerFromTeam(Team.Red);
    red.actionCards = [createActionCard("highGun"), createActionCard("rampage")];
    red.showActionCards(true);
    const target = red.actionCards[0];
    const ok = reconstruct.startReconstruct(target, null);
    const overlay = findByClass(document.body, "reconstruct-overlay")[0];
    check(ok && overlay !== undefined && overlay.querySelector(".reconstruct-particles-canvas") === null, "低性能模式不创建粒子画布");
    const lowPerfCards = findByClass(overlay, "reconstruct-product-card");
    check(
        findByClass(overlay, "reconstruct-prompt")[0]?.textContent === "选择「重构」的产物。" &&
            lowPerfCards.length === 4 &&
            lowPerfCards.every((c) => String(c.className).split(/\s+/).includes("card-showcase-card")),
        "低性能模式下立即显示提示与 2×2 四张大卡"
    );
    const chosenId = lowPerfCards[2].getAttribute("data-card-id");
    lowPerfCards[2].click();
    advance(20);
    check(getPlayerFromTeam(Team.Red).actionCards.some((c) => c.id === chosenId) && roundModule.round === 11, "低性能模式下选择产物正常入手牌并结束回合");
    lowPerf.setLowPerformanceMode(false, false);
}

/* ============================== 8. 世界还原清理 ============================== */
resetWorld();
{
    const red = getPlayerFromTeam(Team.Red);
    const extra = createActionCard("rampage");
    red.actionCards.push(extra);
    reconstruct.startReconstruct(extra, { left: 400, top: 150, width: 200, height: 250 });
    check(reconstruct.isReconstructActive() && interactionLock.isInteractionLocked(), "重构进行中（准备模拟世界还原）");
    const handLenBefore = getPlayerFromTeam(Team.Red).actionCards.length;
    reconstruct.cancelReconstructEffects();
    check(!reconstruct.isReconstructActive() && !interactionLock.isInteractionLocked() && findInDoc("reconstruct-overlay").length === 0, "cancelReconstructEffects 移除遮罩并释放锁");
    check(getPlayerFromTeam(Team.Red).actionCards.length === handLenBefore && roundModule.round === 10, "取消清理不会额外发牌或推进回合");
}

out(failed === 0 ? "\n全部通过 🎉" : `\n失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);
