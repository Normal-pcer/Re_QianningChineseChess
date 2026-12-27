/**
 * 新常规印记规则自测（生之印 / 死之印发卡轮换；旧常规「结算复苏」规则已删除）。
 * 另验证时之印 / 空之印的基础属性、互斥、夺取与快照还原。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-mark-test-"));
const EXPERIMENTAL_KEY = "qianning.experimental.v1";

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

globalThis.HTMLElement = class HTMLElement {};
class FakeClassList {
    constructor() { this.names = new Set(); }
    add(...names) { names.forEach((n) => this.names.add(n)); }
    remove(...names) { names.forEach((n) => this.names.delete(n)); }
    contains(n) { return this.names.has(n); }
    toggle(n, force) {
        const on = force === undefined ? !this.names.has(n) : force;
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
            offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
            width: 545, height: 603, isConnected: true, _innerHTML: "",
            classList: new FakeClassList(),
            style: new Proxy({}, {
                get: (t, k) => (k in t ? t[k] : ""),
                set: (t, k, v) => { t[k] = v; return true; },
            }),
        };
        for (const [k, v] of Object.entries(own)) {
            Object.defineProperty(this, k, { value: v, writable: true, enumerable: false, configurable: true });
        }
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = v; if (v === "") this.children.length = 0; }
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    remove() { this.parentElement?.removeChild(this); }
    setAttribute(k, v) { this[k] = v; }
    getAttribute(k) { return this[k] ?? null; }
    removeAttribute(k) { delete this[k]; }
    addEventListener() {}
    removeEventListener() {}
    querySelector(sel) {
        if (!String(sel).startsWith(".")) return null;
        const name = String(sel).slice(1);
        const stack = [...this.children];
        while (stack.length) {
            const cur = stack.shift();
            if (String(cur.className || "").split(/\s+/).includes(name)) return cur;
            if (cur.children) stack.push(...cur.children);
        }
        return null;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}
const elementsById = new Map();
globalThis.document = {
    getElementById: (id) => {
        if (!elementsById.has(id)) { const e = new FakeElement(); e.id = id; elementsById.set(id, e); }
        return elementsById.get(id);
    },
    querySelector: () => new FakeElement(),
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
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
localStorage.removeItem(EXPERIMENTAL_KEY);

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const originalLog = console.log;
const silence = () => { console.log = () => {}; };
const restore = () => { console.log = originalLog; };
const out = (s) => process.stdout.write(s + "\n");

const { pieces } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const { Team } = await import(moduleUrl("team.js"));
const { setRound } = await import(moduleUrl("round.js"));
const { world } = await import(moduleUrl("world.js"));
const experimental = await import(moduleUrl("experimental.js"));
const { initGameModules, putPieces, registerGameTriggers } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const tutorials = await import(moduleUrl("tutorials.js"));
const { Damage } = await import(moduleUrl("damage.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const { resetGameOver } = await import(moduleUrl("turnEvents.js"));

let failed = 0;
function check(cond, msg) {
    out(`${cond ? "✅" : "❌"} ${msg}`);
    if (!cond) failed++;
}

function iconsOn(piece) {
    const layer = piece.htmlElement?.children.find((n) => String(n.className).split(/\s+/).includes("life-mark-icons"));
    if (!layer) return 0;
    return (String(layer.innerHTML).match(/<span class="life-mark-icon[\s"]/g) ?? []).length;
}

function resetBoard() {
    silence();
    pieces.length = 0;
    localStorage.removeItem(EXPERIMENTAL_KEY);
    experimental.initExperimental();
    resetGameOver();
    setRound(0);
    world.markKind = null;
    world.retrograde = null;
    world.voidEntrances = [];
    lifeMark.setLastTickedRound(-Infinity);
    lifeMark.resetLifeMarkStats();
    clearSaves();
    tutorials.resetTutorialProgress();
    initGameModules();
    putPieces();
    experimental.applyExperimentalSetup();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    for (const p of pieces) {
        p.statusEffects.forEach((e) => e.disable());
        p.statusEffects = [];
        p.pruneModifiers();
        p.health = p.maxHealth.result;
        p.draw();
    }
    restore();
}

out("=== 1. 新常规：周期、赋予、+200 防御 ===");
resetBoard();
check(!experimental.isTimeSpaceExperimentActive(), "未开启开关时为新常规模式");
check(!lifeMark.isLifeMarkRound(19) && lifeMark.isLifeMarkRound(20) && !lifeMark.isLifeMarkRound(33) && lifeMark.isLifeMarkRound(34), "round 20 首次触发，间隔 14 轮（7 回合）");
const defBefore = new Map(pieces.map((p) => [p.id, p.defense.result]));
const t1 = lifeMark.tickLifeMarks(20);
check(t1 !== null && t1.kind === "life" && t1.settledKind === null && t1.rewards.length === 0, "首次只赋予生之印，不结算");
check(lifeMark.totalLifeMarks("red") === 3 && lifeMark.totalLifeMarks("black") === 3, "双方各 3 枚生之印");
const lifePieces = pieces.filter((p) => !p.dead && lifeMark.lifeMarkCount(p) > 0);
check(lifePieces.length === 6 && lifePieces.every((p) => lifeMark.lifeMarkCount(p) === 1), "均摊给 6 个不同棋子各 1 枚");
check(lifePieces.every((p) => p.defense.result - defBefore.get(p.id) === 200), "每枚生之印 +200 防御");
check(lifePieces.every((p) => iconsOn(p) === 1), "6 个棋子角上各画了 1 枚印记图标");

out("=== 2. 夺取（含致死攻击）与友军不夺取 ===");
{
    const victim = lifePieces.find((p) => p.team === "red");
    const attacker = pieces.find((p) => !p.dead && p.team === "black" && p.type === "chariot");
    const beforeAtt = lifeMark.markCountOf(attacker, "life");
    new lifeMark.LifeMarkTrigger().action({ target: victim, origin: attacker, source: attacker });
    check(lifeMark.markCountOf(victim, "life") === 0 && lifeMark.markCountOf(attacker, "life") === beforeAtt + 1, "攻击导致印记转移给攻击者");
    const ally = pieces.find((p) => !p.dead && p.team === "black" && p !== attacker);
    lifeMark.addMarks(ally, "time", 2);
    new lifeMark.LifeMarkTrigger().action({ target: ally, origin: attacker, source: attacker });
    check(lifeMark.markCountOf(ally, "time") === 2, "友军之间不夺取印记");
}

out("=== 3. 同子只持一种印记 ===");
{
    const p = pieces.find((x) => !x.dead);
    lifeMark.addMarks(p, "life", 2);
    lifeMark.addDeathMarks(p, 2);
    check(lifeMark.lifeMarkCount(p) === 0 && lifeMark.deathMarkCount(p) === 2, "获得死之印替换生之印");
    lifeMark.addMarks(p, "time", 3);
    check(lifeMark.deathMarkCount(p) === 0 && lifeMark.markCountOf(p, "time") === 3, "获得时之印替换死之印");
}

out("=== 4. 结算发卡、清空、平手双方各一张 ===");
resetBoard();
lifeMark.tickLifeMarks(20);
const redHorseAliveBefore = pieces.filter((p) => p.team === "red" && p.type === "horse" && !p.dead).length;
const t2 = lifeMark.tickLifeMarks(34);
check(t2.settledKind === "life" && t2.kind === "death" && t2.rewards.every((r) => r.cardId === "desecrationPerson"), "生之印结算发放「渎死之人」并轮换死之印");
check(lifeMark.totalLifeMarks("red") === 0 && lifeMark.totalLifeMarks("black") === 0 && lifeMark.totalDeathMarks("red") === 3, "结算后旧印记全部消耗清零");
check(t2.revives.length === 0, "结算不再直接复苏棋子");
check(pieces.filter((p) => p.team === "red" && p.type === "horse" && !p.dead).length === redHorseAliveBefore, "生之印结算没有改变车马炮存活数");
const t3 = lifeMark.tickLifeMarks(48);
check(t3.settledKind === "death" && t3.kind === "life" && t3.rewards.every((r) => r.cardId === "devourPerson"), "死之印结算发放「噬生之人」并轮回生之印");

out("=== 5. 时/空之印图标与快照还原 ===");
{
    resetBoard();
    world.markKind = "time";
    const a = pieces.find((p) => p.team === "red" && !p.dead);
    lifeMark.addMarks(a, "time", 2);
    const layer = a.htmlElement.children.find((n) => String(n.className).startsWith("life-mark-icons"));
    check(layer && layer.className.includes("time-mark-layer") && layer.innerHTML.includes("#1d4ed8"), "时之印角标为蓝色沙漏样式");
    lifeMark.addMarks(a, "space", 1);
    const layer2 = a.htmlElement.children.find((n) => String(n.className).startsWith("life-mark-icons"));
    check(layer2 && layer2.className.includes("space-mark-layer") && layer2.innerHTML.includes("space-mark-icon") && layer2.innerHTML.includes("#f59e0b"), "空之印角标为橙黄立方体样式");
    silence();
    storeSave();
    loadSave();
    restore();
    check(world.markKind === "time", "读档还原轮换标记 markKind");
    const restored = pieces.find((p) => p.id === a.id);
    check(restored && lifeMark.markCountOf(restored, "space") === 1, "读档还原空之印枚数");
}

out("=== 6. 首次触发解锁教程 ===");
resetBoard();
check(!tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK), "开局未解锁教程");
lifeMark.tickLifeMarks(20);
check(tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK), "round 20 首次触发解锁印记教程");

try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
out(failed === 0 ? "\n✅ 新常规印记自测全部通过" : `\n❌ 印记自测失败 ${failed} 项`);
process.exitCode = failed === 0 ? 0 : 1;
