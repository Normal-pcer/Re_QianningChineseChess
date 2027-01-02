/**
 * 「戴钟之鼎」加强自测：
 *   1. 卡面短描述与详情文案正确（千年宝鼎 + 万年古钟，6000% 重量、300 防御，符合时间文案规范）
 *   2. 己方目标同时获得「千年宝鼎」（3 回合 / 6 轮重量）与「万年古钟」；敌方目标只有「千年宝鼎」
 *   3. 「千年宝鼎」重量提升 6000% 在第 0~5 轮生效，第 6 轮到期，不影响「万年古钟」
 *   4. 「万年古钟」只在持有者的己方轮次未移动时叠加 +300 防御（对方轮次不加，多轮累计）
 *   5. 任何原因移动都会结束「万年古钟」并移除全部累计防御：走子、被动击退、浴火驱逐、幻影换位、空之隙换位
 *   6. 重复施加不重复叠「万年古钟」tick；存档/读档后 tick 与累计防御修饰器完整还原
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-belltripod-test-"));

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

globalThis.HTMLElement = class HTMLElement {};

class FakeClassList {
    constructor() {
        this.names = new Set();
    }
    add(...names) {
        names.forEach((name) => this.names.add(name));
    }
    remove(...names) {
        names.forEach((name) => this.names.delete(name));
    }
    contains(name) {
        return this.names.has(name);
    }
    toggle(name, force) {
        const on = force === undefined ? !this.names.has(name) : force;
        if (on) this.names.add(name);
        else this.names.delete(name);
        return on;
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
            clientWidth: 100,
            clientHeight: 130,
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
    insertBefore(child, ref) {
        const index = this.children.indexOf(ref);
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        child.parentElement = this;
        return child;
    }
    removeChild(child) {
        this.children.splice(this.children.indexOf(child), 1);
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
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 90, bottom: 120, width: 90, height: 120 };
    }
    getContext() {
        return null;
    }
}

const elementsById = new Map();
const fakeElement = () => new FakeElement();
globalThis.document = {
    getElementById(id) {
        if (!elementsById.has(id)) {
            const element = new FakeElement();
            element.id = id;
            elementsById.set(id, element);
        }
        return elementsById.get(id);
    },
    querySelector() {
        return fakeElement();
    },
    querySelectorAll() {
        return [];
    },
    createElement() {
        return fakeElement();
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

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const originalLog = console.log;
const out = (text) => process.stdout.write(text + "\n");
const silence = () => {
    console.log = () => {};
};
const restore = () => {
    console.log = originalLog;
};

const { pieces, spawnPiece, PieceType } = await import(moduleUrl("piece.js"));
const { Team } = await import(moduleUrl("team.js"));
const { Position } = await import(moduleUrl("position.js"));
const { initGameModules } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const {
    createActionCard,
    THOUSAND_YEAR_TRIPOD_ID,
    TEN_THOUSAND_YEAR_BELL_ID,
} = await import(moduleUrl("actionCard.js"));
const { setRound, runRoundRules, nextRound } = await import(moduleUrl("round.js"));
const { seed } = await import(moduleUrl("random.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const { castBathOfFire } = await import(moduleUrl("desecration.js"));
const { applyCrack, executeVoidSwap } = await import(moduleUrl("crackSpace.js"));

Position._calculateGameboardSize();

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

function resetBoard() {
    silence();
    clearSaves();
    pieces.length = 0;
    TriggerManager.setTriggers([]);
    initGameModules();
    seed(20270103);
    setRound(0);
    restore();
}

function place(team, type, x, y) {
    const piece = spawnPiece(team, type, new Position(x, y, true));
    piece.defense.area(0).base = 200; // 固定基础防御，方便核对 +300
    piece.health = piece.maxHealth.result;
    return piece;
}

const hasEffect = (piece, id) => piece.statusEffects.some((e) => e.id === id && e.available);
const countEffect = (piece, id) => piece.statusEffects.filter((e) => e.id === id && e.available).length;
const near = (a, b) => Math.abs(a - b) < 1e-6;

function tickAt(r) {
    silence();
    setRound(r);
    runRoundRules({ animateLifeMarks: false });
    restore();
}

out("=== 1. 卡面与详情文案 ===");
{
    const card = createActionCard("withBellAndTripod");
    check(
        card.name === "戴钟之鼎" &&
            card.description === "持续 3 回合 - 选中棋子重量提升 6000%；对己方棋子提供防御加成。",
        `卡面短描述正确（实际：${card.description}）`
    );
    const full = card.fullDescription ?? "";
    check(
        full.includes("「千年宝鼎」「万年古钟」") &&
            full.includes("重量提升 6000%") &&
            full.includes("每一个自己的轮次，如果棋子没有移动，提升300点防御力") &&
            full.includes("（包括被击退、被驱逐等）") &&
            full.includes("如果选中了敌方棋子，则不施加「万年古钟」效果。"),
        "详情文案包含千年宝鼎与万年古钟规则"
    );
    check(!full.includes("手") && !card.description.includes("手"), "文案不包含「手」字");
    check(!full.includes("半回合") && !card.description.includes("半回合"), "文案不复述轮与半回合定义");

    const enemyProbe = place(Team.Black, PieceType.Pawn, 4, 8);
    const allyProbe = place(Team.Red, PieceType.Pawn, 4, 1);
    check(card.canTarget(allyProbe) && card.canTarget(enemyProbe), "卡牌既可选己方棋子也可选敌方棋子");
}

out("\n=== 2 & 3. 千年宝鼎重量持续 3 回合，敌方不获得万年古钟 ===");
{
    resetBoard();
    setRound(0);
    const ally = place(Team.Red, PieceType.Chariot, 1, 0);
    const enemy = place(Team.Black, PieceType.Rook ?? PieceType.Chariot, 7, 9);
    const baseWeightAlly = ally.weight.result;
    const baseWeightEnemy = enemy.weight.result;
    const card = createActionCard("withBellAndTripod");

    card.final(ally);
    card.final(enemy);
    check(hasEffect(ally, THOUSAND_YEAR_TRIPOD_ID) && hasEffect(ally, TEN_THOUSAND_YEAR_BELL_ID), "己方棋子获得「千年宝鼎」和「万年古钟」");
    check(hasEffect(enemy, THOUSAND_YEAR_TRIPOD_ID) && !hasEffect(enemy, TEN_THOUSAND_YEAR_BELL_ID), "敌方棋子只获得「千年宝鼎」，不获得「万年古钟」");
    check(
        near(ally.weight.result, baseWeightAlly * 61) && near(enemy.weight.result, baseWeightEnemy * 61),
        "千年宝鼎重量提升 6000%（基础重量 ×61）"
    );

    for (let r = 1; r <= 5; r++) tickAt(r);
    check(hasEffect(ally, THOUSAND_YEAR_TRIPOD_ID) && near(ally.weight.result, baseWeightAlly * 61), "第 5 轮时千年宝鼎重量仍生效（持续满 6 轮）");
    tickAt(6);
    check(!hasEffect(ally, THOUSAND_YEAR_TRIPOD_ID) && near(ally.weight.result, baseWeightAlly), "第 6 轮（满 3 回合）千年宝鼎到期，重量恢复基础值");
    check(hasEffect(ally, TEN_THOUSAND_YEAR_BELL_ID), "千年宝鼎到期后万年古钟仍继续存在");
}

out("\n=== 4. 万年古钟只在己方轮次未移动时 +300 防御 ===");
{
    resetBoard();
    tickAt(0);
    const ally = place(Team.Red, PieceType.Guard, 4, 2);
    createActionCard("withBellAndTripod").final(ally);
    const baseDef = 200;

    check(near(ally.defense.result, baseDef), "施加当轮不立即额外叠甲，从下一个自己轮次开始累计");
    tickAt(1);
    check(near(ally.defense.result, baseDef), "第 1 轮为对方轮次，不加防御");
    tickAt(2);
    check(near(ally.defense.result, baseDef + 300), "第 2 轮（自己轮次）未移动，防御 +300");
    tickAt(3);
    check(near(ally.defense.result, baseDef + 300), "第 3 轮（对方轮次）防御保持 +300 不新增");
    tickAt(4);
    check(near(ally.defense.result, baseDef + 600), "第 4 轮（自己轮次）再次未移动，累计 +600");
    tickAt(5);
    check(near(ally.defense.result, baseDef + 600), "第 5 轮（对方轮次）保持 +600");
}

out("\n=== 5. 各种移动都会移除万年古钟并清空累计防御 ===");
{
    // 5a. 自己走子 + 被动击退
    resetBoard();
    tickAt(0);
    const mover = place(Team.Red, PieceType.Chariot, 0, 0);
    createActionCard("withBellAndTripod").final(mover);
    tickAt(2);
    check(near(mover.defense.result, 500) && hasEffect(mover, THOUSAND_YEAR_TRIPOD_ID), "走子前已叠 +300 且千年宝鼎生效");
    silence();
    const movedOk = mover.move(new Position(0, 1, true));
    restore();
    check(movedOk && !hasEffect(mover, TEN_THOUSAND_YEAR_BELL_ID) && near(mover.defense.result, 200), "主动走子后万年古钟移除、累计防御清零");
    check(hasEffect(mover, THOUSAND_YEAR_TRIPOD_ID), "移动只结束万年古钟，不影响千年宝鼎剩余重量加成");

    const pushed = place(Team.Red, PieceType.Pawn, 2, 2);
    createActionCard("withBellAndTripod").final(pushed);
    tickAt(4);
    silence();
    pushed.move(new Position(2, 3, true), true); // 模拟击退等强制位移
    restore();
    check(!hasEffect(pushed, TEN_THOUSAND_YEAR_BELL_ID) && near(pushed.defense.result, 200), "被动强制位移（击退等）也移除万年古钟并清空防御");

    // 5b. 浴火驱逐
    resetBoard();
    tickAt(0);
    const expelled = place(Team.Black, PieceType.Pawn, 4, 5);
    createActionCard("withBellAndTripod").final(expelled);
    // 敌方没有万年古钟，先手动给它（例如后来转到己方或被测试注入）——改由红方持有再测黑方驱逐逻辑通用性
    resetBoard();
    tickAt(0);
    const expelledAlly = place(Team.Red, PieceType.Pawn, 4, 5);
    createActionCard("withBellAndTripod").final(expelledAlly);
    tickAt(2);
    tickAt(4);
    check(near(expelledAlly.defense.result, 800), "驱逐前已叠两层 +600（防御 800）");
    silence();
    castBathOfFire(Team.Red, new Position(4, 5, true));
    restore();
    check(
        !(expelledAlly.position.x === 4 && expelledAlly.position.y === 5) &&
            !hasEffect(expelledAlly, TEN_THOUSAND_YEAR_BELL_ID) &&
            near(expelledAlly.defense.result, 200),
        "浴火驱逐到邻近空格后，万年古钟移除且防御回基础值"
    );

    // 5c. 幻影换位
    resetBoard();
    tickAt(0);
    const pa = place(Team.Red, PieceType.Pawn, 1, 2);
    const pb = place(Team.Red, PieceType.Pawn, 2, 2);
    createActionCard("withBellAndTripod").final(pa);
    createActionCard("withBellAndTripod").final(pb);
    tickAt(2);
    check(near(pa.defense.result, 500) && near(pb.defense.result, 500), "幻影交换前两枚棋子各有 +300 防御");
    silence();
    createActionCard("phantom").final(pa, pb);
    restore();
    check(
        pa.position.x === 2 && pb.position.x === 1 &&
            !hasEffect(pa, TEN_THOUSAND_YEAR_BELL_ID) &&
            !hasEffect(pb, TEN_THOUSAND_YEAR_BELL_ID) &&
            near(pa.defense.result, 200) &&
            near(pb.defense.result, 200),
        "幻影交换位置属于位置变化，两枚棋子的万年古钟都被移除"
    );

    // 5d. 空之隙换位
    resetBoard();
    tickAt(0);
    const va = place(Team.Red, PieceType.Pawn, 2.5, 2.5);
    const vb = place(Team.Red, PieceType.Pawn, 3, 2);
    createActionCard("withBellAndTripod").final(va);
    createActionCard("withBellAndTripod").final(vb);
    tickAt(2);
    silence();
    applyCrack(va, 1);
    // applyCrack 可能写入裂空效果，但不动万年古钟
    const swapped = executeVoidSwap(va, vb);
    restore();
    check(
        swapped &&
            !hasEffect(va, TEN_THOUSAND_YEAR_BELL_ID) &&
            !hasEffect(vb, TEN_THOUSAND_YEAR_BELL_ID) &&
            near(va.defense.result, 200) &&
            near(vb.defense.result, 200),
        "空之隙换位后两枚棋子的万年古钟均被移除"
    );
}

out("\n=== 6. 重复施加不叠加 tick；存档还原后继续叠甲 ===");
{
    resetBoard();
    tickAt(0);
    const ally = place(Team.Red, PieceType.Guard, 4, 1);
    const card = createActionCard("withBellAndTripod");
    card.final(ally);
    card.final(ally);
    check(countEffect(ally, TEN_THOUSAND_YEAR_BELL_ID) === 1 && countEffect(ally, THOUSAND_YEAR_TRIPOD_ID) === 1, "重复施加不会并存两个同名效果");
    tickAt(2);
    check(near(ally.defense.result, 500), "重复施加后每个己方轮次只结算一次 +300（防御 500）");

    silence();
    storeSave();
    restore();
    tickAt(3);
    silence();
    loadSave();
    restore();
    check(hasEffect(ally, TEN_THOUSAND_YEAR_BELL_ID), "读档后万年古钟仍然存在");
    const loadedAlly = pieces.find((p) => p.id === ally.id) ?? ally;
    check(near(loadedAlly.defense.result, 500), `读档后累计的 +300 防御完整保留（实际 ${loadedAlly.defense.result}）`);
    tickAt(4);
    check(near(loadedAlly.defense.result, 800), `读档后继续未移动到自己轮次再 +300（实际 ${loadedAlly.defense.result}，期望 800）`);
    silence();
    loadedAlly.move(new Position(4, 2, true));
    restore();
    check(!hasEffect(loadedAlly, TEN_THOUSAND_YEAR_BELL_ID) && near(loadedAlly.defense.result, 200), "读档后移动仍然立即移除万年古钟与全部累计防御");

    void nextRound;
}

if (failed > 0) {
    out(`\n❌ 戴钟之鼎自测失败 ${failed} 项`);
    process.exit(1);
}
out("\n✅ 戴钟之鼎自测全部通过");
process.exit(0);
