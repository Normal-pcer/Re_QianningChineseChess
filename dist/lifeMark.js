/**
 * 印记系统（生之印 / 死之印 / 时之印 / 空之印）。
 *
 * 规则（新常规模式与四印记实验模式共用骨架）：
 * 1. 第 10 回合（round 20）首次触发，之后每 7 回合（14 轮 / 手）触发一次。
 * 2. 每次触发先结算场上积累的印记，再赋予下一种印记：
 *    - 常规模式（非实验）：生之印 ↔ 死之印交替；结算发放「渎死之人」/「噬生之人」。
 *    - 实验模式：生 → 死 → 时 → 空 → 生 循环；时之印发「逆时之人」，空之印发「裂空之人」。
 *      比较双方持有印记总数，多的一方得卡，平手双方各一张（手牌满则作废）；败方碎裂，
 *      结算后双方印记全部清空。第一次触发场上无印记，只赋予不结算。
 *    - 赋予：双方各自随机至多 3 个存活棋子各获得 1 枚当前种类的印记。
 * 3. 每枚印记提供 +200 防御力，可叠加。
 * 4. 带印棋子受到攻击时，身上的全部印记转移给造成伤害的棋子（夺取）。
 * 5. 同一棋子同一时刻只持有一种印记；新种类赋予时替换旧种类。
 *
 * 复苏辅助函数（reviveOne / revivePieceAt）仍保留，供「渎死」与「浴火」调用。
 * 本文件只负责规则与数据，演出交给 lifeMarkAnimation.ts。
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
import { AttributeModifier } from "./attributeProvider.js";
import { StatusEffect } from "./effect.js";
import { CLOVER_SVG, CUBE_SVG, FEATHER_SVG, HOURGLASS_SVG } from "./icons.js";
import { giveInitialProtection } from "./initialProtection.js";
import { pieces } from "./piece.js";
import { isTimeSpaceExperimentActive } from "./experimental.js";
import { grantCardToTeam } from "./cardGrant.js";
import { CRACK_CARD_ID, DESECRATION_CARD_ID, DEVOUR_CARD_ID, RETROGRADE_CARD_ID, } from "./specialCardIds.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { DamageTrigger, registerTriggerCodec } from "./trigger.js";
import { TypeRegistry } from "./serialize.js";
import { Team } from "./team.js";
import { TUTORIAL_LIFE_MARK, unlockTutorial } from "./tutorials.js";
import { world } from "./world.js";
export const LIFE_MARK_ID = "lifeMark";
export const DEATH_MARK_ID = "deathMark";
export const TIME_MARK_ID = "timeMark";
export const SPACE_MARK_ID = "spaceMark";
export const ALL_MARK_KINDS = ["life", "death", "time", "space"];
const NORMAL_CYCLE = ["life", "death"];
const TIME_SPACE_CYCLE = ["life", "death", "time", "space"];
export const MARK_CONFIG = {
    life: {
        id: LIFE_MARK_ID,
        name: "生之印",
        svg: CLOVER_SVG,
        layerClass: "life-mark-icons",
        iconClass: "",
        ghostClass: "",
        rewardCardId: DESECRATION_CARD_ID,
    },
    death: {
        id: DEATH_MARK_ID,
        name: "死之印",
        svg: FEATHER_SVG,
        layerClass: "life-mark-icons death-mark-layer",
        iconClass: " death-mark-icon",
        ghostClass: " death-mark-ghost",
        rewardCardId: DEVOUR_CARD_ID,
    },
    time: {
        id: TIME_MARK_ID,
        name: "时之印",
        svg: HOURGLASS_SVG,
        layerClass: "life-mark-icons time-mark-layer",
        iconClass: " time-mark-icon",
        ghostClass: " time-mark-ghost",
        rewardCardId: RETROGRADE_CARD_ID,
    },
    space: {
        id: SPACE_MARK_ID,
        name: "空之印",
        svg: CUBE_SVG,
        layerClass: "life-mark-icons space-mark-layer",
        iconClass: " space-mark-icon",
        ghostClass: " space-mark-ghost",
        rewardCardId: CRACK_CARD_ID,
    },
};
export function markConfigOf(kind) {
    return MARK_CONFIG[kind] ?? MARK_CONFIG.life;
}
export function markIconSvg(kind) {
    return markConfigOf(kind).svg;
}
export function markGhostClass(kind) {
    return markConfigOf(kind).ghostClass;
}
export function markIdOfKind(kind) {
    return markConfigOf(kind).id;
}
export function isMarkEffectId(id) {
    return ALL_MARK_KINDS.some((kind) => MARK_CONFIG[kind].id === id);
}
export function kindOfMarkId(id) {
    for (const kind of ALL_MARK_KINDS) {
        if (MARK_CONFIG[kind].id === id)
            return kind;
    }
    return null;
}
/** 每枚印记提供的防御力。 */
const DEFENSE_PER_MARK = 200;
/** 每次赋予的枚数（均摊给至多 3 个不同棋子）。 */
const MARKS_PER_GRANT = 3;
/** 第 10 回合（round 20）首次赋予，每 7 回合（14 手 / 轮）触发一次。 */
export const EXPERIMENT_FIRST_TRIGGER_ROUND = 20;
export const EXPERIMENT_TRIGGER_INTERVAL = 14;
/** 严格晚于 currentRound 的下一个印记触发点（先结算已有印记，再赋予新印记）。 */
export function nextLifeMarkTriggerRound(currentRound) {
    if (!Number.isFinite(currentRound))
        return EXPERIMENT_FIRST_TRIGGER_ROUND;
    const r = Math.max(0, Math.floor(currentRound));
    if (r < EXPERIMENT_FIRST_TRIGGER_ROUND)
        return EXPERIMENT_FIRST_TRIGGER_ROUND;
    return (EXPERIMENT_FIRST_TRIGGER_ROUND +
        (Math.floor((r - EXPERIMENT_FIRST_TRIGGER_ROUND) / EXPERIMENT_TRIGGER_INTERVAL) + 1) *
            EXPERIMENT_TRIGGER_INTERVAL);
}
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
function markEffectOfKind(piece, kind) {
    const id = markIdOfKind(kind);
    return piece.statusEffects.find((effect) => effect.id === id && effect.available) ?? null;
}
/** 棋子身上的印记效果（四种之一；同一时刻只会存在一种）。 */
function anyMarkEffectOf(piece) {
    return piece.statusEffects.find((effect) => isMarkEffectId(effect.id) && effect.available) ?? null;
}
/** 棋子身上指定种类印记的枚数。 */
export function markCountOf(piece, kind) {
    if (piece.dead)
        return 0;
    return markEffectOfKind(piece, kind)?.level ?? 0;
}
/**
 * 棋子身上有几枚生之印。阵亡棋子视为 0（印已被夺取）。
 */
export function lifeMarkCount(piece) {
    if (piece.dead)
        return 0;
    return markEffectOfKind(piece, "life")?.level ?? 0;
}
/** 棋子身上有几枚死之印。 */
export function deathMarkCount(piece) {
    if (piece.dead)
        return 0;
    return markEffectOfKind(piece, "death")?.level ?? 0;
}
/** 棋子身上任意种类的印记枚数（实验规则用）。 */
export function anyMarkCount(piece) {
    if (piece.dead)
        return 0;
    return anyMarkEffectOf(piece)?.level ?? 0;
}
/**
 * 一方在场棋子持有的生之印总数。
 */
export function totalLifeMarks(team) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + lifeMarkCount(piece), 0);
}
/** 一方在场棋子持有的死之印总数。 */
export function totalDeathMarks(team) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + deathMarkCount(piece), 0);
}
/** 一方持有的指定种类印记总数。 */
export function totalMarksOfKind(team, kind) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + markCountOf(piece, kind), 0);
}
/* ------------------------------ 棋盘上的印记图标 ------------------------------ */
/** 四角顺序：①右上 ②左上 ③左下 ④右下（与数学象限一致）。 */
const ICON_QUADRANTS = ["quad-1", "quad-2", "quad-3", "quad-4"];
export const LIFE_MARK_CLOVER_SVG = CLOVER_SVG;
export const DEATH_MARK_FEATHER_SVG = FEATHER_SVG;
export const TIME_MARK_HOURGLASS_SVG = HOURGLASS_SVG;
export const SPACE_MARK_CUBE_SVG = CUBE_SVG;
function markLayerOf(piece) {
    const element = piece.htmlElement;
    if (!element)
        return null;
    try {
        const found = element.querySelector(".life-mark-icons");
        if (found)
            return found;
    }
    catch {
        // ignore
    }
    const children = element.children;
    if (children) {
        for (let index = 0; index < children.length; index++) {
            const child = children[index];
            if (String(child.className ?? "").split(/\s+/).includes("life-mark-icons"))
                return child;
        }
    }
    return null;
}
/**
 * 按当前印记数量与种类重绘棋子四角的图标。
 * 前 4 枚按 ①②③④ 象限顺序占据四个角，超过 4 枚时在底部补一个数字。
 */
export function renderLifeMarkIcons(piece) {
    const element = piece.htmlElement;
    if (!element)
        return;
    const effect = anyMarkEffectOf(piece);
    const count = piece.dead ? 0 : effect?.level ?? 0;
    const kind = effect ? kindOfMarkId(effect.id) ?? "life" : "life";
    const config = markConfigOf(kind);
    const layer = markLayerOf(piece);
    if (count <= 0) {
        if (layer) {
            if (layer.parentElement)
                layer.parentElement.removeChild(layer);
            else
                element.removeChild(layer);
        }
        return;
    }
    let target = layer;
    if (!target) {
        target = document.createElement("div");
        target.className = config.layerClass;
        element.appendChild(target);
    }
    target.className = config.layerClass;
    const visible = Math.min(count, ICON_QUADRANTS.length);
    let html = "";
    for (let index = 0; index < visible; index++) {
        html += `<span class="life-mark-icon${config.iconClass} ${ICON_QUADRANTS[index]}" data-mark-index="${index}">${config.svg}</span>`;
    }
    if (count > ICON_QUADRANTS.length) {
        html += `<span class="life-mark-count">${count}</span>`;
    }
    target.innerHTML = html;
}
/**
 * 取某一枚印记图标的元素，供赋予动画逐个弹出。
 */
export function lifeMarkIconElement(piece, index) {
    const layer = markLayerOf(piece);
    if (!layer)
        return null;
    try {
        return layer.querySelector(`[data-mark-index="${index}"]`);
    }
    catch {
        return null;
    }
}
/**
 * 把棋子身上指定种类的印记数量设为 count，并同步防御加成、描述与角标。
 */
function setMarkCount(piece, kind, count) {
    const id = markIdOfKind(kind);
    // 清掉已失效的旧印记效果，以及清零目标种类；移除前必须先 disable 关联修饰器。
    const kept = [];
    for (const effect of piece.statusEffects) {
        const isMark = isMarkEffectId(effect.id);
        if (isMark && (!effect.available || (effect.id === id && count <= 0))) {
            effect.disable();
            continue;
        }
        kept.push(effect);
    }
    piece.statusEffects = kept;
    const effect = markEffectOfKind(piece, kind);
    if (count <= 0) {
        if (effect) {
            effect.disable();
            piece.statusEffects = piece.statusEffects.filter((item) => item !== effect);
        }
        renderLifeMarkIcons(piece);
        piece.draw();
        return;
    }
    const name = markConfigOf(kind).name;
    if (effect) {
        effect.setLevel(count);
        effect.description = `防御力提升 ${count * DEFENSE_PER_MARK}`;
        const modifier = effect.relatedModifiers[0];
        if (modifier)
            modifier.amount = count * DEFENSE_PER_MARK;
        renderLifeMarkIcons(piece);
        piece.draw();
        return;
    }
    const modifier = new AttributeModifier(count * DEFENSE_PER_MARK, Infinity);
    piece.defense.area(0).modify(modifier);
    piece.statusEffects.push(new StatusEffect(name, id, `防御力提升 ${count * DEFENSE_PER_MARK}`, [modifier], count, Infinity));
    renderLifeMarkIcons(piece);
    piece.draw();
}
/** 给一个棋子增加指定种类的印记（负数为减少）。 */
export function addMarks(piece, kind, count) {
    if (piece.dead)
        return;
    const current = markCountOf(piece, kind);
    // 同一棋子不会同时保留其他种类印记：切换种类前先清掉所有其他印记。
    if (count > 0) {
        for (const other of ALL_MARK_KINDS) {
            if (other !== kind && markEffectOfKind(piece, other))
                setMarkCount(piece, other, 0);
        }
    }
    setMarkCount(piece, kind, Math.max(0, current + count));
}
/**
 * 给一个棋子增加 count 枚生之印（负数为减少）。
 * 会同步防御加成、效果描述与棋盘上的图标。
 */
export function addLifeMarks(piece, count) {
    addMarks(piece, "life", count);
}
/** 给一个棋子增加 count 枚死之印（负数为减少）。 */
export function addDeathMarks(piece, count) {
    addMarks(piece, "death", count);
}
/**
 * 清空某一方所有棋子的印记（生之印与死之印）。
 */
function clearMarks(team) {
    pieces.forEach((piece) => {
        if (piece.team !== team)
            return;
        for (const kind of ALL_MARK_KINDS) {
            if (markCountOf(piece, kind) > 0)
                setMarkCount(piece, kind, 0);
        }
    });
}
/**
 * 当前持有指定种类印记的棋子与枚数（用于「碎裂」演出）。
 */
function snapshotMarks(team, kind = "life") {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team && markCountOf(piece, kind) > 0)
        .map((piece) => ({
        piece,
        count: markCountOf(piece, kind),
        kind,
    }));
}
/* ------------------------------ 夺取 ------------------------------ */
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
        // 注意：触发器是在「受伤结算之后」执行的，致命一击时 victim 已经是阵亡状态，
        // 不能走 lifeMarkCount（阵亡视为 0），否则击杀反而会把印记吞掉。
        const effect = anyMarkEffectOf(victim);
        const count = effect?.level ?? 0;
        if (!effect || count <= 0)
            return;
        const kind = kindOfMarkId(effect.id) ?? "life";
        setMarkCount(victim, kind, 0);
        addMarks(attacker, kind, count);
        lifeMarkStats.stolen += count;
    }
};
LifeMarkTrigger = __decorate([
    TypeRegistry.register()
], LifeMarkTrigger);
export { LifeMarkTrigger };
/* ------------------------------ 赋予与结算 ------------------------------ */
/**
 * 随机给一方至多 3 个存活棋子各 1 枚指定种类的印（均摊，不重复给同一个棋子）。
 */
function grantMarks(team, currentRound, kind = "life") {
    const steps = [];
    const pool = pieces.filter((piece) => !piece.dead && piece.team === team);
    const picks = Math.min(MARKS_PER_GRANT, pool.length);
    for (let index = 0; index < picks; index++) {
        // 每次抽取用不同的上下文，保证同一回合内结果确定、且复盘可复现。
        const roll = fixedRandom("lifeMarkGrant", currentRound, team, index);
        const at = Math.min(pool.length - 1, Math.floor(roll * pool.length));
        const target = pool.splice(at, 1)[0];
        if (!target)
            break;
        const before = markCountOf(target, kind);
        addMarks(target, kind, 1);
        const after = markCountOf(target, kind);
        steps.push({ piece: target, before, after, team, kind });
        lifeMarkStats.granted++;
    }
    return steps;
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
export function revivePieceAt(piece, position) {
    // 复苏的棋子是「干净」的：清掉阵亡前残留的中毒、虚弱等状态。
    piece.statusEffects.forEach((effect) => effect.disable());
    piece.statusEffects = [];
    // 连同这些效果关联的失效修饰器一起清掉，避免留下看不见却仍挂在乘区里的旧修饰器。
    piece.pruneModifiers();
    piece.dead = false;
    piece.health = piece.maxHealth.result;
    piece.position = position;
    giveInitialProtection(piece, REVIVE_PROTECTION_ROUNDS);
    renderLifeMarkIcons(piece); // 复苏后身上没有印记
    piece.draw();
}
/**
 * 挑选并复苏一个棋子。规则见文件头。
 * @returns 复苏结果；失败表示放弃本次机会（不会改挑别的类型或位置）。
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
        return null;
    }
    // 2. 必须有该类型的阵亡棋子可以复苏。
    const fallen = pieces.find((piece) => piece.dead && piece.team === team && piece.type === chosen);
    if (!fallen) {
        lifeMarkStats.failed++;
        return null;
    }
    // 3. 两个出生位置至少有一个没有被阻挡。
    const spot = birthPositions(team, chosen).find((position) => position.integerGrid().owner === null);
    if (!spot) {
        lifeMarkStats.failed++;
        return null;
    }
    revivePieceAt(fallen, spot);
    lifeMarkStats.revived++;
    return { team, piece: fallen, spot };
}
/**
 * 结算指定种类的印记：印记多的一方（相等则双方）获得对应的传说卡，
 * 不直接复苏棋子。印记全部消耗。
 */
export function settleMarksOfKind(kind) {
    const red = totalMarksOfKind(Team.Red, kind);
    const black = totalMarksOfKind(Team.Black, kind);
    const result = { shattered: [], revives: [], rewards: [] };
    if (red === 0 && black === 0)
        return result;
    const winners = [];
    if (red >= black)
        winners.push(Team.Red);
    if (black >= red)
        winners.push(Team.Black);
    // 双方印记都纳入碎裂/消散演出数据（胜者的印记兑换成卡，败者的碎裂）。
    result.shattered = [...snapshotMarks(Team.Red, kind), ...snapshotMarks(Team.Black, kind)];
    const cardId = markConfigOf(kind).rewardCardId;
    for (const team of winners) {
        const granted = grantCardToTeam(team, cardId);
        result.rewards.push({ team, cardId, granted });
    }
    lifeMarkStats.consumed += red + black;
    clearMarks(Team.Red);
    clearMarks(Team.Black);
    return result;
}
/** 结算当前轮换到的印记种类。 */
export function settleLifeMarks() {
    return settleMarksOfKind(world.markKind ?? "life");
}
/* ------------------------------ 每轮驱动 ------------------------------ */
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
    /** 结算时消耗掉的印记总数。 */
    consumed: 0,
};
export function resetLifeMarkStats() {
    lifeMarkStats.granted = 0;
    lifeMarkStats.stolen = 0;
    lifeMarkStats.revived = 0;
    lifeMarkStats.failed = 0;
    lifeMarkStats.consumed = 0;
}
export function getLastTickedRound() {
    return world.lastTickedRound;
}
export function setLastTickedRound(value) {
    world.lastTickedRound = value;
}
/**
 * 判断某个回合是否应该触发。
 */
export function isLifeMarkRound(currentRound) {
    if (currentRound < EXPERIMENT_FIRST_TRIGGER_ROUND)
        return false;
    return (currentRound - EXPERIMENT_FIRST_TRIGGER_ROUND) % EXPERIMENT_TRIGGER_INTERVAL === 0;
}
/**
 * 每个回合开始时调用一次。
 * @returns 本次触发的结果（供演出使用）；没有触发时返回 null。
 */
export function tickLifeMarks(currentRound) {
    if (!enabled)
        return null;
    if (!isLifeMarkRound(currentRound))
        return null;
    if (currentRound <= world.lastTickedRound)
        return null;
    world.lastTickedRound = currentRound;
    // 第一次触发时解锁教程。解锁会同步弹出说明，动画会等说明关掉再开始。
    const unlockedTutorial = unlockTutorial(TUTORIAL_LIFE_MARK);
    const cycle = isTimeSpaceExperimentActive() ? TIME_SPACE_CYCLE : NORMAL_CYCLE;
    const prevKind = world.markKind;
    const settledKind = prevKind;
    const nextKind = prevKind === null
        ? "life"
        : cycle[(cycle.indexOf(prevKind) + 1) % cycle.length] ?? "life";
    // 先结算场上已有的印记（首轮 prevKind 为 null，结算自然为空）。
    const settlement = prevKind === null ? { shattered: [], revives: [], rewards: [] } : settleMarksOfKind(prevKind);
    const grants = [
        ...grantMarks(Team.Red, currentRound, nextKind),
        ...grantMarks(Team.Black, currentRound, nextKind),
    ];
    world.markKind = nextKind;
    return {
        round: currentRound,
        kind: nextKind,
        settledKind,
        grants,
        shattered: settlement.shattered,
        revives: settlement.revives,
        rewards: settlement.rewards,
        unlockedTutorial,
    };
}
registerTriggerCodec(LifeMarkTrigger, {
    type: "lifeMark",
    encode() {
        return { type: "lifeMark" };
    },
    decode() {
        return new LifeMarkTrigger();
    },
});
//# sourceMappingURL=lifeMark.js.map