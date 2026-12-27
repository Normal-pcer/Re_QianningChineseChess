import { ActionCard, createActionCard } from "./actionCard.js";
import { Player } from "./player.js";
import { fixedRandom } from "./random.js";
import { getCurrentTeam, nextRound, round } from "./round.js";
import { getCurrentSelection, mainSelection } from "./selection.js";
import { recordTrajectoryAction } from "./ruleHooks.js";
import { getPlayerFromTeam } from "./team.js";
import {
    CRACK_CARD_ID,
    DESECRATION_CARD_ID,
    DEVOUR_CARD_ID,
    RETROGRADE_CARD_ID,
} from "./specialCardIds.js";

const playerCardCountLimit = 6;

interface PoolItem {
    id: string;
    weight: number;
}

let pool: PoolItem[] = [
    { id: "highGun", weight: 1 },
    { id: "limitlessHorse", weight: 1 },
    { id: "streangthPotion", weight: 1 },
    { id: "weaknessPotion", weight: 1 },
    { id: "instantHealthPotion", weight: 1 },
    { id: "regenerationPotion", weight: 1 },
    { id: "strengthPotionEnhanced", weight: 0.5 },
    { id: "strengthPotionExtended", weight: 0.5 },
    { id: "superLaughing", weight: 0.5 },
    { id: "withBellAndTripod", weight: 1 },
    { id: "determinedResistance", weight: 1 },
    { id: "areaGun", weight: 1 },
    { id: "rampage", weight: 1 },
    { id: "potionPotion", weight: 1 },
    { id: "potionPotionEnhanced", weight: 0.5 },
    // 特殊传说卡：权重为 0（抽卡抽不到），只能通过印记结算奖励获得。
    { id: DESECRATION_CARD_ID, weight: 0 },
    { id: DEVOUR_CARD_ID, weight: 0 },
    { id: RETROGRADE_CARD_ID, weight: 0 },
    { id: CRACK_CARD_ID, weight: 0 },
];

export function initCardLooting() {
}

/** 每次都按卡牌 id 新建一张实例：手牌里不放共享对象，存档时只记录 id。 */
function giveCard(cardId: string, to: Player) {
    to.actionCards.push(createActionCard(cardId));
    to.showActionCards();
}

export function lootCard() {
    // 取消当前选择
    if (mainSelection !== getCurrentSelection()) {
        getCurrentSelection()?.stop();
    }
    let player = getPlayerFromTeam(getCurrentTeam());
    if (player.actionCards.length >= playerCardCountLimit) return;
    let weightSum = pool.reduce((sum, item) => sum + item.weight, 0);
    let random = fixedRandom("cardLooting", round) * weightSum;
    let sum = 0;
    for (let item of pool) {
        sum += item.weight;
        if (random < sum) {
            giveCard(item.id, player);
            break;
        }
    }
    recordTrajectoryAction({ kind: "draw" });
    nextRound();
}

export function returnCardById(cardId: string) {
    let player = getPlayerFromTeam(getCurrentTeam());
    if (pool.some((item) => item.id === cardId)) {
        giveCard(cardId, player);
    }
}

/** 供自测与工具获取卡牌池的 id 列表。 */
export function listCardPoolIds() {
    return pool.map((item) => item.id);
}

export type { ActionCard };
