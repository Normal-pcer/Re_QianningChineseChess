/**
 * 实验规则 ·「渎死之人」与「浴火 / 渎死」。
 *
 * 规则要点：
 * - 选择棋盘格点执行浴火：
 *   1. 把该格上的棋子驱逐到最近的空闲格点（曼哈顿距离，平局按固定扫描顺序）；
 *   2. 对切比雪夫距离 ≤1 的棋子造成 1500 点魔法伤害（己方 ×0.2），
 *      至多把生命值压到上限的 5%；无攻击者、不算攻击；
 *   3. 按该格初始棋子类型，在此处复苏己方棋子（可超过原棋子数量上限），
 *      初始棋子为将/帅或为空则不复苏；复苏成功则赋予「渎死」。
 *   4. 复苏时优先让同类型阵亡棋子回到棋盘，全部存活才额外生成新棋子。
 * - 渎死：施加后按原先生之印规则复苏一个己方棋子；为自己与新复苏的棋子
 *   赋予 2 回合初始之护。每轮（半回合）：若曼哈顿相邻存在（非将帅）低于
 *   75% 生命的己方棋子，则消耗 400 生命（最多扣到上限 33%，若会被扣到
 *   33% 以下则钳制到 33%，本轮仍给周围回 500 后结束效果），为这些棋子
 *   各回 500。任何己方棋子受到致死伤害时，随机一个渎死触发，把该次伤害
 *   压到最终 5% 生命并立即结束该渎死。效果结束时回复持有者持续期间实际
 *   受到伤害的 50%（400 消耗不算受伤），不超过生命上限。
 */

import { ActionCard, registerActionCardType } from "./actionCard.js";
import { returnCardById } from "./cardLooting.js";
import { Damage, setDamageNumbersSuppressed } from "./damage.js";
import { DamageType } from "./damageType.js";
import {
    BathOfFireAnimationResult,
    canPlayDesecrationAnimation,
    playBathOfFireAnimation,
} from "./desecrationAnimation.js";
import { registerDamageAppliedHook, registerPreDamageHook } from "./damageEvents.js";
import {
    registerTickActionFactory,
    StatusEffect,
    TickActionStrategy,
} from "./effect.js";
import { giveInitialProtection } from "./initialProtection.js";
import { reviveOne, revivePieceAt } from "./lifeMark.js";
import { Piece, PieceType, pieces, spawnPiece } from "./piece.js";
import { Position } from "./position.js";
import { fixedRandom } from "./random.js";
import { getCurrentTeam } from "./round.js";
import {
    getCurrentSelection,
    ItemType,
    SelectedItem,
    SelectionManager,
    setCurrentSelection,
    SingleSelection,
} from "./selection.js";
import { DESECRATION_CARD_ID } from "./specialCardIds.js";
import { round } from "./world.js";

export const DESECRATION_ID = "desecration";

const DESECRATION_HEAL = 500;
const DESECRATION_COST = 400;
const DESECRATION_END_RATIO = 0.33;
const DESECRATION_LE_THAN_RATIO = 0.75;
const FIRE_DAMAGE = 1500;
const FIRE_HEALTH_FLOOR_RATIO = 0.05;
const FIRE_FRIENDLY_SCALE = 0.2;
const REVIVE_PROTECTION_ROUNDS = 2;

/* ------------------------------ 初始棋子布局 ------------------------------ */

const INITIAL_PIECE_TYPES: { [key: string]: string } = (() => {
    const map: { [key: string]: string } = {};
    const backRank = [
        PieceType.Chariot,
        PieceType.Horse,
        PieceType.Elephant,
        PieceType.Guard,
        PieceType.Master,
        PieceType.Guard,
        PieceType.Elephant,
        PieceType.Horse,
        PieceType.Chariot,
    ];
    for (let x = 0; x < 9; x++) {
        map[`${x},0`] = backRank[x];
        map[`${x},9`] = backRank[x];
    }
    for (const x of [1, 7]) {
        map[`${x},2`] = PieceType.Gun;
        map[`${x},7`] = PieceType.Gun;
    }
    for (const x of [0, 2, 4, 6, 8]) {
        map[`${x},3`] = PieceType.Pawn;
        map[`${x},6`] = PieceType.Pawn;
    }
    return map;
})();

/** 某格初始棋子类型；空初始格返回 null。 */
export function initialPieceTypeAt(position: Position): string | null {
    const grid = position.integerGrid();
    return INITIAL_PIECE_TYPES[`${grid.x},${grid.y}`] ?? null;
}

/* ------------------------------ 场地与驱逐 ------------------------------ */

function livePieceAt(position: Position): Piece | null {
    return (
        pieces.find(
            (piece) =>
                !piece.dead &&
                piece.position.x === position.x &&
                piece.position.y === position.y
        ) ?? null
    );
}

/** 离 from 最近的空闲格点（曼哈顿距离；并列时按 y、x 从小到大固定顺序）。 */
export function nearestEmptyGrid(from: Position): Position | null {
    let best: Position | null = null;
    let bestDistance = Infinity;
    for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 9; x++) {
            const position = new Position(x, y, true);
            if (livePieceAt(position) !== null) continue;
            const distance = from.manhattanDistance(position);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = position;
            }
        }
    }
    return best;
}

/* ------------------------------ 渎死状态 ------------------------------ */

function findDesecrationEffect(piece: Piece): StatusEffect | null {
    return (
        piece.statusEffects.find(
            (effect) => effect.id === DESECRATION_ID && effect.available
        ) ?? null
    );
}

function addTakenDamage(effect: StatusEffect, amount: number) {
    const current = Number(effect.extra?.taken ?? 0);
    effect.extra = { ...(effect.extra ?? {}), taken: current + amount };
}

/**
 * 结束一条渎死：立刻回复持有者持续期间受到伤害的 50%，不超过生命上限。
 */
export function endDesecration(carrier: Piece, effect: StatusEffect) {
    const taken = Number(effect.extra?.taken ?? 0);
    effect.disable();
    const index = carrier.statusEffects.indexOf(effect);
    if (index >= 0) carrier.statusEffects.splice(index, 1);
    if (!carrier.dead) {
        const maxHealth = carrier.maxHealth.result;
        carrier.health = Math.min(maxHealth, carrier.health + taken * 0.5);
    }
    carrier.draw();
}

export class DesecrationTickAction extends TickActionStrategy {
    action(target: Piece, effectArg?: StatusEffect): void {
        if (target.dead) return;
        const effect =
            effectArg !== undefined &&
            effectArg.id === DESECRATION_ID &&
            target.statusEffects.includes(effectArg)
                ? effectArg
                : findDesecrationEffect(target);
        if (!effect || !effect.available) return;

        const maxHealth = target.maxHealth.result;
        const floor = maxHealth * DESECRATION_END_RATIO;
        if (target.health < floor) {
            // 血量已经低于 33%（理论上伤害结算后会立刻结束，这里兜底）。
            endDesecration(target, effect);
            return;
        }

        const nearby = pieces.filter(
            (piece) =>
                !piece.dead &&
                piece !== target &&
                piece.team === target.team &&
                piece.type !== PieceType.Master &&
                piece.position.manhattanDistance(target.position) === 1 &&
                piece.health < piece.maxHealth.result * DESECRATION_LE_THAN_RATIO
        );
        if (nearby.length === 0) return;

        const afterCost = target.health - DESECRATION_COST;
        const clamped = afterCost < floor;
        target.health = clamped ? floor : afterCost;

        // 即使消耗后触发结束，本轮的周围回复仍然结算。
        for (const ally of nearby) {
            ally.health = Math.min(
                ally.maxHealth.result,
                ally.health + DESECRATION_HEAL
            );
            ally.draw();
        }
        target.draw();

        if (clamped) {
            endDesecration(target, effect);
        }
    }

    serializeData() {
        return { kind: "DesecrationTickAction" };
    }
}

registerTickActionFactory("DesecrationTickAction", () => new DesecrationTickAction());

const DESECRATION_DESCRIPTION = "超越生死之人的法术……";
const DESECRATION_FULL_DESCRIPTION =
    "效果持续期间：每轮（半回合）若曼哈顿相邻有生命低于上限 75% 的己方棋子（将/帅除外），" +
    "持有者消耗 400 点生命（若扣后低于上限 33%，则钳制到 33%，并在本轮回复后结束），为这些棋子各回复 500 点生命。" +
    "己方棋子受到致死伤害时，随机一个在场的「渎死」触发，使该次伤害至多把生命值降到上限的 5% 并结束该效果。" +
    "持有者生命低于上限 33% 时立即结束；效果结束时，持有者回复持续期间自身实际受到伤害的 50%" +
    "（400 消耗不计入，最终不超过生命上限）。";

/**
 * 给一个棋子赋予「渎死」：
 * 立刻按标准生之印的复苏规则（reviveOne）复苏己方一个棋子；
 * 为自己与新复苏的棋子赋予 2 回合初始之护。
 */
export function applyDesecration(piece: Piece): { piece: Piece; spot: Position } | null {
    const existing = findDesecrationEffect(piece);
    if (existing) endDesecration(piece, existing);

    const effect = new StatusEffect(
        "渎死",
        DESECRATION_ID,
        DESECRATION_DESCRIPTION,
        [],
        null,
        Infinity,
        null,
        DESECRATION_FULL_DESCRIPTION
    );
    effect.extra = { taken: 0 };
    effect.setTickAction(new DesecrationTickAction());
    piece.pushEffects(effect);

    const revived = reviveOne(piece.team);
    giveInitialProtection(piece, REVIVE_PROTECTION_ROUNDS);
    if (revived !== null) {
        giveInitialProtection(revived.piece, REVIVE_PROTECTION_ROUNDS);
    }
    renderDesecrationIndicators(piece);
    return revived === null ? null : { piece: revived.piece, spot: revived.spot };
}

/** 渎死本身没有独立图标；重新绘制棋子与描述即可。 */
function renderDesecrationIndicators(piece: Piece) {
    piece.draw();
}

/* ------------------------------ 致死保护与受伤记录 ------------------------------ */

registerPreDamageHook(({ target, damage }) => {
    if (damage.savedBy) return null;
    const carriers = pieces.filter(
        (piece) =>
            !piece.dead &&
            piece.team === target.team &&
            findDesecrationEffect(piece) !== null
    );
    if (carriers.length === 0) return null;

    const roll = fixedRandom(
        "desecrationSave",
        round,
        target.id,
        target.position.x,
        target.position.y
    );
    const index = Math.min(carriers.length - 1, Math.floor(roll * carriers.length));
    const carrier = carriers[Math.max(0, index)];
    const effect = findDesecrationEffect(carrier);
    if (!effect) return null;
    damage.savedBy = effect;
    return { healthAfter: target.maxHealth.result * FIRE_HEALTH_FLOOR_RATIO };
});

registerDamageAppliedHook(({ target, damage, actualLoss }) => {
    const savedEffect = damage.savedBy;
    if (savedEffect) {
        const carrier =
            pieces.find((piece) => piece.statusEffects.includes(savedEffect)) ?? null;
        if (carrier !== null) {
            if (carrier === target) addTakenDamage(savedEffect, actualLoss);
            endDesecration(carrier, savedEffect);
        }
        damage.savedBy = null;
    }

    if (!target.dead) {
        const ownEffect = findDesecrationEffect(target);
        if (ownEffect !== null && ownEffect !== savedEffect) {
            addTakenDamage(ownEffect, actualLoss);
            if (target.health < target.maxHealth.result * DESECRATION_END_RATIO) {
                endDesecration(target, ownEffect);
            }
        }
    }
});

/* ------------------------------ 浴火 ------------------------------ */

/**
 * 在指定格点执行一次「浴火」。team 是卡牌使用者阵营。
 */
function screenPointOf(position: Position): { x: number; y: number } | null {
    try {
        const x = position.screenX;
        const y = position.screenY;
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    } catch {
        return null;
    }
}

export function castBathOfFire(team: string, rawPosition: Position) {
    const grid = rawPosition.integerGrid();
    if (grid.x < 0 || grid.x > 8 || grid.y < 0 || grid.y > 9) return;

    // 演出只负责复盘：规则照旧同步算完，同时顺手记下演出需要的数据。
    const animate = canPlayDesecrationAnimation();
    const result: BathOfFireAnimationResult = {
        expel: null,
        fire: null,
        firstRevive: null,
        secondRevive: null,
    };

    // 1. 驱逐占用此处的棋子到最近的空闲格点。
    const occupant = livePieceAt(grid);
    if (occupant !== null) {
        const empty = nearestEmptyGrid(grid);
        if (empty !== null) {
            const from = animate ? screenPointOf(grid) : null;
            const to = animate ? screenPointOf(empty) : null;
            occupant.position = empty;
            occupant.draw();
            if (from !== null && to !== null) {
                result.expel = { piece: occupant, from, to };
            }
        }
    }

    // 2. 对附近（切比雪夫距离 ≤1）的棋子造成魔法伤害。
    const targets = pieces.filter(
        (piece) => !piece.dead && piece.position.chebyshevDistance(grid) <= 1
    );
    const hits: Array<{ x: number; y: number; amount: number }> = [];
    const gridPoint = animate ? screenPointOf(grid) : null;

    // 有演出时先压住即时飘字，等火焰扫到目标再由演出补播。
    if (animate) setDamageNumbersSuppressed(true);
    try {
        for (const target of targets) {
            if (target.dead) continue;
            const amount = target.team === team ? FIRE_DAMAGE * FIRE_FRIENDLY_SCALE : FIRE_DAMAGE;
            const damage = new Damage(DamageType.Magic, amount, null, target);
            damage.withHealthFloor(FIRE_HEALTH_FLOOR_RATIO);
            const realAmount = damage.realAmount;
            if (realAmount <= 0) continue;
            const hitPoint = animate ? screenPointOf(target.position) : null;
            damage.apply();
            if (hitPoint !== null) {
                hits.push({ x: hitPoint.x, y: hitPoint.y, amount: Math.round(realAmount) });
            }
        }
    } finally {
        if (animate) setDamageNumbersSuppressed(false);
    }
    if (gridPoint !== null) {
        result.fire = { center: gridPoint, targets: hits };
    }

    // 3. 按该格初始棋子类型复苏己方棋子；将/帅或空初始格不复苏。
    const type = initialPieceTypeAt(grid);
    if (type !== null && type !== PieceType.Master) {
        const fallen = pieces.find(
            (piece) => piece.dead && piece.team === team && piece.type === type
        );
        const revived = fallen ?? spawnPiece(team, type, grid);
        if (fallen !== undefined) {
            revivePieceAt(fallen, grid);
        } else if (revived.htmlElement !== null) {
            revived.draw();
        }
        if (!revived.dead) {
            // spawnPiece 不会 dead；这里只是防御
            const secondRevive = applyDesecration(revived);
            if (animate) {
                const firstPoint = screenPointOf(grid);
                if (firstPoint !== null) {
                    result.firstRevive = { piece: revived, spot: firstPoint };
                }
                if (secondRevive !== null) {
                    const secondPoint = screenPointOf(secondRevive.spot);
                    if (secondPoint !== null) {
                        result.secondRevive = {
                            piece: secondRevive.piece,
                            spot: secondPoint,
                        };
                    }
                }
            }
        }
    }

    if (animate) void playBathOfFireAnimation(result);
}

/* ------------------------------ 卡牌「渎死之人」 ------------------------------ */

export class DesecrationPersonCard extends ActionCard {
    constructor() {
        super(
            "渎死之人",
            DESECRATION_CARD_ID,
            "在死亡面前浴火重生之人……",
            "选择棋盘上的一个格点，执行「浴火」：把占用此处的棋子驱逐到最近的空闲格点；" +
                "对附近（切比雪夫距离 1）的棋子造成 1500 点魔法伤害（至多把生命值降到上限的 5%，对己方棋子的伤害降低 80%）；" +
                "按该格的初始棋子类型在此处复苏一个己方棋子（将/帅或空初始格不复苏，可超过原棋子数）。" +
                "若复苏成功，立即为其赋予「渎死」。",
            "legendary",
            "desecration"
        );
    }

    onApply(): void {
        const currentSelection = getCurrentSelection();
        const targetSelection = new SelectionManager(
            new SingleSelection(
                [],
                ItemType.Grid,
                `请选择要应用「${this.name}」的格点`,
                (item: SelectedItem) => {
                    if (!(item.data instanceof Position)) return false;
                    const grid = item.data.integerGrid();
                    return grid.x >= 0 && grid.x <= 8 && grid.y >= 0 && grid.y <= 9;
                },
                null,
                false
            )
        )
            .once()
            .oncancel(() => {
                returnCardById(this.id);
            })
            .replaceWithFinally(currentSelection)
            .final((results) => {
                const data = results[0]?.data;
                if (data instanceof Position) {
                    castBathOfFire(getCurrentTeam(), data.integerGrid());
                }
            });
        setCurrentSelection(targetSelection);
    }
}

registerActionCardType(DesecrationPersonCard, DESECRATION_CARD_ID);
