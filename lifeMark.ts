/**
 * 「生之印」。
 *
 * 目的：把「子力损耗」变成一种可回收的资源，缓解后期双方进攻棋子不足、
 * 残局靠仕相和兵互相磨的问题。
 *
 * 规则（与设计稿一致）：
 * 1. 从第 20 回合（双方各行动一次算一回合，即 round 40）起，每 10 回合触发一次。
 * 2. 每次触发先结算上一轮积累的印记，再赋予新的印记：
 *    - 结算：双方比较持有的印记总数，多的一方复苏一个棋子；
 *      相等则双方各复苏一个。复苏从马 / 炮 / 车中挑「自己剩余数最少」的类型
 *      （并列按 马 → 炮 → 车），且该类型两个出生位置至少有一个空着。
 *      任一条件不满足即视为放弃本次机会。
 *    - 赋予：双方各自随机 3 个存活棋子各获得 1 枚印记。
 *    第一次触发时说明场上还没有印记，所以只会赋予、不会复苏。
 * 3. 每枚生之印提供 +200 防御力，可叠加。
 * 4. 带印棋子受到攻击时，身上的全部生之印转移给造成伤害的棋子（夺取）。
 * 5. 结算完成后，双方的印记全部消耗：胜者的印记用于复苏，败者的印记碎裂消失。
 *    因此每一轮都是一次独立的小争夺，印记不会无限滚雪球。
 * 6. 复苏的棋子满血，并获得 2 回合的初始之护。
 *
 * 实验规则（见 experimental.ts）：第 10 回合起每 7 回合触发一次，生之印与死之印
 * 交替出现（死之印图标为羽毛）；结算不直接复苏，而是向多印方（平手双方）
 * 发放特殊卡「渎死之人」/「噬生之人」，手牌已满则奖励作废；其余赋予、夺取、
 * +200 防御与清零规则相同。
 *
 * 本文件只负责规则与数据，演出交给 lifeMarkAnimation.ts。
 */

import { AttributeModifier } from "./attributeProvider.js";
import { Damage } from "./damage.js";
import { StatusEffect } from "./effect.js";
import { CLOVER_SVG, FEATHER_SVG } from "./icons.js";
import { giveInitialProtection } from "./initialProtection.js";
import { Piece, pieces } from "./piece.js";
import { isLifeDeathExperimentActive } from "./experimental.js";
import { grantCardToTeam } from "./cardGrant.js";
import { DESECRATION_CARD_ID, DEVOUR_CARD_ID } from "./specialCardIds.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { DamageTrigger, registerTriggerCodec } from "./trigger.js";
import { TypeRegistry } from "./serialize.js";
import { Team } from "./team.js";
import { TUTORIAL_LIFE_MARK, unlockTutorial } from "./tutorials.js";
import { world } from "./world.js";

export const LIFE_MARK_ID = "lifeMark";
export const DEATH_MARK_ID = "deathMark";
export type MarkKind = "life" | "death";

export function markIdOfKind(kind: MarkKind) {
    return kind === "life" ? LIFE_MARK_ID : DEATH_MARK_ID;
}

function kindOfMarkId(id: string): MarkKind | null {
    if (id === LIFE_MARK_ID) return "life";
    if (id === DEATH_MARK_ID) return "death";
    return null;
}

/** 每枚印记（生之印 / 死之印相同）提供的防御力。 */
const DEFENSE_PER_MARK = 200;
/** 每次赋予的枚数（均摊给 3 个不同棋子）。 */
const MARKS_PER_GRANT = 3;
/** 标准规则：第一次触发的回合（第 20 回合 = round 40）与间隔（每 10 回合 = 20 手）。 */
const FIRST_TRIGGER_ROUND = 40;
const TRIGGER_INTERVAL = 20;
/** 实验规则：第 10 回合（round 20）首次赋予，每 7 回合（14 手）触发一次。 */
const EXPERIMENT_FIRST_TRIGGER_ROUND = 20;
const EXPERIMENT_TRIGGER_INTERVAL = 14;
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
const BIRTH_Y: { [team: string]: { [type: string]: number } } = {
    red: { chariot: 0, gun: 2, horse: 0 },
    black: { chariot: 9, gun: 7, horse: 9 },
};

/** 各棋子的两个出生 x 坐标。 */
const BIRTH_X: { [type: string]: number[] } = {
    chariot: [0, 8],
    gun: [1, 7],
    horse: [1, 7],
};

/* ------------------------------ 演出的数据契约 ------------------------------ */

/** 一次「赋予」：某个棋子获得了 1 枚印记。 */
export interface LifeMarkGrantStep {
    piece: Piece;
    team: string;
    /** 赋予之前的枚数。用于确定「第几枚图标需要弹出来」。 */
    before: number;
    after: number;
    kind: MarkKind;
}

/** 一次「碎裂」：结算时败方棋子身上的印记消失。 */
export interface LifeMarkShatterStep {
    piece: Piece;
    count: number;
    kind?: MarkKind;
}

/** 一次「复苏」：胜方选定格点，用印记把一个阵亡棋子换回来。 */
export interface LifeMarkReviveStep {
    team: string;
    piece: Piece;
    spot: Position;
    /** 本次结算消耗掉的印记数。 */
    spent: number;
    /** 这些印记原本在谁身上——演出时从这里飞向复苏格点。 */
    sources: LifeMarkShatterStep[];
}

/** 一次触发的完整结果，交给动画模块按顺序播放。 */
export interface LifeMarkTickResult {
    round: number;
    grants: LifeMarkGrantStep[];
    shattered: LifeMarkShatterStep[];
    revives: LifeMarkReviveStep[];
    /** 本次赋予的印记种类（旧存档/标准规则下为 life）。 */
    kind?: MarkKind;
    /** 本次结算的印记种类；首次触发没有可结算的印记时为 null。 */
    settledKind?: MarkKind | null;
    /** 实验规则：结算发放的奖励卡。 */
    rewards?: Array<{ team: string; cardId: string; granted: boolean }>;
    /** 是否为本设备第一次接触该机制（会弹出教程）。 */
    unlockedTutorial: boolean;
}

/* ------------------------------ 印记的增删查 ------------------------------ */

function markEffectOfKind(piece: Piece, kind: MarkKind) {
    const id = markIdOfKind(kind);
    return piece.statusEffects.find((effect) => effect.id === id && effect.available) ?? null;
}

/** 棋子身上的印记效果（生之印或死之印；同一时刻只会存在一种）。 */
function anyMarkEffectOf(piece: Piece) {
    return (
        piece.statusEffects.find(
            (effect) =>
                (effect.id === LIFE_MARK_ID || effect.id === DEATH_MARK_ID) && effect.available
        ) ?? null
    );
}

/**
 * 棋子身上有几枚生之印。阵亡棋子视为 0（印已被夺取）。
 */
export function lifeMarkCount(piece: Piece) {
    if (piece.dead) return 0;
    return markEffectOfKind(piece, "life")?.level ?? 0;
}

/** 棋子身上有几枚死之印。 */
export function deathMarkCount(piece: Piece) {
    if (piece.dead) return 0;
    return markEffectOfKind(piece, "death")?.level ?? 0;
}

/** 棋子身上任意种类的印记枚数（实验规则用）。 */
export function anyMarkCount(piece: Piece) {
    if (piece.dead) return 0;
    return anyMarkEffectOf(piece)?.level ?? 0;
}

/**
 * 一方在场棋子持有的生之印总数。
 */
export function totalLifeMarks(team: string) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + lifeMarkCount(piece), 0);
}

/** 一方在场棋子持有的死之印总数。 */
export function totalDeathMarks(team: string) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + deathMarkCount(piece), 0);
}

/** 一方持有的指定种类印记总数。 */
export function totalMarksOfKind(team: string, kind: MarkKind) {
    return kind === "life" ? totalLifeMarks(team) : totalDeathMarks(team);
}

/* ------------------------------ 棋盘上的印记图标 ------------------------------ */

/** 四角顺序：①右上 ②左上 ③左下 ④右下（与数学象限一致）。 */
const ICON_QUADRANTS = ["quad-1", "quad-2", "quad-3", "quad-4"];

/** 深青底、白色四叶草；死之印是棕色底白羽毛。 */
export const LIFE_MARK_CLOVER_SVG = CLOVER_SVG;
export const DEATH_MARK_FEATHER_SVG = FEATHER_SVG;

function markLayerOf(piece: Piece): HTMLElement | null {
    const element = piece.htmlElement;
    if (!element) return null;
    try {
        const found = element.querySelector(".life-mark-icons") as HTMLElement | null;
        if (found) return found;
    } catch {
        // ignore
    }
    const children = element.children as unknown as ArrayLike<HTMLElement> | undefined;
    if (children) {
        for (let index = 0; index < children.length; index++) {
            const child = children[index] as HTMLElement & { className?: string };
            if (String(child.className ?? "").split(/\s+/).includes("life-mark-icons")) return child;
        }
    }
    return null;
}

/**
 * 按当前印记数量与种类重绘棋子四角的图标。
 * 前 4 枚按 ①②③④ 象限顺序占据四个角，超过 4 枚时在底部补一个数字。
 */
export function renderLifeMarkIcons(piece: Piece) {
    const element = piece.htmlElement;
    if (!element) return;

    const effect = anyMarkEffectOf(piece);
    const count = piece.dead ? 0 : effect?.level ?? 0;
    const kind: MarkKind = effect?.id === DEATH_MARK_ID ? "death" : "life";
    const layer = markLayerOf(piece);

    if (count <= 0) {
        if (layer) {
            if (layer.parentElement) layer.parentElement.removeChild(layer);
            else element.removeChild(layer);
        }
        return;
    }

    const layerClass = kind === "death" ? "life-mark-icons death-mark-layer" : "life-mark-icons";
    let target = layer;
    if (!target) {
        target = document.createElement("div");
        target.className = layerClass;
        element.appendChild(target);
    }
    target.className = layerClass;

    const iconSvg = kind === "death" ? DEATH_MARK_FEATHER_SVG : CLOVER_SVG;
    const visible = Math.min(count, ICON_QUADRANTS.length);
    let html = "";
    for (let index = 0; index < visible; index++) {
        const kindClass = kind === "death" ? " death-mark-icon" : "";
        html += `<span class="life-mark-icon ${ICON_QUADRANTS[index]}${kindClass}" data-mark-index="${index}">${iconSvg}</span>`;
    }
    if (count > ICON_QUADRANTS.length) {
        html += `<span class="life-mark-count">${count}</span>`;
    }
    target.innerHTML = html;
}

/**
 * 取某一枚印记图标的元素，供赋予动画逐个弹出。
 */
export function lifeMarkIconElement(piece: Piece, index: number): HTMLElement | null {
    const layer = markLayerOf(piece);
    if (!layer) return null;
    try {
        return layer.querySelector(`[data-mark-index="${index}"]`) as HTMLElement | null;
    } catch {
        return null;
    }
}

/**
 * 把棋子身上指定种类的印记数量设为 count，并同步防御加成、描述与角标。
 */
function setMarkCount(piece: Piece, kind: MarkKind, count: number) {
    const id = markIdOfKind(kind);
    // 清掉已失效的旧印记效果，以及清零目标种类；移除前必须先 disable 关联修饰器。
    const kept: StatusEffect[] = [];
    for (const effect of piece.statusEffects) {
        const isMark = effect.id === LIFE_MARK_ID || effect.id === DEATH_MARK_ID;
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

    const name = kind === "life" ? "生之印" : "死之印";
    if (effect) {
        effect.setLevel(count);
        effect.description = `防御力提升 ${count * DEFENSE_PER_MARK}`;
        const modifier = effect.relatedModifiers[0];
        if (modifier) modifier.amount = count * DEFENSE_PER_MARK;
        renderLifeMarkIcons(piece);
        piece.draw();
        return;
    }

    const modifier = new AttributeModifier(count * DEFENSE_PER_MARK, Infinity);
    piece.defense.area(0).modify(modifier);
    piece.statusEffects.push(
        new StatusEffect(
            name,
            id,
            `防御力提升 ${count * DEFENSE_PER_MARK}`,
            [modifier],
            count,
            Infinity
        )
    );
    renderLifeMarkIcons(piece);
    piece.draw();
}

/** 给一个棋子增加指定种类的印记（负数为减少）。 */
export function addMarks(piece: Piece, kind: MarkKind, count: number) {
    if (piece.dead) return;
    const current = kind === "life" ? lifeMarkCount(piece) : deathMarkCount(piece);
    // 同一棋子不会同时保留另一种印记：切换种类前先清掉旧种类。
    const otherKind: MarkKind = kind === "life" ? "death" : "life";
    if (count > 0 && markEffectOfKind(piece, otherKind)) setMarkCount(piece, otherKind, 0);
    setMarkCount(piece, kind, Math.max(0, current + count));
}

/**
 * 给一个棋子增加 count 枚生之印（负数为减少）。
 * 会同步防御加成、效果描述与棋盘上的图标。
 */
export function addLifeMarks(piece: Piece, count: number) {
    addMarks(piece, "life", count);
}

/** 给一个棋子增加 count 枚死之印（负数为减少）。 */
export function addDeathMarks(piece: Piece, count: number) {
    addMarks(piece, "death", count);
}

/**
 * 清空某一方所有棋子的印记（生之印与死之印）。
 */
function clearMarks(team: string) {
    pieces.forEach((piece) => {
        if (piece.team !== team) return;
        if (lifeMarkCount(piece) > 0) setMarkCount(piece, "life", 0);
        if (deathMarkCount(piece) > 0) setMarkCount(piece, "death", 0);
    });
}

/**
 * 当前持有指定种类印记的棋子与枚数（用于「碎裂」演出）。
 */
function snapshotMarks(team: string, kind: MarkKind = "life"): LifeMarkShatterStep[] {
    return pieces
        .filter(
            (piece) =>
                !piece.dead &&
                piece.team === team &&
                (kind === "life" ? lifeMarkCount(piece) : deathMarkCount(piece)) > 0
        )
        .map((piece) => ({
            piece,
            count: kind === "life" ? lifeMarkCount(piece) : deathMarkCount(piece),
            kind,
        }));
}

/* ------------------------------ 夺取 ------------------------------ */

/**
 * 受到攻击时，把身上的生之印全部转交给造成伤害的棋子。
 */
@TypeRegistry.register()
export class LifeMarkTrigger extends DamageTrigger {
    action(damage: Damage): void {
        const victim = damage.target;
        // 范围伤害会用一个虚拟棋子作为 source，真实攻击者记录在 origin 上。
        const attacker = damage.origin ?? damage.source;
        if (!victim || !attacker) return;
        if (attacker === victim) return;
        if (attacker.team === Team.None || attacker.team === victim.team) return;

        // 注意：触发器是在「受伤结算之后」执行的，致命一击时 victim 已经是阵亡状态，
        // 不能走 lifeMarkCount（阵亡视为 0），否则击杀反而会把印记吞掉。
        const effect = anyMarkEffectOf(victim);
        const count = effect?.level ?? 0;
        if (!effect || count <= 0) return;
        const kind = kindOfMarkId(effect.id) ?? "life";

        setMarkCount(victim, kind, 0);
        const attackerCurrent = kind === "life" ? lifeMarkCount(attacker) : deathMarkCount(attacker);
        setMarkCount(attacker, kind, attackerCurrent + count);
        lifeMarkStats.stolen += count;
    }
}

/* ------------------------------ 赋予与结算 ------------------------------ */

/**
 * 随机给一方至多 3 个存活棋子各 1 枚指定种类的印（均摊，不重复给同一个棋子）。
 */
function grantMarks(team: string, currentRound: number, kind: MarkKind = "life"): LifeMarkGrantStep[] {
    const steps: LifeMarkGrantStep[] = [];
    const pool = pieces.filter((piece) => !piece.dead && piece.team === team);
    const picks = Math.min(MARKS_PER_GRANT, pool.length);
    for (let index = 0; index < picks; index++) {
        // 每次抽取用不同的上下文，保证同一回合内结果确定、且复盘可复现。
        const roll = fixedRandom("lifeMarkGrant", currentRound, team, index);
        const at = Math.min(pool.length - 1, Math.floor(roll * pool.length));
        const target = pool.splice(at, 1)[0];
        if (!target) break;
        const before = kind === "life" ? lifeMarkCount(target) : deathMarkCount(target);
        addMarks(target, kind, 1);
        const after = kind === "life" ? lifeMarkCount(target) : deathMarkCount(target);
        steps.push({ piece: target, before, after, team, kind });
        lifeMarkStats.granted++;
    }
    return steps;
}

function aliveCountOfType(team: string, type: string) {
    return pieces.filter((piece) => !piece.dead && piece.team === team && piece.type === type).length;
}

function birthPositions(team: string, type: string) {
    const y = BIRTH_Y[team]?.[type];
    const xs = BIRTH_X[type];
    if (y === undefined || !xs) return [];
    return xs.map((x) => new Position(x, y, true));
}

/**
 * 让一个阵亡棋子回到棋盘。
 */
export function revivePieceAt(piece: Piece, position: Position) {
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
export function reviveOne(team: string): { team: string; piece: Piece; spot: Position } | null {
    // 1. 挑「自己剩余数最少」的类型，并列时按 马 → 炮 → 车。
    let chosen: string | null = null;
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

/** 实验规则下的一次结算结果（多一张奖励卡字段）。 */
export interface LifeMarkSettlement {
    shattered: LifeMarkShatterStep[];
    revives: LifeMarkReviveStep[];
    rewards: Array<{ team: string; cardId: string; granted: boolean }>;
}

/**
 * 实验规则：结算当前印记种类，印记多的一方（相等则双方）获得对应的特殊卡，
 * 不再直接复苏棋子。印记照样全部消耗。
 */
function settleExperimentalMarks(kind: MarkKind): LifeMarkSettlement {
    const red = totalMarksOfKind(Team.Red, kind);
    const black = totalMarksOfKind(Team.Black, kind);
    const result: LifeMarkSettlement = { shattered: [], revives: [], rewards: [] };
    if (red === 0 && black === 0) return result;

    const winners: string[] = [];
    if (red >= black) winners.push(Team.Red);
    if (black >= red) winners.push(Team.Black);

    const loser = red > black ? Team.Black : black > red ? Team.Red : null;
    if (loser !== null) result.shattered = snapshotMarks(loser, kind);

    const cardId = kind === "life" ? DESECRATION_CARD_ID : DEVOUR_CARD_ID;
    for (const team of winners) {
        const granted = grantCardToTeam(team, cardId);
        result.rewards.push({ team, cardId, granted });
    }

    // 结算即消耗：胜者的印记换成奖励卡，败者的印记碎裂消失。
    lifeMarkStats.consumed += red + black;
    clearMarks(Team.Red);
    clearMarks(Team.Black);
    return result;
}

/**
 * 结算印记。
 * 标准规则：持有更多的一方复苏一个；两边相同则各复苏一个；结算后全部消耗。
 * 实验规则：按当前印记种类发放奖励卡（不直接复苏），印记同样全部消耗。
 */
export function settleLifeMarks(): LifeMarkSettlement {
    if (isLifeDeathExperimentActive()) {
        return settleExperimentalMarks(world.markKind ?? "life");
    }

    const red = totalLifeMarks(Team.Red);
    const black = totalLifeMarks(Team.Black);
    const result: LifeMarkSettlement = {
        shattered: [],
        revives: [],
        rewards: [],
    };
    if (red === 0 && black === 0) return result;

    const winners: string[] = [];
    if (red >= black) winners.push(Team.Red);
    if (black >= red) winners.push(Team.Black);

    const loser = red > black ? Team.Black : black > red ? Team.Red : null;
    if (loser !== null) result.shattered = snapshotMarks(loser, "life");

    for (const team of winners) {
        // 先记下印记原本在谁身上：复苏会清空它们，演出要用这份快照。
        const sources = snapshotMarks(team, "life");
        const spent = sources.reduce((sum, entry) => sum + entry.count, 0);
        const step = reviveOne(team);
        if (step !== null) {
            result.revives.push({ ...step, spent, sources });
        } else if (sources.length > 0) {
            // 放弃机会：印记一样会被消耗，让它们跟着碎裂掉，玩家才看得明白。
            result.shattered.push(...sources);
        }
    }

    // 结算即消耗：胜者的印记用来复苏，败者的印记碎裂消失。
    lifeMarkStats.consumed += red + black;
    clearMarks(Team.Red);
    clearMarks(Team.Black);
    return result;
}

/* ------------------------------ 每轮驱动 ------------------------------ */

/** 机制总开关（方便做 A/B 对比或临时关闭）。 */
let enabled = true;

export function setLifeMarksEnabled(value: boolean) {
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

export function setLastTickedRound(value: number) {
    world.lastTickedRound = value;
}

/**
 * 判断某个回合是否应该触发。
 */
export function isLifeMarkRound(currentRound: number) {
    const experimental = isLifeDeathExperimentActive();
    const first = experimental ? EXPERIMENT_FIRST_TRIGGER_ROUND : FIRST_TRIGGER_ROUND;
    const interval = experimental ? EXPERIMENT_TRIGGER_INTERVAL : TRIGGER_INTERVAL;
    if (currentRound < first) return false;
    return (currentRound - first) % interval === 0;
}

/**
 * 每个回合开始时调用一次。
 * @returns 本次触发的结果（供演出使用）；没有触发时返回 null。
 */
export function tickLifeMarks(currentRound: number): LifeMarkTickResult | null {
    if (!enabled) return null;
    if (!isLifeMarkRound(currentRound)) return null;
    if (currentRound <= world.lastTickedRound) return null;
    world.lastTickedRound = currentRound;

    // 第一次触发时解锁教程。解锁会同步弹出说明，动画会等说明关掉再开始。
    const unlockedTutorial = unlockTutorial(TUTORIAL_LIFE_MARK);

    if (isLifeDeathExperimentActive()) {
        const settledKind = world.markKind;
        // 先结算上一轮积累的印记（按当前种类发奖励卡）。
        const settlement = settleLifeMarks();
        // 再赋予另一种印记：生 → 死 → 生 轮换。
        const nextKind: MarkKind = settledKind === "life" ? "death" : "life";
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

    // 标准规则：先结算上一轮积累的生之印，再赋予新的生之印。
    const settlement = settleLifeMarks();
    const grants = [...grantMarks(Team.Red, currentRound), ...grantMarks(Team.Black, currentRound)];

    return {
        round: currentRound,
        kind: "life",
        settledKind: "life",
        grants,
        shattered: settlement.shattered,
        revives: settlement.revives,
        rewards: [],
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
