/**
 * 「马踏连营」自测。
 *
 * 覆盖：
 *   1. 卡池、卡面与目标校验（己方「马」、不可重复施加、与「一马平川」互斥）
 *   2. 下一次攻击命中所有合法攻击目标：每份为 50% 攻击力的伤害、独立结算暴击与浮动、
 *      类型与击退为近战中（「轻击」仅为卡面表述）、全部视为马自己带来的攻击；
 *      八个目标以马移动前的位置确定
 *   2b. 马攻击后的位置按所选主目标单独攻击的前压逻辑：击杀占位、未击退时前压最近空格
 *   3. 一次性消耗：攻击后效果失效，下一击恢复普通单体重击
 *   4. 与「一马平川」不可叠加：任一方已存在时另一张卡不可选目标且不生效
 *   5. 生之印随被攻击转移给马（验证伤害归属为马）
 *   6. 存档 / 读档还原效果、触发器与攻击策略
 *   7. 选子流程：点击己方马即施加效果
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-cavalryraid");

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


const { DamageType } = await import(moduleUrl("damageType.js"));
const { fixedRandom } = await import(moduleUrl("random.js"));
const { registerDamageAppliedHook } = await import(moduleUrl("damageEvents.js"));
const { damageFloatLimit } = await import(moduleUrl("piece.js"));
const { LifeMarkTrigger } = await import(moduleUrl("lifeMark.js"));

/** 与选子器一致的合法攻击目标：攻击范围内、存活的敌方棋子。 */
const legalTargetsOf = (piece) =>
    piece.attackTargets
        .map((position) => position.exactOwner)
        .filter((target) => target !== null && !target.dead && target.team !== piece.team);

const activeEffectIds = (piece) =>
    piece.statusEffects.filter((effect) => effect.available).map((effect) => effect.id).sort();

const damageLog = [];
registerDamageAppliedHook(({ target, damage }) => {
    damageLog.push({
        target,
        targetId: target.id,
        sourceId: damage.source?.id ?? null,
        sourceTeam: damage.source?.team ?? null,
        sourceIsHorse: false,
        originId: damage.origin?.id ?? null,
        type: damage.type,
        isAttack: damage.isAttack,
        isCritical: damage.isCritical,
        amount: damage.amount,
    });
});

/* ------------------------- 1. 卡池与目标校验 ------------------------- */

out("=== 1. 卡池、卡面与目标校验 ===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    check(listCardPoolIds().includes("cavalryRaid"), "「马踏连营」已加入常规卡池");
    check(card.name === "马踏连营", "卡牌名称为「马踏连营」");
    check(
        card.description === "选中的「马」下一次攻击会对所有合法的攻击目标造成轻击。",
        "卡面短描述一致"
    );
    check(
        card.fullDescription !== null &&
            card.fullDescription.includes("攻击力等同于当前棋子攻击力的一半") &&
            card.fullDescription.includes("分别结算暴击等效果") &&
            card.fullDescription.includes("本效果不可以和「一马平川」叠加"),
        "完整描述包含关键规则"
    );
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const pawn = place(Team.Red, PieceType.Pawn, 3, 3);
    const enemyHorse = place(Team.Black, PieceType.Horse, 0, 0);
    check(card.canTarget(horse) === true, "存活的己方「马」可选");
    check(card.canTarget(pawn) === false, "己方非「马」不可选");
    check(card.canTarget(enemyHorse) === false, "敌方「马」不可选");
    check(card.canTarget(null) === false, "缺少目标时不可用");
    horse.dead = true;
    check(card.canTarget(horse) === false, "阵亡的「马」不可选");
}

/* ------------------------- 2. 一击命中全部合法攻击目标 ------------------------- */

out("\n=== 2. 下一次攻击命中全部合法攻击目标（卡面「轻击」· 近战中结算 · 独立暴击）===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    // 马在 (4,4) 的八个日字落点各放一枚敌方棋子
    const targets = [
        place(Team.Black, PieceType.Pawn, 5, 6), // 主目标（+1,+2）
        place(Team.Black, PieceType.Pawn, 6, 5), // (+2,+1)
        place(Team.Black, PieceType.Pawn, 6, 3), // (+2,-1)
        place(Team.Black, PieceType.Pawn, 5, 2), // (+1,-2)
        place(Team.Black, PieceType.Pawn, 3, 2), // (-1,-2)
        place(Team.Black, PieceType.Pawn, 2, 3), // (-2,-1)
        place(Team.Black, PieceType.Pawn, 2, 5), // (-2,+1)
        place(Team.Black, PieceType.Pawn, 3, 6), // (-1,+2)
    ];
    const late = place(Team.Black, PieceType.Pawn, 3, 5); // 马前压后才落入攻击范围
    const ally = place(Team.Red, PieceType.Pawn, 0, 0);
    for (const target of targets) target.weight.multiplicationAreas[0].base = 0;
    targets[1].weight.multiplicationAreas[0].base = 1000; // 重量 ≥1000 免疫击退

    check(
        legalTargetsOf(horse).length === 8,
        `马的合法攻击目标恰为 8 枚（实际 ${legalTargetsOf(horse).length}）`
    );

    card.final(horse);
    check(activeEffectIds(horse).includes("cavalryRaid"), "施加「马踏连营」状态效果");
    check(
        TriggerManager.triggers.some((trigger) => trigger.effect?.id === "cavalryRaid" && trigger.piece === horse),
        "已挂上一次性结束触发器"
    );

    const horsePosBefore = horse.position.toString();
    const positionsBefore = targets.map((target) => target.position.toString());
    const healthBefore = [...targets, late, ally].map((target) => target.health);
    damageLog.length = 0;

    const success = horse.attack(targets[0]);
    check(success === true, "攻击成功结算");
    check(damageLog.length === 8, `共结算 8 份伤害（实际 ${damageLog.length}）`);

    for (const [index, target] of targets.entries()) {
        const label = `t${index + 1}`;
        const entry = damageLog.find((item) => item.targetId === target.id);
        check(Boolean(entry), `${label} 受到伤害`);
        if (!entry) continue;
        check(entry.type === DamageType.MeleeMedium, `${label} 类型为近战中（不是近战低）`);
        check(entry.isAttack === true, `${label} 伤害视为攻击`);
        check(entry.originId === horse.id, `${label} 伤害归属于选中的马`);
        check(entry.sourceTeam === Team.Red, `${label} 伤害来源阵营为红方`);
        if (index === 0) {
            check(entry.sourceId === horse.id, "主目标由马本体作为 source（可正常击杀占位）");
        } else {
            check(entry.sourceId !== horse.id, `${label} 由虚拟棋子代作 source，避免误移动马`);
        }

        // 独立结算暴击与浮动：每份伤害都按马对应该目标的随机值单独掷骰
        const posBefore = positionsBefore[index];
        const expectedCrit =
            fixedRandom("criticalCheck", round, horsePosBefore, posBefore) < horse.criticalRate.result;
        check(entry.isCritical === expectedCrit, `${label} 暴击独立判定`);
        const critFactor = expectedCrit ? 1 + horse.criticalDamage.result : 1;
        const float =
            fixedRandom("damageFloat", round, horsePosBefore, posBefore) * damageFloatLimit * 2 +
            (1 - damageFloatLimit);
        const expectedAmount = horse.attackDamage.result * 0.5 * critFactor * float;
        near(entry.amount, expectedAmount, 1e-6, `${label} 伤害 = 攻击力一半 × 暴击 × 浮动`);
        near(target.health, healthBefore[index] - entry.amount, 1e-6, `${label} 实际扣血一致`);
    }

    // 击退与常规近战中一致：重量 0 必被推 1 格，重量 ≥1000 免疫
    const expectedPositions = [
        [5, 7],
        [6, 5],
        [7, 3],
        [5, 1],
        [3, 1],
        [1, 3],
        [1, 5],
        [3, 7],
    ];
    for (const [index, target] of targets.entries()) {
        const [x, y] = expectedPositions[index];
        check(
            target.position.x === x && target.position.y === y,
            `t${index + 1} 击退符合近战中逻辑（实际 (${target.position.x}, ${target.position.y})，期望 (${x}, ${y})）`
        );
    }
    check(
        targets[1].position.x === 6 && targets[1].position.y === 5,
        "重量 ≥1000 的目标免疫击退，留在原地"
    );
    check(
        horse.position.x === 5 && horse.position.y === 6,
        `马按主目标单独攻击的前压逻辑移动（实际 (${horse.position.x}, ${horse.position.y})，期望 (5, 6)）`
    );
    check(late.health === healthBefore[8], "马移动前不在攻击范围内的棋子不受伤害");
    check(legalTargetsOf(horse).some((target) => target === late), "该棋子在马移动后确实已落入攻击范围");
    check(ally.health === healthBefore[9], "己方棋子不受伤害");
}

/* ------------------------- 2b. 主目标结算决定马的位置 ------------------------- */

out("\n=== 2b. 马的位置按主目标单独攻击的前压逻辑（击杀占位 / 未击退时前压）===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const main = place(Team.Black, PieceType.Pawn, 5, 6);
    const outer = place(Team.Black, PieceType.Pawn, 6, 5);
    main.health = 1; // 一击必杀
    card.final(horse);
    damageLog.length = 0;
    check(horse.attack(main) === true, "主目标可被攻击");
    check(main.dead === true, "主目标被击杀");
    check(outer.health < 100000, "外围目标同时受伤");
    check(
        horse.position.x === 5 && horse.position.y === 6,
        `击杀主目标后马占据其原格（实际 (${horse.position.x}, ${horse.position.y})，期望 (5, 6)）`
    );
}
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const main = place(Team.Black, PieceType.Pawn, 5, 6);
    const outer = place(Team.Black, PieceType.Pawn, 6, 5);
    main.weight.multiplicationAreas[0].base = 1000; // 免疫击退，留在原位
    card.final(horse);
    damageLog.length = 0;
    check(horse.attack(main) === true, "主目标可被攻击");
    check(main.position.x === 5 && main.position.y === 6, "免疫击退的主目标留在原地");
    check(outer.health < 100000, "外围目标同时受伤");
    check(
        horse.position.x === 4 && horse.position.y === 5,
        `主目标未被击退时马按前压逻辑前进到最近空格（实际 (${horse.position.x}, ${horse.position.y})，期望 (4, 5)）`
    );
}

/* ------------------------- 3. 一次性消耗，下一击恢复普通攻击 ------------------------- */

out("\n=== 3. 一次性消耗：下一击恢复普通单体重击 ===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const t1 = place(Team.Black, PieceType.Pawn, 5, 6); // 主目标
    const t2 = place(Team.Black, PieceType.Pawn, 6, 3);
    const late = place(Team.Black, PieceType.Pawn, 3, 5); // 马前压到 (5,6) 后才可攻击
    t1.weight.multiplicationAreas[0].base = 0; // 确保主目标被击退、马前压到 (5,6)

    card.final(horse);
    damageLog.length = 0;
    horse.attack(t1);
    check(damageLog.length === 2, "第一击命中马原位可攻击的 2 个目标");
    check(
        horse.position.x === 5 && horse.position.y === 6,
        "第一击后马前压到主目标原位"
    );
    horse.draw();
    check(!activeEffectIds(horse).includes("cavalryRaid"), "攻击后「马踏连营」已消耗失效");
    check(
        horse.attackActionCallbackProvider.area(0).modifiers.every(
            (modifier) => !modifier.enabled
        ),
        "攻击策略替换修饰器已禁用"
    );

    const t1HealthAfterFirst = t1.health;
    const t2HealthAfterFirst = t2.health;
    const lateHealthBefore = late.health;
    const horsePos = horse.position.toString();
    const latePos = late.position.toString();
    damageLog.length = 0;
    const success = horse.attack(late);
    check(success === true, "第二击（对前压后才可攻击的目标）正常结算");
    check(damageLog.length === 1, "第二击只命中选中的单个目标");
    check(t1.health === t1HealthAfterFirst && t2.health === t2HealthAfterFirst, "其余目标不再掉血");
    const entry = damageLog[0];
    if (entry) {
        check(entry.type === DamageType.MeleeMedium, "恢复马原本的近战中伤害类型");
        const expectedCrit =
            fixedRandom("criticalCheck", round, horsePos, latePos) < horse.criticalRate.result;
        const critFactor = expectedCrit ? 1 + horse.criticalDamage.result : 1;
        const float =
            fixedRandom("damageFloat", round, horsePos, latePos) * damageFloatLimit * 2 +
            (1 - damageFloatLimit);
        near(entry.amount, horse.attackDamage.result * critFactor * float, 1e-6, "恢复满额攻击力");
        near(late.health, lateHealthBefore - entry.amount, 1e-6, "目标扣血一致");
    }
}

/* ------------------------- 4. 与「一马平川」不可叠加 ------------------------- */

out("\n=== 4. 与「一马平川」互斥，不可叠加 ===");
resetBoard();
{
    const raid = createActionCard("cavalryRaid");
    const limitless = createActionCard("limitlessHorse");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const blocker = place(Team.Red, PieceType.Pawn, 4, 5); // 蹩住 (+1,+2) 的马腿
    const blockedTarget = place(Team.Black, PieceType.Pawn, 5, 6);
    const openTarget = place(Team.Black, PieceType.Pawn, 6, 5);
    void blocker;
    void blockedTarget;

    check(legalTargetsOf(horse).length === 1, "常规状态下 (5,6) 被蹩马腿、不可攻击");

    limitless.final(horse);
    check(activeEffectIds(horse).includes("limitlessHorse"), "先施加「一马平川」");
    check(legalTargetsOf(horse).length === 2, "一马平川下 (5,6) 变得可攻击");
    check(raid.canTarget(horse) === false, "已有「一马平川」的马不可成为「马踏连营」目标");
    raid.final(horse);
    check(!activeEffectIds(horse).includes("cavalryRaid"), "直接结算也不会叠加「马踏连营」");
    check(activeEffectIds(horse).join(",") === "limitlessHorse", "原有的「一马平川」保留");
}
resetBoard();
{
    const raid = createActionCard("cavalryRaid");
    const limitless = createActionCard("limitlessHorse");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const blocker = place(Team.Red, PieceType.Pawn, 4, 5);
    const blockedTarget = place(Team.Black, PieceType.Pawn, 5, 6);
    const openTarget = place(Team.Black, PieceType.Pawn, 6, 5);
    void blocker;

    raid.final(horse);
    check(activeEffectIds(horse).includes("cavalryRaid"), "先施加「马踏连营」");
    check(limitless.canTarget(horse) === false, "已有「马踏连营」的马不可成为「一马平川」目标");
    limitless.final(horse);
    check(!activeEffectIds(horse).includes("limitlessHorse"), "直接结算也不会叠加「一马平川」");
    check(activeEffectIds(horse).join(",") === "cavalryRaid", "原有的「马踏连营」保留");
    check(legalTargetsOf(horse).length === 1, "蹩马腿仍然生效，合法目标仍只有 1 个");

    damageLog.length = 0;
    horse.attack(openTarget);
    check(damageLog.length === 1, "只命中未被蹩腿的那一个合法目标");
    check(blockedTarget.health === 100000, "被蹩马腿的敌方棋子不在合法目标内，不受伤害");
    check(activeEffectIds(horse).length === 0, "攻击后「马踏连营」消耗");
}

/* ------------------------- 5. 伤害归属为马：生之印转移 ------------------------- */

out("\n=== 5. 伤害视为马自己带来的攻击：受击者印记转交给马 ===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const marked = place(Team.Black, PieceType.Pawn, 5, 6);
    const other = place(Team.Black, PieceType.Pawn, 6, 5);
    addMarks(marked, "life", 2);
    TriggerManager.addTrigger(new LifeMarkTrigger());
    card.final(horse);
    damageLog.length = 0;
    horse.attack(marked);
    check(damageLog.length === 2, "同时命中 2 个目标");
    check(
        damageLog.every((entry) => entry.originId === horse.id && entry.isAttack === true),
        "两份伤害都归属为马自己带来的攻击"
    );
    check(
        !marked.statusEffects.some((effect) => effect.id === "lifeMark" && effect.available),
        "受击目标的生之印被夺走"
    );
    const horseMark = horse.statusEffects.find(
        (effect) => effect.id === "lifeMark" && effect.available
    );
    check(horseMark?.level === 2, `马身上获得 2 枚生之印（实际 ${horseMark?.level ?? "无"}）`);
    check(other.health < 100000, "另一目标也受到伤害");
}

/* ------------------------- 6. 存档还原 ------------------------- */

out("\n=== 6. 存档 / 读档能还原效果、触发器与攻击策略 ===");
resetBoard();
clearSaves();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    const t1 = place(Team.Black, PieceType.Pawn, 5, 6);
    const t2 = place(Team.Black, PieceType.Pawn, 6, 5);
    const horseId = horse.id;
    const t1Id = t1.id;
    const t2Id = t2.id;
    card.final(horse);
    storeSave();

    horse.statusEffects.forEach((effect) => effect.disable());
    horse.statusEffects = [];
    check(activeEffectIds(horse).length === 0, "读档前已清空状态效果");

    loadSave();
    const loadedHorse = pieces.find((p) => p.id === horseId);
    const loadedT1 = pieces.find((p) => p.id === t1Id);
    const loadedT2 = pieces.find((p) => p.id === t2Id);
    check(Boolean(loadedHorse && loadedT1 && loadedT2), "读档后找到原棋子");
    check(activeEffectIds(loadedHorse).includes("cavalryRaid"), "读档后仍持有「马踏连营」");
    const loadedTrigger = TriggerManager.triggers.find(
        (trigger) => trigger.effect?.id === "cavalryRaid"
    );
    check(
        Boolean(loadedTrigger) && loadedTrigger.piece === loadedHorse,
        "读档后结束触发器指向马"
    );

    damageLog.length = 0;
    loadedHorse.attack(loadedT1);
    check(damageLog.length === 2, "读档后攻击仍命中全部 2 个目标");
    check(
        damageLog.every((entry) => entry.originId === loadedHorse.id && entry.type === DamageType.MeleeMedium),
        "读档后伤害仍为归属于马的近战中型"
    );
    check(loadedT1.health < 100000 && loadedT2.health < 100000, "读档后两个目标均受伤");
    check(activeEffectIds(loadedHorse).length === 0, "读档后该次攻击仍会消耗效果");
}

/* ------------------------- 7. 选子流程 ------------------------- */

out("\n=== 7. 点击己方马完成施放 ===");
resetBoard();
{
    const card = createActionCard("cavalryRaid");
    const horse = place(Team.Red, PieceType.Horse, 4, 4);
    setCurrentSelection(mainSelection);
    card.apply();
    check(getCurrentSelection() !== mainSelection, "使用卡牌后进入选目标阶段");
    check(onPieceClick(horse) === true, "点击己方马被接受");
    check(activeEffectIds(horse).includes("cavalryRaid"), "选子结算后效果生效");
    check(horse.selected === false, "结算后清除选中高亮");
    setCurrentSelection(mainSelection);
}

/* ------------------------- 结果 ------------------------- */

out(`\n${failed === 0 ? "全部通过" : `${failed} 条失败`}`);
process.exit(failed === 0 ? 0 : 1);
