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
const { setRound, round } = await import(moduleUrl("round.js"));
const {
    onPieceClick,
    setCurrentSelection,
    getCurrentSelection,
    mainSelection,
} = await import(moduleUrl("selection.js"));
const { seed } = await import(moduleUrl("random.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const {
    StrengthEffectTemplate,
    WeaknessEffectTemplate,
    PotionEffectTemplate,
} = await import(moduleUrl("effectTemplate.js"));
const { applyCrack } = await import(moduleUrl("crackSpace.js"));
const { applyDevour } = await import(moduleUrl("blight.js"));
const { addMarks } = await import(moduleUrl("lifeMark.js"));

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

function place(team, type, x, y) {
    const piece = spawnPiece(team, type, new Position(x, y, true));
    piece.maxHealth.multiplicationAreas[0].base = 100000;
    piece.health = 100000;
    piece.defense.multiplicationAreas[0].base = 0;
    return piece;
}

const effectIds = (piece) => piece.statusEffects.map((effect) => effect.id).sort();

/* ------------------------- 1. 卡池与目标校验 ------------------------- */

out("=== 1. 卡池、卡面与目标校验 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    check(listCardPoolIds().includes("grafting"), "「移花接木」已加入常规卡池");
    check(card.name === "移花接木", "卡牌名称为「移花接木」");
    check(
        card.description ===
            "选择两枚己方棋子 - 交换二者的状态效果，并令其负面效果的持续时间减少 1~3 轮。",
        "卡面短描述一致"
    );
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    const enemy = place(Team.Black, PieceType.Pawn, 0, 1);
    const dead = place(Team.Red, PieceType.Pawn, 2, 0);
    dead.dead = true;
    check(card.canTarget(a, b) === true, "两枚不同的存活己方棋子可选");
    check(card.canTarget(a, a) === false, "不能选择两枚相同棋子");
    check(card.canTarget(a, enemy) === false, "不能选择敌方棋子");
    check(card.canTarget(enemy, a) === false, "第一目标为敌方时不可选");
    check(card.canTarget(a, dead) === false, "不能选择阵亡棋子");
    check(card.canTarget(a, null) === false, "缺少第二目标时不可用");
}

/* ------------------------- 2. 交换与负面缩短 ------------------------- */

out("\n=== 2. 交换状态效果、迁移修饰器并缩短负面效果 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    new StrengthEffectTemplate().apply(a, 1, 6); // 6 轮
    new WeaknessEffectTemplate().apply(b, 1, 6);
    const strengthExpire = a.statusEffects.find((e) => e.id === "strength").expire;
    const weaknessExpire = b.statusEffects.find((e) => e.id === "weakness").expire;
    near(a.attackDamage.result, 1250 * 1.15, 1e-6, "交换前 A 拥有力量加成");
    near(b.attackDamage.result, 2750 * 0.6, 1e-6, "交换前 B 拥有虚弱减益");

    card.final(a, b);

    check(effectIds(a).join(",") === "weakness", "交换后 A 只剩「虚弱」");
    check(effectIds(b).join(",") === "strength", "交换后 B 只剩「力量」");
    near(a.attackDamage.result, 1250 * 0.6, 1e-6, "A 的攻击力改为虚弱后的数值");
    near(b.attackDamage.result, 2750 * 1.15, 1e-6, "B 的攻击力改为力量加成后的数值");
    const weaknessAfter = a.statusEffects[0];
    const strengthAfter = b.statusEffects[0];
    const reduction = weaknessExpire - weaknessAfter.expire;
    check(reduction >= 1 && reduction <= 3, `负面效果持续时间减少 1~3 轮（实际 ${reduction}）`);
    check(strengthAfter.expire === strengthExpire, "增益效果持续时间不变");
    check(
        a.attackDamage.multiplicationAreas.every((area) =>
            area.modifiers.every((modifier) => !strengthAfter.relatedModifiers.includes(modifier))
        ),
        "A 的乘区里不再残留力量修饰器"
    );
    check(
        b.attackDamage.multiplicationAreas.some((area) =>
            strengthAfter.relatedModifiers.some((modifier) => area.modifiers.includes(modifier))
        ),
        "力量修饰器已挂到 B 的攻击力乘区"
    );
}

/* ------------------------- 3. 触发器改绑 ------------------------- */

out("\n=== 3. 一次性 / 触发型效果随持有者迁移 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Gun, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    createActionCard("highGun").final(a);
    check(effectIds(a).join(",") === "highGun", "高射炮先挂在 A 身上");
    card.final(a, b);
    check(effectIds(b).join(",") === "highGun", "高射炮交换到 B");
    check(effectIds(a).length === 0, "A 不再持有高射炮");
    const highGunTrigger = TriggerManager.triggers.find(
        (trigger) => trigger.effect && trigger.effect.id === "highGun"
    );
    check(Boolean(highGunTrigger) && highGunTrigger.piece === b, "高射炮结束触发器改绑到 B");
    check(a.attackingTargetsCallback.area(0).modifiers.length === 0, "A 的攻击范围乘区已清空");
    check(
        b.attackingTargetsCallback.area(0).modifiers.some((modifier) =>
            b.statusEffects[0].relatedModifiers.includes(modifier)
        ),
        "B 的攻击范围乘区挂上了高射炮修饰器"
    );
}
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    createActionCard("determinedResistance").final(a);
    near(a.criticalRate.result, 0.3, 1e-9, "决意流搏先给 A +20% 暴击率");
    card.final(a, b);
    near(a.criticalRate.result, 0.1, 1e-9, "交换后 A 的暴击率还原");
    near(b.criticalRate.result, 0.3, 1e-9, "交换后 B 获得 +20% 暴击率");
    const drTrigger = TriggerManager.triggers.find(
        (trigger) => trigger.effect && trigger.effect.id === "determinedResistance"
    );
    check(Boolean(drTrigger) && drTrigger.piece === b, "决意流搏触发器改绑到 B");
}

/* ------------------------- 4. 特殊效果例外 ------------------------- */

out("\n=== 4. 裂空 / 逆时留原处，将帅不获得噬生 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    applyCrack(a, 3);
    new StrengthEffectTemplate().apply(b, 1, 6);
    card.final(a, b);
    check(effectIds(a).join(",") === "crack,strength", "裂空留在 A，B 的力量移到 A");
    check(effectIds(b).length === 0, "B 不会得到裂空");
}
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Master, 4, 0);
    applyDevour(a, 1, 3);
    new StrengthEffectTemplate().apply(b, 1, 6);
    card.final(a, b);
    check(effectIds(a).join(",") === "devour,strength", "噬生留在 A，将帅的力量移到 A");
    check(!effectIds(b).includes("devour"), "将/帅不会因交换获得噬生");
}
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    addMarks(a, "life", 2);
    new WeaknessEffectTemplate().apply(b, 1, 6);
    card.final(a, b);
    check(
        effectIds(a).join(",") === "lifeMark,weakness",
        "印记留在 A，B 的虚弱移到 A"
    );
    check(effectIds(b).length === 0, "B 不会得到印记");
}

/* ------------------------- 5. 持续伤害随持有者走 ------------------------- */

out("\n=== 5. 持续效果随效果对象迁移到新持有者 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    new PotionEffectTemplate().apply(a, 1, 6);
    check(effectIds(a).join(",") === "potion", "剧毒先挂在 A 上");
    card.final(a, b);
    check(effectIds(a).length === 0 && effectIds(b).join(",") === "potion", "剧毒交换到 B");
    const poison = b.statusEffects[0];
    const started = round;
    const expire = poison.expire;
    check(expire - started + 1 >= 3 && expire - started + 1 <= 5, "剧毒剩余持续时间缩短 1~3 轮");
    const healthBefore = b.health;
    poison.runContinuedAction(b);
    check(b.health < healthBefore && a.health === 100000, "剧毒结算伤害落在新持有者 B 身上");
}

/* ------------------------- 6. 短负面效果直接被缩短至失效 ------------------------- */

out("\n=== 6. 不足 1 轮的负面效果缩短后立即失效 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    new WeaknessEffectTemplate().apply(a, 1, 1); // 仅剩 1 轮
    card.final(a, b);
    check(effectIds(a).length === 0 && effectIds(b).length === 0, "交换后减至 0 轮的虚弱被移除");
    near(a.attackDamage.result, 1250, 1e-6, "A 攻击力恢复基础值");
    near(b.attackDamage.result, 2750, 1e-6, "B 攻击力恢复基础值");
}

/* ------------------------- 7. 存档还原 ------------------------- */

out("\n=== 7. 存档 / 读档能还原交换结果与改绑触发器 ===");
resetBoard();
clearSaves();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Gun, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    const aId = a.id;
    const bId = b.id;
    new StrengthEffectTemplate().apply(a, 1, 6);
    new WeaknessEffectTemplate().apply(b, 1, 6);
    createActionCard("highGun").final(a);
    card.final(a, b);
    const weaknessExpire = a.statusEffects.find((e) => e.id === "weakness").expire;
    storeSave();

    // 破坏现场
    for (const p of [a, b]) {
        p.statusEffects.forEach((effect) => effect.disable());
        p.statusEffects = [];
    }
    check(effectIds(a).length === 0 && effectIds(b).length === 0, "读档前已清空状态效果");

    loadSave();
    const loadedA = pieces.find((p) => p.id === aId);
    const loadedB = pieces.find((p) => p.id === bId);
    check(Boolean(loadedA && loadedB), "读档后找到原棋子");
    check(effectIds(loadedA).join(",") === "weakness", "读档后 A 仍持有虚弱");
    check(effectIds(loadedB).join(",") === "highGun,strength", "读档后 B 仍持有力量与高射炮");
    check(
        loadedA.statusEffects[0].expire === weaknessExpire,
        "读档后缩短后的持续时间保持一致"
    );
    near(loadedA.attackDamage.result, 2250 * 0.6, 1e-6, "读档后 A 攻击力保持虚弱后的数值");
    near(loadedB.attackDamage.result, 2750 * 1.15, 1e-6, "读档后 B 攻击力保持力量加成");
    const loadedTrigger = TriggerManager.triggers.find(
        (trigger) => trigger.effect && trigger.effect.id === "highGun"
    );
    check(
        Boolean(loadedTrigger) && loadedTrigger.piece === loadedB,
        "读档后高射炮触发器仍指向 B"
    );
}

/* ------------------------- 8. 两段选子流程 ------------------------- */

out("\n=== 8. 依次点击两枚己方棋子完成施放 ===");
resetBoard();
{
    const card = createActionCard("grafting");
    const a = place(Team.Red, PieceType.Pawn, 0, 0);
    const b = place(Team.Red, PieceType.Horse, 1, 0);
    new StrengthEffectTemplate().apply(a, 1, 6);
    setCurrentSelection(mainSelection);
    card.apply();
    check(getCurrentSelection() !== mainSelection, "使用卡牌后进入选目标阶段");
    check(onPieceClick(a) === true, "第一次点击己方棋子被接受");
    check(getCurrentSelection() !== mainSelection, "第一枚选完后仍等待第二枚");
    check(a.selected === true, "第一枚棋子保持选中高亮");
    check(onPieceClick(b) === true, "第二次点击另一枚己方棋子被接受");
    check(effectIds(b).join(",") === "strength", "两枚选完后力量交换到 B");
    check(effectIds(a).length === 0, "A 的状态效果已清空");
    check(a.selected === false && b.selected === false, "结算后清除两枚棋子的选中高亮");
    setCurrentSelection(mainSelection);
}

/* ------------------------- 结果 ------------------------- */

out(`\n${failed === 0 ? "全部通过" : `${failed} 条失败`}`);
process.exit(failed === 0 ? 0 : 1);
