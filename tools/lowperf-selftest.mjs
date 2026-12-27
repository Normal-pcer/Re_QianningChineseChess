/**
 * 「低性能模式」独立开关自测：
 * 验证开关与实验功能解耦、实时切换、body 类名与持久化，以及各特效模块的降级行为
 * 与「规则/数值完全不变」的约束。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-lowperf-test-"));

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 最小假 DOM ------------------------------ */
globalThis.HTMLElement = class HTMLElement {};
class FakeClassList {
    constructor() { this.names = new Set(); }
    add(...ns) { ns.forEach((n) => this.names.add(n)); }
    remove(...ns) { ns.forEach((n) => this.names.delete(n)); }
    contains(n) { return this.names.has(n); }
    toggle(n, f) {
        const on = f === undefined ? !this.names.has(n) : f;
        if (on) this.names.add(n); else this.names.delete(n);
        return on;
    }
}
class FakeElement extends HTMLElement {
    constructor() {
        super();
        const own = {
            id: "", className: "", textContent: "", innerText: "",
            children: [], parentElement: null,
            offsetWidth: 90, offsetHeight: 120, offsetLeft: 0, offsetTop: 0,
            clientWidth: 100, clientHeight: 130,
            width: 100, height: 130, isConnected: true, _innerHTML: "",
            classList: new FakeClassList(),
            style: new Proxy({}, {
                get: (t, k) => (k in t ? t[k] : ""),
                set: (t, k, v) => { t[k] = v; return true; },
            }),
            attrs: {},
        };
        for (const [k, v] of Object.entries(own)) {
            Object.defineProperty(this, k, { value: v, writable: true, enumerable: false, configurable: true });
        }
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = v; if (v === "") this.children.length = 0; }
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
    insertBefore(c, ref) {
        const i = this.children.indexOf(ref);
        if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
        c.parentElement = this;
        return c;
    }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    remove() { this.parentElement?.removeChild(this); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener() {}
    removeEventListener() {}
    querySelectorAll(sel) {
        const names = String(sel).trim().split(/\s+/);
        const target = names[names.length - 1];
        if (!target.startsWith(".")) return [];
        const cls = target.slice(1);
        const out = [];
        const stack = [...this.children];
        while (stack.length) {
            const cur = stack.shift();
            if (String(cur.className || "").split(/\s+/).includes(cls)) out.push(cur);
            if (cur.children) stack.push(...cur.children);
        }
        return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    getContext() {
        return new Proxy({}, {
            get: (t, k) => (k in t ? t[k] : () => {}),
            set: (t, k, v) => { t[k] = v; return true; },
        });
    }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 130, right: 100, bottom: 130 }; }
}
const elementsById = new Map();
globalThis.document = {
    getElementById: (id) => {
        if (!elementsById.has(id)) { const e = new FakeElement(); e.id = id; elementsById.set(id, e); }
        return elementsById.get(id);
    },
    querySelector: (sel) => {
        const m = /^#([\w-]+)\s+(.+)$/.exec(String(sel));
        if (m) return document.getElementById(m[1]).querySelector(m[2]);
        if (String(sel).startsWith("#")) return document.getElementById(String(sel).slice(1));
        return document.body.querySelector(String(sel));
    },
    querySelectorAll: (sel) => document.body.querySelectorAll(String(sel)),
    createElement: () => new FakeElement(),
    createElementNS: (_ns, tag) => { const e = new FakeElement(); e.tagName = tag; return e; },
    addEventListener() {},
    body: new FakeElement(),
};
globalThis.window = globalThis;
globalThis.localStorage = {
    store: new Map(),
    getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
    setItem(k, v) { this.store.set(k, String(v)); },
    removeItem(k) { this.store.delete(k); },
};

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const lowPerf = await import(moduleUrl("lowPerf.js"));
const desecrationAnim = await import(moduleUrl("desecrationAnimation.js"));
const settlementAnim = await import(moduleUrl("settlementAnimation.js"));
const cardShowcase = await import(moduleUrl("cardShowcase.js"));
const cardVisuals = await import(moduleUrl("cardVisuals.js"));
const healVisuals = await import(moduleUrl("healVisuals.js"));
const blightField = await import(moduleUrl("blightField.js"));
const glimmer = await import(moduleUrl("pieceGlimmer.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const { setLowPerformanceMode, isLowPerformanceMode, initLowPerformanceMode, onLowPerformanceModeChange } = lowPerf;

let failed = 0;
function check(cond, msg) {
    console.log(`${cond ? "✅" : "❌"} ${msg}`);
    if (!cond) failed++;
}

const gameboard = document.getElementById("gameboard");
const piecesLayer = document.getElementById("pieces");
gameboard.appendChild(piecesLayer);
document.getElementById("effects");
document.getElementById("damage-numbers");

// 准备一枚带状态的棋子用于浮光测试
const { Piece, PieceType, pieces } = await import(moduleUrl("piece.js"));
const { Team } = await import(moduleUrl("team.js"));
const { Position } = await import(moduleUrl("position.js"));
const { StatusEffect } = await import(moduleUrl("effect.js"));
const piece = new Piece(Team.Red, PieceType.Master, new Position(4, 0, true), new FakeElement());
pieces.push(piece);
piece.pushEffects(new StatusEffect("初始之护", "initialProtection", " defense", [], 10, null, null, ""));
piece.init();

console.log("=== 1. 开关独立性与持久化 ===");
check(lowPerf.LOW_PERF_STORAGE_KEY === "qianning.lowPerf.v1", "低性能模式使用独立 localStorage 键");
localStorage.setItem("qianning.experimental.v1", "1");
check(initLowPerformanceMode() === false, "默认关闭；仅开启实验性功能不会启用低性能模式");
check(!document.body.classList.contains("low-perf"), "关闭时 body 不带 low-perf 类");

let changeEvents = [];
const off = onLowPerformanceModeChange((on) => changeEvents.push(on));

setLowPerformanceMode(true);
check(isLowPerformanceMode() === true && localStorage.getItem("qianning.lowPerf.v1") === "1", "开启后状态与存储同步写入");
check(document.body.classList.contains("low-perf"), "开启后 body 带 low-perf 类（触发 CSS 降级）");
check(localStorage.getItem("qianning.experimental.v1") === "1", "不改动实验性功能开关");
check(changeEvents.length === 1 && changeEvents[0] === true, "实时切换会通知监听者");
check(initLowPerformanceMode() === true, "从存储重新初始化仍为开启");

console.log("=== 2. 开启时各特效模块降级 ===");
check(desecrationAnim.canPlayDesecrationAnimation() === false, "关闭浴火粒子演出");
check(settlementAnim.canAnimateSettlement() === false, "关闭全屏结算粒子演出");

glimmer.renderPieceGlimmers(piece);
check(gameboard.querySelectorAll(".piece-glimmer-layer").length === 0, "不创建棋子浮光画布层");
check(piece.htmlElement.querySelectorAll(".piece-glimmer-layer").length === 0, "棋子内部无浮光 DOM");

healVisuals.showHealLink(10, 20, 30, 40, "heal", 1000);
check(gameboard.querySelectorAll(".heal-link-canvas").length === 0, "不创建回血/吸血虚线连线");

blightField.renderBlightField(pieces);
check(gameboard.querySelectorAll(".blight-field-layer").length === 0, "不绘制凋零场地层");

const crackFrame = new FakeElement();
crackFrame.className = "action-card-frame legendary-crack";
cardVisuals.applyRandomCrackHoles(crackFrame);
check(crackFrame.getAttribute("data-crack-clip") === "low-perf" && !crackFrame.style.clipPath,
    "裂空卡不生成 SVG 缺角与 clipPath");

// 卡牌施放：低性能模式直接同步结算，不启动粒子 rAF
let impactCalled = false;
const card = createActionCard("test");
cardShowcase.castCardToTarget(card, { x: 10, y: 10 }, () => { impactCalled = true; });
check(impactCalled, "卡顿施放降级同步触发结算回调，不启动粒子动画");

console.log("=== 3. 规则与关键反馈不变 ===");
const { showDamageNumberAt } = await import(moduleUrl("damage.js"));
const { showHealNumberAt } = await import(moduleUrl("healVisuals.js"));
showDamageNumberAt(123, 50, 60, Team.Red, true);
showHealNumberAt(45, 70, 80);
const numbers = document.getElementById("damage-numbers").children;
check(numbers.some((n) => n.innerText === "123") && numbers.some((n) => n.innerText === "+45"),
    "伤害与回血数字仍保留（仅去掉发光阴影）");

const { castBathOfFire } = await import(moduleUrl("desecration.js"));
const target = new Piece(Team.Black, PieceType.Pawn, new Position(4, 3, true), new FakeElement());
pieces.push(target);
target.init();
const hpBefore = target.health;
castBathOfFire(Team.Red, new Position(4, 3, true));
check(target.health < hpBefore, "低性能模式下浴火规则伤害照常结算（只砍演出）");

console.log("=== 4. 关闭低性能模式后恢复全部特效 ===");
setLowPerformanceMode(false);
check(!isLowPerformanceMode() && localStorage.getItem("qianning.lowPerf.v1") === null, "关闭后状态与存储同步清除");
check(!document.body.classList.contains("low-perf"), "关闭后 body 移除 low-perf 类");
check(changeEvents.length === 2 && changeEvents[1] === false, "关闭时同样通知监听者");
check(desecrationAnim.canPlayDesecrationAnimation() === true && settlementAnim.canAnimateSettlement() === true,
    "浴火与结算演出能力恢复");
glimmer.renderPieceGlimmers(piece);
check(piece.htmlElement.querySelectorAll(".piece-glimmer-layer").length === 1, "棋子浮光层恢复");
cardVisuals.applyRandomCrackHoles(crackFrame);
check(String(crackFrame.getAttribute("data-crack-clip")).startsWith("svg-evenodd("), "裂空卡 SVG 缺角恢复");
off();

console.log("=== 5. 页面与样式接线 ===");
const indexHtml = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const mpHtml = fs.readFileSync(path.join(projectRoot, "multiplayer.html"), "utf8");
const aiHtml = fs.readFileSync(path.join(projectRoot, "ai.html"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "style.css"), "utf8");
check(indexHtml.includes('id="low-perf-toggle"') && indexHtml.includes('"qianning.lowPerf.v1"'),
    "主页有独立的低性能模式复选框与存储键");
check(mpHtml.includes('id="low-perf-toggle"') && aiHtml.includes('id="low-perf-toggle"'),
    "多人页与人机页都有对局内快捷开关");
check(css.includes("body.low-perf") && css.includes("animation: none !important"),
    "CSS 提供低性能模式全局降级规则");

if (failed > 0) {
    console.log(`\n❌ 低性能模式自测失败 ${failed} 项`);
    process.exit(1);
}
console.log("\n✅ 低性能模式自测全部通过");
