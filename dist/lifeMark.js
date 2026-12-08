/**
 * 「生之印」。
 *
 * 目的：把「子力损耗」变成一种可回收的资源，缓解后期双方进攻棋子不足、
 * 残局靠仕相和兵互相磨的问题。
 *
 * 规则（与设计稿一致）：
 * 1. 从第 20 回合（双方各行动一次算一回合，即 round 40）起，每 10 回合触发一次。
 * 2. 触发时先为双方各自随机 3 个存活棋子各赋予 1 枚「生之印」，再结算。
 *    ——先赋予后结算，所以第 20 回合当场就是「双方各 3 枚」，双方各复苏一个。
 * 3. 每枚生之印提供 +200 防御力，可叠加。
 * 4. 带印棋子受到攻击时，身上的全部生之印转移给造成伤害的棋子（夺取）。
 * 5. 结算时比较双方持有的印数：多的一方复苏一个棋子；相等则双方各复苏一个。
 * 6. 复苏从马 / 炮 / 车中挑「自己剩余数最少」的类型（并列按 马 → 炮 → 车），
 *    且该类型两个出生位置至少有一个空着。任一条件不满足即视为放弃机会。
 * 7. 复苏的棋子满血，并获得 2 回合的初始之护。
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
import { AttributeModifier } from "./attributeProvider.js";
import { StatusEffect } from "./effect.js";
import { giveInitialProtection } from "./initialProtection.js";
import { pieces } from "./piece.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { DamageTrigger } from "./trigger.js";
import { TypeRegistry } from "./serialize.js";
import { Team } from "./team.js";
export const LIFE_MARK_ID = "lifeMark";
/** 每枚生之印提供的防御力。 */
const DEFENSE_PER_MARK = 200;
/** 每次赋予的枚数（均摊给 3 个不同棋子）。 */
const MARKS_PER_GRANT = 3;
/** 第一次触发的回合（第 20 回合 = round 40）。 */
const FIRST_TRIGGER_ROUND = 40;
/** 触发间隔（每 10 回合 = 20 手）。 */
const TRIGGER_INTERVAL = 20;
/** 复苏棋子获得的初始之护回合数。 */
const REVIVE_PROTECTION_ROUNDS = 2;
/**
 * 复苏优先级：剩余数并列时按 马 → 炮 → 车。
 *
 * 注意：这里用字符串字面量而不是 PieceType.Horse，因为 piece.ts 与 round.ts
 * 之间存在循环依赖，lifeMark 可能早于 piece 完成初始化——顶层读取 PieceType
 * 会撞上 TDZ。类型值与静态常量完全一致。
 */
const REVIVE_ORDER = ["horse", "gun", "chariot"];
/** 各棋子在两端的出生 y 坐标。同样用字面量避免初始化顺序问题。 */
const BIRTH_Y = {
    red: { chariot: 0, gun: 2, horse: 0 },
    black: { chariot: 9, gun: 7, horse: 9 },
};
/** 各棋子的两个出生 x 坐标。 */
const BIRTH_X = {
    chariot: [0, 8],
    gun: [1, 7],
    horse: [1, 7],
};
/* ------------------------------ 印记的增删查 ------------------------------ */
function markEffectOf(piece) {
    return piece.statusEffects.find((effect) => effect.id === LIFE_MARK_ID && effect.available) ?? null;
}
/**
 * 棋子身上有几枚生之印。阵亡棋子视为 0（印已被夺取）。
 */
export function lifeMarkCount(piece) {
    if (piece.dead)
        return 0;
    return markEffectOf(piece)?.level ?? 0;
}
/**
 * 一方在场棋子持有的生之印总数。
 */
export function totalLifeMarks(team) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + lifeMarkCount(piece), 0);
}
/**
 * 更新棋子上的印记角标，方便直接看出谁带着几枚印。
 */
function updateMarkBadge(piece, count) {
    const element = piece.htmlElement;
    if (!element)
        return;
    let badge = null;
    try {
        badge = element.querySelector(".life-mark-badge");
    }
    catch {
        badge = null;
    }
    if (count <= 0) {
        if (badge && badge.parentElement)
            badge.parentElement.removeChild(badge);
        return;
    }
    if (!badge) {
        badge = document.createElement("div");
        badge.className = "life-mark-badge";
        element.appendChild(badge);
    }
    badge.textContent = `印${count}`;
}
/**
 * 把棋子身上的印记数量设为 count，并同步防御加成、描述与角标。
 */
function setLifeMarkCount(piece, count) {
    // 顺手清掉已失效的旧印记效果，避免同一个 id 在数组里堆多条。
    piece.statusEffects = piece.statusEffects.filter((effect) => !(effect.id === LIFE_MARK_ID && !effect.available));
    const effect = markEffectOf(piece);
    if (count <= 0) {
        if (effect)
            effect.disable();
        updateMarkBadge(piece, 0);
        piece.draw();
        return;
    }
    if (effect) {
        effect.setLevel(count);
        effect.description = `防御力提升 ${count * DEFENSE_PER_MARK}`;
        const modifier = effect.relatedModifiers[0];
        if (modifier)
            modifier.amount = count * DEFENSE_PER_MARK;
        updateMarkBadge(piece, count);
        piece.draw();
        return;
    }
    const modifier = new AttributeModifier(count * DEFENSE_PER_MARK, Infinity);
    piece.defense.area(0).modify(modifier);
    piece.statusEffects.push(new StatusEffect("生之印", LIFE_MARK_ID, `防御力提升 ${count * DEFENSE_PER_MARK}`, [modifier], count, Infinity));
    updateMarkBadge(piece, count);
    piece.draw();
}
/* ------------------------------ 夺取 ------------------------------ */
/**
 * 给一个棋子增加 count 枚生之印（负数为减少）。
 * 会同步防御加成、效果描述与棋盘上的角标。
 */
export function addLifeMarks(piece, count) {
    if (piece.dead)
        return;
    setLifeMarkCount(piece, Math.max(0, lifeMarkCount(piece) + count));
}
/**
 * 受到攻击时，把身上的生之印全部转交给造成伤害的棋子。
 */
let LifeMarkTrigger = class LifeMarkTrigger extends DamageTrigger {
    action(damage) {
        const victim = damage.target;
        // 范围伤害会用一个虚拟棋子作为 source，真实攻击者记录在 origin 上。
        const attacker = damage.origin ?? damage.source;
        if (!victim || !attacker)
            return;
        if (attacker === victim)
            return;
        if (attacker.team === Team.None || attacker.team === victim.team)
            return;
        const count = lifeMarkCount(victim);
        if (count <= 0)
            return;
        setLifeMarkCount(victim, 0);
        setLifeMarkCount(attacker, lifeMarkCount(attacker) + count);
        lifeMarkStats.stolen += count;
    }
};
LifeMarkTrigger = __decorate([
    TypeRegistry.register()
], LifeMarkTrigger);
export { LifeMarkTrigger };
/* ------------------------------ 赋予与结算 ------------------------------ */
/**
 * 随机给一方至多 3 个存活棋子各 1 枚印（均摊，不重复给同一个棋子）。
 */
function grantMarks(team, currentRound) {
    const pool = pieces.filter((piece) => !piece.dead && piece.team === team);
    const picks = Math.min(MARKS_PER_GRANT, pool.length);
    for (let index = 0; index < picks; index++) {
        // 每次抽取用不同的上下文，保证同一回合内结果确定、且复盘可复现。
        const roll = fixedRandom("lifeMarkGrant", currentRound, team, index);
        const at = Math.min(pool.length - 1, Math.floor(roll * pool.length));
        const target = pool.splice(at, 1)[0];
        if (!target)
            break;
        addLifeMarks(target, 1);
        lifeMarkStats.granted++;
    }
}
function aliveCountOfType(team, type) {
    return pieces.filter((piece) => !piece.dead && piece.team === team && piece.type === type).length;
}
function birthPositions(team, type) {
    const y = BIRTH_Y[team]?.[type];
    const xs = BIRTH_X[type];
    if (y === undefined || !xs)
        return [];
    return xs.map((x) => new Position(x, y, true));
}
/**
 * 让一个阵亡棋子回到棋盘。
 */
function revivePiece(piece, position) {
    // 复苏的棋子是「干净」的：清掉阵亡前残留的中毒、虚弱等状态。
    piece.statusEffects.forEach((effect) => effect.disable());
    piece.statusEffects = [];
    piece.dead = false;
    piece.health = piece.maxHealth.result;
    piece.position = position;
    giveInitialProtection(piece, REVIVE_PROTECTION_ROUNDS);
    piece.draw();
}
/**
 * 按规则为一方复苏一个棋子。
 * @returns 是否真的复苏成功（失败表示放弃本次机会）。
 */
export function reviveOne(team) {
    // 1. 挑「自己剩余数最少」的类型，并列时按 马 → 炮 → 车。
    let chosen = null;
    let fewest = Infinity;
    for (const type of REVIVE_ORDER) {
        const count = aliveCountOfType(team, type);
        if (count < fewest) {
            fewest = count;
            chosen = type;
        }
    }
    if (chosen === null) {
        lifeMarkStats.failed++;
        return false;
    }
    // 2. 必须有该类型的阵亡棋子可以复苏。
    const fallen = pieces.find((piece) => piece.dead && piece.team === team && piece.type === chosen);
    if (!fallen) {
        lifeMarkStats.failed++;
        return false;
    }
    // 3. 两个出生位置至少有一个没有被阻挡。
    const spot = birthPositions(team, chosen).find((position) => position.integerGrid().owner === null);
    if (!spot) {
        lifeMarkStats.failed++;
        return false;
    }
    revivePiece(fallen, spot);
    lifeMarkStats.revived++;
    return true;
}
/**
 * 结算生之印：持有更多的一方复苏一个；两边相同则各复苏一个。
 * @returns 是否有棋子被复苏。
 */
export function settleLifeMarks() {
    const red = totalLifeMarks(Team.Red);
    const black = totalLifeMarks(Team.Black);
    let revived = false;
    if (red >= black)
        revived = reviveOne(Team.Red) || revived;
    if (black >= red)
        revived = reviveOne(Team.Black) || revived;
    return revived;
}
/* ------------------------------ 每轮驱动 ------------------------------ */
/** 已经处理过生之印的最后一个回合，用于避免悔棋 / 读档时重复触发。 */
let lastTickedRound = -Infinity;
/** 机制总开关（方便做 A/B 对比或临时关闭）。 */
let enabled = true;
export function setLifeMarksEnabled(value) {
    enabled = value;
}
export function isLifeMarksEnabled() {
    return enabled;
}
/**
 * 诊断用的累计计数器，不参与规则判断。
 * 每局开始前由调用方清零。
 */
export const lifeMarkStats = {
    /** 赋予的印记总数。 */
    granted: 0,
    /** 被夺取的印记总数。 */
    stolen: 0,
    /** 成功复苏的次数。 */
    revived: 0,
    /** 结算时无子可复苏 / 出生位置被堵的次数。 */
    failed: 0,
};
export function resetLifeMarkStats() {
    lifeMarkStats.granted = 0;
    lifeMarkStats.stolen = 0;
    lifeMarkStats.revived = 0;
    lifeMarkStats.failed = 0;
}
export function getLastTickedRound() {
    return lastTickedRound;
}
export function setLastTickedRound(value) {
    lastTickedRound = value;
}
/**
 * 判断某个回合是否应该触发。
 */
export function isLifeMarkRound(currentRound) {
    if (currentRound < FIRST_TRIGGER_ROUND)
        return false;
    return (currentRound - FIRST_TRIGGER_ROUND) % TRIGGER_INTERVAL === 0;
}
/**
 * 每个回合开始时调用一次。
 * @returns 本次结算是否复苏了棋子。
 */
export function tickLifeMarks(currentRound) {
    if (!enabled)
        return false;
    if (!isLifeMarkRound(currentRound))
        return false;
    if (currentRound <= lastTickedRound)
        return false;
    lastTickedRound = currentRound;
    // 先赋予，再结算：第 20 回合当场就是「双方各 3 枚」，双方各复苏一个棋子。
    grantMarks(Team.Red, currentRound);
    grantMarks(Team.Black, currentRound);
    return settleLifeMarks();
}
//# sourceMappingURL=lifeMark.js.map