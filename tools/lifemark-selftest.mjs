/**
 * 「生之印」规则自测。
 *
 * 逐条验证设计稿里的规则，不依赖浏览器：
 *   1. 触发时机：第 20 回合（round 40）开始，每 10 回合一次
 *   2. 赋予：双方各 3 枚，均摊给 3 个不同棋子，各 1 枚
 *   3. 印记：每枚 +200 防御力，可叠加
 *   4. 夺取：受到攻击时全部转移给造成伤害的棋子
 *   5. 结算：多的一方复苏一个；相等则双方各复苏一个
 *   6. 结算后双方印记全部消耗（不滚雪球）
 *   7. 复苏：挑剩余数最少的类型；两个出生位置都堵住则放弃
 *   8. 复苏成功：满血 + 2 回合初始之护
 *   9. 触发顺序：先结算上一轮积累的印记，再赋予新的
 *  10. 悔棋 / 存档能还原印记与复苏状态
 *  11. 第一次触发时解锁教程
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-lifemark");

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

// 假 DOM 元素写成类、方法挂原型：
// 存档会 deepCopy 整颗棋子，自有属性里一旦混进函数，
// JSON.stringify 就会把它们编成字符串，读档时 new Function 直接炸掉。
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
        // 真实 DOM 元素的属性都是原型上的访问器，`for...in` 什么也拿不到。
        // 假元素照这个来：自有属性一律不可枚举，否则存档序列化会顺着
        // children / parentElement 递归下去，直接撞上「循环引用」。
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
    // 置空时子节点一起清空，和真实 DOM 一致。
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
    /** 只支持按类名找直接子节点（渲染印记够用了）。 */
    querySelector(selector) {
        if (!selector.startsWith(".")) return null;
        const name = selector.slice(1);
        return this.children.find((child) => String(child.className).split(/\s+/).includes(name)) ?? null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

function fakeElement() {
    return new FakeElement();
}


// 按 id 记忆化的假元素：棋子元素、血条容器这些都按需自动建，
// 这样 putPieces() 拿到的 htmlElement 非空，印记图标与显隐才观察得到。
const elementsById = new Map();
globalThis.document = {
    getElementById: (id) => {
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

const { pieces } = await import(moduleUrl("piece.js"));
const { getPlayerFromTeam, Team } = await import(moduleUrl("team.js"));
const roundModule = await import(moduleUrl("round.js"));
const { nextRound, setRound, newRound, getCurrentTeam } = roundModule;
const { initGameModules, putPieces, registerGameTriggers, applyInitialProtection } = await import(
    moduleUrl("gameSetup.js")
);
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { lootCard } = await import(moduleUrl("cardLooting.js"));
const { chooseAction, pickBestCardPlan } = await import(moduleUrl("aiEngine.js"));
const { SelectorActionCard } = await import(moduleUrl("actionCard.js"));
const { getVictory, resetGameOver } = await import(moduleUrl("turnEvents.js"));
const { recall, storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const tutorials = await import(moduleUrl("tutorials.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const {
    lifeMarkCount,
    totalLifeMarks,
    addLifeMarks,
    settleLifeMarks,
    reviveOne,
    tickLifeMarks,
    isLifeMarkRound,
    setLastTickedRound,
    getLastTickedRound,
    LifeMarkTrigger,
    LIFE_MARK_ID,
} = lifeMark;
const { Position } = await import(moduleUrl("position.js"));
const { seed } = await import(moduleUrl("random.js"));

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
    pieces.length = 0;
    resetGameOver();
    initGameModules();
    setRound(0);
    setLastTickedRound(-Infinity);
    clearSaves();
    lifeMark.resetLifeMarkStats();
    tutorials.resetTutorialProgress();
    putPieces();
    applyInitialProtection();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    // 清掉初始之护，避免防御力读数是 11000+
    pieces.forEach((piece) => {
        piece.statusEffects.forEach((effect) => effect.disable());
        piece.statusEffects = [];
    });
}

const pieceAt = (x, y) => pieces.find((p) => !p.dead && p.position.integerGrid().equals(new Position(x, y, true)));
const findPiece = (team, type) => pieces.find((p) => !p.dead && p.team === team && p.type === type);
const aliveOf = (team) => pieces.filter((p) => !p.dead && p.team === team);
const countType = (team, type) => pieces.filter((p) => !p.dead && p.team === team && p.type === type).length;

/** 棋子元素角上现在画了几个四叶草。 */
const iconsOn = (piece) => {
    const element = piece.htmlElement;
    if (!element) return 0;
    const layer = element.children.find((child) =>
        String(child.className).split(/\s+/).includes("life-mark-icons")
    );
    if (!layer) return 0;
    return (String(layer.innerHTML).match(/<span class="life-mark-icon /g) ?? []).length;
};

/* ------------------------- 1. 触发时机 ------------------------- */

out("=== 1. 触发时机 ===");
resetBoard();
check(!isLifeMarkRound(39), "round 39 不触发（第 20 回合才开始）");
check(isLifeMarkRound(40), "round 40 触发（= 第 20 回合）");
check(isLifeMarkRound(60), "round 60 触发（每 10 回合）");
check(!isLifeMarkRound(50), "round 50 不触发（间隔是 10 回合 = 20 手）");

setRound(39);
newRound();
check(totalLifeMarks(Team.Red) === 0 && totalLifeMarks(Team.Black) === 0, "round 39 时双方都没有印记");

setRound(40);
newRound();
check(totalLifeMarks(Team.Red) === 3, `round 40 红方获得 3 枚印记（实际 ${totalLifeMarks(Team.Red)}）`);
check(totalLifeMarks(Team.Black) === 3, `round 40 黑方获得 3 枚印记（实际 ${totalLifeMarks(Team.Black)}）`);

/* ------------------------- 2. 赋予的均摊 ------------------------- */

out("\n=== 2. 赋予是均摊到 3 个不同棋子 ===");
const marked = aliveOf(Team.Red).filter((p) => lifeMarkCount(p) > 0);
check(marked.length === 3, `印记分散在 3 个棋子上（实际 ${marked.length}）`);
check(
    marked.every((p) => lifeMarkCount(p) === 1),
    `每个棋子正好 1 枚（实际 ${marked.map((p) => lifeMarkCount(p)).join(",")}）`
);

/* ------------------------- 3. 防御加成 ------------------------- */

out("\n=== 3. 每枚 +200 防御力 ===");
const cleanPiece = aliveOf(Team.Red).find((p) => lifeMarkCount(p) === 0);
const baseDefense = cleanPiece.defense.result;
addLifeMarks(cleanPiece, 1);
const oneMarkDefense = cleanPiece.defense.result;
check(
    Math.abs(oneMarkDefense - baseDefense - 200) < 1e-6,
    `1 枚印记把防御力从 ${Math.round(baseDefense)} 提到 ${Math.round(oneMarkDefense)}（+${Math.round(oneMarkDefense - baseDefense)}）`
);

addLifeMarks(cleanPiece, 2);
const threeMarkDefense = cleanPiece.defense.result;
check(lifeMarkCount(cleanPiece) === 3, `叠加后 3 枚（实际 ${lifeMarkCount(cleanPiece)}）`);
check(
    Math.abs(threeMarkDefense - baseDefense - 600) < 1e-6,
    `3 枚印记共 +${Math.round(threeMarkDefense - baseDefense)} 防御力`
);
check(
    cleanPiece.statusEffects.filter((e) => e.id === LIFE_MARK_ID).length === 1,
    "同一个棋子不会堆出多条生之印效果"
);

// 防御力提升必须真的体现在伤害上
const rawDamage = 1000;
const withoutMark = rawDamage * Math.pow(2, -baseDefense / 1000);
cleanPiece.statusEffects.forEach((e) => e.disable());
cleanPiece.statusEffects = [];
const restoredDefense = cleanPiece.defense.result;
addLifeMarks(cleanPiece, 1);
const withMarkDefense = cleanPiece.defense.result;
check(
    Math.abs(withMarkDefense - restoredDefense - 200) < 1e-6,
    "清空印记后重新赋予，防御力基线正确（不会被残留修饰器干扰）"
);
const markedDamage = rawDamage * Math.pow(2, -withMarkDefense / 1000);
check(
    markedDamage < withoutMark,
    `同样 1000 点攻击，带 1 枚印记时伤害 ${markedDamage.toFixed(0)} < 无印记 ${withoutMark.toFixed(0)}`
);

/* ------------------------- 4. 夺取 ------------------------- */

out("\n=== 4. 受到攻击时全部被夺取 ===");
resetBoard();
const victim = findPiece(Team.Red, "pawn");
const attacker = findPiece(Team.Black, "horse");
addLifeMarks(victim, 2);
const attackerDefenseBefore = attacker.defense.result;
const trigger = new LifeMarkTrigger();
trigger.action({ target: victim, origin: attacker, source: attacker });

check(lifeMarkCount(victim) === 0, `受害者印记清零（实际 ${lifeMarkCount(victim)}）`);
check(lifeMarkCount(attacker) === 2, `攻击者夺到 2 枚（实际 ${lifeMarkCount(attacker)}）`);
check(
    Math.abs(attacker.defense.result - attackerDefenseBefore - 400) < 1e-6,
    `攻击者防御力 +400（${attackerDefenseBefore} → ${attacker.defense.result}）`
);

addLifeMarks(victim, 5);
trigger.action({ target: victim, origin: attacker, source: attacker });
check(
    lifeMarkCount(victim) === 0 && lifeMarkCount(attacker) === 7,
    `5 枚也一次全被夺走（攻击者现在 ${lifeMarkCount(attacker)} 枚）`
);

const ally = findPiece(Team.Black, "pawn");
addLifeMarks(ally, 3);
trigger.action({
    target: ally,
    origin: findPiece(Team.Black, "chariot"),
    source: findPiece(Team.Black, "chariot"),
});
check(lifeMarkCount(ally) === 3, "友军之间不会夺取印记");

/* ------------------------- 4b. 致命一击也能夺走印记 ------------------------- */

out("\n=== 4b. 打死带印的棋子，印记会转移给攻击者 ===");
resetBoard();
{
    const { Damage } = await import(moduleUrl("damage.js"));
    const { DamageType } = await import(moduleUrl("damageType.js"));
    const prey = findPiece(Team.Red, "pawn");
    const killer = findPiece(Team.Black, "horse");
    addLifeMarks(prey, 3);
    const beforeAttacker = lifeMarkCount(killer);
    const damage = new Damage(DamageType.Normal, 999999, killer, prey);
    quiet();
    damage.apply();
    check(prey.dead, "红兵被一击打死");
    check(
        lifeMarkCount(killer) === beforeAttacker + 3,
        `攻击者拿到 3 枚印记（${beforeAttacker} → ${lifeMarkCount(killer)}）——击杀不会吞掉印记`
    );
    check(!prey.statusEffects.some((e) => e.id === LIFE_MARK_ID && e.available), "阵亡棋子身上的印记已清空");
}

/* ------------------------- 5. 结算：多的一方复苏 ------------------------- */

out("\n=== 5. 结算：印记多的一方复苏一个 ===");
resetBoard();
const redHorse = findPiece(Team.Red, "horse");
const blackHorse = findPiece(Team.Black, "horse");
redHorse.destroyed();
blackHorse.destroyed();
check(countType(Team.Red, "horse") === 1 && countType(Team.Black, "horse") === 1, "双方各阵亡一匹马");

// 红 4 : 黑 1 → 只有红方复苏
addLifeMarks(findPiece(Team.Red, "chariot"), 4);
addLifeMarks(findPiece(Team.Black, "chariot"), 1);
check(totalLifeMarks(Team.Red) === 4 && totalLifeMarks(Team.Black) === 1, "红 4 枚 / 黑 1 枚");

const settlement = settleLifeMarks();
check(settlement.revives.length === 1, `本次复苏了 ${settlement.revives.length} 个棋子（期望 1）`);
check(
    settlement.revives[0]?.team === Team.Red && settlement.revives[0]?.spent === 4,
    `复苏的是红方，消耗 ${settlement.revives[0]?.spent} 枚印记`
);
check(
    settlement.shattered.length > 0 && settlement.shattered[0].piece.team === Team.Black,
    `败者（黑方）的印记进入碎裂列表（${settlement.shattered.length} 个棋子）`
);
check(countType(Team.Red, "horse") === 2, `红方复苏了一匹马（马数量 ${countType(Team.Red, "horse")}）`);
check(countType(Team.Black, "horse") === 1, `黑方没有复苏（马数量 ${countType(Team.Black, "horse")}）`);

/* ------------------------- 6. 相等则各复苏 + 印记消耗 ------------------------- */

out("\n=== 6. 相等则各复苏一个，且印记全部消耗 ===");
resetBoard();
pieces.filter((p) => p.team === Team.Red && p.type === "horse")[0].destroyed();
pieces.filter((p) => p.team === Team.Black && p.type === "horse")[0].destroyed();
addLifeMarks(findPiece(Team.Red, "gun"), 3);
addLifeMarks(findPiece(Team.Black, "gun"), 3);
check(totalLifeMarks(Team.Red) === totalLifeMarks(Team.Black), "双方各 3 枚");
const equalSettlement = settleLifeMarks();
check(equalSettlement.revives.length === 2, `双方各复苏一个（${equalSettlement.revives.length}）`);
check(
    equalSettlement.shattered.length === 0,
    "数量相等时没有「败者」，不会有人碎裂"
);
check(countType(Team.Red, "horse") === 2, `红方复苏一匹马（${countType(Team.Red, "horse")}）`);
check(countType(Team.Black, "horse") === 2, `黑方复苏一匹马（${countType(Team.Black, "horse")}）`);
check(
    totalLifeMarks(Team.Red) === 0 && totalLifeMarks(Team.Black) === 0,
    `结算后双方印记清零（红 ${totalLifeMarks(Team.Red)} / 黑 ${totalLifeMarks(Team.Black)}）`
);
check(
    lifeMark.lifeMarkStats.consumed === 6,
    `本次消耗了 ${lifeMark.lifeMarkStats.consumed} 枚印记（期望 6）`
);

/* ------------------------- 7. 复苏挑剩余数最少的类型 ------------------------- */

out("\n=== 7. 挑剩余数最少的类型复苏 ===");
resetBoard();
// 红方：马 2、炮 1、车 2 → 应该复苏炮
findPiece(Team.Red, "gun").destroyed();
addLifeMarks(findPiece(Team.Red, "chariot"), 5);
const blackBefore = countType(Team.Black, "gun");
settleLifeMarks();
check(countType(Team.Red, "gun") === 2, `红方复苏的是炮（炮数量 ${countType(Team.Red, "gun")}）`);
check(countType(Team.Red, "horse") === 2, "马没有被复活（马数量仍是 2）");
check(countType(Team.Black, "gun") === blackBefore, "黑方没有阵亡的炮，放弃机会");

/* ------------------------- 8. 出生位置被堵则放弃 ------------------------- */

out("\n=== 8. 两个出生位置都被堵 → 放弃机会 ===");
resetBoard();
const redChariots = pieces.filter((p) => p.team === Team.Red && p.type === "chariot");
redChariots.forEach((p) => p.destroyed());
const blocker1 = findPiece(Team.Red, "pawn");
const blocker2 = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "pawn" && p !== blocker1);
blocker1.position = new Position(0, 0, true);
blocker2.position = new Position(8, 0, true);
check(countType(Team.Red, "chariot") === 0, "红方车全部阵亡");
const ok = reviveOne(Team.Red);
check(ok === null, "出生位置都被占，复苏失败（视为放弃机会）");
check(countType(Team.Red, "chariot") === 0, "确实没有生成新车");

/* ------------------------- 9. 复苏成功后的状态 ------------------------- */

out("\n=== 9. 复苏成功的棋子：满血 + 2 回合初始之护 ===");
resetBoard();
const fallenHorse = findPiece(Team.Red, "horse");
fallenHorse.health = 10;
fallenHorse.destroyed();
addLifeMarks(findPiece(Team.Red, "chariot"), 5);
setRound(40);
settleLifeMarks();
const back = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "horse" && p === fallenHorse);
check(Boolean(back), "阵亡的马被复活（复用原来的棋子对象）");
if (back) {
    check(back.health === back.maxHealth.result, `复活血量 满血 ${back.health}/${back.maxHealth.result}`);
    const protection = back.statusEffects.find((e) => e.id === "initialProtection" && e.available);
    check(Boolean(protection), "获得初始之护");
    check(
        Boolean(protection) && protection.expire === 43,
        `初始之护持续到 round 43，即 2 回合（实际 ${protection?.expire}）`
    );
    check(back.defense.result > 10000, `防御力被拉到 ${Math.round(back.defense.result)}`);
    const birthOk = [[1, 0], [7, 0]].some(([x, y]) => pieceAt(x, y) === back);
    check(birthOk, `站在出生位置（${back.position.toString()}）`);
    check(lifeMarkCount(back) === 0, "复苏的棋子上没有残留印记");
}

/* ------------------------- 10. 触发顺序：先结算再赋予 ------------------------- */

out("\n=== 10. 每次触发先结算上一轮的印记，再赋予新的 ===");
resetBoard();
setRound(40);
newRound(); // 第一次触发：没有印记可结算，只赋予
check(
    totalLifeMarks(Team.Red) === 3 && totalLifeMarks(Team.Black) === 3,
    "第一次触发只赋予 6 枚，不复苏任何棋子"
);

// 制造局面：红方阵亡一匹马，并且红方印记比黑方多 2 枚。
// 注意不能假设「阵亡的马身上没印记」——随机赋予可能正好给它，
// 所以先算差值再补，保证这里测的是结算逻辑而不是运气。
findPiece(Team.Red, "horse").destroyed();
const deficit = totalLifeMarks(Team.Black) + 2 - totalLifeMarks(Team.Red);
if (deficit > 0) addLifeMarks(findPiece(Team.Red, "chariot"), deficit);
const beforeRound60 = {
    red: totalLifeMarks(Team.Red),
    black: totalLifeMarks(Team.Black),
};
setRound(60);
newRound();
check(
    beforeRound60.red === beforeRound60.black + 2,
    `round 60 之前红 ${beforeRound60.red} 枚 / 黑 ${beforeRound60.black} 枚`
);
check(countType(Team.Red, "horse") === 2, `先结算：红方复苏一匹马（${countType(Team.Red, "horse")}）`);
check(
    totalLifeMarks(Team.Red) === 3 && totalLifeMarks(Team.Black) === 3,
    `再赋予：结算消耗后又各发 3 枚（红 ${totalLifeMarks(Team.Red)} / 黑 ${totalLifeMarks(Team.Black)}）`
);

/* ------------------------- 11. 不重复触发 ------------------------- */

out("\n=== 11. 同一回合重复 newRound 不会重复赋予 ===");
const afterFirst = totalLifeMarks(Team.Red);
newRound();
newRound();
check(
    totalLifeMarks(Team.Red) === afterFirst,
    `连续 newRound 3 次，印记仍是 ${afterFirst} 枚（实际 ${totalLifeMarks(Team.Red)}）`
);

/* ------------------------- 12. 悔棋与存档 ------------------------- */

out("\n=== 12. 悔棋 / 存档能还原印记与复苏状态 ===");
{
    resetBoard();
    // 走到 round 40 触发一次，存档记录在 saves 里
    setRound(39);
    nextRound(); // save(round 39) → round 40，赋予 6 枚
    const marksAt40 = { red: totalLifeMarks(Team.Red), black: totalLifeMarks(Team.Black) };
    check(marksAt40.red === 3 && marksAt40.black === 3, `round 40 触发后红 3 / 黑 3`);

    nextRound(); // save(round 40，含印记) → round 41
    setRound(41);
    // 手动把印记全部夺走，模拟一回合的争夺
    aliveOf(Team.Red)
        .filter((p) => lifeMarkCount(p) > 0)
        .forEach((p) => addLifeMarks(p, -99));
    check(totalLifeMarks(Team.Red) === 0, "先把红方印记清空");

    recall(); // 回到 round 40
    check(roundModule.round === 40, `悔棋后回合数为 ${roundModule.round}（期望 40）`);
    check(
        totalLifeMarks(Team.Red) === 3 && totalLifeMarks(Team.Black) === 3,
        `悔棋后印记被还原（红 ${totalLifeMarks(Team.Red)} / 黑 ${totalLifeMarks(Team.Black)}）`
    );
    const markedAfterRecall = aliveOf(Team.Red).filter((p) => lifeMarkCount(p) > 0);
    check(markedAfterRecall.length === 3, `还原后仍是 3 个棋子各持 1 枚（${markedAfterRecall.length}）`);
    check(getLastTickedRound() === 40, `已触发回合被还原为 ${getLastTickedRound()}（避免重复赋予）`);
}
{
    // 存档 → 改动 → 读档：印记与复苏状态都应回来。
    // 走真实的触发流程，保证存档里的「已触发回合」和局面是自洽的。
    resetBoard();
    setRound(39);
    nextRound(); // round 40：第一次触发，双方各 3 枚
    check(countType(Team.Red, "horse") === 2, "读档测试开始前红方有两匹马");

    findPiece(Team.Red, "horse").destroyed();
    addLifeMarks(findPiece(Team.Red, "chariot"), 2); // 红 5 : 黑 3，红方会在下次结算时复苏
    setRound(60);
    newRound(); // round 60：先结算（红方复苏马），再赋予新的印记
    const revivedHorse = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "horse");
    check(Boolean(revivedHorse), "结算后红马已复苏");

    // 再补两枚印记，验证「持有状态」也能存下来。
    // 黑炮身上可能已经带着本轮随机赋予的印记，所以按「加了几枚」断言。
    const blackGun = findPiece(Team.Black, "gun");
    const gunMarksBefore = lifeMarkCount(blackGun);
    addLifeMarks(blackGun, 2);
    const savedMarks = lifeMarkCount(blackGun);
    const savedDefense = blackGun.defense.result;
    check(
        savedMarks === gunMarksBefore + 2,
        `存档前黑炮持 ${savedMarks} 枚印记（原 ${gunMarksBefore} + 2），防御 ${savedDefense}`
    );

    nextRound(); // 进入 round 61，存档记录此刻（round 61）的完整局面
    storeSave();

    // 破坏现场：清空所有状态、把刚复苏的马再次打掉
    pieces.forEach((p) => {
        p.statusEffects.forEach((e) => e.disable());
        p.statusEffects = [];
    });
    pieces.find((p) => p.team === Team.Red && p.type === "horse" && !p.dead).destroyed();
    check(countType(Team.Red, "horse") === 1, "读档前把红马再次打掉");

    loadSave();
    check(roundModule.round === 61, `读档后回合数为 ${roundModule.round}（期望 61）`);
    check(countType(Team.Red, "horse") === 2, `读档后红马回到场上（马数量 ${countType(Team.Red, "horse")}）`);
    const gunAfterLoad = findPiece(Team.Black, "gun");
    check(
        gunAfterLoad !== undefined && lifeMarkCount(gunAfterLoad) === savedMarks,
        `读档后黑炮仍有 ${savedMarks} 枚印记（实际 ${gunAfterLoad ? lifeMarkCount(gunAfterLoad) : "无棋子"}）`
    );
    check(
        gunAfterLoad !== undefined && Math.abs(gunAfterLoad.defense.result - savedDefense) < 1e-6,
        `读档后防御力一致（${savedDefense} → ${gunAfterLoad?.defense.result}）`
    );
    const revivedAfterLoad = pieces.find(
        (p) => !p.dead && p.team === Team.Red && p.type === "horse" && p.health === p.maxHealth.result
    );
    check(Boolean(revivedAfterLoad), "复苏的马满血");
    check(
        getLastTickedRound() === 60,
        `读档后「已触发回合」为 ${getLastTickedRound()}（不会重复结算）`
    );
    check(
        gunAfterLoad !== undefined && iconsOn(gunAfterLoad) === Math.min(savedMarks, 4),
        `读档后黑炮角上重画了 ${gunAfterLoad ? iconsOn(gunAfterLoad) : "?"} 个印记图标`
    );
}

/* --------- 12b. 悔棋 / 读档要连「棋子上的图标」和「阵亡显隐」一起还原 --------- */

out("\n=== 12b. 悔棋会重画印记图标，也会把「被悔掉的复苏」重新藏起来 ===");
{
    // 时间线：round 37 红马阵亡 → 39（存档已含阵亡）→ 40 首次赋予 → 60 结算复苏。
    resetBoard();
    setRound(36);
    nextRound(); // 存档 round 36，进入 round 37

    const horse = findPiece(Team.Red, "horse");
    check(Boolean(horse), "找一个活着的红马");
    horse.destroyed();
    check(horse.dead, "红马在 round 37 阵亡");
    check(horse.htmlElement.style.display === "none", "阵亡后棋子元素被隐藏");

    setRound(37);
    nextRound(); // 存档 round 37（马已阵亡）
    setRound(38);
    nextRound(); // 存档 round 38
    setRound(39);
    nextRound(); // 存档 round 39，进入 round 40：首次赋予

    check(totalLifeMarks(Team.Red) === 3 && totalLifeMarks(Team.Black) === 3, "round 40 双方各 3 枚");
    const markedNow = pieces.filter((p) => !p.dead && lifeMarkCount(p) > 0);
    check(
        markedNow.length === 6 && markedNow.every((p) => iconsOn(p) === 1),
        "6 个带印棋子角上各画了 1 个图标"
    );

    // 双方印记相等，round 60 会各复苏一个；红方缺马，复苏的正是这匹马。
    setRound(59);
    nextRound();
    check(!horse.dead, "round 60 红马被复苏");
    check(horse.htmlElement.style.display === "flex", "复苏后棋子重新显示");

    // 悔棋：回到 round 39 的那份存档（马阵亡、印记尚未赋予）。
    recall();
    check(horse.dead, "悔棋后红马回到阵亡状态");
    check(
        horse.htmlElement.style.display === "none",
        `悔棋后棋子从棋盘上消失（display=${horse.htmlElement.style.display}）`
    );
    check(totalLifeMarks(Team.Red) === 0 && totalLifeMarks(Team.Black) === 0, "悔棋后印记数为 0");
    const withStaleIcons = pieces.filter((p) => iconsOn(p) > 0);
    check(
        withStaleIcons.length === 0,
        `悔棋后所有棋子上的印记图标都被擦掉（残留 ${withStaleIcons.length} 个）`
    );
    check(
        pieces.every((p) => iconsOn(p) === Math.min(lifeMarkCount(p), 4)),
        "每个棋子角上的图标数量都等于它真实持有的印记数"
    );
}

/* ------------------------- 13. 教程解锁 ------------------------- */

out("\n=== 13. 第一次触发时解锁「生之印」教程 ===");
resetBoard();
check(!tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK), "开局时教程尚未解锁");

setRound(39);
const notYet = tickLifeMarks(39);
check(notYet === null, "round 39 不触发，也不会解锁教程");
check(!tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK), "此时教程仍未解锁");

setRound(40);
const firstTick = tickLifeMarks(40);
check(firstTick !== null, "round 40 触发了生之印");
check(firstTick?.unlockedTutorial === true, "本次触发同时解锁了教程");
check(tutorials.isTutorialUnlocked(tutorials.TUTORIAL_LIFE_MARK), "教程现在是已解锁状态");

// 第二次触发不应该再「新解锁」
setRound(60);
const secondTick = tickLifeMarks(60);
check(secondTick !== null && secondTick.unlockedTutorial === false, "第二次触发不再重复解锁教程");

/* ------------------------- 14. 整局不崩 ------------------------- */

out("\n=== 14. 完整对局不崩溃，且印记机制真的在运转 ===");
{
    quiet();
    pieces.length = 0;
    resetGameOver();
    initGameModules();
    setRound(0);
    setLastTickedRound(-Infinity);
    // 固定种子，保证这局棋每次都一样，避免统计项偶然抖动
    seed(20261208);
    putPieces();
    applyInitialProtection();
    TriggerManager.setTriggers([]);
    registerGameTriggers();

    let maxMarksSeen = 0;
    let rounds = 0;
    let crashed = null;
    try {
        for (let step = 0; step < 400; step++) {
            if (getVictory() !== null) break;
            const team = getCurrentTeam();
            const player = getPlayerFromTeam(team);
            for (let i = 0; i < 8; i++) {
                const plan = pickBestCardPlan(team, "normal");
                if (!plan) break;
                const hi = player.actionCards.indexOf(plan.card);
                if (hi < 0) break;
                if (plan.target && plan.card instanceof SelectorActionCard) plan.card.final(plan.target);
                else plan.card.apply();
                player.actionCards.splice(hi, 1);
            }
            const action = chooseAction(team, "normal");
            if (!action) break;
            if (action.kind === "draw") {
                lootCard();
                if (getCurrentTeam() === team) nextRound();
                continue;
            }
            if (action.kind === "attack" && action.piece && action.target) action.piece.attack(action.target);
            else if (action.kind === "move" && action.piece && action.destination) action.piece.move(action.destination);

            rounds = roundModule.round;
            maxMarksSeen = Math.max(maxMarksSeen, totalLifeMarks(Team.Red), totalLifeMarks(Team.Black));
            if (getVictory() !== null) break;
            nextRound();
        }
    } catch (error) {
        crashed = error;
    }

    console.log = () => {};
    check(crashed === null, crashed ? `对局崩溃：${crashed.message}` : "400 手内没有崩溃");
    check(rounds >= 40, `对局推进到 round ${rounds}（足够越过第 20 回合）`);
    check(maxMarksSeen > 0, `过程中出现过印记（单方最多 ${maxMarksSeen} 枚）`);
    check(
        maxMarksSeen <= 6,
        `单方印记数不会超过 6（实际 ${maxMarksSeen}）——每轮消耗后才重新赋予，不会滚雪球`
    );
}

fs.rmSync(tempDir, { recursive: true, force: true });
out(failed === 0 ? "\n✅ 生之印规则自测全部通过" : `\n❌ 有 ${failed} 项未通过`);
process.exitCode = failed === 0 ? 0 : 1;
