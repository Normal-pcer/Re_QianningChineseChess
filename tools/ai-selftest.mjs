/**
 * AI 引擎无头自测。
 *
 * 目的：在没有浏览器的情况下把「AI 对 AI」的整局棋跑完，
 * 确认决策不会抛异常、不会卡死、也不会走出非法棋。
 *
 * 用法（先 tsc 编译）：
 *     node tools/ai-selftest.mjs [局数]
 *     AI_DEBUG=1 node tools/ai-selftest.mjs 1   # 打印每一步的决策
 *
 * 原理：dist/ 下是 ESNext 模块，Node 默认按 CommonJS 解析 .js，
 * 所以这里先把 dist 复制到临时目录并放一个 {"type":"module"} 的 package.json，
 * 再补一个极简的 DOM 桩，最后动态 import 引擎模块。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-ai-selftest");

/* ------------------------- 准备临时模块目录 ------------------------- */

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------- 极简 DOM 桩 ------------------------- */

/** 一个对什么操作都点头的假元素，用来让渲染代码不抛异常。 */
function createFakeElement() {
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
        offsetWidth: 0,
        offsetHeight: 0,
        isConnected: true,
        classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
        appendChild() {},
        removeChild() {},
        setAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
}

const damageNumberContainer = createFakeElement();

globalThis.document = {
    getElementById: (id) => (id === "damage-numbers" ? damageNumberContainer : null),
    querySelector: () => createFakeElement(),
    querySelectorAll: () => [],
    createElement: () => createFakeElement(),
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

/* ------------------------- 载入游戏模块 ------------------------- */

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

const { pieces } = await import(moduleUrl("piece.js"));
const { getPlayerFromTeam } = await import(moduleUrl("team.js"));
const roundModule = await import(moduleUrl("round.js"));
const { getCurrentTeam, nextRound, setRound } = roundModule;
const { initGameModules, putPieces, applyInitialProtection, registerGameTriggers } = await import(
    moduleUrl("gameSetup.js")
);
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { seed } = await import(moduleUrl("random.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const { setLifeMarksEnabled, lifeMarkStats, resetLifeMarkStats, setLastTickedRound } = lifeMark;
const { SelectorActionCard } = await import(moduleUrl("actionCard.js"));
const { lootCard } = await import(moduleUrl("cardLooting.js"));
const { chooseAction, listActions, pickBestCardPlan, describePiece } = await import(
    moduleUrl("aiEngine.js")
);
const { getVictory, onTurnChange, resetGameOver } = await import(moduleUrl("turnEvents.js"));

/* ------------------------- 跑一局 ------------------------- */

const games = Number(process.argv[2] ?? 3);
const MAX_ROUNDS = 600;
const DIFFICULTY = process.env.AI_DIFFICULTY ?? "normal";
const VERBOSE = Boolean(process.env.AI_DEBUG);
/** 设置 AI_SEED 后每局使用固定种子，便于 A/B 对比。 */
const FIXED_SEED = process.env.AI_SEED ? Number(process.env.AI_SEED) : null;
if (process.env.LIFEMARK === "0") setLifeMarksEnabled(false);

const originalLog = console.log;
const mute = () => {
    console.log = () => {};
};
const unmute = () => {
    console.log = originalLog;
};
const out = (text) => process.stdout.write(text + "\n");

let turnEvents = 0;
onTurnChange(() => turnEvents++);

let totalRounds = 0;
let failures = 0;
let totalNoAttack = 0;
let totalPlies = 0;
let totalAttackers = 0;
let longestNoAttackOverall = 0;
let totalRevived = 0;
let totalStolen = 0;
let totalFailed = 0;
let totalGranted = 0;
let decisive = 0;

for (let game = 0; game < games; game++) {
    mute();

    // 重置棋盘与回合
    pieces.length = 0;
    resetGameOver();
    initGameModules();
    if (FIXED_SEED !== null) seed(FIXED_SEED + game);
    resetLifeMarkStats();
    setLastTickedRound(-Infinity);
    setRound(0);
    putPieces();
    applyInitialProtection();
    // 每局都要重置触发器，否则局与局之间会累积重复的触发器
    TriggerManager.setTriggers([]);
    registerGameTriggers();

    let attacks = 0;
    let moves = 0;
    let draws = 0;
    let cardUses = 0;
    let illegal = 0;
    /** 没有任何攻击可选的手数。 */
    let noAttackPlies = 0;
    /** 连续无攻击手数的最长值。 */
    let longestNoAttack = 0;
    let noAttackStreak = 0;
    /** 本局复苏过多少棋子。 */
    let revived = 0;
    /** 有攻击可选、但最终选择了移动的步数。 */
    let missedAttacks = 0;
    /** 连续多少步「双方都打不到对方」，用于识别和棋局面。 */
    let idlePlies = 0;
    let deadPosition = false;

    for (let step = 0; step < MAX_ROUNDS; step++) {
        if (getVictory() !== null) break;
        const team = getCurrentTeam();
        const player = getPlayerFromTeam(team);

        // 1. 技能卡（不消耗回合）
        for (let index = 0; index < 8; index++) {
            const plan = pickBestCardPlan(team, DIFFICULTY);
            if (plan === null) break;
            const handIndex = player.actionCards.indexOf(plan.card);
            if (handIndex < 0) break;
            if (plan.target !== null && plan.card instanceof SelectorActionCard) {
                plan.card.final(plan.target);
            } else {
                plan.card.apply();
            }
            player.actionCards.splice(handIndex, 1);
            cardUses++;
        }

        // 2. 消耗回合的行动
        const actions = listActions(team);
        const attackActions = actions.filter((action) => action.kind === "attack");
        if (attackActions.length === 0) {
            noAttackPlies++;
            noAttackStreak++;
            longestNoAttack = Math.max(longestNoAttack, noAttackStreak);
        } else {
            noAttackStreak = 0;
        }
        if (attackActions.length === 0) {
            idlePlies++;
            if (idlePlies > 80) {
                deadPosition = true;
                break;
            }
        } else {
            idlePlies = 0;
        }
        const action = chooseAction(team, DIFFICULTY);
        if (action === null) {
            out("！AI 没有可执行行动，提前结束");
            break;
        }
        if (action.kind === "move" && attackActions.length > 0) missedAttacks++;

        if (VERBOSE && game === 0 && (step < 60 || step % 40 === 0)) {
            const bestAttack = attackActions.reduce((max, item) => Math.max(max, item.score), -Infinity);
            originalLog(
                `  [回合 ${roundModule.round}] ${team} 选择 ${action.kind}：${action.label}（评分 ${Math.round(
                    action.score
                )}，可攻击 ${attackActions.length} 个目标，最高攻击评分 ${Math.round(bestAttack)}）`
            );
        }

        if (action.kind === "draw") {
            draws++;
            lootCard();
            // 手牌已满时抽卡不会推进回合，这里补一次，避免卡死在同一方
            if (getCurrentTeam() === team) nextRound();
            continue;
        }

        if (action.kind === "attack" && action.piece !== null && action.target !== null) {
            if (!action.piece.attack(action.target)) illegal++;
            attacks++;
        } else if (action.kind === "move" && action.piece !== null && action.destination !== null) {
            if (!action.piece.move(action.destination)) illegal++;
            moves++;
        }

        if (getVictory() !== null) break;
        nextRound();
    }

    const victory = getVictory();
    totalRounds += roundModule.round;

    const attackersLeft = pieces.filter(
        (p) => !p.dead && (p.type === "chariot" || p.type === "horse" || p.type === "gun")
    ).length;

    unmute();
    const conclusion =
        victory !== null ? `${victory} 胜` : deadPosition ? "和局（双方都打不到对方）" : "超过回合上限";
    out(
        `第 ${game + 1} 局：${conclusion}` +
            `  回合 ${roundModule.round}  攻击 ${attacks}  移动 ${moves}（本可攻击却移动 ${missedAttacks}）` +
            `  抽卡 ${draws}  用卡 ${cardUses}  非法行动 ${illegal}` +
            `  残存车马炮 ${attackersLeft}  无攻击手 ${noAttackPlies}/${roundModule.round}`
    );
    if (victory !== null) decisive++;

    if (VERBOSE) {
        for (const piece of pieces) {
            if (piece.dead) continue;
            originalLog(
                `    ${describePiece(piece)} ${piece.position.toString()} ` +
                    `HP ${Math.round(piece.health)}/${Math.round(piece.maxHealth.result)}`
            );
        }
    }

    totalRevived += lifeMarkStats.revived;
    totalStolen += lifeMarkStats.stolen;
    totalFailed += lifeMarkStats.failed;
    totalGranted += lifeMarkStats.granted;
    totalNoAttack += noAttackPlies;
    totalPlies += roundModule.round;
    totalAttackers += attackersLeft;
    longestNoAttackOverall = Math.max(longestNoAttackOverall, longestNoAttack);

    if (illegal > 0) {
        out("  ⚠ 出现了非法行动，说明候选行动的过滤有问题");
        failures++;
    }
}

mute();
fs.rmSync(tempDir, { recursive: true, force: true });
unmute();

out(
    `\n平均回合数：${(totalRounds / games).toFixed(1)}` +
        `  分出胜负 ${decisive}/${games}  难度 ${DIFFICULTY}  回合事件 ${turnEvents}`
);
out(
    `生之印：赋予 ${totalGranted} 枚  被夺取 ${totalStolen} 枚  复苏 ${totalRevived} 次  结算放弃 ${totalFailed} 次\n` +
        `终局平均残存车马炮：${(totalAttackers / games).toFixed(2)} / 12` +
        `  无攻击手数占比：${((totalNoAttack / Math.max(1, totalPlies)) * 100).toFixed(1)}%` +
        `  最长连续无攻击：${longestNoAttackOverall}`
);
out(failures === 0 ? "✅ 自测通过：没有崩溃、没有非法行动" : `❌ 有 ${failures} 局出现非法行动`);

process.exitCode = failures === 0 ? 0 : 1;
