/**
 * 实验性规则里的两张特殊技能卡 id。
 * 单独放一个零依赖模块，避免 lifeMark / 卡牌 / 发卡逻辑互相循环引用。
 */
export const DESECRATION_CARD_ID = "desecrationPerson";
export const DEVOUR_CARD_ID = "devourPerson";
export const SPECIAL_CARD_IDS = [DESECRATION_CARD_ID, DEVOUR_CARD_ID];
/** 手牌上限（与 cardLooting.ts 保持一致）。 */
export const PLAYER_CARD_COUNT_LIMIT = 6;
//# sourceMappingURL=specialCardIds.js.map