/**
 * 初始之护。
 *
 * 开局时给所有棋子一个极高的防御加成，避免一上来就被打子；
 * 复苏的棋子也需要单独补一份，所以这里拆成「单棋子」和「全体」两个入口。
 */

import { AttributeModifier } from "./attributeProvider.js";
import { StatusEffect } from "./effect.js";
import { Piece, pieces } from "./piece.js";

export const INITIAL_PROTECTION_ID = "initialProtection";
/** 初始之护提供的防御力。配合 2^(-防御/1000)，等效于完全免疫。 */
const PROTECTION_DEFENSE = 11000;

/**
 * 给单个棋子施加初始之护。
 * @param rounds 持续多少个「回合」（双方各行动一次算一回合），内部按 2 手换算。
 */
export function giveInitialProtection(piece: Piece, rounds: number) {
    // AttributeModifier 的过期回合号是相对当前回合推算的，因此这里直接传手数即可。
    const modifier = new AttributeModifier(PROTECTION_DEFENSE, rounds * 2);
    piece.defense.area(0).modify(modifier);
    piece.pushEffects(
        new StatusEffect(
            "初始之护",
            INITIAL_PROTECTION_ID,
            `提升${PROTECTION_DEFENSE}点防御力`,
            [modifier]
        )
    );
}

/**
 * 开局给所有棋子施加初始之护，持续 3 回合。
 */
export function applyInitialProtection() {
    pieces.forEach((piece) => giveInitialProtection(piece, 3));
}
