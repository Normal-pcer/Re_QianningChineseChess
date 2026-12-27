import { Piece } from "./piece.js";
import { DamageType } from "./damageType.js";
import { Vector2 } from "./vector.js";
import { Position } from "./position.js";
import { fixedRandom, random } from "./random.js";
import { getCurrentTeam, round } from "./round.js";

export const defaultQuasiMoveTargets: {
    [key in DamageType]: (piece: Piece, target: Piece) => Position;
} = {
    [DamageType.None]: (piece, target) => {
        return piece.position;
    },
    [DamageType.Magic]: (piece, target) => {
        return piece.position;
    },
    [DamageType.MeleeLow]: (piece, target) => {
        return piece.position;
    },
    [DamageType.MeleeMedium]: (piece, target) => {
        let pointer = Vector2.point(piece.position, target.position);
        let steps = piece.position.chebyshevDistance(target.position);
        let step = pointer.div(steps);
        let position = target.position;
        /*prettier-ignore*/
        while (steps --> 0) {
            // 对「相对攻击者的位移向量」取整而非棋盘绝对坐标，避免 toZero 的正负号取决于落点象限、导致朝向不对称
            let offset = Position.of(Vector2.point(piece.position, position));
            let integer_position = piece.position.add(offset.integerGrid(-0.05, -0.05, true));
            if (integer_position.owner === null) return integer_position;
            position = Position.of(Vector2.of(position).sub(step));
        }

        return piece.position;
    },
    [DamageType.MeleeHigh]: (piece, target) => {
        return defaultQuasiMoveTargets[DamageType.MeleeMedium](piece, target);
    },
    [DamageType.Ranged]: (piece, target) => {
        return piece.position;
    },
};

const positionAvailable = (position: Position) => {
    return (
        0 <= position.x &&
        position.x < 9 &&
        0 <= position.y &&
        position.y < 10 &&
        position.owner === null
    );
};

function repelForward(origin: Position, direction: Vector2, distance_limit = 1) {
    let direction_step = direction;
    direction_step = Vector2.of(
        Position.of(
            direction_step.div(Math.max(Math.abs(direction_step.x), Math.abs(direction_step.y)))
        ).integerGrid(-0.05, -0.05, true)
    );
    let position = origin;

    while (positionAvailable(position.add(direction_step)) && distance_limit-- > 0) {
        position = position.add(direction_step);
    }

    return positionAvailable(position) ? position : origin;
}

/**
 * 单格击退（推动）成功概率。
 * 推动力由攻击者重量决定，抵抗力由目标重量决定：
 *   P(成功) = ((90 + 攻击者重量) / (90 + 攻击者重量 + 目标重量))²
 * 目标重量不低于 1000 时视为无穷大，完全免疫击退。
 */
export function repelSuccessProbability(attackerWeight: number, targetWeight: number) {
    const infinityWeight = 1000; // 高于这个值的weight会被视为无穷大
    if (targetWeight >= infinityWeight) return 0;
    const pushingPower = 90 + attackerWeight;
    return Math.pow(pushingPower / (pushingPower + targetWeight), 2);
}

/**
 * 每格独立判定（随机数按攻击者、目标、步数区分）。
 * @returns 实际被击退的格数（0 ~ distance）。
 */
function correctDistanceByWeight(distance: number, attacker: Piece, target: Piece) {
    const successProbability = repelSuccessProbability(attacker.weight.result, target.weight.result);
    const reduceProbability = 1 - successProbability;
    let result = 0;
    for (let i = 1; i <= distance; i++) {
        if (
            fixedRandom(
                `correctDistanceByWeight round ${round} team ${getCurrentTeam()} attacker ${attacker.id} target ${target.id} step ${i}`
            ) > reduceProbability
        ) {
            result++;
        }
    }
    return result;
}

export const defaultRepelTargets: {
    [key in DamageType]: (piece: Piece, target: Piece) => Position;
} = {
    [DamageType.None]: (piece, target) => {
        return piece.position;
    },
    [DamageType.Magic]: (piece, target) => {
        return piece.position;
    },
    [DamageType.MeleeLow]: (piece, target) => {
        return piece.position;
    },
    [DamageType.MeleeMedium]: (piece, target) => {
        return repelForward(
            target.position,
            Vector2.point(piece.position, target.position),
            correctDistanceByWeight(1, piece, target)
        );
    },
    [DamageType.MeleeHigh]: (piece, target) => {
        return repelForward(
            target.position,
            Vector2.point(piece.position, target.position),
            correctDistanceByWeight(2, piece, target)
        );
    },
    [DamageType.Ranged]: (piece, target) => {
        return defaultRepelTargets[DamageType.MeleeMedium](piece, target);
    },
};
