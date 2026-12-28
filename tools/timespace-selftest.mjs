/**
 * 「裂空之人」（空之隙 / 裂空）与「逆时之人」（追忆 / 逆时）以及新卡牌视觉生成器的综合无头自测。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-ts-test-"));
const EXPERIMENTAL_KEY = "qianning.experimental.v1";

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

globalThis.HTMLElement = class HTMLElement {};
class FakeClassList {
    constructor() { this.names = new Set(); }
    add(...ns) { ns.forEach((n) => this.names.add(n)); }
    remove(...ns) { ns.forEach((n) => this.names.delete(n)); }
    contains(n) { return this.names.has(n); }
    toggle(n, f) { const on = f === undefined ? !this.names.has(n) : f; if (on) this.names.add(n); else this.names.delete(n); return on; }
}
class FakeElement extends HTMLElement {
    constructor() {
        super();
        const own = {
            id: "", className: "", textContent: "", innerText: "",
            children: [], parentElement: null,
            offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
            clientWidth: 100, clientHeight: 130,
            width: 545, height: 603, isConnected: true, _innerHTML: "",
            _listeners: {},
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
    insertBefore(c, ref) { const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentElement = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
    remove() { this.parentElement?.removeChild(this); }
    setAttribute(k, v) { this[k] = v; }
    getAttribute(k) { return this[k] ?? null; }
    removeAttribute(k) { delete this[k]; }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn); }
    click() { for (const fn of [...(this._listeners.click || [])]) fn({ target: this, currentTarget: this }); }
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
    querySelectorAll(sel) {
        if (!String(sel).startsWith(".")) return [];
        const names = String(sel).slice(1).split(".").filter(Boolean);
        const out = [];
        const stack = [...this.children];
        while (stack.length) {
            const cur = stack.shift();
            const cls = String(cur.className || "").split(/\s+/);
            if (names.every((n) => cls.includes(n))) out.push(cur);
            if (cur.children) stack.push(...cur.children);
        }
        return out;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 90, bottom: 120, width: 90, height: 120 }; }
}
const elementsById = new Map();
globalThis.document = {
    getElementById: (id) => {
        if (!elementsById.has(id)) { const e = new FakeElement(); e.id = id; elementsById.set(id, e); }
        return elementsById.get(id);
    },
    querySelector: (sel) => {
        if (sel === "#gameboard .background img") return null;
        return null;
    },
    querySelectorAll: (sel) => document.body.querySelectorAll(sel),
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
localStorage.setItem(EXPERIMENTAL_KEY, "1");

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const originalLog = console.log;
const silence = () => { console.log = () => {}; };
const restore = () => { console.log = originalLog; };
const out = (s) => process.stdout.write(s + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { pieces, PieceType } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const { Team, getPlayerFromTeam } = await import(moduleUrl("team.js"));
const roundModule = await import(moduleUrl("round.js"));
const { setRound, nextRound, skipRound, runRoundRules, getCurrentTeam } = roundModule;
const worldModule = await import(moduleUrl("world.js"));
// replaceWorld 会整体替换 world 对象，用代理读取始终指向当前世界。
const world = new Proxy({}, {
    get: (_, k) => worldModule.world[k],
    set: (_, k, v) => { worldModule.world[k] = v; return true; },
});
const experimental = await import(moduleUrl("experimental.js"));
const { initGameModules, putPieces, registerGameTriggers } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { clearSaves, storeSave, loadSave, recall, isRecallButtonDisabled, getRecallBlockMessage } = await import(moduleUrl("save.js"));
const { resetGameOver, isGameOver } = await import(moduleUrl("turnEvents.js"));
const { Damage } = await import(moduleUrl("damage.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const crack = await import(moduleUrl("crackSpace.js"));
const retro = await import(moduleUrl("retrograde.js"));
const cardVisuals = await import(moduleUrl("cardVisuals.js"));
const glimmer = await import(moduleUrl("pieceGlimmer.js"));
const ruleHooks = await import(moduleUrl("ruleHooks.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const selection = await import(moduleUrl("selection.js"));
const { validateWorld } = await import(moduleUrl("snapshot.js"));

let failed = 0;
function check(cond, msg) {
    out(`${cond ? "✅" : "❌"} ${msg}`);
    if (!cond) failed++;
}

function cleanPiece(p) {
    p.statusEffects.forEach((e) => e.disable());
    p.statusEffects = [];
    p.pruneModifiers();
    p.health = p.maxHealth.result;
    p.selected = false;
    if (p.dead) { p.dead = false; p.htmlElement && (p.htmlElement.style.display = "flex"); }
    p.draw();
}

function resetBoard() {
    silence();
    pieces.length = 0;
    localStorage.setItem(EXPERIMENTAL_KEY, "1");
    experimental.initExperimental();
    resetGameOver();
    setRound(0);
    world.markKind = null;
    world.retrograde = null;
    world.voidEntrances = [];
    world.actionHistory = [];
    lifeMark.setLastTickedRound(-Infinity);
    lifeMark.resetLifeMarkStats();
    clearSaves();
    initGameModules();
    putPieces();
    experimental.applyExperimentalSetup();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    pieces.forEach(cleanPiece);
    crack.removeCrack;
    retro.resetRetrogradeBuffers();
    retro.setRetrogradeFastMode(true);
    selection.resetMainSelection();
    restore();
}

function place(p, x, y) {
    p.position = new Position(x, y, true);
    p.draw();
}

function keepOnly(list) {
    for (const p of pieces) {
        if (list.includes(p)) continue;
        p.dead = true;
        p.position = new Position(-10, -10, true);
        if (p.htmlElement) p.htmlElement.style.display = "none";
    }
}

const posHas = (list, x, y) => list.some((p) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6);

/* ============================== 1. 坐标显示与裂隙进出规则 ============================== */
out("=== 1. 坐标格式与空之隙入口颜色/进入规则 ===");
resetBoard();
check(new Position(0.5, 3.5, true).toString() === "b3.5", "(0.5, 3.5) 显示为 b3.5");
check(new Position(1.5, 3.5, true).toString() === "c3.5", "(1.5, 3.5) 显示为 c3.5（对应 B+0.5=c）");
check(new Position(4, 3, true).toString() === "E3", "整数格点仍显示大写坐标 E3");

{
    const redP = pieces.find((p) => p.team === Team.Red && p.type === "horse");
    const blackP = pieces.find((p) => p.team === Team.Black && p.type === "horse");
    keepOnly([redP, blackP, pieces.find((p) => p.team === Team.Red && p.type === "master"), pieces.find((p) => p.team === Team.Black && p.type === "master")]);
    crack.castCrackEntrance(Team.Red, new Position(4, 4, true));
    place(redP, 4, 4);
    place(blackP, 4, 4); // 先测黑方站红入口不行进入，再把黑方挪到 5,5 测红方周围
    place(blackP, 5, 5);
    check(redP.destinations.length > 0 && posHas(redP.destinations, 4.5, 4.5) && posHas(redP.destinations, 3.5, 3.5), "站在己方红入口格点上的红棋可以移动到相邻方格中心");
    check(!posHas(blackP.destinations, 4.5, 4.5) && !posHas(blackP.destinations, 5.5, 5.5), "站在红方入口上的黑方棋子不能进入相邻方格（入口颜色限制）");
    place(blackP, 2, 2);
    check(!posHas(blackP.destinations, 2.5, 2.5), "非入口格点的棋子即使相邻方格也不能主动走进方格");

    // 红棋从入口格点走进方格 -> 得到裂空 III
    crack.castCrackEntrance(Team.Red, new Position(4, 4, true)); // 不重复？测多入口并存
    check(world.voidEntrances.length === 2, "允许多个空之隙入口并存");
    const moved = redP.move(new Position(4.5, 4.5, true));
    check(moved && redP.position.x === 4.5 && redP.position.y === 4.5 && crack.isVoidPiece(redP), "红棋真实移动到了方格内部半整数坐标");
    check(crack.crackLevel(redP) === 3 && crack.findCrackEffect(redP)?.displayName() === "裂空III", "进入空之隙后自动获得裂空 III");
    check(posHas(redP.destinations, 5.5, 4.5) && posHas(redP.destinations, 4.5, 6.5) && posHas(redP.destinations, 4, 4) && posHas(redP.destinations, 5, 5), "裂隙内移动含后八向半整数射线与相邻 4 个整数格点出口");
}

{
    // 将 / 帅无论如何都不能进入空之隙（主动走子与友军换位均不可）
    const redMaster = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const blackMaster = pieces.find((p) => p.team === Team.Black && p.type === "master");
    const redHorse = pieces.find((p) => p.team === Team.Red && p.type === "horse");
    keepOnly([redMaster, blackMaster, redHorse]);
    crack.castCrackEntrance(Team.Red, new Position(4, 1, true));
    place(redMaster, 4, 1);
    check(
        !posHas(redMaster.destinations, 3.5, 0.5) &&
            !posHas(redMaster.destinations, 4.5, 0.5) &&
            !posHas(redMaster.destinations, 3.5, 1.5) &&
            !posHas(redMaster.destinations, 4.5, 1.5),
        "站在己方红色入口上的将 / 帅不能主动走进相邻方格中心"
    );

    place(redHorse, 4.5, 0.5);
    crack.applyCrack(redHorse, 3);
    check(!crack.voidSwapTargets(redHorse).includes(redMaster), "将 / 帅不会成为空之隙友军换位的目标");
    const swapped = crack.executeVoidSwap(redHorse, redMaster);
    check(
        !swapped &&
            redMaster.position.x === 4 &&
            redMaster.position.y === 1 &&
            redHorse.position.x === 4.5 &&
            redHorse.position.y === 0.5,
        "即使直接调用换位执行，也不能把将 / 帅送入空之隙"
    );
    place(redMaster, 4, 1);
    const direct = redMaster.move(new Position(4.5, 1.5, true));
    check(
        !direct ||
            (!crack.isVoidPiece(redMaster) &&
                !redMaster.position.isVoidInterior() &&
                Number.isInteger(redMaster.position.x) &&
                Number.isInteger(redMaster.position.y) &&
                crack.crackLevel(redMaster) === 0),
        "即使直接调用 move，将 / 帅也会被强制退回整数格点且不会获得裂空"
    );
}

/* ============================== 2. 射线遮挡、禁击退、击杀追击与计数器 ============================== */
out("=== 2. 裂隙内攻击、遮挡、无击退与裂空 III→II→I 计数 ===");
resetBoard();
{
    const P = pieces.find((p) => p.team === Team.Red && p.type === "chariot");
    const E1 = pieces.find((p) => p.team === Team.Black && p.type === "pawn");
    const E2 = pieces.find((p) => p.team === Team.Black && p.type === "pawn" && p !== E1);
    const E3 = pieces.find((p) => p.team === Team.Black && p.type === "pawn" && p !== E1 && p !== E2);
    const allyInt = pieces.find((p) => p.team === Team.Red && p.type === "pawn");
    const m1 = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const m2 = pieces.find((p) => p.team === Team.Black && p.type === "master");
    keepOnly([P, E1, E2, E3, allyInt, m1, m2]);
    place(P, 4.5, 4.5);
    // P 在半格方格内：模拟刚走进来
    crack.applyCrack(P, 3);
    place(E1, 5.5, 4.5);   // 同一水平半格射线上第 1 个半格棋子（在相邻 4 格点之外）
    place(E2, 6.5, 4.5);   // 被 E1 挡在后面的半格棋子
    place(E3, 6, 6);       // 对角更远处的整数格点棋子（非相邻 4 格点）：不应被攻击，且后方应被穿过
    place(allyInt, 5, 5);  // 相邻 4 个整数格点上的友军（可换位）
    const Efar = pieces.find((p) => p.team === Team.Black && p.dead) || E3;

    const atkPos = crack.voidEnemyAttackPositions(P);
    check(posHas(atkPos, 5.5, 4.5), "同一半格水平射线上的半整数敌子可被攻击");
    check(!posHas(atkPos, 6.5, 4.5), "被半整数棋子挡住的身后半整数敌子不可被攻击（遮挡生效）");
    check(!posHas(atkPos, 6, 6) && posHas(crack.voidQueenHalfMoves(P), 6.5, 6.5), "非相邻 4 格点上的整数棋子不能被攻击，也不挡后方的半整数移动");
    check(!posHas(crack.voidEnemyAttackPositions(P), 4, 4) || crack.voidEnemyAttackPositions(P).every((p) => p.x !== 4), "空格相邻格点不进入攻击目标列表");

    // 相邻 4 格点上的友军可换位，但方格内的友军不可换位
    const swapTargets = crack.voidSwapTargets(P);
    check(swapTargets.includes(allyInt), "相邻整数格点上的友军可以换位");
    // 放一个友军到方格内相邻半格点
    const allyHalf = pieces.find((p) => p.team === Team.Red && p.dead);
    // 单独测两个方格内友军不能换位：临时把另一个红棋挪进半格
    const ally2 = m1; // 用 m1 临时位置测（避免影响后面断言，测完还原）
    place(ally2, 4.5, 5.5);
    crack.applyCrack(ally2, 2);
    check(!crack.voidSwapTargets(P).includes(ally2), "两个方格内的己方棋子不能换位");
    place(ally2, 0, 0);
    crack.removeCrack(ally2);
    cleanPiece(m1);
    m1.position = new Position(0, 0, true);
    // 把 m1 挪回远离处保持 clean
    m1.dead = true; m1.position = new Position(-10, -10, true);

    // 无击退：用高伤害近战攻击 P->E1（若 E1 未死也不被推动，P 不前压）
    P.attackDamage.area(0).base = 100; // 降低攻击力确保不秒杀 E1
    P.pruneModifiers();
    E1.health = E1.maxHealth.result * 5;
    const e1Before = { x: E1.position.x, y: E1.position.y };
    const pBefore = { x: P.position.x, y: P.position.y };
    P.damageType = DamageType.MeleeHigh;
    const ok1 = P.attack(E1);
    check(ok1 && !E1.dead && E1.position.x === e1Before.x && E1.position.y === e1Before.y, "裂隙内攻击不击退目标");
    check(P.position.x === pBefore.x && P.position.y === pBefore.y, "未打死目标时攻击者不追击前压，保持原位");
    check(crack.crackLevel(P) === 2 && crack.findCrackEffect(P)?.displayName() === "裂空II", "真实攻击一次后裂空 III 降为 II");

    // 第二次真实攻击：III→II→I
    const ok2 = P.attack(E1);
    check(ok2 && crack.crackLevel(P) === 1 && crack.findCrackEffect(P)?.displayName() === "裂空I", "第二次真实攻击后降为裂空 I");
    check(crack.voidEnemyAttackPositions(P).length === 0 && P.attack(E1) === false, "裂空 I 级不能再攻击敌人");
    check(crack.voidQueenHalfMoves(P).length > 0 && crack.voidSwapTargets(P).includes(allyInt), "裂空 I 级仍可移动、仍可与相邻格点友军换位");

    // 裂隙外棋子不受裂隙内移动影响：外部伤害把方格内棋子打一下，不应被击退
    const posBefore = { x: P.position.x, y: P.position.y };
    new Damage(DamageType.MeleeHigh, 10, null, P).apply();
    check(P.position.x === posBefore.x && P.position.y === posBefore.y, "裂隙内棋子受到任何伤害都不受击退");
}

/* ============================== 3. 击杀追击与跨空间换位 ============================== */
out("=== 3. 击杀追击与换位等级继承 ===");
resetBoard();
{
    const A = pieces.find((p) => p.team === Team.Red && p.type === "chariot");
    const B = pieces.find((p) => p.team === Team.Red && p.type === "pawn");
    const C = pieces.find((p) => p.team === Team.Red && p.type === "gun");
    const D = pieces.find((p) => p.team === Team.Red && p.type === "elephant");
    const victimInt = pieces.find((p) => p.team === Team.Black && p.type === "pawn");
    const victimHalf = pieces.find((p) => p.team === Team.Black && p.type === "horse");
    const m1 = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const m2 = pieces.find((p) => p.team === Team.Black && p.type === "master");
    keepOnly([A, B, C, D, victimInt, victimHalf, m1, m2]);
    // A 方格内裂空 II
    place(A, 4.5, 4.5);
    crack.applyCrack(A, 2);
    place(B, 5, 5); // 相邻整数格点友军
    check(crack.executeVoidSwap(A, B), "裂空 II 棋子 A 与相邻格点友军 B 成功换位");
    check(B.position.x === 4.5 && B.position.y === 4.5 && crack.crackLevel(B) === 2, "B 进入 A 原方格并获得裂空 II");
    check(A.position.x === 5 && A.position.y === 5 && crack.crackLevel(A) === 0, "A 移到整数格点离开空之隙并失去裂空");

    // I 级也可换位，B 继承 I
    crack.applyCrack(A, 1);
    place(A, 4.5, 4.5);
    place(B, 5, 5);
    check(crack.executeVoidSwap(A, B) && crack.crackLevel(B) === 1 && crack.crackLevel(A) === 0, "裂空 I 级也能触发换位，进入者继承 I 级");

    // 把 A、B 挪到远角，避免与后续击杀测试的位置重叠
    place(A, 0, 8);
    place(B, 1, 8);

    // 击杀相邻整数格点敌人并追击过去 -> 离开空之隙
    place(C, 4.5, 4.5);
    crack.applyCrack(C, 2);
    place(victimInt, 5, 5);
    victimInt.health = 1;
    victimInt.defense.area(0).base = 0;
    victimInt.pruneModifiers();
    C.damageType = DamageType.None;
    C.attack(victimInt);
    check(victimInt.dead && C.position.x === 5 && C.position.y === 5 && crack.crackLevel(C) === 0, "方格内击杀相邻整数格点敌人追击过去后离开裂隙并移除裂空");

    // 击杀方格内半格敌人并追击到半格原位 -> 仍在裂隙，等级降一级
    place(D, 4.5, 4.5);
    crack.applyCrack(D, 3);
    place(victimHalf, 5.5, 4.5);
    victimHalf.health = 1;
    victimHalf.defense.area(0).base = 0;
    victimHalf.pruneModifiers();
    D.damageType = DamageType.None;
    D.attack(victimHalf);
    check(victimHalf.dead && D.position.x === 5.5 && D.position.y === 4.5 && crack.crackLevel(D) === 2, "方格内击杀半格敌人追击到半格原位后仍在裂隙且等级减一");
}

/* ============================== 4. 入口过期、外部入口攻击与存档 ============================== */
out("=== 4. 入口过期不困死裂隙内棋子、入口格点外攻内、半格快照读档 ===");
resetBoard();
{
    const R1 = pieces.find((p) => p.team === Team.Red && p.type === "chariot");
    const B1 = pieces.find((p) => p.team === Team.Black && p.type === "pawn");
    crack.castCrackEntrance(Team.Red, new Position(4, 4, true));
    place(R1, 4, 4);
    R1.move(new Position(4.5, 4.5, true));
    crack.applyCrack(R1, 2);
    // 外部红方棋站在另一入口格点上攻击相邻方格敌人
    const redOut = pieces.find((p) => p.team === Team.Red && p.type === "gun");
    place(redOut, 5, 4); // 红入口 (4,4) 的 3×3 入口格点之一
    place(B1, 5.5, 4.5); // 相邻方格内的黑棋
    check(redOut.attackTargets.some((p) => p.x === 5.5 && p.y === 4.5), "站在裂隙入口格点上的裂隙外棋子可以攻击相邻方格内的敌棋");
    const nonEntranceOut = pieces.find((p) => p.team === Team.Red && p.type === "horse");
    place(nonEntranceOut, 1, 7);
    check(!nonEntranceOut.attackTargets.some((p) => !Number.isInteger(p.x)), "非入口格点上的外部棋子不能把相邻方格作为额外攻击目标");

    // 存读档保留半整数位置、裂空 II 与策略
    silence();
    storeSave();
    loadSave();
    restore();
    const restored = pieces.find((p) => p.id === R1.id);
    check(restored && restored.position.x === 4.5 && restored.position.y === 4.5 && crack.crackLevel(restored) === 2, "存档读档精确保留半格坐标与裂空 II 等级");
    check(posHas(restored.destinations, 5.5, 4.5) || posHas(restored.destinations, 3.5, 4.5), "读档后裂隙内后八向移动策略仍生效");
    validateWorld(world);
    check(true, "半格世界通过快照不变量校验");

    // 入口过期（推进 round 超过 expire）
    const entry = world.voidEntrances[0];
    setRound(entry.expire + 1);
    roundModule.runRoundRules({ animateLifeMarks: false });
    check(crack.activeEntrances().length === 0, "入口到达持续时间后失效");
    check(crack.voidQueenHalfMoves(restored).length > 0, "入口消失后裂隙内棋子仍能在半整数点间移动");
    const exitCorner = crack.voidGridExits(restored)[0];
    restored.move(exitCorner);
    check(restored.position.isIntegerGridPos() && crack.crackLevel(restored) === 0, "入口消失后裂隙内棋子仍能退回整数格点离开裂隙");
    check(!posHas(restored.destinations, exitCorner.x + 0.5, exitCorner.y + 0.5), "离开后因入口已消失不能再从普通格点走进方格");
}

/* ============================== 5. 视觉生成器（缺角 / 逆时角度 / 浮光键） ============================== */
out("=== 5. 裂空卡缺角生成器与逆时钟表角度 ===");
{
    for (let trial = 0; trial < 200; trial++) {
        const holes = cardVisuals.generateCrackHoles(90, 120);
        if (holes.length < 1 || holes.length > 3) { check(false, `缺角数量异常 ${holes.length}`); break; }
        for (const h of holes) {
            const areaRatio = (h.size * h.size) / (90 * 120);
            if (areaRatio > 0.0400001) { check(false, `缺角面积超标 ${areaRatio}`); break; }
        }
        for (let i = 0; i < holes.length; i++) {
            for (let j = i + 1; j < holes.length; j++) {
                if (cardVisuals.holesOverlap(holes[i], holes[j])) { check(false, "缺角发生重叠"); }
            }
        }
        for (const h of holes) {
            if (h.x < -1e-6 || h.y < -1e-6 || h.x + h.size > 90 + 1e-6 || h.y + h.size > 120 + 1e-6) {
                check(false, "缺角超出卡面");
            }
        }
    }
    check(true, "200 次随机抽样：缺角均 1–3 个、互不重叠且在卡内、单个面积 ≤4%");
    const sampleHoles = cardVisuals.generateCrackHoles(90, 120);
    const cp = cardVisuals.buildCrackClipPath(sampleHoles, 90, 120);
    const subpaths = cp.split("Z").filter((s) => s.trim().length > 0);
    check(cp.startsWith("M0 0H1V1H0Z") && subpaths.length === sampleHoles.length + 1 && !cp.includes("L"),
          "SVG clipPath 路径中外框与每个孔洞均为独立闭合子路径（无桥接连线）");

    check(Math.abs(glimmer.retrogradeAngleOffset(0) - 0) < 1e-9 &&
          Math.abs(glimmer.retrogradeAngleOffset(0.99)) < 1e-9 &&
          Math.abs(glimmer.retrogradeAngleOffset(1.0) - (-Math.PI / 6)) < 1e-9 &&
          Math.abs(glimmer.retrogradeAngleOffset(1.99) - (-Math.PI / 6)) < 1e-9 &&
          Math.abs(glimmer.retrogradeAngleOffset(2.0) - (-Math.PI / 3)) < 1e-9, "逆时钟表角度：每秒瞬间逆时针跳 30°、其余时间停顿");
}

/* ============================== 6. 逆时之人 / 追忆 / 轨迹复判与悔棋限制 ============================== */
const sleepMs = sleep;

async function driveUntilRetrogradeDone(onFreeTurn, maxMs = 15000) {
    const seenFree = new Set();
    const start = Date.now();
    silence();
    try {
        while (retro.isRetrogradeActive() && Date.now() - start < maxMs) {
            await sleepMs(15);
            if (retro.isRetrogradeActive() && retro.isCurrentSideFree()) {
                const key = `${roundModule.round}:${world.generation}`;
                if (!seenFree.has(key)) {
                    seenFree.add(key);
                    onFreeTurn?.(roundModule.round);
                    if (roundModule.round === Number(key.split(":")[0])) {
                        skipRound({ animateLifeMarks: false });
                    }
                }
            }
        }
        await sleepMs(30);
    } finally {
        restore();
    }
}

function setupRetroTimeline() {
    resetBoard();
    // 精简棋盘：红将、红马、黑将、黑车（脚本方行动棋子）
    const redM = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const redH = pieces.find((p) => p.team === Team.Red && p.type === "horse");
    const redG = pieces.find((p) => p.team === Team.Red && p.type === "gun");
    const blackM = pieces.find((p) => p.team === Team.Black && p.type === "master");
    const blackC = pieces.find((p) => p.team === Team.Black && p.type === "chariot");
    keepOnly([redM, redH, redG, blackM, blackC]);
    place(redM, 4, 0);
    place(redH, 2, 1);
    place(redG, 1, 3);
    place(blackM, 4, 9);
    place(blackC, 0, 8);
    // 从第 0 轮起用 skipRound 逐轮推进，保证每一轮都正常结算规则并留下 preRule 快照
    roundModule.setRound(0);
    retro.resetRetrogradeBuffers();
    roundModule.newRound({ animateLifeMarks: false });
    for (let i = 0; i < 12; i++) {
        const r = roundModule.round;
        if (r % 2 === 1) {
            // 黑车每手沿 x 方向移动 1 格：0->1->2->...->6（y=8 避开其他棋子）
            const toX = Math.min(7, blackC.position.x + 1);
            ruleHooks.recordTrajectoryAction({ kind: "move", pieceId: blackC.id, x: toX, y: 8 });
            blackC.move(new Position(toX, 8, true));
        }
        if (r === 5) {
            // 让 T=6 的预规则快照手牌里本身就带有 1 张「逆时之人」，用于检验回溯后这 1 张也被消耗而非还原回来
            getPlayerFromTeam(Team.Red).actionCards.push(createActionCard("retrogradePerson"));
        }
        skipRound({ animateLifeMarks: false });
    }
    check(roundModule.round === 12, "时间线准备完毕，当前 round=12");
    return { redM, redH, redG, blackM, blackC };
}

out("=== 6a-0. 通过手牌 UI 真实点击打出「逆时之人」：回溯后该卡正常消耗、旧手牌实例不覆盖界面 ===");
{
    const { redM } = setupRetroTimeline();
    // 制造「6 轮前（round 6）手里也有 1 张逆时之人」的快照场景：向 T=6 的预规则快照里注入 1 张
    // （直接在回溯快照源 preRuleSnapshots 不好外部改，改为验证回溯后新世界手牌不残留本次打出的卡：
    //  先把当前手牌里的逆时之人记录清楚，并额外在回溯前确保当前手牌只有这 1 张逆时之人 + 1 张普通卡）
    const rp = createActionCard("retrogradePerson");
    const normalCard = createActionCard("test");
    const rpPlayerBefore = getPlayerFromTeam(Team.Red);
    rpPlayerBefore.actionCards.push(normalCard);
    rpPlayerBefore.actionCards.push(rp);
    rpPlayerBefore.showActionCards(true);
    const listUl = document.getElementById("red-action-cards-list");
    const cardLiElements = listUl.children;
    const targetLi = cardLiElements[cardLiElements.length - 1];
    const genBefore = world.generation;
    targetLi.click(); // 第一次点击：选中并放大卡牌
    const rightColumn = document.getElementById("right-column");
    check(world.generation === genBefore && !retro.isRetrogradeActive(), "仅点击逆时之人不会立即施放（防误用）");
    check(
        rightColumn.querySelector(".card-showcase") !== null &&
            rightColumn.querySelector(".card-confirm-hint")?.textContent === "点击棋盘任意处使用「逆时之人」",
        "逆时之人先展示放大卡牌与棋盘确认提示"
    );
    targetLi.click(); // 再次点击手牌：仍不施放
    check(world.generation === genBefore && !retro.isRetrogradeActive(), "重复点击手牌不会误放逆时之人");
    // 点击悬浮卡外的灰色背景 = 取消放大，不消耗卡牌
    const showcaseRoot = rightColumn.querySelector(".card-showcase");
    for (const fn of showcaseRoot._listeners.click || []) {
        fn({ target: showcaseRoot, currentTarget: showcaseRoot });
    }
    check(
        world.generation === genBefore &&
            !retro.isRetrogradeActive() &&
            rpPlayerBefore.actionCards.includes(rp) &&
            rightColumn.querySelector(".card-showcase") === null,
        "点击灰色背景取消放大，不消耗逆时之人"
    );
    targetLi.click(); // 重新点击：放大卡牌，等待棋盘确认
    check(rightColumn.querySelector(".card-confirm-hint") !== null, "重新选中后再次展示棋盘确认提示");
    selection.onGameboardClick(new Position(4, 5, true)); // 点击棋盘任意处：确认使用

    check(world.generation !== genBefore && roundModule.round === 6 && retro.isRetrogradeActive(), "点击棋盘任意处成功触发回溯并进入追忆");
    check(retro.findRetrogradeEffect(redM) !== null, "UI 打出逆时之人后己方将帅获得逆时");
    const rpPlayerAfter = getPlayerFromTeam(Team.Red);
    check(rpPlayerAfter !== rpPlayerBefore, "回溯后 world.players 已替换为新 Player 实例");
    check(rpPlayerAfter.actionCards.filter((c) => c.id === "retrogradePerson").length === 0,
        "回溯后新世界红方手牌里「逆时之人」已被消耗（不会回到手里）");
    check(listUl.children.length === rpPlayerAfter.actionCards.length,
        "手牌列表 DOM 与新世界手牌一致（未被旧 Player 实例的旧手牌覆盖）");
    silence();
    await driveUntilRetrogradeDone();
}

out("=== 6a. 回溯落点、逆时赋予、脚本方按轨迹重演与追忆独立计时结束 ===");
{
    resetBoard();
    const { redM, blackC } = setupRetroTimeline();
    // 把黑车在 round 11 的最终位置记下来（脚本轨迹 slot 6..11 对应原 round 6..11）
    // 原轨迹中黑车在各奇数轮的位置：round 11 时我们设的是 targetX = 1 + 5 = 6 -> 原位置是 5->6
    // 回溯到 T=6（黑方回合！因为 12-6=6 为偶数 -> 等等 round 6 是红方？奇偶以 round%2 为准）
    // round 6 是偶数 = 红方回合（自由方！），因此第 1 手就是红方自由回合。
    const ok = retro.castRetrograde(Team.Red);
    check(ok && roundModule.round === 6, `逆时立即回溯 6 轮（12 → ${roundModule.round}）`);
    check(retro.isRetrogradeActive() && world.retrograde.expireRound === 11, "全局「追忆」开启且独立计时持续 6 轮（expireRound=11）");
    check(retro.findRetrogradeEffect(redM) !== null, "红方将/帅获得了「逆时」效果");
    check(isRecallButtonDisabled(), "追忆期间悔棋按钮处于置灰禁用状态");
    check(!recall() && roundModule.round === 6, "追忆期间调用 recall() 被拒绝");
    check(ruleHooks.isCardUseBanned("retrogradePerson"), "追忆期间「逆时之人」被双方禁用");
    // 检查轨迹槽已独立拷贝到新世界状态
    check(world.retrograde.trajectory.length === 6 && world.retrograde.trajectory[0].round === 6, "回溯后轨迹脚本作为独立纯数据保留在新世界里");

    await driveUntilRetrogradeDone();
    check(!retro.isRetrogradeActive() && roundModule.round === 12, `追忆独立持续 6 轮后结束并回到 round ${roundModule.round}（期望 12）`);
    check(!ruleHooks.isCardUseBanned("retrogradePerson"), "追忆结束后解除逆时之人禁用");
}

out("=== 6b. 悔棋按钮在追忆后拒绝回到追忆、走出新轮次后恢复 ===");
{
    // 紧接上一局（刚结束在 round 12，baseRound=6，saves[11] 对应 round 11 是追忆内轮次）
    check(!isRecallButtonDisabled(), "追忆结束后悔棋按钮恢复可点（不置灰）");
    check(getRecallBlockMessage() === "无法重新回到追忆之中……", "追忆刚结束、目标落在追忆内时给出指定提示语");
    check(recall() === false && roundModule.round === 12, "此时点击悔棋不执行还原");
    skipRound({ animateLifeMarks: false }); // 推进到 13（追忆后的正常新轮次 12 的快照入栈且 inRetrograde=false）
    check(roundModule.round === 13, "追忆后继续推进一个正常轮次到 13");
    check(getRecallBlockMessage() === null && recall() === true && roundModule.round === 12, "走出追忆之后的新轮次可以正常悔棋（13 → 12）");
}

out("=== 6c. 卡牌忽略留手牌继续执行后续移动、目标已死不施加 ===");
{
    resetBoard();
    const redM = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const blackM = pieces.find((p) => p.team === Team.Black && p.type === "master");
    const blackR = pieces.find((p) => p.team === Team.Black && p.type === "chariot"); // 黑方用卡者与移动者
    const targetP = pieces.find((p) => p.team === Team.Red && p.type === "pawn");      // 卡牌原目标（红兵）
    keepOnly([redM, blackM, blackR, targetP]);
    place(redM, 4, 0); place(blackM, 4, 9); place(blackR, 2, 6); place(targetP, 2, 5);
    retro.resetRetrogradeBuffers();
    silence();

    // 推进到 round 6 并每轮注入轨迹；给黑方在奇数轮（如 round 7）记录「出药水给红兵 -> 移动黑车」
    for (let r = 1; r <= 6; r++) skipRound({ animateLifeMarks: false }); // 现在 round=6（红方）
    // 黑方回合发生在奇数轮：需要再推进几轮构造 round 7、9、11 的黑方轨迹，再推进到 round 14 回溯
    for (let r = 6; r <= 13; r++) {
        if (roundModule.round !== r) skipRound({ animateLifeMarks: false });
        if (r % 2 === 1) {
            // 在历史黑方回合里真正往黑方手牌放一张力量药水并对 targetP 施放（通过真实 onApply 选子录制）
            const player = getPlayerFromTeam(Team.Black);
            player.actionCards.length = 0;
            const card = createActionCard("streangthPotion");
            player.actionCards.push(card);
            card.apply();
            selection.onPieceClick(targetP); // 触发 SelectorActionCard 的 .final -> 录制 + castCardToTarget（假 DOM 同步施放）
            // 再记录一手移动（挪回原位附近保持可复现）
            const fromX = blackR.position.x;
            ruleHooks.recordTrajectoryAction({ kind: "move", pieceId: blackR.id, x: fromX + 1, y: 6 });
        }
    }
    skipRound({ animateLifeMarks: false }); // 到 round 14（红方回合）
    restore();
    check(roundModule.round === 14, "含卡牌的轨迹时间线推进到 round=14");
    // 确保历史 round 7、9、11 的槽里包含 card + move 两条
    const hasCardSlot = (world.actionHistory || []).some((e) => e.round === 7 && e.actions.some((a) => a.kind === "card"));
    check(hasCardSlot, "真实选牌施放被录入黑方历史轨迹（先卡后移动）");

    silence();
    const ok = retro.castRetrograde(Team.Red); // 回溯到 round 8（14-6=8，偶数红方回合）
    restore();
    check(ok && roundModule.round === 8, "回溯 6 轮到 round=8");
    check(ruleHooks.isScriptedInputBlocked() === false, "自由方回合不屏蔽手动输入（可自由出卡/移动/抽卡）");
    // 在自由方回合立即杀死原卡牌目标 targetP，并让黑方手牌保留力量药水
    targetP.dead = true;
    targetP.position = new Position(-10, -10, true);
    targetP.health = 0;
    const blackPlayer = getPlayerFromTeam(Team.Black);
    // 给黑方手牌预先补足历史卡牌 id，测试「卡在手牌但目标已死 -> 忽略该卡但后续移动继续」
    const setupForSlot = (slotRound) => {
        // 在到达目标 slot 前备好一张同名药水（把数组预先放好两张用于不同轮次）
    };
    blackPlayer.actionCards.push(createActionCard("streangthPotion"), createActionCard("streangthPotion"), createActionCard("streangthPotion"));
    // 记录推进前手牌中的药水数，验证被忽略的卡牌一张也没有被消耗
    const potionsBefore = blackPlayer.actionCards.filter((c) => c.id === "streangthPotion").length;
    await driveUntilRetrogradeDone();
    check(targetP.dead && retro.isRetrogradeActive() === false, "卡牌原目标死亡不被施加，追忆正常跑完");
    check(potionsBefore >= 3 && blackPlayer.actionCards.filter((c) => c.id === "streangthPotion").length === potionsBefore, `目标死亡被忽略的卡牌仍然留在黑方手牌里（${potionsBefore} 张原样保留）`);
}

out("=== 6d. 移动点变合法攻击目标则攻击（特例4）与手牌满抽卡判失败跳过本轮 ===");
{
    resetBoard();
    const redM = pieces.find((p) => p.team === Team.Red && p.type === "master");
    const blackM = pieces.find((p) => p.team === Team.Black && p.type === "master");
    const blackR = pieces.find((p) => p.team === Team.Black && p.type === "chariot");
    const blackP = pieces.find((p) => p.team === Team.Black && p.type === "pawn");
    keepOnly([redM, blackM, blackR, blackP]);
    place(redM, 4, 0); place(blackM, 4, 9); place(blackR, 2, 8); place(blackP, 7, 8);
    retro.resetRetrogradeBuffers();

    // 构造 round 0..11，黑车在每个黑方回合（奇数轮）记录从当前位置横移到 x+1；只让 round 7 生效观察，后续轮次记录移动到原位防越界
    for (let r = 0; r < 12; r++) {
        if (r > 0) skipRound({ animateLifeMarks: false });
        if (r % 2 === 1) {
            if (r === 7) {
                // 原轨迹：黑车从 (2,8) 移动到 (3,8)
                ruleHooks.recordTrajectoryAction({ kind: "move", pieceId: blackR.id, x: 3, y: 8 });
            } else if (r === 9) {
                // 原轨迹：本应抽卡
                ruleHooks.recordTrajectoryAction({ kind: "draw" });
            } else {
                ruleHooks.recordTrajectoryAction({ kind: "move", pieceId: blackR.id, x: 2, y: 8 });
            }
        }
    }
    skipRound({ animateLifeMarks: false }); // round 12 红方
    check(roundModule.round === 12, "特例测试时间线推进到 round=12");
    retro.castRetrograde(Team.Red); // 回溯到 T=6（红方）
    check(roundModule.round === 6 && retro.isRetrogradeActive(), "回溯到 round=6 开启追忆");
    silence();

    // 红方在自由轮 round 6 做干预：把一个敌方红棋放到黑车历史移动点 (3,8)，并把黑方手牌塞满 6 张以触发抽卡失败
    const attackerRed = pieces.find((p) => p.team === Team.Red && !p.dead && p.type === "master") || redM;
    // 使用红帅之外的可用棋子？红方只有 redM（将）和 enemy 可用。用 redM 放在 (3,8)？红将吃不得？可以普通棋子放 (3,8)。直接生成一个红兵实体避免改动将位置。
    const { spawnPiece } = await import(moduleUrl("piece.js"));
    const redBlocker = spawnPiece(Team.Red, PieceType.Pawn, new Position(3, 8, true));
    redBlocker.health = redBlocker.maxHealth.result; // 确保活着挡在移动点上
    blackPlayerFillHand();
    function blackPlayerFillHand() {
        const bp = getPlayerFromTeam(Team.Black);
        bp.actionCards.length = 0;
        while (bp.actionCards.length < 6) bp.actionCards.push(createActionCard("test"));
    }

    let sawBlockedInputOnScriptedTurn = false;
    const handled = new Set();
    const start = Date.now();
    silence();
    while (retro.isRetrogradeActive() && Date.now() - start < 10000) {
        await sleepMs(15);
        if (!retro.isCurrentSideFree() && ruleHooks.isScriptedInputBlocked()) sawBlockedInputOnScriptedTurn = true;
        if (retro.isCurrentSideFree()) {
            const r = roundModule.round;
            if (!handled.has(r)) {
                handled.add(r);
                skipRound({ animateLifeMarks: false });
            }
        }
    }
    restore();
    const redDamaged = redBlocker.dead || redBlocker.health < redBlocker.maxHealth.result;
    check(redDamaged, "特例4：移动目标点变为合法攻击目标时触发了攻击（目标受损）");
    const bpAfter = getPlayerFromTeam(Team.Black).actionCards;
    check(bpAfter.length === 6 && bpAfter.every((c) => c.id === "test"), "本应抽卡但手牌已满 -> 判失败跳过该轮且未抽入新卡");
    check(sawBlockedInputOnScriptedTurn, "非自由方脚本重演回合屏蔽手动输入");
    check(!retro.isRetrogradeActive(), "含失败跳过的轨迹同样能正常跑完追忆并结束");
}

out("=== 6e. 将帅死亡立即判负并终止重演 ===");
{
    resetBoard();
    const { redM, blackM } = setupRetroTimeline();
    retro.castRetrograde(Team.Red);
    // 立即击杀黑方将帅（在重演中途）
    silence();
    blackM.health = 0;
    blackM.destroyed();
    const roundAtDeath = roundModule.round;
    await sleepMs(200);
    restore();
    check(isGameOver(), "将帅死亡立即触发游戏结束判定");
    check(roundModule.round === roundAtDeath, "游戏结束后不再有任何后续操作（轮次不再推进）");
}

try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
out(failed === 0 ? "\n✅ 逆时 / 裂空 / 视觉综合自测全部通过" : `\n❌ 综合自测失败 ${failed} 项`);
process.exitCode = failed === 0 ? 0 : 1;
