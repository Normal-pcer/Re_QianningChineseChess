/**
 * 实验规则（生/死之印·渎死与噬生）自测。
 * 无浏览器：用极简假 DOM 加载 dist 模块，逐条验证规则。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-exp-test-"));
const EXPERIMENTAL_KEY = "qianning.experimental.v1";
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 假 DOM ------------------------------ */

globalThis.HTMLElement = class HTMLElement {};

class FakeClassList {
    constructor() { this.names = new Set(); }
    add(name) { this.names.add(name); }
    remove(name) { this.names.delete(name); }
    contains(name) { return this.names.has(name); }
    toggle(name, force) {
        const want = force === undefined ? !this.names.has(name) : force;
        if (want) this.names.add(name); else this.names.delete(name);
        return want;
    }
}

class FakeElement extends HTMLElement {
    constructor() {
        super();
        const own = {
            id: "", className: "", textContent: "", innerText: "",
            children: [], parentElement: null,
            offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
            width: 545, height: 603, isConnected: true, _innerHTML: "",
            classList: new FakeClassList(),
            style: new Proxy({}, {
                get: (t, k) => (k in t ? t[k] : ""),
                set: (t, k, v) => { t[k] = v; return true; },
            }),
        };
        for (const [key, value] of Object.entries(own)) {
            Object.defineProperty(this, key, { value, writable: true, enumerable: false, configurable: true });
        }
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(value) {
        this._innerHTML = value;
        if (value === "") this.children.length = 0;
    }
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
    removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        return child;
    }
    remove() { this.parentElement?.removeChild(this); }
    setAttribute() {}
    getAttribute() { return null; }
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector(selector) {
        if (!selector.startsWith(".")) return null;
        const name = selector.slice(1);
        return this.children.find((child) => String(child.className).split(/\s+/).includes(name)) ?? null;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

const elementsById = new Map();
globalThis.document = {
    getElementById: (id) => {
        if (!elementsById.has(id)) {
            const element = new FakeElement();
            element.id = id;
            elementsById.set(id, element);
        }
        return elementsById.get(id);
    },
    querySelector: () => new FakeElement(),
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
    addEventListener() {},
    body: new FakeElement(),
};
globalThis.window = globalThis;
globalThis.localStorage = {
    store: new Map(),
    getItem(key) { return this.store.has(key) ? this.store.get(key) : null; },
    setItem(key, value) { this.store.set(key, String(value)); },
    removeItem(key) { this.store.delete(key); },
};
globalThis.localStorage.setItem(EXPERIMENTAL_KEY, "1");

/* ------------------------------ 载入模块 ------------------------------ */

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const originalLog = console.log;
const silence = () => { console.log = () => {}; };
const restore = () => { console.log = originalLog; };

const { pieces, Piece, PieceType, spawnPiece } = await import(moduleUrl("piece.js"));
const { Position } = await import(moduleUrl("position.js"));
const { Team, getPlayerFromTeam } = await import(moduleUrl("team.js"));
const roundModule = await import(moduleUrl("round.js"));
const { setRound, getCurrentTeam, round } = roundModule;
const worldModule = await import(moduleUrl("world.js"));
const currentWorld = () => worldModule.world;
const experimental = await import(moduleUrl("experimental.js"));
const { initGameModules, putPieces, registerGameTriggers } = await import(moduleUrl("gameSetup.js"));
const { TriggerManager } = await import(moduleUrl("trigger.js"));
const { clearSaves, saveCurrent, storeSave, loadSave } = await import(moduleUrl("save.js"));
const lifeMark = await import(moduleUrl("lifeMark.js"));
const tutorials = await import(moduleUrl("tutorials.js"));
const desecration = await import(moduleUrl("desecration.js"));
const blight = await import(moduleUrl("blight.js"));
const { Damage } = await import(moduleUrl("damage.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const { createActionCard } = await import(moduleUrl("actionCard.js"));
const { listCardPoolIds, returnCardById } = await import(moduleUrl("cardLooting.js"));
const selection = await import(moduleUrl("selection.js"));
const { applyDevour, applyBlight, DEVOUR_ID, BLIGHT_ID } = blight;
const { DESECRATION_ID } = desecration;
const { isTimeSpaceExperimentActive } = experimental;
const turnEvents = await import(moduleUrl("turnEvents.js"));

const out = (text) => process.stdout.write(text + "\n");
let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

/* ------------------------------ 工具 ------------------------------ */

function cleanPiece(piece) {
    piece.statusEffects.forEach((effect) => effect.disable());
    piece.statusEffects = [];
    piece.pruneModifiers();
    piece.health = piece.maxHealth.result;
    piece.draw();
}

function resetBoard() {
    silence();
    pieces.length = 0;
    currentWorld().markKind = null;
    currentWorld().retrograde = null;
    currentWorld().voidEntrances = [];
    currentWorld().actionHistory = [];
    turnEvents.resetGameOver();
    initGameModules();
    setRound(0);
    lifeMark.setLastTickedRound(-Infinity);
    clearSaves();
    lifeMark.resetLifeMarkStats();
    tutorials.resetTutorialProgress();
    initExperimental();
    putPieces();
    experimental.applyExperimentalSetup();
    TriggerManager.setTriggers([]);
    registerGameTriggers();
    pieces.forEach(cleanPiece);
    restore();
}

function initExperimental() {
    experimental.initExperimental();
}

function alive(team, type, index = 0) {
    return pieces.filter((p) => !p.dead && p.team === team && p.type === type)[index];
}

function countType(team, type) {
    return pieces.filter((p) => !p.dead && p.team === team && p.type === type).length;
}

function place(piece, x, y) {
    piece.position = new Position(x, y, true);
    piece.draw();
}

/** 只保留 keep 中的棋子存活，其余移出棋盘（不触发将帅阵亡事件）。 */
function keepOnly(keep) {
    for (const p of pieces) {
        if (keep.includes(p)) continue;
        p.dead = true;
        p.position = new Position(-10, -10, true);
        if (p.htmlElement) p.htmlElement.style.display = "none";
    }
}

function putAt(team, type, x, y, index = 0) {
    const p = alive(team, type, index);
    place(p, x, y);
    cleanPiece(p);
    return p;
}

function findEffect(piece, id) {
    return piece.statusEffects.find((e) => e.id === id && e.available) ?? null;
}

function damageNoAttack(target, type, amount) {
    const d = new Damage(type, amount, null, target);
    d.apply();
    return d;
}

function rawMagicFor(target, desiredAfterDefense) {
    const def = target.defense.result / 2;
    return desiredAfterDefense / Math.pow(2, -def / 1000);
}

/* ============================== 1. 实验与轮换 ============================== */

out("=== 1. 新常规（生/死之印）与四印记实验轮换 ===");
resetBoard();
check(isTimeSpaceExperimentActive(), "勾选实验开关后启用四印记新实验");
check(!lifeMark.isLifeMarkRound(19), "round 19 不触发印记");
check(lifeMark.isLifeMarkRound(20), "round 20（第 10 回合）首次触发");
check(!lifeMark.isLifeMarkRound(33) && lifeMark.isLifeMarkRound(34), "round 34（间隔 7 回合）触发");
check(lifeMark.isLifeMarkRound(48), "round 48 再次触发");

const tick1 = lifeMark.tickLifeMarks(20);
check(tick1 !== null && tick1.kind === "life" && tick1.settledKind === null, "首次触发只赋予生之印、不结算");
check(lifeMark.totalLifeMarks(Team.Red) === 3 && lifeMark.totalLifeMarks(Team.Black) === 3, "首次赋予双方各 3 枚生之印");

const tick2 = lifeMark.tickLifeMarks(34);
check(tick2 !== null && tick2.settledKind === "life" && tick2.kind === "death", "round 34：结算生之印后改为赋予死之印");
check(
    tick2.rewards.length === 2 && tick2.rewards.every((r) => r.granted && r.cardId === "desecrationPerson"),
    "生之印结算双方平手各得一张「渎死之人」"
);
check(
    getPlayerFromTeam(Team.Red).actionCards.some((c) => c.id === "desecrationPerson") &&
        getPlayerFromTeam(Team.Black).actionCards.some((c) => c.id === "desecrationPerson"),
    "双方手牌里真的有「渎死之人」"
);
check(lifeMark.totalLifeMarks(Team.Red) === 0 && lifeMark.totalLifeMarks(Team.Black) === 0, "生之印已清空");
const deathMarked = pieces.filter((p) => !p.dead && lifeMark.deathMarkCount(p) > 0);
check(deathMarked.length === 6, "随后双方各获得 3 枚死之印");
const deadDefBefore = deathMarked[0].defense.result;
lifeMark.addDeathMarks(deathMarked[0], 1);
check(Math.abs(deathMarked[0].defense.result - deadDefBefore - 200) < 1e-6, "死之印每枚也 +200 防御");

const tick3 = lifeMark.tickLifeMarks(48);
check(
    tick3 !== null && tick3.settledKind === "death" && tick3.kind === "time" &&
        tick3.rewards.some((r) => r.cardId === "devourPerson"),
    "四印记：结算死之印发「噬生之人」后轮换为时之印"
);
const timeMarked = pieces.filter((p) => !p.dead && lifeMark.markCountOf(p, "time") > 0);
check(timeMarked.length === 6, "时之印双方各赋予 3 枚");
check(timeMarked.every((p) => lifeMark.anyMarkCount(p) === lifeMark.markCountOf(p, "time")), "同一棋子不会混持两种印记");
const timeDefBefore = timeMarked[0].defense.result;
lifeMark.addMarks(timeMarked[0], "time", 1);
check(Math.abs(timeMarked[0].defense.result - timeDefBefore - 200) < 1e-6, "时之印每枚 +200 防御");

const tick4 = lifeMark.tickLifeMarks(62);
check(
    tick4 !== null && tick4.settledKind === "time" && tick4.kind === "space" &&
        tick4.rewards.some((r) => r.cardId === "retrogradePerson"),
    "时之印结算发「逆时之人」并轮换为空之印"
);
const tick5 = lifeMark.tickLifeMarks(76);
check(
    tick5 !== null && tick5.settledKind === "space" && tick5.kind === "life" &&
        tick5.rewards.some((r) => r.cardId === "crackPerson"),
    "空之印结算发「裂空之人」并轮回回生之印"
);

// 常规模式（不勾实验）：生/死交替，发「渎死之人」「噬生之人」
localStorage.removeItem(EXPERIMENTAL_KEY);
resetBoard();
check(!isTimeSpaceExperimentActive(), "不勾选实验时为新常规模式");
lifeMark.tickLifeMarks(20);
const n2 = lifeMark.tickLifeMarks(34);
const n3 = lifeMark.tickLifeMarks(48);
check(n2?.kind === "death" && n3?.kind === "life" && n3.rewards.some((r) => r.cardId === "devourPerson"), "新常规模式生/死之印交替并发对应传说卡");
localStorage.setItem(EXPERIMENTAL_KEY, "1");
resetBoard();
lifeMark.tickLifeMarks(20);

// 手牌已满时奖励作废（红方获胜但手牌已满）
resetBoard();
lifeMark.tickLifeMarks(20);
const redPlayer = getPlayerFromTeam(Team.Red);
while (redPlayer.actionCards.length < 6) redPlayer.actionCards.push(createActionCard("test"));
lifeMark.addLifeMarks(alive(Team.Red, "chariot"), 1); // 红 4 : 黑 3
const tickFull = lifeMark.tickLifeMarks(34);
const redReward = tickFull?.rewards.find((r) => r.team === Team.Red);
check(redPlayer.actionCards.length === 6, "手牌已满时没有塞入第 7 张牌");
check(redReward !== undefined && redReward.granted === false && tickFull?.rewards.length === 1, "胜者手牌已满时奖励发放失败作废");

// 卡池权重为 0 / 取消返还
check(
    ["desecrationPerson", "devourPerson", "retrogradePerson", "crackPerson"].every((id) => listCardPoolIds().includes(id)),
    "四张传说特殊卡都存在于卡池表（权重 0）"
);
resetBoard();
const devourCard = createActionCard("devourPerson");
const desecrationCard = createActionCard("desecrationPerson");
const retroCard = createActionCard("retrogradePerson");
const crackCard = createActionCard("crackPerson");
check(retroCard.rarity === "legendary" && retroCard.theme === "retrograde", "「逆时之人」是蓝色主题传奇卡");
check(crackCard.rarity === "legendary" && crackCard.theme === "crack", "「裂空之人」是传说卡（裂空主题）");
check(
    desecrationCard.rarity === "legendary" && desecrationCard.theme === "desecration",
    "「渎死之人」是传奇卡（五彩白主题）"
);
check(devourCard.rarity === "legendary" && devourCard.theme === "devour", "「噬生之人」是传奇卡（暗红紫主题）");
check(createActionCard("test").rarity === "common", "普通卡仍为普通稀有度");
getPlayerFromTeam(getCurrentTeam()).actionCards.push(devourCard);
devourCard.apply();
check(selection.getCurrentSelection()?.current?.type === "piece", "噬生之人进入选棋子状态");
returnCardById("devourPerson");
check(getPlayerFromTeam(getCurrentTeam()).actionCards.some((c) => c.id === "devourPerson"), "特殊卡取消选择后可返还手牌");

/* ============================== 2. 浴火 ============================== */

out("\n=== 2. 浴火：驱逐 / 魔法伤害 / 初始棋子复苏 ===");
// 2a. 驱逐到最近空闲格点（曼哈顿）
resetBoard();
{
    const [blackPawn, nearEnemy, nearFriend, farEnemy] = [
        alive(Team.Black, "pawn", 0),
        alive(Team.Black, "pawn", 1),
        alive(Team.Red, "pawn", 0),
        alive(Team.Black, "pawn", 2),
    ];
    keepOnly([blackPawn, nearEnemy, nearFriend, farEnemy, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(blackPawn, 4, 4);
    place(nearEnemy, 5, 4); // 切比雪夫 1
    place(nearFriend, 4, 5); // 切比雪夫 1（己方）
    place(farEnemy, 6, 4); // 切比雪夫 2，不受伤
    cleanPiece(blackPawn); cleanPiece(nearEnemy); cleanPiece(nearFriend); cleanPiece(farEnemy);
    const enemyHp = nearEnemy.health;
    const friendHp = nearFriend.health;
    const farHp = farEnemy.health;
    desecration.castBathOfFire(Team.Red, new Position(4, 4, true));
    check(!blackPawn.dead && blackPawn.position.manhattanDistance(new Position(4, 4, true)) === 1, "占用格点的棋子被驱逐到相邻空闲格点");
    const expectedEnemy = 1500 * Math.pow(2, -(nearEnemy.defense.result / 2) / 1000);
    const expectedFriend = 300 * Math.pow(2, -(nearFriend.defense.result / 2) / 1000);
    check(Math.abs(enemyHp - nearEnemy.health - expectedEnemy) < 1e-6, `敌方受到 1500 魔法伤害（${(enemyHp - nearEnemy.health).toFixed(1)}）`);
    check(Math.abs(friendHp - nearFriend.health - expectedFriend) < 1e-6, `己方只受到 20% 伤害（${(friendHp - nearFriend.health).toFixed(1)}）`);
    check(farEnemy.health === farHp, "切比雪夫距离 2 的棋子不受影响");
    check(desecration.initialPieceTypeAt(new Position(4, 4, true)) === null, "中心初始空格无复苏");
    check(!findEffect(nearEnemy, DESECRATION_ID) && !findEffect(nearFriend, DESECRATION_ID), "没有复苏成功就不会赋予渎死");
}

// 2b. 5% 伤害下限
resetBoard();
{
    const target = putAt(Team.Black, "pawn", 5, 4);
    keepOnly([target, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    target.health = target.maxHealth.result * 0.1;
    desecration.castBathOfFire(Team.Red, new Position(4, 4, true));
    check(Math.abs(target.health - target.maxHealth.result * 0.05) < 1e-6, `浴火最多把生命压到 5% 上限（${target.health}）`);
    check(!target.dead, "浴火不会致死");
}

// 2c. 浴火不是攻击：不触发凋零被攻击、不夺生之印
resetBoard();
{
    const [attacker, target] = [alive(Team.Red, "pawn", 0), alive(Team.Black, "pawn", 0)];
    keepOnly([attacker, target, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(target, 5, 4); cleanPiece(target);
    applyBlight(target, 2, currentWorld().round + 5);
    lifeMark.addLifeMarks(target, 2);
    const attackerBeforeDevour = findEffect(attacker, DEVOUR_ID);
    desecration.castBathOfFire(Team.Red, new Position(4, 4, true));
    const blightNow = findEffect(target, BLIGHT_ID);
    check(blightNow !== null && blightNow.level === 2, "浴火不触发凋零的「被攻击」升级");
    check(lifeMark.lifeMarkCount(attacker) === 0 && lifeMark.lifeMarkCount(target) === 2, "浴火不夺取生之印");
    check(attackerBeforeDevour === null && findEffect(attacker, DEVOUR_ID) === null, "浴火不施加噬生");
}

// 2d. 复苏：按初始棋子类型、双复苏、超上限生成额外棋子
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    const horse = alive(Team.Red, "horse", 0);
    const gun = alive(Team.Red, "gun", 0);
    // 先把出生格附近清空，避免伤害干扰断言
    keepOnly([redMaster, blackMaster, horse, gun]);
    place(redMaster, 4, 0);
    place(blackMaster, 4, 9);
    // 阵亡一马一炮：浴火在 (1,0) 复苏马，随后渎死按原规则选剩余最少的炮复苏
    horse.dead = true;
    gun.dead = true;
    horse.position = new Position(-10, -10, true);
    gun.position = new Position(-10, -10, true);
    silence();
    desecration.castBathOfFire(Team.Red, new Position(1, 0, true));
    restore();
    const revivedHorse = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "horse");
    check(Boolean(revivedHorse) && revivedHorse.position.x === 1 && revivedHorse.position.y === 0, "浴火在该格复苏了初始棋子类型的己方马");
    check(revivedHorse !== undefined && revivedHorse.health === revivedHorse.maxHealth.result, "浴火复苏满血");
    check(revivedHorse !== undefined && findEffect(revivedHorse, DESECRATION_ID) !== null, "浴火复苏成功后立即赋予渎死");
    const revivedGun = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "gun");
    check(Boolean(revivedGun), "渎死施加后按生之印规则又复苏了一个己方炮（双复苏）");
    check(
        revivedHorse !== undefined && revivedGun !== undefined &&
            findEffect(revivedHorse, "initialProtection") !== null &&
            findEffect(revivedGun, "initialProtection") !== null,
        "渎死为自己与新复苏的棋子都赋予初始之护"
    );
    const protection = revivedHorse ? findEffect(revivedHorse, "initialProtection") : null;
    check(protection !== null && protection.expire === 3, `初始之护持续 2 回合（过期 round ${protection?.expire}）`);
}

// 2e. 初始棋子为将/帅 → 不复苏；可超过原上限生成额外棋子
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    keepOnly([redMaster, blackMaster]);
    place(redMaster, 4, 0); place(blackMaster, 4, 9); cleanPiece(redMaster);
    const redPawn = alive(Team.Red, "pawn");
    redMaster.health = redMaster.maxHealth.result;
    // 初始为将的格点 (4,0) 不复苏
    const masterDeadCount = pieces.filter((p) => p.dead && p.type === "master").length;
    silence();
    desecration.castBathOfFire(Team.Red, new Position(4, 0, true));
    restore();
    check(findEffect(redMaster, DESECRATION_ID) === null, "初始棋子为将/帅时没有复苏，也不赋予渎死");
    check(pieces.filter((p) => p.dead && p.type === "master").length === masterDeadCount, "没有额外复活将帅");
}

resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    const horse1 = alive(Team.Red, "horse", 0);
    const horse2 = alive(Team.Red, "horse", 1);
    keepOnly([redMaster, blackMaster, horse1, horse2]);
    place(redMaster, 4, 0); place(blackMaster, 4, 9);
    place(horse1, 0, 3); place(horse2, 2, 3); // 远离 (1,0)，且两匹红马都存活
    cleanPiece(horse1); cleanPiece(horse2);
    const beforeHorses = countType(Team.Red, "horse");
    silence();
    desecration.castBathOfFire(Team.Red, new Position(1, 0, true));
    restore();
    const extra = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "horse" && p !== horse1 && p !== horse2);
    check(beforeHorses === 2 && countType(Team.Red, "horse") === 3, `己方马全存活时浴火额外生成一匹马（超过原上限，现有 ${countType(Team.Red, "horse")}）`);
    check(extra !== undefined && extra.id === "red-horse3" && extra.htmlElement !== null, `额外棋子的稳定 id 与元素已创建（${extra?.id}）`);
}

// 2f. 浴火复苏的象在敌方半场可活动，回到己方半场后恢复限制
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    const redElephant = alive(Team.Red, "elephant", 0);
    keepOnly([redMaster, blackMaster, redElephant]);
    place(redMaster, 4, 0); place(blackMaster, 4, 0); // 将帅都不在附近
    redElephant.dead = true;
    redElephant.position = new Position(-10, -10, true);
    silence();
    desecration.castBathOfFire(Team.Red, new Position(2, 9, true));
    restore();
    const revived = pieces.find((p) => !p.dead && p.team === Team.Red && p.type === "elephant");
    check(revived !== undefined && revived.position.x === 2 && revived.position.y === 9, "红相在敌方半场 (2,9) 被复苏");
    const enemyHalfMoves = revived?.destinations ?? [];
    check(enemyHalfMoves.some((pos) => pos.y >= 5), "位于敌方半场的相可以把敌方半场作为落点");
    // 走到己方半场后限制恢复
    if (revived) {
        place(revived, 2, 3);
        const ownMoves = revived.destinations;
        check(ownMoves.length > 0 && ownMoves.every((pos) => pos.y <= 4), "踏上己方半场后相只能在己方半场活动");
        // 被击退到敌方半场同理
        place(revived, 2, 7);
        check(revived.destinations.some((pos) => pos.y >= 5), "被击退到敌方半场的相也按相同规则活动");
    }
}

// 2g. 浴火打将帅触发御守三晖
resetBoard();
{
    const blackMaster = alive(Team.Black, "master");
    keepOnly([alive(Team.Red, "master"), blackMaster]);
    place(alive(Team.Red, "master"), 0, 0);
    place(blackMaster, 4, 9); cleanPiece(blackMaster);
    const before = blackMaster.health;
    silence();
    desecration.castBathOfFire(Team.Red, new Position(4, 8, true));
    restore();
    check(blackMaster.health < before, "浴火魔法伤害命中敌方将帅");
    check(findEffect(blackMaster, "masterSelfDefense") !== null, "浴火打中将帅触发「御守三晖」");
}

/* ============================== 3. 渎死 ============================== */

out("\n=== 3. 渎死：每轮 400/500、钳制、死亡触发生死契约与自身 5% 复苏 ===");
// 3a. 每轮扣 400 给相邻受伤己方回 500；不计入受伤
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const ally = alive(Team.Red, "pawn", 1);
    const master = alive(Team.Red, "master");
    keepOnly([carrier, ally, master, alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(ally, 4, 5); place(master, 3, 4);
    cleanPiece(carrier); cleanPiece(ally); cleanPiece(master);
    place(alive(Team.Black, "master"), 0, 9);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    // 去掉 applyDesecration 可能复苏的棋子干扰（上面只留了这些，reviveOne 找不到阵亡目标，无复苏）
    const carrierMax = carrier.maxHealth.result;
    carrier.health = carrierMax;
    ally.health = ally.maxHealth.result * 0.5;
    master.health = master.maxHealth.result * 0.5;
    const effect = findEffect(carrier, DESECRATION_ID);
    check(effect !== null, "目标获得渎死");
    const beforeAlly = ally.health;
    const beforeMaster = master.health;
    silence();
    effect?.runContinuedAction(carrier);
    restore();
    check(Math.abs(carrier.health - (carrierMax - 400)) < 1e-6, "每轮消耗 400 生命");
    check(Math.abs(ally.health - Math.min(ally.maxHealth.result, beforeAlly + 500)) < 1e-6, "相邻受伤己方回复 500");
    check(master.health === beforeMaster, "将/帅即使相邻受伤也不被治疗");
    check(Number(effect?.extra?.taken ?? 0) === 0, "400 消耗不计入持续期间受伤");
}

// 3a-2. 范围曼哈顿 ≤3、至多 2 枚且优先生命占比最低；75% 边界、将帅与自身不入选
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const near = alive(Team.Red, "pawn", 1);
    const mid = alive(Team.Red, "pawn", 2);
    const high = alive(Team.Red, "pawn", 3);
    const far = alive(Team.Red, "pawn", 4);
    const boundary = alive(Team.Red, "guard", 0);
    const master = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    keepOnly([carrier, near, mid, high, far, boundary, master, blackMaster]);
    place(carrier, 4, 4);
    place(near, 4, 5); // 距离 1，生命 60%
    place(mid, 7, 4); // 距离 3，生命 30%
    place(high, 5, 6); // 距离 3，生命 70%
    place(far, 8, 4); // 距离 4，生命 10%（超范围）
    place(boundary, 4, 2); // 距离 2，恰好 75%（不入选）
    place(master, 3, 4); // 距离 1，生命 20%（将/帅除外）
    place(blackMaster, 0, 9);
    for (const piece of [carrier, near, mid, high, far, boundary, master]) cleanPiece(piece);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    carrier.health = carrier.maxHealth.result * 0.8;
    near.health = near.maxHealth.result * 0.6;
    mid.health = mid.maxHealth.result * 0.3;
    high.health = high.maxHealth.result * 0.7;
    far.health = far.maxHealth.result * 0.1;
    boundary.health = boundary.maxHealth.result * 0.75;
    master.health = master.maxHealth.result * 0.2;
    const before = {
        carrier: carrier.health,
        near: near.health,
        mid: mid.health,
        high: high.health,
        far: far.health,
        boundary: boundary.health,
        master: master.health,
    };
    const effect = findEffect(carrier, DESECRATION_ID);
    silence();
    effect?.runContinuedAction(carrier);
    restore();
    check(Math.abs(carrier.health - (before.carrier - 400)) < 1e-6, "范围内有候选时消耗 400（只扣一次）");
    check(
        Math.abs(mid.health - Math.min(mid.maxHealth.result, before.mid + 500)) < 1e-6,
        "距离 3 且生命占比最低的候选优先回复 500"
    );
    check(
        Math.abs(near.health - Math.min(near.maxHealth.result, before.near + 500)) < 1e-6,
        "距离 1 的第二低占比候选回复 500"
    );
    check(high.health === before.high, "同在范围内但占比第三的候选不治疗（至多 2 枚）");
    check(far.health === before.far, "曼哈顿距离 4 的己方不治疗");
    check(boundary.health === before.boundary, "恰好 75% 生命的己方不纳入候选");
    check(master.health === before.master, "将/帅不纳入候选");
}

// 3a-3. 范围内只有恰好 75% 的己方：不触发、不扣血
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const boundary = alive(Team.Red, "guard", 0);
    const master = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    keepOnly([carrier, boundary, master, blackMaster]);
    place(carrier, 4, 4);
    place(boundary, 4, 2); // 距离 2
    place(master, 0, 0);
    place(blackMaster, 8, 9);
    cleanPiece(carrier);
    cleanPiece(boundary);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    carrier.health = carrier.maxHealth.result;
    boundary.health = boundary.maxHealth.result * 0.75;
    const effect = findEffect(carrier, DESECRATION_ID);
    silence();
    effect?.runContinuedAction(carrier);
    restore();
    check(carrier.health === carrier.maxHealth.result, "无候选时不消耗生命");
    check(boundary.health === boundary.maxHealth.result * 0.75, "恰好 75% 的己方不回复");
}

// 3a-4. 并列时按棋子创建顺序取前两名
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const first = alive(Team.Red, "pawn", 1);
    const second = alive(Team.Red, "pawn", 2);
    const third = alive(Team.Red, "pawn", 3);
    const master = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    keepOnly([carrier, first, second, third, master, blackMaster]);
    place(carrier, 4, 4);
    place(first, 4, 5); // 距离 1
    place(second, 4, 6); // 距离 2
    place(third, 4, 7); // 距离 3
    place(master, 0, 0);
    place(blackMaster, 8, 9);
    for (const piece of [carrier, first, second, third]) cleanPiece(piece);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    carrier.health = carrier.maxHealth.result * 0.8;
    for (const piece of [first, second, third]) piece.health = piece.maxHealth.result * 0.5;
    const beforeThird = third.health;
    const beforeSecond = second.health;
    const effect = findEffect(carrier, DESECRATION_ID);
    silence();
    effect?.runContinuedAction(carrier);
    restore();
    check(
        Math.abs(first.health - Math.min(first.maxHealth.result, first.maxHealth.result * 0.5 + 500)) < 1e-6 &&
            Math.abs(second.health - Math.min(second.maxHealth.result, beforeSecond + 500)) < 1e-6,
        "同占比并列时优先创建顺序靠前的两枚"
    );
    check(third.health === beforeThird, "并列第三枚不治疗");
}

// 3b. 扣除 400 后低于 33% → 钳制到 33%，依然回血，然后结束并回复 50% 已受伤
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const ally = alive(Team.Red, "pawn", 1);
    keepOnly([carrier, ally, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(ally, 4, 5); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier); cleanPiece(ally);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    const max = carrier.maxHealth.result;
    const floor = max * 0.33;
    carrier.health = max;
    // 先承受 300 实际伤害，累计 taken=300
    damageNoAttack(carrier, DamageType.Magic, rawMagicFor(carrier, 300));
    check(Math.abs(carrier.health - (max - 300)) < 1e-6, "先受到 300 点伤害");
    const effect = findEffect(carrier, DESECRATION_ID);
    check(Number(effect?.extra?.taken ?? 0) === 300, "持有者受伤被累计（300）");
    // 把血量设到扣 400 后会低于 33%：例如 33% + 200 = 400 扣后小于 33%
    carrier.health = floor + 200;
    ally.health = max * 0.3;
    const beforeAlly = ally.health;
    silence();
    effect?.runContinuedAction(carrier);
    restore();
    // 结束后回复 300 * 0.5 = 150：钳制到 floor 后加 150
    check(Math.abs(carrier.health - (floor + 150)) < 1e-6, `钳制到 33% 后结束并回复 50% 累计伤害（${carrier.health.toFixed(1)} = ${floor} + 150）`);
    check(Math.abs(ally.health - (beforeAlly + 500)) < 1e-6, "触发结束的本轮仍给周围回复 500");
    check(findEffect(carrier, DESECRATION_ID) === null, "触发钳制后渎死效果结束");
    check(findEffect(carrier, desecration.LIFE_CONTRACT_ID) === null, "因扣血钳制结束不授予生死契约");
}

// 3c. 受其他伤害后低于 33% → 不钳制，直接结束并回复 50%
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    keepOnly([carrier, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    const max = carrier.maxHealth.result;
    carrier.health = max;
    damageNoAttack(carrier, DamageType.Magic, rawMagicFor(carrier, 100));
    const effect = findEffect(carrier, DESECRATION_ID);
    check(effect !== null, "前置：仍有渎死");
    // 打到 30% 血量（低于 33%）
    const desired = carrier.health - max * 0.30;
    damageNoAttack(carrier, DamageType.Magic, rawMagicFor(carrier, desired));
    // 100+desired 的 50% 回复（不钳制到 33%，而是先扣到 30% 左右再回复）
    const expected = max * 0.30 + (100 + desired) * 0.5;
    check(Math.abs(carrier.health - expected) < 1e-6, `不钳制，直接结束并回复累计伤害的 50%（${carrier.health.toFixed(1)}）`);
    check(findEffect(carrier, DESECRATION_ID) === null, "低于 33% 后渎死效果结束");
    check(findEffect(carrier, desecration.LIFE_CONTRACT_ID) === null, "因受伤低于 33% 结束不授予生死契约");
}

// 3d. 其他己方棋子死亡：不再救到 5%，随机一个渎死结束并给持有者授予生死契约
resetBoard();
{
    const carrier1 = alive(Team.Red, "pawn", 0);
    const carrier2 = alive(Team.Red, "pawn", 1);
    const victim = alive(Team.Red, "pawn", 2);
    keepOnly([carrier1, carrier2, victim, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier1, 2, 4); place(carrier2, 6, 4); place(victim, 4, 4);
    place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier1); cleanPiece(carrier2); cleanPiece(victim);
    silence();
    desecration.applyDesecration(carrier1);
    desecration.applyDesecration(carrier2);
    restore();
    victim.health = 200;
    const beforeCarrier1 = findEffect(carrier1, DESECRATION_ID);
    const beforeCarrier2 = findEffect(carrier2, DESECRATION_ID);
    check(beforeCarrier1 !== null && beforeCarrier2 !== null, "两个渎死同时在场");
    silence();
    damageNoAttack(victim, DamageType.None, 999999);
    restore();
    check(victim.dead && victim.health <= 0, `其他己方棋子正常死亡、不被救活（生命 ${victim.health}）`);
    const remaining = [carrier1, carrier2].filter((p) => findEffect(p, DESECRATION_ID) !== null).length;
    check(remaining === 1, `多个渎死随机一个触发结束（剩余 ${remaining} 个）`);
    const withContract = [carrier1, carrier2].filter((p) => findEffect(p, desecration.LIFE_CONTRACT_ID) !== null);
    check(withContract.length === 1, "恰好失去渎死的那个持有者获得生死契约");
    if (withContract[0]) {
        check(findEffect(withContract[0], DESECRATION_ID) === null, "获得生死契约的持有者其渎死已结束");
    }
}

// 3e. 持有者自己被一击致死：压到上限 5%（不额外回血），结束自己的渎死并获得生死契约，不消耗队友渎死
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    const otherCarrier = alive(Team.Red, "pawn", 1);
    keepOnly([carrier, otherCarrier, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(otherCarrier, 6, 4); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier); cleanPiece(otherCarrier);
    silence();
    desecration.applyDesecration(carrier);
    desecration.applyDesecration(otherCarrier);
    restore();
    // 去掉渎死带来的 2 回合初始之护，方便验证自身致死保护本身
    for (const p of [carrier, otherCarrier]) {
        const prot = p.statusEffects.find((e) => e.id === "initialProtection");
        if (prot) prot.disable();
        p.statusEffects = p.statusEffects.filter((e) => e.id !== "initialProtection");
        p.pruneModifiers();
    }
    const max = carrier.maxHealth.result;
    carrier.health = max;
    // 先受伤 400 并仍然高于 33%
    damageNoAttack(carrier, DamageType.Magic, rawMagicFor(carrier, 400));
    check(Math.abs(carrier.health - (max - 400)) < 1e-6, "此前已受伤 400");
    silence();
    damageNoAttack(carrier, DamageType.None, 999999);
    restore();
    check(!carrier.dead, "持有者自己被一击致死时未死亡");
    check(Math.abs(carrier.health - max * 0.05) < 1e-6, `生命精确控制在上限 5%（${carrier.health.toFixed(1)}）`);
    check(findEffect(carrier, DESECRATION_ID) === null, "自身致死触发后自己的渎死结束");
    check(findEffect(carrier, desecration.LIFE_CONTRACT_ID) !== null, "自身致死复苏后同时获得生死契约");
    check(findEffect(otherCarrier, DESECRATION_ID) !== null, "自身致死只消耗自己的渎死，不消耗队友的渎死");
    check(findEffect(otherCarrier, desecration.LIFE_CONTRACT_ID) === null, "队友的渎死未触发，队友不获得生死契约");
}

// 3f-1. 其他己方棋子死亡使渎死结束 → 持有者获得「生死契约」，下次攻击全图选目标且必暴击，攻击后消耗
resetBoard();
{
    const LIFE_CONTRACT_ID = desecration.LIFE_CONTRACT_ID;
    const carrier = alive(Team.Red, "pawn", 0);
    const victim = alive(Team.Red, "pawn", 2);
    const farEnemy = alive(Team.Black, "chariot", 0);
    const farEnemy2 = alive(Team.Black, "chariot", 1);
    keepOnly([carrier, victim, farEnemy, farEnemy2, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 2, 4); place(victim, 4, 4);
    place(farEnemy, 8, 8); place(farEnemy2, 8, 0);
    place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 0, 9);
    for (const p of [carrier, victim, farEnemy, farEnemy2]) cleanPiece(p);
    const baseCrit = carrier.criticalRate.result;
    silence();
    desecration.applyDesecration(carrier);
    restore();
    check(!carrier.attackTargets.some((pos) => pos.integerGrid().nearby(farEnemy.position)), "前置：兵平时够不到远处黑车");

    victim.health = 200;
    silence();
    damageNoAttack(victim, DamageType.None, 999999);
    restore();
    check(victim.dead, "前置：其他友方棋子正常死亡");
    check(findEffect(carrier, DESECRATION_ID) === null, "前置：友方死亡后渎死结束");
    const contract = findEffect(carrier, LIFE_CONTRACT_ID);
    check(contract !== null && contract.expire === Infinity, "其他友方死亡导致渎死结束后，持有者获得无时限「生死契约」");
    check(contract?.name === "生死契约", "新效果名为「生死契约」");
    check(carrier.criticalRate.result >= 1, `生死契约期间暴击率 +100%（当前 ${carrier.criticalRate.result}）`);
    check(
        carrier.attackTargets.some((pos) => pos.integerGrid().nearby(farEnemy.position)) &&
            carrier.attackTargets.some((pos) => pos.integerGrid().nearby(farEnemy2.position)),
        "生死契约期间攻击目标覆盖棋盘远处棋子"
    );
    check(carrier.SimulateAttack(farEnemy).isCritical === true, "生死契约期间模拟攻击必定暴击");

    silence();
    const attacked = carrier.attack(farEnemy);
    restore();
    check(attacked === true, "持有生死契约可成功主动攻击远处目标");
    check(findEffect(carrier, LIFE_CONTRACT_ID) === null, "主动攻击后「生死契约」被移除");
    check(Math.abs(carrier.criticalRate.result - baseCrit) < 1e-9, "移除后暴击率恢复基础值");
    check(
        !carrier.attackTargets.some((pos) => pos.integerGrid().nearby(new Position(8, 0, true))),
        "移除后攻击范围恢复正常（不再全图可选）"
    );
}

// 3f-2. 持有者自己被一击致死 → 复苏至 5% 生命并获得「生死契约」
resetBoard();
{
    const LIFE_CONTRACT_ID = desecration.LIFE_CONTRACT_ID;
    const carrier = alive(Team.Red, "pawn", 0);
    keepOnly([carrier, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier);
    silence();
    desecration.applyDesecration(carrier);
    restore();
    const prot = carrier.statusEffects.find((e) => e.id === "initialProtection");
    if (prot) prot.disable();
    carrier.statusEffects = carrier.statusEffects.filter((e) => e.id !== "initialProtection");
    carrier.pruneModifiers();
    silence();
    damageNoAttack(carrier, DamageType.None, 999999);
    restore();
    check(!carrier.dead && findEffect(carrier, DESECRATION_ID) === null, "前置：自己被复苏且渎死结束");
    check(Math.abs(carrier.health - carrier.maxHealth.result * 0.05) < 1e-6, "满血被一击致死复苏后生命为上限 5%");
    check(findEffect(carrier, LIFE_CONTRACT_ID) !== null, "自己复苏触发结束同时获得生死契约");
}

// 3f-3. 非致死保护结束（重复施加替换旧渎死）不授予生死契约
resetBoard();
{
    const carrier = alive(Team.Red, "pawn", 0);
    keepOnly([carrier, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 4, 4); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(carrier);
    silence();
    desecration.applyDesecration(carrier);
    desecration.applyDesecration(carrier);
    restore();
    check(findEffect(carrier, DESECRATION_ID) !== null, "重复施加后仍有新渎死");
    check(findEffect(carrier, desecration.LIFE_CONTRACT_ID) === null, "覆盖旧渎死不授予生死契约");
}

// 3f-4. 生死契约可随存档保存/读档还原，读档后攻击仍必暴击并消耗效果
resetBoard();
{
    const LIFE_CONTRACT_ID = desecration.LIFE_CONTRACT_ID;
    const carrier = alive(Team.Red, "horse", 0);
    const farEnemy = alive(Team.Black, "pawn", 4);
    keepOnly([carrier, farEnemy, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(carrier, 1, 2); place(farEnemy, 8, 7);
    place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 4, 9);
    for (const p of [carrier, farEnemy]) cleanPiece(p);
    desecration.grantLifeContract(carrier);
    silence();
    saveCurrent();
    storeSave();
    restore();
    cleanPiece(carrier);
    silence();
    loadSave();
    restore();
    const restored = pieces.find((p) => p.id === carrier.id);
    const restoredTarget = pieces.find((p) => p.id === farEnemy.id);
    check(restored !== undefined && findEffect(restored, LIFE_CONTRACT_ID) !== null, "读档还原「生死契约」状态");
    check(
        restored !== undefined && restored.attackTargets.some((pos) => pos.integerGrid().nearby(restoredTarget.position)),
        "读档后全图攻击策略修饰器仍生效"
    );
    check(restored !== undefined && restored.criticalRate.result >= 1, "读档后暴击率加成仍生效");
    silence();
    const attacked = restored?.attack(restoredTarget) ?? false;
    restore();
    check(attacked && findEffect(restored, LIFE_CONTRACT_ID) === null, "读档后主动攻击消耗「生死契约」");
}

/* ============================== 4. 噬生 / 凋零 ============================== */

out("\n=== 4. 噬生之人 / 噬生 / 凋零 ===");
// 4a. 施加噬生 II 限制
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    check(applyDevour(redMaster, 2, null) === false && findEffect(redMaster, DEVOUR_ID) === null, "噬生之人不能选将/帅（也不能施加噬生 II）");
    const blackHorse = alive(Team.Black, "horse");
    check(applyDevour(blackHorse, 2, null) === true && findEffect(blackHorse, DEVOUR_ID)?.level === 2, "可以选择双方棋子（含敌方）施加噬生 II");
    check(findEffect(blackHorse, DEVOUR_ID)?.expire === Infinity, "噬生 II 无时限直到下一次攻击");
}

// 4b. 例：A(噬生II) 攻击 C → C 得凋零II、友军蔓延、A 降为 I；B 再攻 C → C 升 III、B 得噬生 I
resetBoard();
{
    const A = alive(Team.Red, "pawn", 0);
    const B = alive(Team.Red, "pawn", 1);
    const C = alive(Team.Black, "pawn", 0);
    const D = alive(Team.Black, "pawn", 1); // 距离 C 1
    const E = alive(Team.Black, "pawn", 2); // 距离 C 2
    const F = alive(Team.Black, "pawn", 3); // 距离 C 1（远处近邻 D 的邻格）用于检测不递归
    keepOnly([A, B, C, D, E, F, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(A, 4, 4); place(B, 4, 6); place(C, 4, 5);
    place(D, 3, 5); // d=1
    place(E, 4, 3); // d=2 from C
    place(F, 2, 5); // d=2 from C, d=1 from D
    place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    [A, B, C, D, E, F].forEach(cleanPiece);
    applyDevour(A, 2, null);
    silence();
    A.attack(C);
    restore();
    check(C.statusEffects.some((e) => e.id === BLIGHT_ID && e.level === 2), "C 被施加凋零 II");
    const cBlight = findEffect(C, BLIGHT_ID);
    check(cBlight?.expire === currentWorld().round + 5, "凋零 II 持续 3 回合（6 轮）");
    check(D.statusEffects.some((e) => e.id === BLIGHT_ID && e.level === 1), "C 的相邻友军 D 被蔓延凋零 I");
    check(findEffect(E, BLIGHT_ID) === null, "距离 2 的 E 不被蔓延（II 级半径 1）");
    check(findEffect(F, BLIGHT_ID) === null, "蔓延不递归（F 虽邻接 D，但不在 C 的范围内）");
    check(findEffect(A, DEVOUR_ID)?.level === 1 && findEffect(A, DEVOUR_ID)?.expire === currentWorld().round + 5, "A 的噬生 II 降为 I，持续 3 回合");

    // B 再攻击 C：C 的凋零升级为 III，B 获得噬生 I
    const expireBefore = cBlight?.expire ?? 0;
    // 模拟推进 2 轮后攻击，验证持续时间刷新
    currentWorld().round = 2;
    silence();
    B.attack(C);
    restore();
    check(findEffect(C, BLIGHT_ID)?.level === 3, `B 攻击后 C 的凋零升级为 III（实际 ${findEffect(C, BLIGHT_ID)?.level}）`);
    check(findEffect(B, DEVOUR_ID)?.level === 1 && findEffect(B, DEVOUR_ID)?.expire === 2 + 5, "B 获得 3 回合噬生 I");
    check(findEffect(D, BLIGHT_ID)?.level === 2, "C 以 III 级再蔓延：D 升为凋零 II");
    check(findEffect(E, BLIGHT_ID)?.level === 1, "距离 2 的 E 获得凋零 I");
    check((findEffect(C, BLIGHT_ID)?.expire ?? 0) >= 2 + 5, "C 的凋零持续时间刷新为接下来的 3 回合");
    check(expireBefore > 0, "（前置凋零存在）");
}

// 4c. 致命攻击也触发凋零升级/蔓延/给攻击者噬生 I；将帅攻击者不获得噬生 I
resetBoard();
{
    const B = alive(Team.Red, "horse");
    const C = alive(Team.Black, "pawn", 0);
    const D = alive(Team.Black, "pawn", 1);
    const blackMaster = alive(Team.Black, "master");
    keepOnly([B, C, D, blackMaster, alive(Team.Red, "master")]);
    place(B, 4, 4); place(C, 4, 5); place(D, 3, 5); place(blackMaster, 0, 9); place(alive(Team.Red, "master"), 8, 0);
    [B, C, D].forEach(cleanPiece);
    applyBlight(C, 2, currentWorld().round + 5);
    C.health = 1;
    silence();
    B.attack(C);
    restore();
    check(C.dead, "C 被致命一击击杀");
    check(C.statusEffects.some((e) => e.id === BLIGHT_ID && e.level === 3), "致命攻击仍触发凋零升级（II→III）");
    check(findEffect(D, BLIGHT_ID)?.level === 2, "致命攻击仍从死前格点蔓延给 D（III 级下 d=1 → II）");
    check(findEffect(B, DEVOUR_ID)?.level === 1, "致命攻击仍给攻击者施加噬生 I");
}
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const C = alive(Team.Black, "pawn", 0);
    keepOnly([redMaster, C, alive(Team.Black, "master")]);
    place(redMaster, 4, 5); place(C, 4, 6); place(alive(Team.Black, "master"), 0, 9);
    cleanPiece(redMaster); cleanPiece(C);
    applyBlight(C, 1, currentWorld().round + 5);
    silence();
    redMaster.attack(C);
    restore();
    check(findEffect(C, BLIGHT_ID)?.level === 2, "将帅攻击带凋零的棋子仍会触发其升级");
    check(findEffect(redMaster, DEVOUR_ID) === null, "将帅作为攻击者不会获得噬生 I");
}

// 4d. 凋零每轮伤害、等级 ≥5 同伤害、可致死
resetBoard();
{
    const victim = alive(Team.Black, "pawn", 0);
    keepOnly([victim, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(victim, 4, 4); place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    cleanPiece(victim);
    applyBlight(victim, 1, currentWorld().round + 5);
    const e = findEffect(victim, BLIGHT_ID);
    const hp0 = victim.health;
    const expected1 = 0.02 * victim.maxHealth.result * Math.pow(2, -(victim.defense.result / 2) / 1000);
    silence();
    e?.runContinuedAction(victim);
    restore();
    check(Math.abs(hp0 - victim.health - expected1) < 1e-6, `凋零 I 每轮造成上限 2% 魔法伤害（${(hp0 - victim.health).toFixed(2)}）`);
    // 等级 5/6/7 伤害相同（7% 上限）
    const dmgFor = (level) => {
        cleanPiece(victim);
        victim.statusEffects = [];
        const eff = applyBlight(victim, level, currentWorld().round + 5);
        const actual = findEffect(victim, BLIGHT_ID);
        const before = victim.health;
        silence();
        actual?.runContinuedAction(victim);
        restore();
        return before - victim.health;
    };
    const d5 = dmgFor(5), d6 = dmgFor(6), d7 = dmgFor(7);
    check(d5 > 0 && Math.abs(d5 - d6) < 1e-6 && Math.abs(d6 - d7) < 1e-6, "凋零等级 ≥5 的伤害相同（都是 7%）");
    // 可致死
    cleanPiece(victim);
    victim.statusEffects = [];
    applyBlight(victim, 5, currentWorld().round + 5);
    victim.health = 1;
    silence();
    findEffect(victim, BLIGHT_ID)?.runContinuedAction(victim);
    restore();
    check(victim.dead, "凋零伤害可以致死");
}

// 4e. 噬生 I 回血：所有持有者各自回，按伤害数字（含溢出），最终不超过 50% 上限
resetBoard();
{
    const holder1 = alive(Team.Red, "pawn", 0);
    const holder2 = alive(Team.Red, "pawn", 1);
    const holderHigh = alive(Team.Red, "pawn", 2);
    const target = alive(Team.Black, "pawn", 0);
    keepOnly([holder1, holder2, holderHigh, target, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(holder1, 0, 0); place(holder2, 1, 0); place(holderHigh, 2, 0); place(target, 4, 4);
    place(alive(Team.Red, "master"), 4, 0); place(alive(Team.Black, "master"), 8, 9);
    [holder1, holder2, holderHigh, target].forEach(cleanPiece);
    applyDevour(holder1, 1, 3);
    applyDevour(holder2, 1, 3);
    applyDevour(holderHigh, 1, 3);
    holder1.health = holder1.maxHealth.result * 0.49;
    holder2.health = holder2.maxHealth.result * 0.4;
    holderHigh.health = holderHigh.maxHealth.result * 0.6;
    applyBlight(target, 1, currentWorld().round + 5);
    target.health = 100; // 血量很低，测试溢出伤害按伤害数字计算
    const effect = findEffect(target, BLIGHT_ID);
    const damageNumber = 0.02 * target.maxHealth.result * Math.pow(2, -(target.defense.result / 2) / 1000);
    const before1 = holder1.health, before2 = holder2.health, beforeHigh = holderHigh.health;
    silence();
    effect?.runContinuedAction(target);
    restore();
    const cap = holder1.maxHealth.result * 0.5;
    check(Math.abs(holder1.health - Math.min(cap, before1 + damageNumber * 0.5)) < 1e-6, "噬生 I 持有者按伤害数字（含溢出）的 50% 回血");
    check(Math.abs(holder2.health - Math.min(cap, before2 + damageNumber * 0.5)) < 1e-6, "第二个噬生 I 持有者同样各自回血");
    check(holderHigh.health === beforeHigh, "最终血量已超过 50% 上限的持有者不回血");
}

// 4f. 周围取最高凋零等级 +1（只看曼哈顿 1 的己方棋子）
resetBoard();
{
    const B = alive(Team.Red, "pawn", 0);
    const C = alive(Team.Black, "pawn", 0);
    const D = alive(Team.Black, "pawn", 1);
    const E = alive(Team.Black, "pawn", 2);
    keepOnly([B, C, D, E, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    place(B, 4, 4); place(C, 4, 5); place(D, 5, 5); place(E, 5, 7); // E 距 C 3，但距离 D 2
    place(alive(Team.Red, "master"), 0, 0); place(alive(Team.Black, "master"), 8, 9);
    [B, C, D, E].forEach(cleanPiece);
    applyBlight(C, 1, currentWorld().round + 5);
    applyBlight(D, 3, currentWorld().round + 5); // 相邻友军最高 III
    silence();
    B.attack(C);
    restore();
    check(findEffect(C, BLIGHT_ID)?.level === 4, `C 升为周围最高 III +1 = IV（实际 ${findEffect(C, BLIGHT_ID)?.level}）`);
    check(findEffect(D, BLIGHT_ID)?.level === 3, "相邻友军 D 不被改变（只有被攻击者升级）");
}


// 4g. 卡牌选择流程：噬生之人选棋子（不能选将帅）、渎死之人选格点
resetBoard();
{
    const card = createActionCard("devourPerson");
    const player = getPlayerFromTeam(getCurrentTeam());
    player.actionCards.push(card);
    player.actionCards.splice(player.actionCards.indexOf(card), 1); // 模拟出牌时先从手牌移除
    selection.resetMainSelection();
    silence();
    card.apply();
    restore();
    check(selection.getCurrentSelection()?.current?.type === "piece", "噬生之人选牌后进入选棋子状态");
    const master = alive(Team.Red, "master");
    const target = alive(Team.Black, "horse");
    silence();
    selection.onPieceClick(master);
    restore();
    check(findEffect(master, DEVOUR_ID) === null && selection.getCurrentSelection() !== null, "不能选择将/帅，选择状态保留");
    silence();
    selection.onPieceClick(target);
    restore();
    check(findEffect(target, DEVOUR_ID)?.level === 2, "点击非将帅棋子后施加噬生 II");
}
resetBoard();
{
    const card = createActionCard("desecrationPerson");
    selection.resetMainSelection();
    silence();
    card.apply();
    restore();
    check(selection.getCurrentSelection()?.current?.type === "grid", "渎死之人选牌后进入选格点状态");
    const redHorsesBefore = countType(Team.Red, "horse");
    silence();
    selection.onGameboardClick(new Position(1, 0, true));
    restore();
    check(countType(Team.Red, "horse") === redHorsesBefore + 1, "点击格点后执行浴火并在该格额外复苏一匹马");
}

// 4h. 死之印同样会被攻击夺取并加防御
resetBoard();
{
    const victim = alive(Team.Black, "pawn");
    const attacker = alive(Team.Red, "chariot");
    keepOnly([victim, attacker, alive(Team.Red, "master"), alive(Team.Black, "master")]);
    lifeMark.addDeathMarks(victim, 2);
    const defBefore = attacker.defense.result;
    const trigger = new lifeMark.LifeMarkTrigger();
    trigger.action({ target: victim, origin: attacker, source: attacker });
    check(lifeMark.deathMarkCount(victim) === 0 && lifeMark.deathMarkCount(attacker) === 2, "死之印被攻击时全部转移给攻击者");
    check(Math.abs(attacker.defense.result - defBefore - 400) < 1e-6, "死之印同样每枚 +200 防御");
}


/* ============================== 5. 存读档 ============================== */

out("\n=== 5. 快照：额外棋子与实验状态可还原 ===");
resetBoard();
{
    const redMaster = alive(Team.Red, "master");
    const blackMaster = alive(Team.Black, "master");
    keepOnly([redMaster, blackMaster]);
    place(redMaster, 4, 0); place(blackMaster, 4, 9);
    const extra = spawnPiece(Team.Red, "horse", new Position(1, 0, true));
    applyDevour(extra, 2, null);
    applyBlight(extra, 3, currentWorld().round + 9);
    currentWorld().markKind = "death";
    silence();
    saveCurrent(); // 把当前含额外棋子与效果的局面放进存档栈
    storeSave();
    restore();
    // 从内存里删掉额外棋子并清空效果
    const index = pieces.indexOf(extra);
    if (index >= 0) pieces.splice(index, 1);
    extra.htmlElement?.remove?.();
    currentWorld().markKind = "life";
    silence();
    loadSave();
    restore();
    const restored = pieces.find((p) => p.id === "red-horse3");
    check(restored !== undefined && restored.team === Team.Red && restored.type === "horse", "读档还原额外生成的棋子");
    check(restored !== undefined && restored.htmlElement !== null, "读档后额外棋子拥有可用元素");
    check(restored !== undefined && findEffect(restored, DEVOUR_ID)?.level === 2, "读档还原噬生 II");
    check(restored !== undefined && findEffect(restored, BLIGHT_ID)?.level === 3, "读档还原凋零等级");
    check(currentWorld().markKind === "death", `读档还原印记轮换状态（${currentWorld().markKind}）`);
}

/* ============================== 6. 浮光 ============================== */

out("\n=== 6. 棋子浮光效果：普通金/红可叠加，特殊浮光更大 ===");
resetBoard();
{
    const { collectGlimmerKeys, GLIMMER_SPECS } = await import(moduleUrl("pieceGlimmer.js"));
    const { StatusEffect } = await import(moduleUrl("effect.js"));
    const target = alive(Team.Red, "horse");
    const findLayer = () => target.htmlElement?.querySelector?.(".piece-glimmer-layer") ?? null;
    const layerHtml = () => String(findLayer()?.innerHTML ?? "");
    cleanPiece(target);
    check(collectGlimmerKeys(target).length === 0 && findLayer() === null, "无状态效果时没有浮光层");
    target.pushEffects(new StatusEffect("测试增益", "testBuff", "", [], null, Infinity, null));
    check(
        collectGlimmerKeys(target).join(",") === "gold" && layerHtml().includes("piece-glimmer-gold"),
        "正面效果渲染金色小浮光"
    );
    target.pushEffects(new StatusEffect("测试减益", "testDebuff", "", [], null, Infinity, null).setNegative());
    check(
        collectGlimmerKeys(target).join(",") === "gold,red" &&
            layerHtml().includes("piece-glimmer-gold") &&
            layerHtml().includes("piece-glimmer-red"),
        "正面与负面浮光同时存在、可叠加"
    );
    applyDevour(target, 2, null);
    applyBlight(target, 2, currentWorld().round + 9);
    target.pushEffects(new StatusEffect("渎死", "desecration", "", [], null, Infinity, null));
    const keys = collectGlimmerKeys(target);
    check(
        keys.includes("desecration") && keys.includes("devour") && keys.includes("blight"),
        "渎死 / 噬生 / 凋零各自映射到专属浮光"
    );
    check(
        layerHtml().includes("piece-glimmer-desecration") &&
            layerHtml().includes("piece-glimmer-devour") &&
            layerHtml().includes("piece-glimmer-blight") &&
            layerHtml().includes("piece-glimmer-complex"),
        "特殊浮光渲染为复杂浮光"
    );
    const amp = (key) => parseFloat(GLIMMER_SPECS[key].amplitude);
    check(
        amp("desecration") > amp("gold") && amp("devour") > amp("red") && amp("blight") > amp("gold"),
        "特殊浮光的波浪幅度大于普通的金边 / 红边"
    );
}

/* ============================== 结果 ============================== */

try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
out(failed === 0 ? "\n✅ 实验规则自测全部通过" : `\n❌ 实验规则自测有 ${failed} 项未通过`);
process.exitCode = failed === 0 ? 0 : 1;
