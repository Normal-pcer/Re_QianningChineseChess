/**
 * 「幻影」卡牌、「士」MeleeMedium 斜向击退与击退预测箭头自测。
 *
 * 覆盖：
 *   1. 幻影卡池（权重 1）、卡面文案规范与故事文本
 *   2. 幻影目标条件：上下左右相邻、非同一枚、己方、非空之隙半整数坐标
 *   3. 交换位置并结束本轮（轮次 +1、行动方切换）
 *   4. 两段选子交互：斜向/不相邻第二目标不可点，确认后交换并结束本轮
 *   5. 存档还原：交换并结束本轮后的位置与轮次可还原
 *   6. 士默认 MeleeMedium，支持沿斜向击退至多一格且实际攻击落点与预测一致
 *   7. 击退预测：零击退（被挡 / 免疫 / 击杀 / 空之隙）返回 null，非零击退落点正确
 *   8. UI 箭头：renderRepelArrow 与主选择器选中棋子后自动渲染带 .blink 的箭头，清理时一并移除
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-phantom");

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
    add(...names) {
        for (const name of names) this.names.add(name);
    }
    remove(...names) {
        for (const name of names) this.names.delete(name);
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
            dataset: {},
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
Position._calculateGameboardSize();
Position._calculateGameboardSize();
const { initGameModules } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { createActionCard, isOrthogonalAdjacent } = await import(moduleUrl("actionCard.js"));
const { listCardPoolIds } = await import(moduleUrl("cardLooting.js"));
const { getCardStory } = await import(moduleUrl("cardStory.js"));
const { setRound, getCurrentTeam } = await import(moduleUrl("round.js"));
const { world } = await import(moduleUrl("world.js"));
const {
    onPieceClick,
    setCurrentSelection,
    getCurrentSelection,
    mainSelection,
    resetMainSelection,
    renderRepelArrow,
} = await import(moduleUrl("selection.js"));
const { seed } = await import(moduleUrl("random.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const { predictAttackRepelPosition } = await import(moduleUrl("repelPreview.js"));
const { applyCrack } = await import(moduleUrl("crackSpace.js"));

const quiet = () => {
    console.log = () => {};
};
const out = (text) => process.stdout.write(text + "\n");

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

function resetBoard() {
    quiet();
    resetMainSelection();
    pieces.length = 0;
    TriggerManager.setTriggers([]);
    initGameModules();
    seed(20261225);
    setRound(0);
    setCurrentSelection(mainSelection);
}

function place(team, type, x, y) {
    const piece = spawnPiece(team, type, new Position(x, y, true));
    piece.maxHealth.multiplicationAreas[0].base = 100000;
    piece.health = 100000;
    piece.defense.multiplicationAreas[0].base = 0;
    return piece;
}

const posKeys = (list) => list.map((p) => `${p.x},${p.y}`).sort();

/* ------------------------------ 1. 卡池、文案与故事 ------------------------------ */

out("=== 1. 幻影卡池、文案规范与故事 ===");
{
    const card = createActionCard("phantom");
    check(card.name === "幻影" && card.id === "phantom", "卡牌名称与 id 正确");
    check(listCardPoolIds().includes("phantom"), "卡池包含 phantom");
    check(listCardPoolIds().length === 23, `卡池共 23 个条目（实际 ${listCardPoolIds().length}）`);
    check(
        card.description === "消耗一轮行动，交换两个选中的相邻己方棋子的位置。",
        `卡面短描述正确（实际：${card.description}）`
    );
    check(
        card.fullDescription !== null && card.fullDescription.includes("交换") && card.fullDescription.includes("空之隙"),
        `完整描述包含相邻交换与空之隙限制（实际：${card.fullDescription}）`
    );
    const story = getCardStory("phantom").text;
    check(
        story ===
            "曾有人宣称，世间之人看见的真相，不过是虚妄的幻影。\n不过，说出这话的人，最终也变成了一道幻影。",
        "故事文本与用户给定一致"
    );
    const allTexts = [card.description, card.fullDescription ?? "", story].join("\n");
    check(!allTexts.includes("手"), "游戏内文案不含「手」字");
    check(!allTexts.includes("半回合"), "游戏内文案不重复解释轮与半回合的关系");
}

/* ------------------------------ 2. 目标条件 ------------------------------ */

out("\n=== 2. 幻影目标条件（相邻、己方、非空之隙） ===");
resetBoard();
{
    const card = createActionCard("phantom");
    const a = place(Team.Red, PieceType.Chariot, 4, 0);
    const b = place(Team.Red, PieceType.Horse, 5, 0);
    const diag = place(Team.Red, PieceType.Guard, 3, 1);
    const far = place(Team.Red, PieceType.Pawn, 4, 2);
    const enemy = place(Team.Black, PieceType.Pawn, 5, 1);
    const voidPiece = place(Team.Red, PieceType.Horse, 6, 1);
    applyCrack(voidPiece);
    voidPiece.position = new Position(6.5, 1.5, true);

    check(isOrthogonalAdjacent(a, b) && !isOrthogonalAdjacent(a, diag), "上下左右相邻判定不含斜向");
    check(card.canTarget(a, b) === true, "上下左右相邻的两枚己方棋子可被选中");
    check(card.canTarget(a, diag) === false, "斜向相邻不可选");
    check(card.canTarget(a, far) === false, "间隔一格不可选");
    check(card.canTarget(a, a) === false, "同一枚棋子不能与自己交换");
    check(card.canTarget(a, enemy) === false, "敌方棋子不可选");
    check(card.canTarget(a, voidPiece) === false && card.canTarget(voidPiece, b) === false, "空之隙中的棋子无法选中");
}

/* ------------------------------ 3. 交换位置并结束本轮 ------------------------------ */

out("\n=== 3. 交换位置并消耗一轮行动 ===");
resetBoard();
{
    const card = createActionCard("phantom");
    const a = place(Team.Red, PieceType.Horse, 1, 2);
    const b = place(Team.Red, PieceType.Gun, 1, 3);
    const roundBefore = world.round;
    const teamBefore = getCurrentTeam();
    card.applyTarget(a, b);
    check(
        a.position.x === 1 && a.position.y === 3 && b.position.x === 1 && b.position.y === 2,
        "两枚棋子位置已互换"
    );
    check(world.round === roundBefore + 1, `结算后消耗一轮行动（round ${roundBefore} → ${world.round}）`);
    check(getCurrentTeam() !== teamBefore, "行动方随轮次推进切换");
}

/* ------------------------------ 4. 两段选子交互 ------------------------------ */

out("\n=== 4. 两段选子交互 ===");
resetBoard();
{
    const card = createActionCard("phantom");
    const a = place(Team.Red, PieceType.Horse, 2, 2);
    const diag = place(Team.Red, PieceType.Guard, 3, 3);
    const b = place(Team.Red, PieceType.Gun, 2, 3);
    setCurrentSelection(mainSelection);
    card.apply();
    check(getCurrentSelection() !== mainSelection, "使用幻影后进入选目标阶段");
    check(onPieceClick(a) === true, "第一枚己方棋子可选中");
    onPieceClick(diag);
    check(
        getCurrentSelection() === mainSelection && a.position.y === 2 && diag.position.y === 3,
        "斜向相邻的棋子不能作为第二目标（误点触发取消选牌且不交换位置）"
    );
    const card2 = createActionCard("phantom");
    card2.apply();
    check(onPieceClick(a) === true, "重新施放后第一枚己方棋子可选中");
    const roundBefore = world.round;
    check(onPieceClick(b) === true, "上下左右相邻的第二目标可选中并完成结算");
    check(a.position.y === 3 && b.position.y === 2, "交互选子后位置交换正确");
    check(world.round === roundBefore + 1, "交互结算后结束本轮");
    setCurrentSelection(mainSelection);
}

/* ------------------------------ 5. 存档还原 ------------------------------ */

out("\n=== 5. 存档还原 ===");
resetBoard();
clearSaves();
{
    const card = createActionCard("phantom");
    const a = place(Team.Red, PieceType.Horse, 0, 1);
    const b = place(Team.Red, PieceType.Gun, 0, 2);
    const aId = a.id;
    const bId = b.id;
    card.final(a, b);
    const savedRound = world.round;
    storeSave();
    a.position = new Position(7, 7, true);
    b.position = new Position(6, 6, true);
    loadSave();
    const loadedA = pieces.find((p) => p.id === aId);
    const loadedB = pieces.find((p) => p.id === bId);
    check(
        Boolean(loadedA && loadedB) &&
            loadedA.position.x === 0 && loadedA.position.y === 2 &&
            loadedB.position.x === 0 && loadedB.position.y === 1,
        "读档后两枚棋子保持交换后的位置"
    );
    check(world.round === savedRound, "读档后轮次保持一致");
}

/* ------------------------------ 6. 士 MeleeMedium 斜向击退 ------------------------------ */

out("\n=== 6. 士 MeleeMedium 与斜向击退 ===");
resetBoard();
{
    const guard = place(Team.Red, PieceType.Guard, 4, 0);
    const enemy = place(Team.Black, PieceType.Pawn, 3, 1);
    check(guard.damageType === DamageType.MeleeMedium, "士默认伤害类型为 MeleeMedium");

    // 寻找一个斜向击退判定成功（落点为 (2,2)）的种子
    let foundSeed = -1;
    for (let s = 1; s <= 80; s++) {
        seed(s);
        const dest = predictAttackRepelPosition(guard, enemy);
        if (dest !== null) {
            foundSeed = s;
            break;
        }
    }
    check(foundSeed > 0, `找到斜向击退判定成功的固定种子（seed=${foundSeed}）`);
    if (foundSeed > 0) {
        const predicted = predictAttackRepelPosition(guard, enemy);
        check(
            predicted !== null && predicted.x === 2 && predicted.y === 2,
            `士斜向攻击将目标沿斜向击退 1 格：${predicted ? `(${predicted.x},${predicted.y})` : "null"}，期望 (2,2)`
        );
        const attacked = guard.attack(enemy);
        check(
            attacked && enemy.position.x === 2 && enemy.position.y === 2,
            `实际攻击后目标位置与预测完全一致（实际 (${enemy.position.x},${enemy.position.y})）`
        );
    }
}

/* ------------------------------ 7. 击退预测的边界条件 ------------------------------ */

out("\n=== 7. 击退预测口径 ===");
resetBoard();
{
    seed(1);
    const guard = place(Team.Red, PieceType.Guard, 4, 0);
    const enemy = place(Team.Black, PieceType.Pawn, 3, 1);
    // 扫种子找到正常有击退的场景做对照
    let nonNullDest = null;
    for (let s = 1; s <= 80 && nonNullDest === null; s++) {
        seed(s);
        nonNullDest = predictAttackRepelPosition(guard, enemy);
    }
    check(nonNullDest !== null, "存在非零击退时返回击退落点");

    // 本击会击杀目标 → null
    const oldHealth = enemy.health;
    enemy.health = 1;
    check(predictAttackRepelPosition(guard, enemy) === null, "本击可击杀目标时不显示击退箭头");
    enemy.health = oldHealth;

    // 身后被棋子堵死 → 击退距离 0 → null
    place(Team.Black, PieceType.Pawn, nonNullDest.x, nonNullDest.y);
    check(predictAttackRepelPosition(guard, enemy) === null, "击退方向被棋子挡住（位移 0 格）时不显示箭头");

    // 空之隙目标不受击退 → null
    enemy.position = new Position(2.5, 2.5, true);
    check(predictAttackRepelPosition(guard, enemy) === null, "空之隙中的目标不受击退，不显示箭头");
    enemy.position = new Position(3, 1, true);

    // 重量无穷大（免疫击退）→ null
    const bell = createActionCard("withBellAndTripod");
    bell.final(enemy);
    check(predictAttackRepelPosition(guard, enemy) === null, "重量免疫击退时不显示箭头");
}

/* ------------------------------ 8. UI 箭头渲染与清理 ------------------------------ */

out("\n=== 8. 击退箭头 DOM 渲染与主选择器集成 ===");
resetBoard();
{
    const hiPos = document.getElementById("highlight-positions");
    const guard = place(Team.Red, PieceType.Guard, 4, 1);
    const target = place(Team.Black, PieceType.Pawn, 3, 2);
    // 扫种子确保当前 setup 下一定有击退
    let found = null;
    for (let s = 1; s <= 80 && found === null; s++) {
        seed(s);
        found = predictAttackRepelPosition(guard, target);
    }
    check(found !== null, "测试场景存在可预测的斜向击退");

    const single = renderRepelArrow(guard, target);
    check(
        single !== null &&
            single.classList.contains("repel-arrow") &&
            single.classList.contains("blink") &&
            Number(single.dataset.fromGridX) === 3 &&
            Number(single.dataset.fromGridY) === 2 &&
            Number(single.dataset.toGridX) === found.x &&
            Number(single.dataset.toGridY) === found.y &&
            single.style.width !== "" &&
            single.style.transform.includes("rotate"),
        "renderRepelArrow 生成带 .blink 的箭头并指向预测落点"
    );
    resetMainSelection();
    check(hiPos.children.length === 0, "cleanMainSelection 清空所有高亮与箭头");

    // 主选择器选中士 → 自动出现指向 (3,2) 敌兵的击退箭头
    setCurrentSelection(mainSelection);
    quiet();
    const clicked = onPieceClick(guard);
    const arrows = hiPos.children.filter((child) => child.classList.contains("repel-arrow"));
    const dots = hiPos.children.filter((child) => child.classList.contains("highlight-position"));
    check(clicked === true && arrows.length >= 1 && dots.length >= 1, `选中己方士后同时出现高亮点与击退箭头（箭头 ${arrows.length}，高亮点 ${dots.length}）`);
    check(
        arrows.some((a) => Number(a.dataset.fromGridX) === 3 && Number(a.dataset.fromGridY) === 2),
        "箭头起点位于被击退棋子的原位置 (3,2)"
    );
    resetMainSelection();
    check(hiPos.children.length === 0, "取消/重置选择后击退箭头被清理");
}

out("\n=== 8b. MeleeLow（帅、兵）等非击退伤害不显示箭头 ===");
for (const seedVal of [1, 7, 42, 2027]) {
    resetBoard();
    seed(seedVal);
    setRound(0);
    const hiPos = document.getElementById("highlight-positions");
    const master = place(Team.Red, PieceType.Master, 4, 0);
    const pawn = place(Team.Red, PieceType.Pawn, 0, 3);
    const targetA = place(Team.Black, PieceType.Pawn, 4, 1);
    const targetB = place(Team.Black, PieceType.Pawn, 0, 4);

    check(master.damageType === DamageType.MeleeLow && pawn.damageType === DamageType.MeleeLow, "帅与兵默认伤害类型均为 MeleeLow");
    check(
        predictAttackRepelPosition(master, targetA) === null && renderRepelArrow(master, targetA) === null,
        `帅（MeleeLow）不产生击退预测箭头（种子 ${seedVal}）`
    );
    check(
        predictAttackRepelPosition(pawn, targetB) === null && renderRepelArrow(pawn, targetB) === null,
        `兵（MeleeLow）不产生击退预测箭头（种子 ${seedVal}）`
    );

    setCurrentSelection(mainSelection);
    quiet();
    onPieceClick(master);
    const masterArrows = hiPos.children.filter((child) => child.classList.contains("repel-arrow"));
    check(masterArrows.length === 0, `选中帅后可攻击目标有高亮但不渲染击退箭头（实际 ${masterArrows.length} 个）`);
    resetMainSelection();

    setCurrentSelection(mainSelection);
    quiet();
    onPieceClick(pawn);
    const pawnArrows = hiPos.children.filter((child) => child.classList.contains("repel-arrow"));
    check(pawnArrows.length === 0, `选中兵后可攻击目标有高亮但不渲染击退箭头（实际 ${pawnArrows.length} 个）`);
    resetMainSelection();

    // 伤害类型本身不产生击退时，即使攻击者换了面板数据也不画箭头
    pawn.damageType = DamageType.Magic;
    check(predictAttackRepelPosition(pawn, targetB) === null, "Magic 伤害类型不显示击退箭头");
}

out(`\n${failed === 0 ? "全部通过" : `${failed} 条失败`}`);
process.exit(failed === 0 ? 0 : 1);
