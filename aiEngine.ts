/**
 * 人机对战使用的棋力评估与决策系统。
 *
 * 设计原则：
 * 1. 只依赖游戏逻辑模块（棋子、技能卡、阵营），完全不碰 DOM，
 *    因此既能在页面里跑，也能在 Node 里做无头自测。
 * 2. 统一用「价值差」衡量行动：一次行动的价值 = 对方棋子价值的损失
 *    + 站位安全的变化。这样攻击、移动、技能卡就可以放在一起比较。
 * 3. 难度只影响噪声、容错与是否用卡，不改变规则，也不会作弊。
 */

import {
    ActionCard,
    skyRocketLaunchPositions,
    skyRocketSplashTargets,
} from "./actionCard.js";
import { Damage } from "./damage.js";
import { Piece, PieceType, pieces } from "./piece.js";
import { Position } from "./position.js";
import { random } from "./random.js";
import { getPlayerFromTeam, Team } from "./team.js";

/** 难度等级。 */
export type AIDifficulty = "easy" | "normal" | "hard";

/** AI 可以执行的「消耗回合」的行动。 */
export type AIActionKind = "attack" | "move" | "draw";

/** 一个候选行动。 */
export interface AIAction {
    kind: AIActionKind;
    /** 预估价值，越高越好。 */
    score: number;
    /** 执行行动的棋子（抽卡时为 null）。 */
    piece: Piece | null;
    /** 移动的目标格（仅 move）。 */
    destination: Position | null;
    /** 攻击目标（仅 attack）。 */
    target: Piece | null;
    /** 用于界面展示的文字。 */
    label: string;
}

/** 一次技能卡使用的计划。 */
export interface AICardPlan {
    card: ActionCard;
    /** 卡牌的作用目标；对无目标的卡牌为 null。 */
    target: Piece | null;
    score: number;
    label: string;
}

const NAMES: { [team: string]: { [type: string]: string } } = {
    [Team.Red]: {
        [PieceType.Master]: "帅",
        [PieceType.Guard]: "仕",
        [PieceType.Elephant]: "相",
        [PieceType.Horse]: "马",
        [PieceType.Chariot]: "车",
        [PieceType.Gun]: "炮",
        [PieceType.Pawn]: "兵",
    },
    [Team.Black]: {
        [PieceType.Master]: "将",
        [PieceType.Guard]: "士",
        [PieceType.Elephant]: "象",
        [PieceType.Horse]: "馬",
        [PieceType.Chariot]: "車",
        [PieceType.Gun]: "砲",
        [PieceType.Pawn]: "卒",
    },
};

/**
 * 棋子的中文名。
 */
export function pieceName(piece: Piece) {
    return NAMES[piece.team]?.[piece.type] ?? piece.type;
}

/**
 * 带阵营前缀的棋子名，例如「红车」。
 */
export function describePiece(piece: Piece) {
    const side = piece.team === Team.Red ? "红" : piece.team === Team.Black ? "黑" : "";
    return side + pieceName(piece);
}

/**
 * 各棋子类型的基础价值。
 * 以「一条命」为尺度：车、炮、马是最主要的输出来源。
 */
const BASE_VALUE: { [type: string]: number } = {
    [PieceType.Master]: 5200,
    [PieceType.Chariot]: 980,
    [PieceType.Gun]: 900,
    [PieceType.Horse]: 800,
    [PieceType.Elephant]: 470,
    [PieceType.Guard]: 360,
    [PieceType.Pawn]: 300,
    [PieceType.None]: 0,
};

/** 技能卡的使用门槛：低于这个分数的卡牌不值得占用一次操作。 */
const CARD_THRESHOLD: { [key in AIDifficulty]: number } = {
    easy: 130,
    normal: 70,
    hard: 45,
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** random() 返回 [0.5, 1.5)，这里归一化到 [0, 1)。 */
const rand01 = () => clamp(random() - 0.5, 0, 0.999999);

function maxBy<T>(list: T[], scorer: (item: T) => number): T | null {
    let best: T | null = null;
    let bestScore = -Infinity;
    for (const item of list) {
        const score = scorer(item);
        if (score > bestScore) {
            bestScore = score;
            best = item;
        }
    }
    return best;
}

function alivePiecesOf(team: string) {
    return pieces.filter((piece) => !piece.dead && piece.team === team);
}

/**
 * 将帅血量每掉 1%，就朝「输掉」迈进一步。
 * 这个量独立于棋子的「材料价值」计算，专门用来衡量攻击将帅的收益。
 */
const MASTER_PRESSURE = 6000;

/**
 * 棋子的材料价值：只由类型、剩余生命值、攻防属性决定，随生命值单调递增。
 *
 * 注意这里刻意**不**给将帅额外加权——将帅被打了多少血，
 * 是「离失败还有多远」的问题，由 MASTER_PRESSURE 单独计算，
 * 否则「把将帅打残」会变成负收益，AI 就永远不会去补刀。
 */
export function materialValue(piece: Piece, health: number) {
    const base = BASE_VALUE[piece.type] ?? 200;
    const ratio = clamp(health / Math.max(1, piece.maxHealth.result), 0, 1);
    return base * (0.35 + 0.65 * ratio) + piece.attackDamage.result * 0.05 + piece.defense.result * 0.015;
}

/**
 * 棋子当前的材料价值。
 */
export function pieceWorth(piece: Piece) {
    if (piece.dead) return 0;
    return materialValue(piece, Math.max(piece.health, 0));
}

/**
 * 将帅的「危险度」：0 表示满血，1 表示即将阵亡。
 */
function masterPressure(piece: Piece, health = piece.health) {
    if (piece.type !== PieceType.Master) return 0;
    const ratio = clamp(health / Math.max(1, piece.maxHealth.result), 0, 1);
    return (1 - ratio) * MASTER_PRESSURE;
}

/**
 * 整盘棋的静态评估（从 team 的视角，越大越好）。
 * 主要用于调试输出与「局面是否在变好」的判断。
 */
export function evaluateBoard(team: string) {
    let score = 0;
    for (const piece of pieces) {
        if (piece.dead) continue;
        const sign = piece.team === team ? 1 : -1;
        score += sign * pieceWorth(piece);
        score += sign * positionalBonus(piece, piece.position);
        // 对方的将帅越残，我越接近胜利；自己的将帅越残越危险。
        if (piece.type === PieceType.Master) score += sign * masterPressure(piece);
    }
    return score;
}

/**
 * 位置分：鼓励兵过河、马与车炮活跃，避免贴边。
 */
function positionalBonus(piece: Piece, position: Position) {
    const forward = piece.team === Team.Red ? position.y : 9 - position.y;
    let bonus = 0;
    if (piece.type === PieceType.Pawn) {
        bonus += forward * 14;
        if (forward >= 5) bonus += 30; // 过河的兵才有横向走法
    } else if (piece.type === PieceType.Horse) {
        bonus += Math.min(forward, 6) * 5;
    } else if (piece.type === PieceType.Chariot || piece.type === PieceType.Gun) {
        bonus += Math.min(forward, 7) * 2;
    }
    if (piece.type !== PieceType.Master && (position.x <= 0 || position.x >= 8)) {
        bonus -= 8; // 边线棋子的活动空间有限
    }
    if (piece.type === PieceType.Master) bonus += 6;
    return bonus;
}

/**
 * 到最近的敌方棋子的距离。用于评估「靠上去打」的价值。
 */
function nearestEnemyDistance(piece: Piece, position: Position) {
    let best = Infinity;
    for (const enemy of pieces) {
        if (enemy.dead || enemy.team === piece.team) continue;
        const distance = position.manhattanDistance(enemy.position);
        if (distance < best) best = distance;
    }
    return best;
}

/**
 * 不同类型棋子「主动靠近对手」的意愿。将帅与士象应该留在后方。
 */
function approachWeight(piece: Piece) {
    switch (piece.type) {
        case PieceType.Chariot:
        case PieceType.Gun:
            return 16;
        case PieceType.Horse:
            return 12;
        case PieceType.Pawn:
            return 8;
        default:
            return 0;
    }
}

function gridKey(position: Position) {
    const grid = position.integerGrid();
    return `${grid.x},${grid.y}`;
}

/**
 * 威胁图：敌方在每个格子上能造成的最大伤害。
 * 只统计当前真正站着敌方棋子的格子，因为那才是「站在这里会挨打」的情形。
 */
function buildThreatMap(team: string) {
    const map = new Map<string, number>();
    for (const attacker of alivePiecesOf(team)) {
        for (const position of attacker.attackTargets) {
            const grid = position.integerGrid();
            const victim = grid.owner;
            if (!victim || victim.dead || victim.team === team) continue;
            const damage = attacker.SimulateAttack(victim).realAmount;
            const key = gridKey(grid);
            const existing = map.get(key) ?? 0;
            if (damage > existing) map.set(key, damage);
        }
    }
    return map;
}

/**
 * 站在某个格子上可能付出的代价。
 */
function riskAt(threat: Map<string, number>, position: Position, piece: Piece) {
    const damage = threat.get(gridKey(position)) ?? 0;
    if (damage <= 0) return 0;
    if (damage >= piece.health) {
        // 被打死：普通棋子损失全部材料价值，将帅则直接输棋，权重更高
        return pieceWorth(piece) * (piece.type === PieceType.Master ? 3 : 0.9);
    }
    return (pieceWorth(piece) - materialValue(piece, piece.health - damage)) * 0.7;
}

/**
 * 攻击结束之后，攻击者会站在哪里。
 * 直接复用游戏内的位移规则，避免自己再猜一遍。
 */
function postAttackPosition(attacker: Piece, victim: Piece, damage: Damage, lethal: boolean) {
    if (lethal) return victim.position; // 击杀后占据目标格
    try {
        return damage.quasiMoveTarget(attacker, Piece.virtualPiece(victim.position));
    } catch (error) {
        return attacker.position;
    }
}

/**
 * 枚举所有可以攻击的目标。
 */
function attackTargetsOf(piece: Piece) {
    const targets = new Set<Piece>();
    for (const position of piece.attackTargets) {
        const owner = position.integerGrid().owner;
        if (!owner || owner.dead || owner.team === piece.team) continue;
        targets.add(owner);
    }
    return [...targets];
}

/**
 * 攻击覆盖了某个格子的敌方棋子。
 */
function attackersOfPosition(team: string, position: Position) {
    const result: Piece[] = [];
    for (const attacker of alivePiecesOf(team)) {
        if (attacker.attackTargets.some((target) => target.integerGrid().nearby(position))) {
            result.push(attacker);
        }
    }
    return result;
}

/**
 * 一方在选择行动时需要共享的局面信息。
 */
interface BoardContext {
    /** 敌方在每个格子上能造成的最大伤害。 */
    threat: Map<string, number>;
    /** 己方将帅，没有则为 null。 */
    master: Piece | null;
    /** 敌方对己方将帅的最大威胁伤害。 */
    masterThreat: number;
    /** 正在威胁己方将帅的敌方棋子。 */
    masterAttackers: Set<Piece>;
}

function buildContext(team: string): BoardContext {
    const threat = buildThreatMap(Team.enemy(team));
    const master =
        pieces.find((piece) => !piece.dead && piece.team === team && piece.type === PieceType.Master) ??
        null;
    if (master === null) {
        return { threat, master: null, masterThreat: 0, masterAttackers: new Set() };
    }
    return {
        threat,
        master,
        masterThreat: threat.get(gridKey(master.position)) ?? 0,
        masterAttackers: new Set(attackersOfPosition(Team.enemy(team), master.position)),
    };
}

function collectAttacks(team: string, context: BoardContext) {
    const actions: AIAction[] = [];
    const threat = context.threat;
    for (const piece of alivePiecesOf(team)) {
        for (const target of attackTargetsOf(piece)) {
            const damage = piece.SimulateAttack(target);
            const real = damage.realAmount;
            const lethal = real >= target.health;

            // 攻击的价值 = 目标棋子损失的材料价值。击杀时再补一点「消除威胁」的额外收益。
            // 这个游戏的胜利条件是打空对方的将帅，所以打将帅另有一笔「推进胜利条件」的收益。
            const before = materialValue(target, target.health);
            const after = lethal ? 0 : materialValue(target, Math.max(target.health - real, 0));
            let score = (before - after) * 1.5;
            if (lethal) score += before * 0.3;
            if (target.type === PieceType.Master) {
                score +=
                    MASTER_PRESSURE *
                    (Math.min(real, target.health) / Math.max(1, target.maxHealth.result));
                score *= 1.1;
            }

            // 打掉正在威胁我方将帅的棋子，等于解了围，额外加分
            if (context.masterThreat > 0 && context.masterAttackers.has(target)) {
                score += Math.min(context.masterThreat, context.master!.health) * 0.8;
            }

            // 攻击后自己可能会站到危险位置（近战会前压，被击杀则占据目标格）。
            const stand = postAttackPosition(piece, target, damage, lethal);
            score -= riskAt(threat, stand, piece);

            actions.push({
                kind: "attack",
                score,
                piece,
                destination: null,
                target,
                label: `${describePiece(piece)} 攻击 ${describePiece(target)}`,
            });
        }
    }
    return actions;
}

function collectMoves(team: string, context: BoardContext) {
    const actions: AIAction[] = [];
    const threat = context.threat;
    for (const piece of alivePiecesOf(team)) {
        const currentRisk = riskAt(threat, piece.position, piece);
        const currentBonus = positionalBonus(piece, piece.position);
        const currentDistance = nearestEnemyDistance(piece, piece.position);
        const weight = approachWeight(piece);
        const launchKeys = new Set(
            hasEffect(piece, "skyRocket")
                ? skyRocketLaunchPositions(piece).map((pos) => `${pos.x},${pos.y}`)
                : []
        );
        for (const position of piece.destinations) {
            const grid = position.integerGrid();
            if (grid.owner !== null) continue; // 只能走空格，吃子是攻击的事

            let score = positionalBonus(piece, grid) - currentBonus;
            // 靠上去才有仗打：这个游戏没有「将军」，必须走到攻击距离内才能输出
            score += (currentDistance - nearestEnemyDistance(piece, grid)) * weight;
            // 逃离被威胁的格子本身是有价值的。这里必须设上限：
            // 否则 AI 会一直在「躲避威胁」和「换位置」之间反复横跳，永远不进攻。
            score += Math.min(currentRisk * 0.45, 140);
            // 走到危险格子的代价
            score -= Math.min(riskAt(threat, grid, piece), pieceWorth(piece) * 0.6);

            // 「一飞冲天」投送落点额外计入落点周围四格的溅射收益。
            if (launchKeys.has(`${grid.x},${grid.y}`)) {
                score += skyRocketSplashValue(piece, grid) * 0.9 + 25;
            }

            if (piece.type === PieceType.Master) {
                // 将帅被威胁时优先换到安全的格子。这里不做上限截断，
                // 因为「将帅被磨死」等于直接输棋，防守优先级应该高于抢攻。
                const before = threat.get(gridKey(piece.position)) ?? 0;
                const after = threat.get(gridKey(grid)) ?? 0;
                score += (before - after) * 1.2;
                score -= 20; // 将帅不要主动贴上去
            }

            actions.push({
                kind: "move",
                score,
                piece,
                destination: grid,
                target: null,
                label: `${describePiece(piece)} 移动到 ${grid.toString()}`,
            });
        }
    }
    return actions;
}

/** 预估「一飞冲天」在指定落点造成的四格溅射总价值。 */
function skyRocketSplashValue(piece: Piece, landing: Position): number {
    let total = 0;
    for (const target of skyRocketSplashTargets(piece, landing)) {
        const simulated = piece.SimulateAttack(target);
        const raw = simulated.amount * 0.4 * Math.pow(2, -target.defense.result / 1000);
        total += Math.min(target.health, raw);
    }
    return total;
}

/**
 * 判断棋子身上是否已经有某个状态效果。
 */
function hasEffect(piece: Piece, id: string) {
    return piece.statusEffects.some((effect) => effect.id === id && effect.available);
}

/**
 * 把「生命值回复」换算成价值收益。
 */
function healGain(piece: Piece, amount: number) {
    const after = Math.min(piece.maxHealth.result, piece.health + amount);
    const healed = Math.max(after - piece.health, 0);
    let gain = materialValue(piece, after) - materialValue(piece, piece.health);
    if (piece.type === PieceType.Master) {
        gain += MASTER_PRESSURE * (healed / Math.max(1, piece.maxHealth.result));
    }
    return gain;
}

/**
 * 把「持续魔法伤害」换算成价值收益。
 * @param level 效果等级
 * @param rounds 预计持续回合数
 */
function poisonGain(piece: Piece, level: number, rounds: number) {
    const limit = piece.maxHealth.result;
    const perTick = ((2 * level + 1) / 100) * limit + 40 * level;
    const floor = Math.max(limit * 0.05, 0);
    const after = Math.max(floor, piece.health - perTick * rounds);
    let gain = materialValue(piece, piece.health) - materialValue(piece, after);
    if (piece.type === PieceType.Master) {
        gain += MASTER_PRESSURE * ((piece.health - after) / Math.max(1, limit));
    }
    return gain;
}

/**
 * 力量类药水：给攻击力最高的己方棋子。
 */
function planStrengthCard(card: ActionCard, allies: Piece[], rate: number, rounds: number) {
    const candidates = allies.filter(
        (piece) =>
            !hasEffect(piece, "strength") &&
            !hasEffect(piece, "strengthPotionEnhanced") &&
            !hasEffect(piece, "strengthPotionExtended")
    );
    const target = maxBy(candidates, (piece) => piece.attackDamage.result);
    if (!target) return null;
    // 攻击力提升的实际收益 ≈ 增量 × 预期命中次数
    const gain = target.attackDamage.result * rate;
    const hits = rounds >= 5 ? 3 : rounds >= 3 ? 2 : 1.5;
    const score = gain * 0.45 * hits;
    return {
        card,
        target,
        score,
        label: `${card.name} → ${describePiece(target)}`,
    } as AICardPlan;
}

/**
 * 为一张技能卡挑选目标并打分。
 * 返回 null 表示这张卡现在不值得用（或没有合适目标）。
 */
export function planCard(card: ActionCard, team: string): AICardPlan | null {
    const allies = alivePiecesOf(team);
    const enemies = alivePiecesOf(Team.enemy(team));
    const id = card.id;
    const plan = (target: Piece | null, score: number): AICardPlan => ({
        card,
        target,
        score,
        label: `${card.name}${target ? " → " + describePiece(target) : ""}`,
    });

    switch (id) {
        case "highGun": {
            const gun = maxBy(
                allies.filter((piece) => piece.type === PieceType.Gun && !hasEffect(piece, id)),
                (piece) => piece.attackDamage.result
            );
            return gun ? plan(gun, 195) : null;
        }
        case "limitlessHorse": {
            const horse = maxBy(
                allies.filter(
                    (piece) =>
                        piece.type === PieceType.Horse &&
                        !hasEffect(piece, id) &&
                        !hasEffect(piece, "cavalryRaid")
                ),
                (piece) => piece.attackDamage.result
            );
            return horse ? plan(horse, 185) : null;
        }
        case "cavalryRaid": {
            // 一次轻击扫过马当前能攻击到的所有敌方棋子，能打到的目标越多越值得用。
            const horse = maxBy(
                allies.filter(
                    (piece) =>
                        piece.type === PieceType.Horse &&
                        !hasEffect(piece, id) &&
                        !hasEffect(piece, "limitlessHorse")
                ),
                (piece) => piece.attackDamage.result
            );
            if (!horse) return null;
            const targets = horse.attackTargets.filter((position) => {
                const target = position.exactOwner;
                return target !== null && target.team !== horse.team;
            }).length;
            return targets > 0 ? plan(horse, 170 + targets * 35) : null;
        }
        case "skyRocket": {
            // 效果持续到成功投送一次：优先给当前已有高收益炮线落点的「兵」施加。
            let bestPawn: Piece | null = null;
            let bestValue = 0;
            for (const pawn of allies.filter(
                (piece) => piece.type === PieceType.Pawn && !hasEffect(piece, id)
            )) {
                let pawnBest = 0;
                for (const landing of skyRocketLaunchPositions(pawn)) {
                    pawnBest = Math.max(pawnBest, skyRocketSplashValue(pawn, landing));
                }
                if (pawnBest > bestValue) {
                    bestValue = pawnBest;
                    bestPawn = pawn;
                }
            }
            return bestPawn && bestValue > 0 ? plan(bestPawn, 135 + bestValue * 0.6) : null;
        }
        case "areaGun": {
            const gun = maxBy(
                allies.filter((piece) => piece.type === PieceType.Gun && !hasEffect(piece, id)),
                (piece) => piece.attackDamage.result
            );
            return gun ? plan(gun, 240) : null;
        }
        case "rampage": {
            const chariot = maxBy(
                allies.filter(
                    (piece) => piece.type === PieceType.Chariot && !hasEffect(piece, id)
                ),
                (piece) => piece.attackDamage.result
            );
            return chariot ? plan(chariot, 240) : null;
        }
        case "streangthPotion":
            return planStrengthCard(card, allies, 0.15, 3);
        case "strengthPotionEnhanced":
            return planStrengthCard(card, allies, 0.25, 2);
        case "strengthPotionExtended":
            return planStrengthCard(card, allies, 0.15, 5);
        case "weaknessPotion": {
            const target = maxBy(
                enemies.filter((piece) => !hasEffect(piece, "weakness")),
                (piece) => piece.attackDamage.result
            );
            if (!target) return null;
            // 持续 5 回合：攻击力降低 40%，防御力降低 50%
            return plan(
                target,
                target.attackDamage.result * 0.4 * 1.1 + target.defense.result * 0.5 * 0.015
            );
        }
        case "instantHealthPotion": {
            const target = maxBy(allies, (piece) => healGain(piece, 800));
            if (!target) return null;
            const gain = healGain(target, 800);
            return gain >= 50 ? plan(target, gain * 0.95) : null;
        }
        case "regenerationPotion": {
            // 3 回合共结算 6 次，每次回复 2.5% 生命值上限 + 60 点生命值。
            const estimate = (piece: Piece) => piece.maxHealth.result * 0.15 + 360;
            const target = maxBy(allies, (piece) => healGain(piece, estimate(piece)));
            if (!target) return null;
            const gain = healGain(target, estimate(target));
            return gain >= 50 ? plan(target, gain * 0.85) : null;
        }
        case "potionPotion": {
            const target = maxBy(enemies, (piece) => poisonGain(piece, 1, 3));
            if (!target) return null;
            return plan(target, poisonGain(target, 1, 3) * 0.9);
        }
        case "potionPotionEnhanced": {
            const target = maxBy(enemies, (piece) => poisonGain(piece, 2, 2));
            if (!target) return null;
            return plan(target, poisonGain(target, 2, 2) * 0.9);
        }
        case "superLaughing": {
            // 让对方最有威胁的棋子动弹不得
            const target = maxBy(
                enemies.filter((piece) => !hasEffect(piece, id)),
                (piece) => piece.attackDamage.result + (piece.type === PieceType.Master ? 120 : 0)
            );
            if (!target) return null;
            return plan(target, 140 + target.attackDamage.result * 0.12);
        }
        case "withBellAndTripod": {
            // 千年宝鼎重量提升后几乎不会被击退，万年古钟还能给不动的前排叠防御
            const candidates = allies.filter((piece) => !hasEffect(piece, "thousandYearTripod"));
            const target = maxBy(
                candidates,
                (piece) => (piece.type === PieceType.Master ? 200 : 0) + (piece.type === PieceType.Guard ? 40 : 0)
            );
            return target ? plan(target, 130) : null;
        }
        case "determinedResistance": {
            const candidates = allies.filter((piece) => !hasEffect(piece, id));
            const target = maxBy(candidates, (piece) => piece.attackDamage.result);
            if (!target) return null;
            const score = target.criticalRate.result < 0.5 ? 205 : 95;
            return plan(target, score);
        }
        default:
            return null;
    }
}

/**
 * 从手牌中挑出当前最值得使用的一张技能卡。
 * 技能卡不消耗回合，所以只要收益超过门槛就应该打出去。
 */
export function pickBestCardPlan(team: string, difficulty: AIDifficulty = "normal"): AICardPlan | null {
    const player = getPlayerFromTeam(team);
    const candidates: AICardPlan[] = [];
    for (const card of player.actionCards) {
        const plan = planCard(card, team);
        if (plan && plan.score > 0) candidates.push(plan);
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.score - a.score);

    if (difficulty === "easy") {
        // 简单难度：收益不够高时可能想不起来用卡
        if (candidates[0].score < CARD_THRESHOLD.easy) return null;
        if (rand01() < 0.4) return null;
        return candidates[Math.floor(rand01() * Math.min(candidates.length, 2))];
    }
    if (candidates[0].score < CARD_THRESHOLD[difficulty]) return null;
    return candidates[0];
}

/**
 * 列出当前局面下所有合法的候选行动（未排序）。
 */
export function listActions(team: string): AIAction[] {
    const context = buildContext(team);
    const actions: AIAction[] = [
        ...collectAttacks(team, context),
        ...collectMoves(team, context),
    ];

    // 抽卡：技能卡不消耗回合，唯一的成本是把这一步让给对手，
    // 所以只有在手上没牌可打时才去补一张。手牌里还有卡就先把卡打出去。
    const handSize = getPlayerFromTeam(team).actionCards.length;
    if (handSize <= 1 || actions.length === 0) {
        // actions 为空说明这一步什么都做不了（棋子都被堵死），
        // 此时无论手牌多少都要把这个「过一轮」的机会留给 AI。
        actions.push({
            kind: "draw",
            score: 55 - Math.min(handSize, 1) * 35,
            piece: null,
            destination: null,
            target: null,
            label: handSize < 6 ? "抽一张技能卡" : "无棋可走，跳过回合",
        });
    }

    return actions;
}

/**
 * 选出本回合要执行的行动。
 */
export function chooseAction(team: string, difficulty: AIDifficulty = "normal"): AIAction | null {
    const actions = listActions(team);
    if (actions.length === 0) return null;
    actions.sort((a, b) => b.score - a.score);

    if (difficulty === "easy") {
        // 简单难度：有一定概率随手走一步（但仍然在靠前的候选里挑）
        if (rand01() < 0.35) {
            const pool = actions.slice(0, Math.min(8, actions.length));
            return pool[Math.floor(rand01() * pool.length)];
        }
        return actions[0];
    }

    if (difficulty === "normal") {
        // 普通难度：带一点随机扰动，避免每局开局完全相同
        for (const action of actions) action.score *= 0.95 + rand01() * 0.1;
        actions.sort((a, b) => b.score - a.score);
        return actions[0];
    }

    return actions[0];
}
