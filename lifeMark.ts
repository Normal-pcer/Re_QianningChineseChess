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
 * 本文件只负责规则与数据，演出交给 lifeMarkAnimation.ts。
 */

import { AttributeModifier } from "./attributeProvider.js";
import { Damage } from "./damage.js";
import { StatusEffect } from "./effect.js";
import { giveInitialProtection } from "./initialProtection.js";
import { Piece, pieces } from "./piece.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { DamageTrigger } from "./trigger.js";
import { TypeRegistry } from "./serialize.js";
import { Team } from "./team.js";
import { TUTORIAL_LIFE_MARK, unlockTutorial } from "./tutorials.js";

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
}

/** 一次「碎裂」：结算时败方棋子身上的印记消失。 */
export interface LifeMarkShatterStep {
    piece: Piece;
    count: number;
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
    /** 是否为本设备第一次接触该机制（会弹出教程）。 */
    unlockedTutorial: boolean;
}

/* ------------------------------ 印记的增删查 ------------------------------ */

function markEffectOf(piece: Piece) {
    return piece.statusEffects.find((effect) => effect.id === LIFE_MARK_ID && effect.available) ?? null;
}

/**
 * 棋子身上有几枚生之印。阵亡棋子视为 0（印已被夺取）。
 */
export function lifeMarkCount(piece: Piece) {
    if (piece.dead) return 0;
    return markEffectOf(piece)?.level ?? 0;
}

/**
 * 一方在场棋子持有的生之印总数。
 */
export function totalLifeMarks(team: string) {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team)
        .reduce((sum, piece) => sum + lifeMarkCount(piece), 0);
}

/* ------------------------------ 棋盘上的四叶草 ------------------------------ */

/** 四角顺序：①右上 ②左上 ③左下 ④右下（与数学象限一致）。 */
const ICON_QUADRANTS = ["quad-1", "quad-2", "quad-3", "quad-4"];

/** 棕色底、白色四叶草。 */
export const LIFE_MARK_CLOVER_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
<circle cx="10" cy="10" r="9.4" fill="#7a4a1f" stroke="#f6e6c8" stroke-width="1.1"></circle>
<g fill="#ffffff">
<circle cx="10" cy="6.5" r="3.05"></circle>
<circle cx="6.5" cy="10" r="3.05"></circle>
<circle cx="13.5" cy="10" r="3.05"></circle>
<circle cx="10" cy="13.5" r="3.05"></circle>
</g>
<circle cx="10" cy="10" r="1.15" fill="#7a4a1f"></circle>
</svg>`;

function markLayerOf(piece: Piece): HTMLElement | null {
    const element = piece.htmlElement;
    if (!element) return null;
    try {
        return element.querySelector(".life-mark-icons") as HTMLElement | null;
    } catch {
        return null;
    }
}

/**
 * 按当前印记数量重绘棋子四角的四叶草。
 * 前 4 枚按 ①②③④ 象限顺序占据四个角，超过 4 枚时在底部补一个数字。
 */
export function renderLifeMarkIcons(piece: Piece) {
    const element = piece.htmlElement;
    if (!element) return;

    const count = lifeMarkCount(piece);
    const layer = markLayerOf(piece);

    if (count <= 0) {
        if (layer) {
            if (layer.parentElement) layer.parentElement.removeChild(layer);
            else element.removeChild(layer);
        }
        return;
    }

    let target = layer;
    if (!target) {
        target = document.createElement("div");
        target.className = "life-mark-icons";
        element.appendChild(target);
    }

    const visible = Math.min(count, ICON_QUADRANTS.length);
    let html = "";
    for (let index = 0; index < visible; index++) {
        html += `<span class="life-mark-icon ${ICON_QUADRANTS[index]}" data-mark-index="${index}">${LIFE_MARK_CLOVER_SVG}</span>`;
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
 * 把棋子身上的印记数量设为 count，并同步防御加成、描述与角标。
 */
function setLifeMarkCount(piece: Piece, count: number) {
    // 顺手清掉已失效的旧印记效果，避免同一个 id 在数组里堆多条。
    piece.statusEffects = piece.statusEffects.filter(
        (effect) => !(effect.id === LIFE_MARK_ID && !effect.available)
    );

    const effect = markEffectOf(piece);
    if (count <= 0) {
        if (effect) effect.disable();
        renderLifeMarkIcons(piece);
        piece.draw();
        return;
    }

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
            "生之印",
            LIFE_MARK_ID,
            `防御力提升 ${count * DEFENSE_PER_MARK}`,
            [modifier],
            count,
            Infinity
        )
    );
    renderLifeMarkIcons(piece);
    piece.draw();
}

/**
 * 给一个棋子增加 count 枚生之印（负数为减少）。
 * 会同步防御加成、效果描述与棋盘上的四叶草。
 */
export function addLifeMarks(piece: Piece, count: number) {
    if (piece.dead) return;
    setLifeMarkCount(piece, Math.max(0, lifeMarkCount(piece) + count));
}

/**
 * 清空某一方所有棋子的印记。
 */
function clearMarks(team: string) {
    pieces.forEach((piece) => {
        if (piece.team === team && lifeMarkCount(piece) > 0) setLifeMarkCount(piece, 0);
    });
}

/**
 * 当前持有印记的棋子与枚数（用于「碎裂」演出）。
 */
function snapshotMarks(team: string): LifeMarkShatterStep[] {
    return pieces
        .filter((piece) => !piece.dead && piece.team === team && lifeMarkCount(piece) > 0)
        .map((piece) => ({ piece, count: lifeMarkCount(piece) }));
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
        const count = markEffectOf(victim)?.level ?? 0;
        if (count <= 0) return;

        setLifeMarkCount(victim, 0);
        setLifeMarkCount(attacker, lifeMarkCount(attacker) + count);
        lifeMarkStats.stolen += count;
    }
}

/* ------------------------------ 赋予与结算 ------------------------------ */

/**
 * 随机给一方至多 3 个存活棋子各 1 枚印（均摊，不重复给同一个棋子）。
 */
function grantMarks(team: string, currentRound: number): LifeMarkGrantStep[] {
    const steps: LifeMarkGrantStep[] = [];
    const pool = pieces.filter((piece) => !piece.dead && piece.team === team);
    const picks = Math.min(MARKS_PER_GRANT, pool.length);
    for (let index = 0; index < picks; index++) {
        // 每次抽取用不同的上下文，保证同一回合内结果确定、且复盘可复现。
        const roll = fixedRandom("lifeMarkGrant", currentRound, team, index);
        const at = Math.min(pool.length - 1, Math.floor(roll * pool.length));
        const target = pool.splice(at, 1)[0];
        if (!target) break;
        const before = lifeMarkCount(target);
        addLifeMarks(target, 1);
        steps.push({ piece: target, before, after: lifeMarkCount(target), team });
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
function revivePiece(piece: Piece, position: Position) {
    // 复苏的棋子是「干净」的：清掉阵亡前残留的中毒、虚弱等状态。
    piece.statusEffects.forEach((effect) => effect.disable());
    piece.statusEffects = [];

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

    revivePiece(fallen, spot);
    lifeMarkStats.revived++;
    return { team, piece: fallen, spot };
}

/**
 * 结算生之印：持有更多的一方复苏一个；两边相同则各复苏一个。
 * 结算完成后双方的印记全部消耗。
 */
export function settleLifeMarks(): { shattered: LifeMarkShatterStep[]; revives: LifeMarkReviveStep[] } {
    const red = totalLifeMarks(Team.Red);
    const black = totalLifeMarks(Team.Black);
    const result: { shattered: LifeMarkShatterStep[]; revives: LifeMarkReviveStep[] } = {
        shattered: [],
        revives: [],
    };
    if (red === 0 && black === 0) return result;

    const winners: string[] = [];
    if (red >= black) winners.push(Team.Red);
    if (black >= red) winners.push(Team.Black);

    const loser = red > black ? Team.Black : black > red ? Team.Red : null;
    if (loser !== null) result.shattered = snapshotMarks(loser);

    for (const team of winners) {
        // 先记下印记原本在谁身上：复苏会清空它们，演出要用这份快照。
        const sources = snapshotMarks(team);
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

/** 已经处理过生之印的最后一个回合，用于避免悔棋 / 读档时重复触发。 */
let lastTickedRound = -Infinity;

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
    return lastTickedRound;
}

export function setLastTickedRound(value: number) {
    lastTickedRound = value;
}

/**
 * 判断某个回合是否应该触发。
 */
export function isLifeMarkRound(currentRound: number) {
    if (currentRound < FIRST_TRIGGER_ROUND) return false;
    return (currentRound - FIRST_TRIGGER_ROUND) % TRIGGER_INTERVAL === 0;
}

/**
 * 每个回合开始时调用一次。
 * @returns 本次触发的结果（供演出使用）；没有触发时返回 null。
 */
export function tickLifeMarks(currentRound: number): LifeMarkTickResult | null {
    if (!enabled) return null;
    if (!isLifeMarkRound(currentRound)) return null;
    if (currentRound <= lastTickedRound) return null;
    lastTickedRound = currentRound;

    // 先结算上一轮积累的印记，再赋予新的印记。
    const settlement = settleLifeMarks();
    const grants = [...grantMarks(Team.Red, currentRound), ...grantMarks(Team.Black, currentRound)];

    // 第一次触发时解锁教程。解锁会同步弹出说明，动画会等说明关掉再开始。
    const unlockedTutorial = unlockTutorial(TUTORIAL_LIFE_MARK);

    return {
        round: currentRound,
        grants,
        shattered: settlement.shattered,
        revives: settlement.revives,
        unlockedTutorial,
    };
}
