/**
 * 回复类药水自测：
 *   1. 「治疗药水」卡面与效果均为回复 800 点生命值（不超过上限）
 *   2. 「再生药水」卡面与状态效果均为「每一轮回复 2.5% 生命值上限 + 60 点生命值」
 *   3. 再生药水 3 回合持续期间实际回复 6 次（施加当轮立即 1 次 + 之后 5 轮各 1 次，恰好为持续回合数的 2 倍）
 *   4. 两种回复药水都产生绿色「+数字」回血飘字，数值为实际回复量
 *   5. 虚弱药水持续 5 回合（10 轮），期间攻击力降低 40%、防御力降低 50%，到期恢复
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-potion-test-"));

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
        // 供 Position._calculateGameboardSize 读取棋盘图片尺寸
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
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const { setRound, runRoundRules } = await import(moduleUrl("round.js"));
const { seed } = await import(moduleUrl("random.js"));

Position._calculateGameboardSize();

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

function resetBoard() {
    silence();
    pieces.length = 0;
    TriggerManager.setTriggers([]);
    initGameModules();
    seed(20270102);
    setRound(0);
    restore();
}

function place(team, type, x, y) {
    return spawnPiece(team, type, new Position(x, y, true));
}

function healNumberElements() {
    return document
        .getElementById("damage-numbers")
        .children.filter((element) => String(element.className).includes("heal-number-effect"));
}

function clearHealNumbers() {
    const container = document.getElementById("damage-numbers");
    container.children.length = 0;
}

function isHealNumber(element, text) {
    return (
        element.innerText === text &&
        String(element.className).includes("heal-number-effect")
    );
}

/* ------------------------------ 1. 卡面文案 ------------------------------ */

out("=== 1. 卡面文案 ===");
const instantCard = createActionCard("instantHealthPotion");
check(instantCard.name === "治疗药水", "「治疗药水」名称正确");
check(
    instantCard.description === "选中棋子回复 800 点生命值",
    `「治疗药水」卡面改为回复 800 点生命值（实际：${instantCard.description}）`
);

const regenCard = createActionCard("regenerationPotion");
check(regenCard.name === "再生药水", "「再生药水」名称正确");
check(
    regenCard.description === "持续 3 回合 - 选中棋子每一轮回复 2.5% 生命值上限 + 60 点生命值",
    `「再生药水」卡面改为每一轮回复 2.5% 生命值上限 + 60 点生命值（实际：${regenCard.description}）`
);

/* ------------------------------ 2. 治疗药水 ------------------------------ */

out("\n=== 2. 治疗药水：回复 800 点生命值 + 回血飘字 ===");
resetBoard();
{
    const master = place(Team.Red, PieceType.Master, 4, 0);
    master.health = 1000;
    instantCard.final(master);
    check(Math.abs(master.health - 1800) < 1e-6, `治疗药水回复 800 点生命值（实际 ${master.health}）`);
    const numbers = healNumberElements();
    check(numbers.length === 1 && isHealNumber(numbers[0], "+800"), "治疗药水显示绿色「+800」回血飘字");

    clearHealNumbers();
    master.health = master.maxHealth.result - 300;
    instantCard.final(master);
    check(
        Math.abs(master.health - master.maxHealth.result) < 1e-6,
        "治疗药水不会超过生命值上限"
    );
    const cappedNumbers = healNumberElements();
    check(
        cappedNumbers.length === 1 && isHealNumber(cappedNumbers[0], "+300"),
        "治疗药水接近满血时飘字为实际回复量「+300」"
    );

    clearHealNumbers();
    master.health = master.maxHealth.result;
    instantCard.final(master);
    check(healNumberElements().length === 0, "满血时治疗药水不产生回血飘字");
}

/* ------------------------------ 3. 再生药水 ------------------------------ */

out("\n=== 3. 再生药水：每轮回 2.5% 上限 + 60 点生命值，3 回合共 6 次 ===");
resetBoard();
{
    const master = place(Team.Red, PieceType.Master, 4, 0);
    const maxHealth = master.maxHealth.result; // 7500
    master.health = 1000;
    regenCard.final(master);
    const effect = master.statusEffects.find((item) => item.id === "regeneration");
    check(effect !== undefined && effect.level === 1, "施加「生命恢复」I");
    check(
        effect !== undefined &&
            effect.description === "每一轮回复 2.5% 生命值上限 + 60 点生命值。",
        `效果描述与新数值同步（实际：${effect?.description}）`
    );

    const expectedHeal = maxHealth * 0.025 + 60; // 187.5 + 60 = 247.5
    check(Math.abs(expectedHeal - 247.5) < 1e-6, "帅（7500 上限）每次回复量 = 187.5 + 60 = 247.5");
    check(
        Math.abs(master.health - (1000 + expectedHeal)) < 1e-6,
        `施加当轮立即回复一次（实际 +${master.health - 1000}）`
    );
    check(
        healNumberElements().length === 1 && isHealNumber(healNumberElements()[0], "+248"),
        "施加当轮的回血同样显示绿色「+248」飘字（四舍五入）"
    );

    const heals = [];
    for (let r = 1; r <= 8; r++) {
        setRound(r);
        const before = master.health;
        runRoundRules({ animateLifeMarks: false });
        heals.push(master.health - before);
    }
    const healedRounds = heals.filter((amount) => amount > 0).length;
    check(healedRounds === 5, `施加后第 1~5 轮再回复 5 次（实际 ${healedRounds} 次）`);
    check(
        heals.slice(0, 5).every((amount) => Math.abs(amount - expectedHeal) < 1e-6),
        "施加后的每一轮各回复 2.5% 生命值上限 + 60 点生命值"
    );
    check(
        heals.slice(5).every((amount) => amount === 0),
        "施加后第 6 轮起效果到期，不再回复"
    );
    check(
        Math.abs(master.health - (1000 + expectedHeal * 6)) < 1e-6,
        `持续期间共回复 6 次（3 回合的恰好 2 倍，合计 15% 上限 + 360）（实际 +${master.health - 1000}）`
    );

    const numbers = healNumberElements();
    check(
        numbers.length === 6 && numbers.every((element) => isHealNumber(element, "+248")),
        `6 次再生回复各显示一个绿色「+248」回血飘字（实际 ${numbers.length} 个）`
    );

    // 接近满血时，飘字取实际回复量
    resetBoard();
    clearHealNumbers();
    const capped = place(Team.Red, PieceType.Master, 4, 0);
    capped.health = capped.maxHealth.result - 100;
    regenCard.final(capped);
    check(
        Math.abs(capped.health - capped.maxHealth.result) < 1e-6,
        "再生回复不会超过生命值上限"
    );
    const cappedNumbers = healNumberElements();
    check(
        cappedNumbers.length === 1 && isHealNumber(cappedNumbers[0], "+100"),
        "再生回复接近满血时飘字为实际回复量「+100」"
    );

    clearHealNumbers();
    setRound(1);
    runRoundRules({ animateLifeMarks: false });
    check(healNumberElements().length === 0, "满血后的后续再生结算不再产生回血飘字");
}

out("\n=== 4. 虚弱药水：持续 5 回合（10 轮），攻击力 -40%、防御力 -50% ===");
{
    resetBoard();
    setRound(0);
    const target = place(Team.Black, PieceType.Pawn, 4, 5);
    target.attackDamage.area(0).base = 2000;
    target.defense.area(0).base = 800;

    const card = createActionCard("weaknessPotion");
    check(
        card.description === "持续 5 回合 - 选中棋子的攻击力降低 40%，防御力降低 50%",
        `虚弱药水卡面文案正确（实际：${card.description}）`
    );
    check(!card.description.includes("手") && !card.description.includes("半回合"), "卡面文案符合时间单位规范");

    card.final(target);
    const effect = target.statusEffects.find((e) => e.id === "weakness");
    check(
        effect !== undefined && effect.isNegative(),
        "目标获得负面状态效果「虚弱」"
    );
    check(
        effect !== undefined && effect.description.includes("40%") && effect.description.includes("50%"),
        `状态效果描述包含 40% 攻击与 50% 防御（实际：${effect?.description}）`
    );

    const activeRounds = [];
    for (let r = 0; r <= 11; r++) {
        setRound(r);
        const atk = target.attackDamage.result;
        const def = target.defense.result;
        if (Math.abs(atk - 1200) < 1e-6 && Math.abs(def - 400) < 1e-6) activeRounds.push(r);
    }
    check(
        JSON.stringify(activeRounds) === JSON.stringify([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
        `虚弱效果在第 0~9 轮生效，共 10 轮（5 回合，原 3 回合延长 2 回合）（实际生效轮：${activeRounds.join(",")}）`
    );

    setRound(0);
    check(
        Math.abs(target.attackDamage.result - 1200) < 1e-6,
        "持续期间攻击力降低 40%（2000 → 1200）"
    );
    check(
        Math.abs(target.defense.result - 400) < 1e-6,
        "持续期间防御力降低 50%（800 → 400）"
    );
    setRound(10);
    check(
        Math.abs(target.attackDamage.result - 2000) < 1e-6 && Math.abs(target.defense.result - 800) < 1e-6,
        "第 10 轮（第 5 回合结束后）攻击力与防御力恢复"
    );
}

if (failed > 0) {
    out(`\n❌ 药水自测失败 ${failed} 项`);
    process.exit(1);
}
out("\n✅ 药水自测全部通过");
process.exit(0);
