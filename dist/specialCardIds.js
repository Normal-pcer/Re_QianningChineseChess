/**
 * 特殊传说技能卡 id（由印记结算发放，抽卡池权重为 0）。
 * 单独放一个零依赖模块，避免 lifeMark / 卡牌 / 发卡逻辑互相循环引用。
 */
export const DESECRATION_CARD_ID = "desecrationPerson";
export const DEVOUR_CARD_ID = "devourPerson";
export const RETROGRADE_CARD_ID = "retrogradePerson";
export const CRACK_CARD_ID = "crackPerson";
export const SPECIAL_CARD_IDS = [
    DESECRATION_CARD_ID,
    DEVOUR_CARD_ID,
    RETROGRADE_CARD_ID,
    CRACK_CARD_ID,
];
/** 手牌上限（与 cardLooting.ts 保持一致）。 */
export const PLAYER_CARD_COUNT_LIMIT = 6;
//# sourceMappingURL=specialCardIds.js.map