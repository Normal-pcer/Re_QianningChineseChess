/**
 * 向指定阵营发放一张指定 id 的特殊技能卡。
 *
 * 单独拆成模块，避免 lifeMark ↔ cardLooting ↔ round 之间形成循环依赖。
 */
import { createActionCard } from "./actionCard.js";
import { PLAYER_CARD_COUNT_LIMIT } from "./specialCardIds.js";
import { getPlayerFromTeam } from "./team.js";
/**
 * 尝试把一张卡加入阵营手牌。
 * 手牌已满时发放失败并返回 false（奖励作废）。
 */
export function grantCardToTeam(team, cardId) {
    const player = getPlayerFromTeam(team);
    if (player.actionCards.length >= PLAYER_CARD_COUNT_LIMIT)
        return false;
    const card = createActionCard(cardId);
    player.actionCards.push(card);
    if (typeof document !== "undefined") {
        try {
            player.showActionCards();
        }
        catch {
            // 无界面 / 自测环境忽略渲染失败。
        }
    }
    return true;
}
//# sourceMappingURL=cardGrant.js.map