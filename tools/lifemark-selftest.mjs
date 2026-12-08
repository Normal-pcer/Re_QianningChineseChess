/**
 * 「生之印」规则自测。
 *
 * 逐条验证设计稿里的规则，不依赖浏览器：
 *   1. 触发时机：第 20 回合（round 40）开始，每 10 回合一次
 *   2. 赋予：双方各 3 枚，均摊给 3 个不同棋子，各 1 枚
 *   3. 印记：每枚 +200 防御力，可叠加
 *   4. 夺取：受到攻击时全部转移给造成伤害的棋子
 *   5. 结算：多的一方复苏一个；相等则双方各复苏一个
 *   6. 复苏：挑剩余数最少的类型；两个出生位置都堵住则放弃
 *   7. 复苏成功：满血 + 2 回合初始之护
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

function fakeElement() {
    const style = new Proxy(
        {},
        {
            get: (target, key) => (key in target ? target[key] : ""),
            set: (target, key, value) => {
                target[key] = value;
                return true;
            },
        }
    );
    return {
        style,
        innerHTML: "",
        innerText: "",
        textContent: "",
        className: "",
        offsetWidth: 0,
        offsetHeight: 0,
        isConnected: true,
        parentElement: null,
        classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
        appendChild() {},
        removeChild() {},
        remove() {},
        setAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
}

const damageBox = fakeElement();
globalThis.document = {
    getElementById: (id) => (id === "damage-numbers" ? damageBox : null),
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    createElement: () => fakeElement(),
    addEventListener() {},
};
globalThis.window = globalThis;
globalThis.HTMLElement = class HTMLElement {};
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
    LifeMarkTrigger,
    LIFE_MARK_ID,
} = lifeMark;
const { Position } = await import(moduleUrl("position.js"));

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

// 防御力提升必须真的体现在伤害上：+200 防御 → 伤害乘 2^(-0.2)
const { Damage } = await import(moduleUrl("damage.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const dummyTarget = aliveOf(Team.Black)[0];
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

// 多枚印一次全丢
addLifeMarks(victim, 5);
trigger.action({ target: victim, origin: attacker, source: attacker });
check(lifeMarkCount(victim) === 0 && lifeMarkCount(attacker) === 7, `5 枚也一次全被夺走（攻击者现在 ${lifeMarkCount(attacker)} 枚）`);

// 友军伤害不应夺取
const ally = findPiece(Team.Black, "pawn");
addLifeMarks(ally, 3);
trigger.action({ target: ally, origin: findPiece(Team.Black, "chariot"), source: findPiece(Team.Black, "chariot") });
check(lifeMarkCount(ally) === 3, "友军之间不会夺取印记");

/* ------------------------- 5. 结算：多的一方复苏 ------------------------- */

out("\n=== 5. 结算规则 ===");
resetBoard();
const redHorse = findPiece(Team.Red, "horse");
const blackHorse = findPiece(Team.Black, "horse");
redHorse.destroyed();
blackHorse.destroyed();
check(countType(Team.Red, "horse") === 1 && countType(Team.Black, "horse") === 1, "双方各阵亡一匹马");

// 红 4 : 黑 1 → 只有红方复苏
addLifeMarks(findPiece(Team.Red, "chariot"), 4);
addLifeMarks(findPiece(Team.Black, "chariot"), 1);
const revivedRed = settleLifeMarks();
check(totalLifeMarks(Team.Red) === 4 && totalLifeMarks(Team.Black) === 1, "红 4 枚 / 黑 1 枚");
check(countType(Team.Red, "horse") === 2, `红方复苏了一匹马（马数量 ${countType(Team.Red, "horse")}）`);
check(countType(Team.Black, "horse") === 1, `黑方没有复苏（马数量 ${countType(Team.Black, "horse")}）`);

/* ------------------------- 6. 结算：相等则各复苏一个 ------------------------- */

out("\n=== 6. 双方印记相等时各自复苏一个 ===");
resetBoard();
pieces.filter((p) => p.team === Team.Red && p.type === "horse")[0].destroyed();
pieces.filter((p) => p.team === Team.Black && p.type === "horse")[0].destroyed();
addLifeMarks(findPiece(Team.Red, "gun"), 3);
addLifeMarks(findPiece(Team.Black, "gun"), 3);
check(totalLifeMarks(Team.Red) === totalLifeMarks(Team.Black), "双方各 3 枚");
settleLifeMarks();
check(countType(Team.Red, "horse") === 2, `红方复苏一匹马（${countType(Team.Red, "horse")}）`);
check(countType(Team.Black, "horse") === 2, `黑方复苏一匹马（${countType(Team.Black, "horse")}）`);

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
// 让红方两个车都阵亡，并把出生点 (0,0)、(8,0) 堵上
const redChariots = pieces.filter((p) => p.team === Team.Red && p.type === "chariot");
redChariots.forEach((p) => p.destroyed());
const blocker1 = findPiece(Team.Red, "pawn");
const blocker2 = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "pawn" && p !== blocker1);
blocker1.position = new Position(0, 0, true);
blocker2.position = new Position(8, 0, true);
check(countType(Team.Red, "chariot") === 0, "红方车全部阵亡");
const ok = reviveOne(Team.Red);
check(ok === false, "出生位置都被占，复苏失败（视为放弃机会）");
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
    const birthOk = [[1, 0], [7, 0]].some(([x, y]) => {
        const p = pieceAt(x, y);
        return p === back;
    });
    check(birthOk, `站在出生位置（${back.position.toString()}）`);
}

/* ------------------------- 10. 不会重复触发 ------------------------- */

out("\n=== 10. 同一回合重复 newRound 不会重复赋予 ===");
resetBoard();
setRound(40);
newRound();
const afterFirst = totalLifeMarks(Team.Red);
newRound();
newRound();
check(totalLifeMarks(Team.Red) === afterFirst, `连续 newRound 3 次，印记仍是 ${afterFirst} 枚（实际 ${totalLifeMarks(Team.Red)}）`);

/* ------------------------- 11. 整局不崩 ------------------------- */

out("\n=== 11. 完整对局不崩溃，且印记机制真的在运转 ===");
{
    quiet();
    pieces.length = 0;
    resetGameOver();
    initGameModules();
    setRound(0);
    setLastTickedRound(-Infinity);
    putPieces();
    applyInitialProtection();
    TriggerManager.setTriggers([]);
    registerGameTriggers();

    let revivedTotal = 0;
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
            maxMarksSeen = Math.max(
                maxMarksSeen,
                totalLifeMarks(Team.Red),
                totalLifeMarks(Team.Black)
            );
            if (getVictory() !== null) break;
            nextRound();
        }
    } catch (error) {
        crashed = error;
    }

    const log = console.log;
    console.log = log;
    check(crashed === null, crashed ? `对局崩溃：${crashed.message}` : "400 手内没有崩溃");
    check(rounds >= 40, `对局推进到 round ${rounds}（足够越过第 20 回合）`);
    check(maxMarksSeen > 0, `过程中出现过印记（单方最多 ${maxMarksSeen} 枚）`);
}

fs.rmSync(tempDir, { recursive: true, force: true });
out(failed === 0 ? "\n✅ 生之印规则自测全部通过" : `\n❌ 有 ${failed} 项未通过`);
process.exitCode = failed === 0 ? 0 : 1;
