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
 *   赋予 2 回合初始之护。每轮：若曼哈顿距离 ≤3 内存在（非自己、
 *   非将帅）低于 75% 生命的己方棋子，则消耗 400 生命（最多扣到上限 33%，
 *   若会被扣到 33% 以下则钳制到 33%，本轮仍治疗后结束效果），在这些候选中
 *   取生命占比最低的至多 2 枚各回 500（并列按棋盘棋子创建顺序）。其他己方
 *   棋子死亡时不再救活，而是随机一个在场渎死结束并给持有者授予「生死契约」；
 *   持有者自己被一击致死时，用自己的渎死把生命压到上限 5% 并结束，同样获得
 *   「生死契约」。效果结束时回复持有者持续期间实际受到伤害的 50%（400 消耗
 *   不算受伤），不超过生命上限。
 * - 生死契约：由上述触发而结束「渎死」的持有者获得。持续至下一次主动攻击：
 *   可选择棋盘上的任意棋子作为攻击目标，且暴击率 +100%；主动攻击结算后移除
 *   本效果。其余结束方式（扣血钳制、受伤低于 33% 等）不授予。
 */

import { ActionCard, registerActionCardType } from "./actionCard.js";
import { AttributeModifier } from "./attributeProvider.js";
import { returnCardById } from "./cardLooting.js";
import {
    castCardToTarget,
    hideCardShowcase,
    screenPointOfGrid,
} from "./cardShowcase.js";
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
import { showHealLink, showHealNumber } from "./healVisuals.js";
import { recordTrajectoryAction, runAfterPieceMoveHooks } from "./ruleHooks.js";
import { giveInitialProtection } from "./initialProtection.js";
import { reviveOne, revivePieceAt } from "./lifeMark.js";
import { Piece, PieceType, pieces, spawnPiece } from "./piece.js";
import { Position } from "./position.js";
import { PieceAttackingStrategy } from "./pieceStrategy.js";
import { fixedRandom } from "./random.js";
import { getCurrentTeam } from "./round.js";
import { TypeRegistry } from "./serialize.js";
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
export const LIFE_CONTRACT_ID = "lifeContract";

const DESECRATION_HEAL = 500;
const DESECRATION_COST = 400;
const DESECRATION_END_RATIO = 0.33;
const DESECRATION_LE_THAN_RATIO = 0.75;
const DESECRATION_HEAL_RANGE = 3; // 曼哈顿距离 ≤3
const DESECRATION_MAX_HEAL_TARGETS = 2; // 每轮至多治疗 2 枚候选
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
export function endDesecration(carrier: Piece, effect: StatusEffect, healOnEnd: boolean = true) {
    const taken = Number(effect.extra?.taken ?? 0);
    effect.disable();
    const index = carrier.statusEffects.indexOf(effect);
    if (index >= 0) carrier.statusEffects.splice(index, 1);
    if (healOnEnd && !carrier.dead) {
        const maxHealth = carrier.maxHealth.result;
        const before = carrier.health;
        carrier.health = Math.min(maxHealth, carrier.health + taken * 0.5);
        if (carrier.health > before) showHealNumber(carrier, carrier.health - before);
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

        // 候选：同阵营、非自己、非将/帅、曼哈顿距离 ≤3、生命严格低于上限 75%。
        // 按生命占比从低到高取至多 2 枚；并列按 pieces 数组顺序（创建顺序）稳定决定。
        const nearby = pieces
            .map((piece, order) => ({ piece, order }))
            .filter(
                ({ piece }) =>
                    !piece.dead &&
                    piece !== target &&
                    piece.team === target.team &&
                    piece.type !== PieceType.Master &&
                    piece.position.manhattanDistance(target.position) <=
                        DESECRATION_HEAL_RANGE &&
                    piece.health < piece.maxHealth.result * DESECRATION_LE_THAN_RATIO
            )
            .sort((a, b) => {
                const ratioDiff =
                    a.piece.health / a.piece.maxHealth.result -
                    b.piece.health / b.piece.maxHealth.result;
                return ratioDiff !== 0 ? ratioDiff : a.order - b.order;
            })
            .slice(0, DESECRATION_MAX_HEAL_TARGETS)
            .map(({ piece }) => piece);
        if (nearby.length === 0) return;

        const afterCost = target.health - DESECRATION_COST;
        const clamped = afterCost < floor;
        target.health = clamped ? floor : afterCost;

        // 即使消耗后触发结束，本轮选中的至多 2 枚候选回复仍然结算。
        for (const ally of nearby) {
            const before = ally.health;
            ally.health = Math.min(
                ally.maxHealth.result,
                ally.health + DESECRATION_HEAL
            );
            const healed = ally.health - before;
            if (healed > 0) {
                showHealLink(
                    target.position.screenX,
                    target.position.screenY,
                    ally.position.screenX,
                    ally.position.screenY,
                    "heal"
                );
                showHealNumber(ally, healed);
            }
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
    "效果持续期间：每轮若曼哈顿距离 3 内（不含持有者自身）有生命低于上限 75% 的己方棋子（将/帅除外），" +
    "持有者消耗 400 点生命（若扣后低于上限 33%，则钳制到 33%，并在本轮回复后结束），" +
    "从这些候选中优先选择生命占比最低的至多 2 枚（并列按棋子创建顺序），各回复 500 点生命。" +
    "其他己方棋子死亡时不再救活该棋子，而是随机一个在场的「渎死」结束，由失去该「渎死」的持有者获得「生死契约」；" +
    "持有者自己被一击致死时，消耗自己的「渎死」使生命值降至上限的 5%（不死，此次结束不再回复累计伤害），结束渎死并获得「生死契约」。" +
    "「生死契约」持续至下一次主动攻击：可选棋盘上的任意棋子为目标且暴击率 +100%，攻击结算后移除。" +
    "持有者生命低于上限 33% 时立即结束；效果结束时，持有者回复持续期间自身实际受到伤害的 50%" +
    "（400 消耗不计入，最终不超过生命上限）。其余结束方式不授予「生死契约」。";

/* ------------------------------ 生死契约 ------------------------------ */

const LIFE_CONTRACT_SHORT_DESCRIPTION = "下次攻击可选择棋盘上的任意棋子，暴击率 +100%";
const LIFE_CONTRACT_FULL_DESCRIPTION =
    "下次主动攻击可以选择棋盘上的任意棋子作为目标，且暴击率 +100%；" +
    "主动攻击结算后移除本效果（不会因回合数自动过期）。";

/**
 * 生死契约的下一次攻击目标策略：棋盘上所有存活棋子所在格点均可选。
 * 无字段状态类，可随快照以 `{ $strategy: "LifeContractAttackingStrategy" }` 序列化。
 */
@TypeRegistry.register()
export class LifeContractAttackingStrategy extends PieceAttackingStrategy {
    getPosition(piece: Piece): Position[] {
        const positions: Position[] = [];
        const seen = new Set<string>();
        for (const other of pieces) {
            if (other.dead || other === piece) continue;
            const grid = other.position.integerGrid();
            const key = `${grid.x},${grid.y}`;
            if (seen.has(key)) continue;
            seen.add(key);
            positions.push(grid);
        }
        return positions;
    }
}

function findLifeContractEffect(piece: Piece): StatusEffect | null {
    return (
        piece.statusEffects.find(
            (effect) => effect.id === LIFE_CONTRACT_ID && effect.available
        ) ?? null
    );
}

/** 赋予「生死契约」（已持有时不重复叠加修饰器，只刷新绘制）。 */
export function grantLifeContract(carrier: Piece): void {
    if (carrier.dead) return;
    if (findLifeContractEffect(carrier) !== null) {
        carrier.draw();
        return;
    }
    const attackingModifier = new AttributeModifier(new LifeContractAttackingStrategy());
    const critModifier = new AttributeModifier(1); // criticalRate 以 0~1 小数表示（10% = 0.1），+1 即 +100%
    const effect = new StatusEffect(
        "生死契约",
        LIFE_CONTRACT_ID,
        LIFE_CONTRACT_SHORT_DESCRIPTION,
        [attackingModifier, critModifier],
        null,
        Infinity,
        null,
        LIFE_CONTRACT_FULL_DESCRIPTION
    );
    carrier.attackingTargetsCallback.area(0).modify(attackingModifier);
    carrier.criticalRate.area(0).modify(critModifier);
    carrier.pushEffects(effect);
}

/** 下次主动攻击结算后消耗「生死契约」（修饰器随 effect.disable 一并失效并清理）。 */
registerDamageAppliedHook(({ target, damage }) => {
    if (!damage.isAttack) return;
    const attacker = damage.origin ?? damage.source;
    if (!attacker || attacker === target || attacker.team === target.team) return;
    const effect = findLifeContractEffect(attacker);
    if (!effect) return;
    effect.disable();
    const index = attacker.statusEffects.indexOf(effect);
    if (index >= 0) attacker.statusEffects.splice(index, 1);
    attacker.pruneModifiers();
    attacker.draw();
});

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

/* ------------------------------ 死亡触发与受伤记录 ------------------------------ */

// 只有「渎死」持有者自己被一击致死时才拦下伤害：压到上限 5%，之后结束自己的渎死。
registerPreDamageHook(({ target, damage }) => {
    if (damage.savedBy) return null;
    const ownEffect = findDesecrationEffect(target);
    if (!ownEffect) return null;
    damage.savedBy = ownEffect;
    return { healthAfter: target.maxHealth.result * FIRE_HEALTH_FLOOR_RATIO };
});

registerDamageAppliedHook(({ target, damage, actualLoss, died }) => {
    const savedEffect = damage.savedBy;
    damage.savedBy = null;

    if (savedEffect) {
        // 持有者自身的一击致死：结束自己的渎死并获得生死契约（自身已压到 5% 生命）。
        const carrier =
            pieces.find((piece) => piece.statusEffects.includes(savedEffect)) ?? null;
        if (carrier !== null && carrier === target) {
            endDesecration(carrier, savedEffect, false);
            grantLifeContract(carrier);
            carrier.draw();
        }
        return;
    }

    if (died) {
        // 其他己方棋子真正死亡：不再复苏，随机结束一个同阵营在场渎死，持有者只获得生死契约。
        const carriers = pieces.filter(
            (piece) =>
                !piece.dead &&
                piece.team === target.team &&
                findDesecrationEffect(piece) !== null
        );
        if (carriers.length > 0) {
            const beforePos = damage.targetPositionBefore;
            const roll = fixedRandom(
                "desecrationDeathContract",
                round,
                target.id,
                beforePos?.x ?? target.position.x,
                beforePos?.y ?? target.position.y
            );
            const index = Math.min(carriers.length - 1, Math.floor(roll * carriers.length));
            const carrier = carriers[Math.max(0, index)];
            const effect = findDesecrationEffect(carrier);
            if (effect) {
                endDesecration(carrier, effect);
                grantLifeContract(carrier);
            }
        }
        return;
    }

    if (!target.dead) {
        const ownEffect = findDesecrationEffect(target);
        if (ownEffect !== null) {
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
            const beforeExpel = Position.of(occupant.position);
            occupant.position = empty;
            runAfterPieceMoveHooks(occupant, beforeExpel, true);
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

    canTarget(target: Piece | Position | null): boolean {
        if (!(target instanceof Position)) return false;
        const grid = target.integerGrid();
        return (
            Number.isInteger(target.x) &&
            Number.isInteger(target.y) &&
            grid.x >= 0 &&
            grid.x <= 8 &&
            grid.y >= 0 &&
            grid.y <= 9
        );
    }

    applyTarget(target: Piece | Position | null): void {
        if (this.canTarget(target) && target instanceof Position) {
            castBathOfFire(getCurrentTeam(), target.integerGrid());
        }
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
                hideCardShowcase();
                returnCardById(this.id);
            })
            .replaceWithFinally(currentSelection)
            .final((results) => {
                const data = results[0]?.data;
                if (data instanceof Position) {
                    const team = getCurrentTeam();
                    const grid = data.integerGrid();
                    recordTrajectoryAction({
                        kind: "card",
                        cardId: this.id,
                        targetKind: "position",
                        x: grid.x,
                        y: grid.y,
                    });
                    castCardToTarget(this, screenPointOfGrid(grid), () => {
                        castBathOfFire(team, grid);
                    });
                }
            });
        setCurrentSelection(targetSelection);
    }
}

registerActionCardType(DesecrationPersonCard, DESECRATION_CARD_ID);
