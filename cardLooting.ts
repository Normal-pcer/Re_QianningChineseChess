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
    /**
     * 效果族：效果族相同的卡牌视为「效果相同的卡」（例如「力量药水」及其加强/延长版）。
     * 重构抽取时同一效果族至多出现一张，且不会出现与牺牲卡同效果族的卡。
     */
    effect: string;
}

let pool: PoolItem[] = [
    { id: "highGun", weight: 1, effect: "highGun" },
    { id: "limitlessHorse", weight: 1, effect: "limitlessHorse" },
    { id: "cavalryRaid", weight: 1, effect: "cavalryRaid" },
    { id: "skyRocket", weight: 1, effect: "skyRocket" },
    { id: "streangthPotion", weight: 1, effect: "strength" },
    { id: "weaknessPotion", weight: 1, effect: "weaknessPotion" },
    { id: "instantHealthPotion", weight: 1, effect: "instantHealthPotion" },
    { id: "regenerationPotion", weight: 1, effect: "regenerationPotion" },
    { id: "strengthPotionEnhanced", weight: 0.5, effect: "strength" },
    { id: "strengthPotionExtended", weight: 0.5, effect: "strength" },
    { id: "superLaughing", weight: 0.5, effect: "superLaughing" },
    { id: "withBellAndTripod", weight: 1, effect: "withBellAndTripod" },
    { id: "determinedResistance", weight: 1, effect: "determinedResistance" },
    { id: "areaGun", weight: 1, effect: "areaGun" },
    { id: "rampage", weight: 1, effect: "rampage" },
    { id: "grafting", weight: 1, effect: "grafting" },
    { id: "phantom", weight: 1, effect: "phantom" },
    { id: "potionPotion", weight: 1, effect: "potion" },
    { id: "potionPotionEnhanced", weight: 0.5, effect: "potion" },
    // 特殊传说卡：权重为 0（抽卡抽不到），只能通过印记结算奖励获得。
    { id: DESECRATION_CARD_ID, weight: 0, effect: DESECRATION_CARD_ID },
    { id: DEVOUR_CARD_ID, weight: 0, effect: DEVOUR_CARD_ID },
    { id: RETROGRADE_CARD_ID, weight: 0, effect: RETROGRADE_CARD_ID },
    { id: CRACK_CARD_ID, weight: 0, effect: CRACK_CARD_ID },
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

/** 返回指定卡牌所属的效果族；卡池里没有该卡时返回 null。 */
export function effectKeyOfCard(cardId: string): string | null {
    return pool.find((item) => item.id === cardId)?.effect ?? null;
}

/**
 * 按卡池权重不重复地随机抽出 count 种不同卡牌 id（仅供权重 > 0 的常规卡池，不含传说奖励卡）。
 * 使用 fixedRandom 按轮次与抽取序号派生随机数，保证同一轮内重算一致、不依赖此前随机调用次数。
 *
 * 「不重复」按效果族判定：同一效果族至多抽出一张（例如不会同时出现「力量药水」与「力量药水（加强）」）；
 * 传入 excludedEffect 时，先排除该效果族（用于避免重构产物与牺牲卡效果相同）。
 */
export function rollDistinctCardIds(
    count: number,
    salt: string = "reconstruct",
    excludedEffect: string | null = null
): string[] {
    let candidates = pool
        .filter(
            (item) =>
                item.weight > 0 && (excludedEffect === null || item.effect !== excludedEffect)
        )
        .map((item) => ({ id: item.id, weight: item.weight, effect: item.effect }));
    const chosen: string[] = [];
    for (let k = 0; k < count && candidates.length > 0; k++) {
        const weightSum = candidates.reduce((s, item) => s + item.weight, 0);
        let r = fixedRandom(salt, round, k) * weightSum;
        let index = candidates.length - 1;
        for (let i = 0; i < candidates.length; i++) {
            r -= candidates[i].weight;
            if (r < 0) {
                index = i;
                break;
            }
        }
        const picked = candidates[index];
        chosen.push(picked.id);
        // 同效果族的其它变体一并移出候选，保证结果中不会出现效果相同的两张卡。
        candidates = candidates.filter((item) => item.effect !== picked.effect);
    }
    return chosen;
}

export type { ActionCard };
