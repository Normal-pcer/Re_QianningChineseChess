/**
 * 「横冲直撞」与原「攻击者重量参与击退」规则自测。
 *
 * 覆盖：
 *   1. 击退公式与重量倍率（卡生效期间车重量 ×5，消耗后还原）
 *   2. 邻接链：伤害逐级减半、不暴击、逐枚推动 1 格、车照常前压
 *   3. 暴击率减少 100%：后续棋子即使面板满暴击也不暴击
 *   4. 重量判定：主目标推动失败立即截断；中途失败含失败者并截断后续
 *   5. 间隔：坐标差 2（空 1 格）延伸；坐标差 ≥3（空 2 格）阻断
 *   6. 横向攻击方向
 *   7. 友方：可被推动、伤害再 ×0.2 且 5% 锁血；敌方伤害可击杀并腾格
 *   8. 一次性消耗：攻击后效果与重量加成都消失，下一击恢复普通攻击
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-rampage");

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
                    get: (target, key) => (key in target ? target[key] : ""),
                    set: (target, key, value) => {
                        target[key] = value;
                        return true;
                    },
                }
            ),
        };
        for (const [key, value] of Object.entries(own)) {
            Object.defineProperty(this, key, {
                value,
                writable: true,
                enumerable: false,
                configurable: true,
            });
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
        return (
            this.children.find((child) =>
                String(child.className).split(/\s+/).includes(name)
            ) ?? null
        );
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

const elementsById = new Map();
const fakeElement = () => new FakeElement();
globalThis.document = {
    getElementById(id) {
        if (!elementsById.has(id)) {
            const element = fakeElement();
            element.id = id;
            elementsById.set(id, element);
        }
        return elementsById.get(id);
    },
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    createElement: () => fakeElement(),
    addEventListener() {},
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

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

const { pieces, spawnPiece, PieceType } = await import(moduleUrl("piece.js"));
const { Team } = await import(moduleUrl("team.js"));
const { Position } = await import(moduleUrl("position.js"));
const { initGameModules } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const { listCardPoolIds } = await import(moduleUrl("cardLooting.js"));
const { repelSuccessProbability } = await import(moduleUrl("defaultDamageBehaviors.js"));
const { setRound } = await import(moduleUrl("round.js"));
const { seed } = await import(moduleUrl("random.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));

const quiet = () => {
    console.log = () => {};
};
const out = (text) => process.stdout.write(text + "\n");

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

const near = (actual, expected, tolerance, message) => {
    check(
        Math.abs(actual - expected) <= tolerance,
        `${message}（实际 ${actual.toFixed(2)}，期望 ${expected.toFixed(2)} ± ${tolerance.toFixed(2)}）`
    );
};

function resetBoard() {
    quiet();
    pieces.length = 0;
    TriggerManager.setTriggers([]);
    initGameModules();
    seed(20261225);
    setRound(0);
}

function place(team, type, x, y, weight = undefined) {
    const piece = spawnPiece(team, type, new Position(x, y, true));
    // 统一成便于断言的沙袋：高血量、0 防御
    piece.maxHealth.multiplicationAreas[0].base = 100000;
    piece.health = 100000;
    piece.defense.multiplicationAreas[0].base = 0;
    if (weight !== undefined) piece.weight.multiplicationAreas[0].base = weight;
    return piece;
}

function placeChariot(x, y) {
    return place(Team.Red, PieceType.Chariot, x, y);
}

function posOf(piece) {
    return `${piece.position.x},${piece.position.y}`;
}

function applyRampage(chariot) {
    const card = createActionCard("rampage");
    card.final(chariot);
    return card;
}

/* ------------------------- 1. 公式与卡面 ------------------------- */

out("=== 1. 击退公式、卡面与重量加成 ===");
resetBoard();
near(repelSuccessProbability(20, 20), Math.pow(110 / 130, 2), 1e-12, "普通车(20)推车(20)成功率");
near(repelSuccessProbability(100, 20), Math.pow(190 / 210, 2), 1e-12, "横冲直撞车(100)推车(20)成功率");
near(repelSuccessProbability(100, 8), Math.pow(190 / 198, 2), 1e-12, "横冲直撞车(100)推兵(8)成功率");
check(repelSuccessProbability(1220, 20) > 0.96, "戴钟之鼎攻击者(1220)推力接近必成");
check(repelSuccessProbability(9999, 1000) === 0, "目标重量 ≥ 1000 完全免疫击退");
check(listCardPoolIds().includes("rampage"), "横冲直撞已加入常规卡池");

const card = createActionCard("rampage");
check(card.name === "横冲直撞", "卡牌名称为「横冲直撞」");
check(
    card.description === "选中的「车」下一次攻击造成的伤害与击退效果可以在直线内传递。",
    "卡面短描述与原文一致"
);
check(
    card.fullDescription ===
        "详细：在本次攻击方向上的棋子将会尝试被推动，推动失败的概率取决于棋子重量。截至第一个推动失败的棋子（包含）均将进行结算，除了第一个被攻击的棋子以外，其他棋子所受伤害的有效攻击力相比上一级减半，并且暴击率减少100%。间隔≥2格的棋子也会阻断传递。",
    "完整描述与原文一致"
);

const redChariot = placeChariot(4, 4);
const blackChariot = place(Team.Black, PieceType.Chariot, 5, 4);
const redHorse = place(Team.Red, PieceType.Horse, 0, 0);
check(card.isValidTarget(redChariot) === true, "只能选择己方「车」：己方车可选");
check(card.isValidTarget(blackChariot) === false, "只能选择己方「车」：敌方车不可选");
check(card.isValidTarget(redHorse) === false, "只能选择己方「车」：己方马不可选");

card.final(redChariot);
near(redChariot.weight.result, 100, 1e-9, "卡生效期间车重量 ×5（20 → 100）");
check(
    redChariot.statusEffects.some((effect) => effect.id === "rampage" && effect.available),
    "车身挂上「横冲直撞」状态效果"
);

/* ------------------------- 2. 邻接链 ------------------------- */

out("\n=== 2. 相邻四枚：链式伤害、递减、推动与前压 ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    const d = place(Team.Black, PieceType.Pawn, 0, 3, 0);
    const hp = { a: a.health, b: b.health, d: d.health };
    applyRampage(c);
    const ok = c.attack(a);
    check(ok === true, "车攻击返回成功");
    const lostA = hp.a - a.health;
    const lostB = hp.b - b.health;
    const lostD = hp.d - d.health;
    check(lostB > 0 && lostD > 0, "后续两枚棋子都受到传递伤害");
    near(lostB, 2200 * 0.5, 2200 * 0.5 * 0.03, "第二枚伤害约为第一级攻击力的一半");
    near(lostD, 2200 * 0.25, 2200 * 0.25 * 0.03, "第三枚伤害约为四分之一");
    near(lostD / lostB, 0.5, 0.015, "相邻层级伤害比为 50%");
    check(
        lostA >= 2200 * 0.98 - 1e-6 && lostA <= 2200 * 1.75 * 1.02 + 1e-6,
        "主目标按原攻击正常结算（可暴击）"
    );
    check(posOf(c) === "0,1", `车结算后前压到主目标原位（实际 ${posOf(c)}）`);
    check(posOf(a) === "0,2", `第一枚被推动 1 格（实际 ${posOf(a)}）`);
    check(posOf(b) === "0,3", `第二枚被推动 1 格（实际 ${posOf(b)}）`);
    check(posOf(d) === "0,4", `第三枚被推动 1 格（实际 ${posOf(d)}）`);
    check(
        !c.statusEffects.some((effect) => effect.id === "rampage" && effect.available),
        "攻击后「横冲直撞」效果已消耗"
    );
    near(c.weight.result, 20, 1e-9, "攻击后重量恢复为 20");
}

/* ------------------------- 3. 暴击抑制 ------------------------- */

out("\n=== 3. 后续棋子暴击率减少 100% ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    c.criticalRate.multiplicationAreas[0].base = 1; // 面板 100% 暴击
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    const hpA = a.health;
    const hpB = b.health;
    applyRampage(c);
    c.attack(a);
    const lostA = hpA - a.health;
    const lostB = hpB - b.health;
    check(
        lostA >= 2200 * 1.75 * 0.98 - 1e-6 && lostA <= 2200 * 1.75 * 1.02 + 1e-6,
        `主目标必定暴击（实际扣血 ${lostA.toFixed(1)}）`
    );
    check(
        lostB >= 1100 * 0.98 - 1e-6 && lostB <= 1100 * 1.02 + 1e-6,
        `第二枚即使满暴击也不暴击（实际扣血 ${lostB.toFixed(1)}）`
    );
}

/* ------------------------- 4. 重量判定截断 ------------------------- */

out("\n=== 4. 重量判定失败即截断（含失败者） ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 1000);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    const hpA = a.health;
    const hpB = b.health;
    applyRampage(c);
    c.attack(a);
    check(a.health < hpA, "主目标仍正常受伤");
    check(b.health === hpB, "主目标推动失败时，后面的棋子完全不结算");
    check(posOf(c) === "0,0" && posOf(a) === "0,1" && posOf(b) === "0,2", "主目标推动失败时无人位移");
}

resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 1000);
    const d = place(Team.Black, PieceType.Pawn, 0, 3, 0);
    const hp = { a: a.health, b: b.health, d: d.health };
    applyRampage(c);
    c.attack(a);
    check(a.health < hp.a && b.health < hp.b, "失败者本身仍被结算伤害");
    check(d.health === hp.d, "失败者之后的棋子不被结算");
    check(posOf(a) === "0,1" && posOf(b) === "0,2" && posOf(d) === "0,3", "失败者阻挡后方，链上棋子均未移动");
    check(posOf(c) === "0,0", "前方被堵住时车不越位前压");
}

/* ------------------------- 5. 间隔规则 ------------------------- */

out("\n=== 5. 间隔：空 1 格可延伸，空 2 格阻断 ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 2, 0); // 与车空 1 格
    const b = place(Team.Black, PieceType.Pawn, 0, 4, 0); // 坐标差 2：间隔 1 格
    const d = place(Team.Black, PieceType.Pawn, 0, 7, 0); // 与 b 坐标差 3：空 2 格 → 阻断
    const hp = { b: b.health, d: d.health };
    applyRampage(c);
    c.attack(a);
    check(b.health < hp.b, "坐标差 2 的棋子会参与传递");
    check(d.health === hp.d, "间隔 ≥2 格（坐标差 ≥3）的棋子被阻断");
    check(posOf(d) === "0,7", "被阻断的棋子不被推动");
    check(posOf(b) === "0,5", `间隔 1 格的棋子仍向后推动 1 格（实际 ${posOf(b)}）`);
    check(posOf(a) === "0,3", `主目标被推动 1 格（实际 ${posOf(a)}）`);
    check(posOf(c) === "0,2", `主目标原位置空出后车前压（实际 ${posOf(c)}）`);
}

/* ------------------------- 6. 横向方向 ------------------------- */

out("\n=== 6. 横向攻击方向 ===");
resetBoard();
{
    const c = placeChariot(0, 2);
    const a = place(Team.Black, PieceType.Pawn, 1, 2, 0);
    const b = place(Team.Black, PieceType.Pawn, 2, 2, 0);
    const hpB = b.health;
    applyRampage(c);
    c.attack(a);
    check(b.health < hpB, "横向链也能传递伤害");
    check(posOf(c) === "1,2" && posOf(a) === "2,2" && posOf(b) === "3,2", "横向推动方向正确");
}

/* ------------------------- 7. 友方与击杀 ------------------------- */

out("\n=== 7. 链上友方：可推动、减半后再 ×0.2、5% 锁血 ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const f = place(Team.Red, PieceType.Pawn, 0, 2, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 3, 0);
    const hp = { f: f.health, b: b.health };
    applyRampage(c);
    c.attack(a);
    const lostF = hp.f - f.health;
    const lostB = hp.b - b.health;
    near(lostF, 2200 * 0.5 * 0.2, 2200 * 0.1 * 0.03, "友方（链上第 2 枚）伤害 = 50% × 20%");
    near(lostB, 2200 * 0.25, 2200 * 0.25 * 0.03, "友方之后继续按层级减半传给敌方");
    check(!f.dead, "友方存活");
    check(posOf(a) === "0,2" && posOf(f) === "0,3" && posOf(b) === "0,4", "友方同样被推动 1 格");
}

resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const f = place(Team.Red, PieceType.Pawn, 0, 2, 0);
    const floor = f.maxHealth.result * 0.05;
    f.health = floor + 200;
    applyRampage(c);
    c.attack(a);
    near(f.health, floor, 1e-6, "友方伤害被 5% 生命下限锁住");
    check(!f.dead, "锁血后友方不会死亡");
}

out("\n=== 7b. 敌方伤害可击杀，击杀腾出的格子可供后方推动 ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    b.maxHealth.multiplicationAreas[0].base = 100000;
    b.health = 500; // 第二枚吃 1100 左右，必死
    applyRampage(c);
    c.attack(a);
    check(b.dead === true, "敌方第二枚被次级伤害击杀");
    check(posOf(c) === "0,1" && posOf(a) === "0,2", "第二枚死亡腾出的格子让主目标得以推动");
    check(a.health > 0, "主目标存活");
}

/* ------------------------- 8. 一次性消耗 ------------------------- */

out("\n=== 8. 一次性消耗：下一击恢复普通攻击 ===");
resetBoard();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 1000);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    const hpB = b.health;
    applyRampage(c);
    c.attack(a); // 主目标推动失败，链只有主目标
    check(b.health === hpB, "装卡那一击因主目标推动失败没有波及第二枚");
    near(c.weight.result, 20, 1e-9, "消耗后重量恢复 20");
    c.attack(a); // 普通攻击
    check(b.health === hpB, "消耗后再次攻击不再传递");
    check(a.health > 0, "沙袋主目标仍存活");
}

/* ------------------------- 9. 存档还原 ------------------------- */

out("\n=== 9. 存档 / 读档能还原横冲直撞与重量加成 ===");
resetBoard();
clearSaves();
{
    const c = placeChariot(0, 0);
    const a = place(Team.Black, PieceType.Pawn, 0, 1, 0);
    const b = place(Team.Black, PieceType.Pawn, 0, 2, 0);
    applyRampage(c);
    storeSave();
    const chariotId = c.id;
    // 破坏现场
    c.statusEffects.forEach((effect) => effect.disable());
    c.statusEffects = [];
    c.weight.multiplicationAreas[0].base = 1;
    check(c.weight.result !== 100, "读档前已破坏重量与效果");

    loadSave();
    const loaded = pieces.find((p) => p.id === chariotId);
    check(Boolean(loaded), "读档后找到原来的车");
    near(loaded.weight.result, 100, 1e-9, "读档后车重量恢复为 100");
    check(
        loaded.statusEffects.some((effect) => effect.id === "rampage" && effect.available),
        "读档后「横冲直撞」状态效果仍在"
    );
    const hpB = b.health;
    loaded.attack(a);
    check(b.health < hpB, "读档后再次攻击仍能触发链条");
    check(posOf(loaded) === "0,1", "读档后链式结算与车前压正常");
}

/* ------------------------- 结果 ------------------------- */

out(`\n${failed === 0 ? "全部通过" : `${failed} 条失败`}`);
process.exit(failed === 0 ? 0 : 1);
