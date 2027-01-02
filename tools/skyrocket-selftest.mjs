/**
 * 「一飞冲天」自测：
 *   1. 卡池（普通权重 1）、卡面短文案与详情（不含注、无时间单位违规用词）与目标校验
 *   2. 炮线几何：同行/同列且中间无子，仅沿炮→兵向外延伸，不穿过棋子、不落在棋子或炮格上，支持多门炮并集
 *   3. 落地结算：移动至落点，对落点上下左右四格敌方棋子造成与威震四方溅射一致的伤害
 *      （40% 攻击力、Ranged、独立暴击浮动、source 为落点虚拟棋子、origin 为兵、不算主动攻击），
 *      无中央伤害、不伤友军、不伤斜角四格，落地后效果一次性消耗
 *   4. 普通走位不触发、被动位移（击退/追击 forced）不触发且保留效果
 *   5. 主选择器完整点击流程：出牌→点兵→点落点格点→移动、溅射、消耗并结束本轮
 *   6. 存档 / 读档还原效果与移动策略，读档后投送仍正常结算
 *   7. 黑方「卒」同样可被黑方「炮」投送；移花接木交换后移动修饰器一并迁移
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-skyrocket-test-"));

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
    skyRocketLaunchPositions,
} = await import(moduleUrl("actionCard.js"));
const { DamageType } = await import(moduleUrl("damageType.js"));
const { listCardPoolIds, effectKeyOfCard } = await import(moduleUrl("cardLooting.js"));
const { setRound, runRoundRules } = await import(moduleUrl("round.js"));
const { world: worldState } = await import(moduleUrl("world.js"));
const { seed } = await import(moduleUrl("random.js"));
const { storeSave, loadSave, clearSaves } = await import(moduleUrl("save.js"));
const { registerDamageAppliedHook } = await import(moduleUrl("damageEvents.js"));
const {
    onPieceClick,
    onGameboardClick,
    mainSelection,
    getCurrentSelection,
    setCurrentSelection,
} = await import(moduleUrl("selection.js"));
const { getCardStory } = await import(moduleUrl("cardStory.js"));

Position._calculateGameboardSize();

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

let damageLog = [];
registerDamageAppliedHook((info) => {
    damageLog.push({
        targetId: info.target.id,
        amount: info.damage.amount,
        realAmount: info.damage.realAmount,
        actualLoss: info.actualLoss,
        type: info.damage.type,
        isAttack: info.damage.isAttack,
        originId: info.damage.origin?.id ?? null,
        sourceIsTargetTeam: info.damage.source?.team === info.target.team,
    });
});

function resetBoard() {
    silence();
    pieces.length = 0;
    TriggerManager.setTriggers([]);
    initGameModules();
    seed(20270102);
    setRound(0);
    restore();
    damageLog = [];
    const container = document.getElementById("damage-numbers");
    if (container) container.children.length = 0;
}

function place(team, type, x, y) {
    return spawnPiece(team, type, new Position(x, y, true));
}

function posKeys(list) {
    return list.map((p) => `${p.x},${p.y}`).sort();
}

function hasSkyRocket(piece) {
    return piece.statusEffects.some((e) => e.id === "skyRocket" && e.available);
}

function expectedRawAmount(piece, target) {
    return piece.attackDamage.result * 0.4 * Math.pow(2, -target.defense.result / 1000);
}

/* ------------------------------ 1. 卡池、卡面与目标校验 ------------------------------ */

out("=== 1. 卡池、卡面文案与目标校验 ===");
{
    const card = createActionCard("skyRocket");
    check(card.name === "一飞冲天", "卡牌名称「一飞冲天」");
    check(listCardPoolIds().includes("skyRocket"), "卡池包含 skyRocket");
    check(listCardPoolIds().length === 23, `卡池共 23 个条目（实际 ${listCardPoolIds().length}）`);
    check(effectKeyOfCard("skyRocket") === "skyRocket", "效果族 id 为 skyRocket");
    check(
        card.description === "选中的「兵」可以被「炮」投送到远处，并在落地处造成范围伤害。",
        `卡面短描述正确（实际：${card.description}）`
    );
    check(
        card.fullDescription !== null &&
            card.fullDescription.includes("为选中的「兵/卒」施加「一飞冲天」效果") &&
            card.fullDescription.includes("对落点周围四格的敌方棋子造成范围伤害，并移动到此处。") &&
            !card.fullDescription.includes("注") &&
            !card.fullDescription.includes("40%") &&
            !card.fullDescription.includes("威震四方"),
        "详情包含规则正文且不泄露注与内部数值"
    );
    for (const text of [card.description, card.fullDescription]) {
        check(!text.includes("手"), "文案不包含「手」字");
    }
    const story = getCardStory("skyRocket");
    check(!story.isPlaceholder && story.text.length > 0 && !story.text.includes("手"), "已配置专属故事且无「手」字");

    resetBoard();
    const ownPawn = place(Team.Red, PieceType.Pawn, 0, 3);
    const enemyPawn = place(Team.Black, PieceType.Pawn, 1, 3);
    const ownGun = place(Team.Red, PieceType.Gun, 0, 0);
    check(card.canTarget(ownPawn) && card.isValidTarget(ownPawn), "可以选中己方「兵」");
    check(!card.isValidTarget(enemyPawn), "不能选中敌方「卒」（非当前回合阵营）");
    check(!card.isValidTarget(ownGun), "不能选中非「兵」棋子");
    card.final(ownPawn);
    check(hasSkyRocket(ownPawn), "final 施加「一飞冲天」状态效果");
    check(!card.isValidTarget(ownPawn), "已有「一飞冲天」的棋子不可重复选为目标");
}

/* ------------------------------ 2. 炮线几何 ------------------------------ */

out("\n=== 2. 炮线几何与移动目标 ===");
{
    resetBoard();
    place(Team.Red, PieceType.Gun, 3, 0);
    const pawn = place(Team.Red, PieceType.Pawn, 3, 4);
    const card = createActionCard("skyRocket");
    card.final(pawn);
    const verticalExpected = ["3,5", "3,6", "3,7", "3,8", "3,9"];
    check(
        JSON.stringify(posKeys(skyRocketLaunchPositions(pawn))) ===
            JSON.stringify(verticalExpected.slice().sort()),
        "竖直炮线仅向远离炮的方向投送（(3,5)~(3,9)），不含兵后方与炮格"
    );
    const destinations = posKeys(pawn.destinations);
    check(
        destinations.includes("3,9") && destinations.includes("3,4") === false,
        "destinations 叠加了投送落点"
    );

    // 中间有间隔棋子（无论敌我）时不能投送
    const blocker = place(Team.Black, PieceType.Pawn, 3, 2);
    check(skyRocketLaunchPositions(pawn).length === 0, "炮与兵之间有间隔棋子时无投送落点");
    blocker.position = new Position(1, 1, true);
    pawn.position = new Position(3, 4, true); // 确保位置不变
    check(skyRocketLaunchPositions(pawn).length === 5, "移除间隔棋子后恢复投送落点");

    // 外侧有棋子：不能穿过也不能落在该棋子上
    const outerEnemy = place(Team.Black, PieceType.Pawn, 3, 7);
    check(
        JSON.stringify(posKeys(skyRocketLaunchPositions(pawn))) ===
            JSON.stringify(["3,5", "3,6"].sort()),
        "外侧棋子阻挡投送：只能落在其前方空格 (3,5)、(3,6)"
    );
    outerEnemy.position = new Position(5, 8, true);

    // 横向敌方炮不算己方炮
    place(Team.Black, PieceType.Gun, 8, 4);
    check(
        skyRocketLaunchPositions(pawn).every((p) => p.y !== 4),
        "横向敌方炮不提供投送连线"
    );

    // 另一门己方炮在横向（兵左侧 (1,4)）：多炮连线取并集，向右延伸至 (7,4)（(8,4) 有敌方炮挡住）
    place(Team.Red, PieceType.Gun, 1, 4);
    const withHorizontal = posKeys(skyRocketLaunchPositions(pawn));
    for (const key of ["4,4", "5,4", "6,4", "7,4", "3,5", "3,9"]) {
        check(withHorizontal.includes(key), `多炮并集包含投送落点 (${key.replace(",", ",")})`);
    }
    check(
        !withHorizontal.includes("8,4") && !withHorizontal.includes("2,4") && !withHorizontal.includes("3,3"),
        "不会落在占位格或炮另一侧，也不会往靠近炮的方向投送"
    );
    void posKeys;
}

/* ------------------------------ 3. 落地溅射与一次性消耗 ------------------------------ */

out("\n=== 3. 投送落地范围伤害与一次性消耗 ===");
resetBoard();
{
    const cannon = place(Team.Red, PieceType.Gun, 1, 1);
    const pawn = place(Team.Red, PieceType.Pawn, 1, 4);
    pawn.criticalRate.area(0).base = 0; // 关闭暴击，便于精确比对伤害公式

    const leftEnemy = place(Team.Black, PieceType.Pawn, 0, 5); // 落点 (1,5) 左侧
    const rightAlly = place(Team.Red, PieceType.Pawn, 2, 5); // 落点右侧友军（不应受伤）
    const frontEnemy = place(Team.Black, PieceType.Guard, 1, 6); // 落点前侧（不在飞行路径 (1,4)→(1,5) 上？注意 (1,6) 在落点之外，允许）
    const diagonalEnemy = place(Team.Black, PieceType.Pawn, 2, 6); // 斜角不应受伤
    const farEnemy = place(Team.Black, PieceType.Pawn, 6, 8); // 远处不受影响
    for (const p of [leftEnemy, rightAlly, frontEnemy, diagonalEnemy, farEnemy]) p.health = 5000;

    const card = createActionCard("skyRocket");
    card.final(pawn);

    // 直接用 move 模拟投送到 (1,5)（(1,5) 在炮→兵向外射线上且路径无阻挡）
    const beforePawnHp = pawn.health;
    damageLog = [];
    silence();
    const moved = pawn.move(new Position(1, 5, true));
    restore();

    check(moved && pawn.position.x === 1 && pawn.position.y === 5, "兵成功移动到落点 (1,5)");
    check(leftEnemy.health < 5000, "落点左侧敌方棋子受到范围伤害");
    check(frontEnemy.health < 5000, "落点前侧敌方棋子受到范围伤害");
    check(rightAlly.health === 5000, "落点周围四格的己方棋子不受伤害");
    check(diagonalEnemy.health === 5000, "落点斜角敌方棋子不受伤害（只打周围四格）");
    check(farEnemy.health === 5000, "远处敌方棋子不受影响");
    check(Math.abs(pawn.health - beforePawnHp) < 1e-6, "兵自身不受中央伤害（自己不掉血）");

    const expectedLeft = expectedRawAmount(pawn, leftEnemy);
    const expectedFront = expectedRawAmount(pawn, frontEnemy);
    check(
        leftEnemy.health > 5000 - expectedLeft * 1.03 && leftEnemy.health < 5000 - expectedLeft * 0.97,
        "溅射伤害按兵攻击力的 40% 并经防御减免（Ranged）"
    );
    check(
        damageLog.length === 2 &&
            damageLog.every(
                (entry) =>
                    entry.type === DamageType.Ranged &&
                    entry.isAttack === false &&
                    entry.originId === pawn.id &&
                    entry.sourceIsTargetTeam === false
            ),
        "两份溅射均为 Ranged、非主攻击、origin 归属兵且 source 不是兵本人"
    );
    check(!hasSkyRocket(pawn) && pawn.statusEffects.every((e) => e.id !== "skyRocket"), "成功投送一次后效果移除");
    const afterDest = posKeys(pawn.destinations);
    check(!afterDest.includes("1,7") && afterDest.includes("1,6"), "效果移除后恢复普通兵走法");

    // 再次普通移动不触发溅射
    damageLog = [];
    silence();
    pawn.move(new Position(1, 6, true)); // 若前面没被阻挡会移动；仅验证无溅射伤害事件
    restore();
    check(damageLog.length === 0, "效果消耗后的移动不再产生范围伤害");
    void cannon;
}

/* ------------------------------ 4. 普通走位与被动位移不触发 ------------------------------ */

out("\n=== 4. 普通走位与被动位移不触发 ===");
resetBoard();
{
    place(Team.Red, PieceType.Gun, 3, 0);
    const pawn = place(Team.Red, PieceType.Pawn, 3, 6); // 已过河，可横走
    const enemyNear = place(Team.Black, PieceType.Pawn, 5, 6);
    enemyNear.health = 5000;
    createActionCard("skyRocket").final(pawn);

    // 横向普通走子 (3,6)->(4,6) 不在炮→兵向外竖直射线上
    damageLog = [];
    silence();
    pawn.move(new Position(4, 6, true));
    restore();
    check(pawn.position.x === 4 && pawn.position.y === 6, "普通横走成功");
    check(hasSkyRocket(pawn) && damageLog.length === 0, "普通走位保留「一飞冲天」且不造成范围伤害");

    // 被动位移（forced=true，如击退）沿炮线外推也不触发投送
    damageLog = [];
    silence();
    pawn.move(new Position(4, 7, true), true);
    restore();
    check(hasSkyRocket(pawn) && damageLog.length === 0, "被动位移不触发投送溅射且效果保留");
}

/* ------------------------------ 5. 主选择器完整点击流程 ------------------------------ */

out("\n=== 5. 主选择器点击流程：出牌 → 选兵 → 点落点 ===");
resetBoard();
{
    const card = createActionCard("skyRocket");
    place(Team.Red, PieceType.Gun, 0, 0);
    const pawn = place(Team.Red, PieceType.Pawn, 0, 3);
    const enemy = place(Team.Black, PieceType.Pawn, 1, 4);
    enemy.health = 5000;

    silence();
    setCurrentSelection(mainSelection);
    card.apply();
    const targetingStarted = getCurrentSelection() !== mainSelection;
    const clickedPawn = onPieceClick(pawn);
    restore();
    check(targetingStarted, "使用卡牌后进入选目标阶段");
    check(clickedPawn && hasSkyRocket(pawn), "点击己方兵成功施加效果");

    setRound(0);
    silence();
    const roundBefore = worldState.round;
    onPieceClick(pawn); // mainSelection 第一步：选中兵
    onGameboardClick(new Position(0, 4, true)); // 第二步：点击投送落点 (0,4)
    restore();
    check(pawn.position.x === 0 && pawn.position.y === 4, "通过棋盘点击落点完成投送移动");
    check(enemy.health < 5000 && !hasSkyRocket(pawn), "棋盘点击投送触发溅射并消耗效果");
    check(
        worldState.round === roundBefore + 1,
        `走子正常结束本轮（round ${roundBefore} → ${worldState.round}）`
    );
    silence();
    setCurrentSelection(mainSelection);
    restore();
}

/* ------------------------------ 6. 存档还原与黑方卒 ------------------------------ */

out("\n=== 6. 存档 / 读档还原与黑方「卒」 ===");
resetBoard();
clearSaves();
{
    const cannon = place(Team.Red, PieceType.Gun, 2, 0);
    const pawn = place(Team.Red, PieceType.Pawn, 2, 3);
    const enemy = place(Team.Black, PieceType.Pawn, 3, 5);
    enemy.health = 5000;
    createActionCard("skyRocket").final(pawn);
    storeSave();

    pawn.statusEffects = [];
    pawn.movingDestinationsCallbackProvider.area(0).modifiers = [];
    check(
        !hasSkyRocket(pawn) && !posKeys(pawn.destinations).includes("2,5"),
        "清档后投送落点从 destinations 消失"
    );

    silence();
    loadSave();
    restore();
    const loadedPawn = pieces.find((p) => p.id === pawn.id);
    const loadedEnemy = pieces.find((p) => p.id === enemy.id);
    check(Boolean(loadedPawn && loadedEnemy) && hasSkyRocket(loadedPawn), "读档后恢复「一飞冲天」效果");
    check(
        skyRocketLaunchPositions(loadedPawn).some((p) => p.x === 2 && p.y === 5),
        "读档后移动策略仍提供投送落点 (2,5)"
    );
    damageLog = [];
    silence();
    loadedPawn.move(new Position(2, 5, true));
    restore();
    check(
        loadedPawn.position.x === 2 &&
            loadedPawn.position.y === 5 &&
            loadedEnemy.health < 5000 &&
            !hasSkyRocket(loadedPawn),
        "读档后执行投送正常移动、溅射并消耗效果"
    );
    void cannon;
}

// 黑方「卒」：当前回合切到黑方（round 奇数）
resetBoard();
{
    setRound(1);
    place(Team.Black, PieceType.Gun, 4, 9);
    const pawn = place(Team.Black, PieceType.Pawn, 4, 5);
    const enemy = place(Team.Red, PieceType.Pawn, 5, 4);
    enemy.health = 5000;
    const card = createActionCard("skyRocket");
    card.final(pawn);
    check(hasSkyRocket(pawn), "黑方「卒」可被施加「一飞冲天」");
    check(
        skyRocketLaunchPositions(pawn).every((p) => p.x === 4 && p.y < 5),
        "黑方炮在兵后方时，落点沿炮→卒方向向上延伸"
    );
    silence();
    pawn.move(new Position(4, 4, true));
    restore();
    check(
        pawn.position.y === 4 && enemy.health < 5000 && !hasSkyRocket(pawn),
        "黑方「卒」投送落地造成溅射并消耗效果"
    );
}

// 移花接木交换后，移动修饰器迁移到新持有者
resetBoard();
{
    place(Team.Red, PieceType.Gun, 6, 0);
    const pawnA = place(Team.Red, PieceType.Pawn, 6, 3);
    const pawnB = place(Team.Red, PieceType.Pawn, 6, 8);
    createActionCard("skyRocket").final(pawnA);
    check(posKeys(pawnA.destinations).includes("6,6"), "交换前原持有者有投送落点 (6,6)");
    createActionCard("grafting").final(pawnA, pawnB);
    check(!hasSkyRocket(pawnA) && hasSkyRocket(pawnB), "移花接木把「一飞冲天」交换给另一枚棋子");
    check(
        !posKeys(pawnA.destinations).includes("6,6"),
        "交换后原持有者失去额外投送落点"
    );
    pawnA.position = new Position(2, 2, true); // 先把原持有者移开，避免它挡在炮与新持有者之间
    pawnB.position = new Position(6, 7, true); // 新持有者站到炮线上 (6,7)
    check(
        posKeys(pawnB.destinations).includes("6,9") && !posKeys(pawnB.destinations).includes("6,6"),
        "交换后新持有者站到炮线上即可获得投送落点 (6,9)"
    );
}

void runRoundRules;

if (failed > 0) {
    out(`\n❌ 「一飞冲天」自测失败 ${failed} 项`);
    fs.rmSync(tempDir, { recursive: true, force: true });
    process.exit(1);
}
out("\n✅ 「一飞冲天」自测全部通过");
fs.rmSync(tempDir, { recursive: true, force: true });
process.exit(0);
