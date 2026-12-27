import { ActionCard } from "./actionCard.js";
import {
    cancelCardShowcaseEffects,
    hideCardShowcase,
    setShowcaseBoardConfirmHandler,
    showCardShowcase,
} from "./cardShowcase.js";
import { descriptionPanel } from "./descriptionPanel.js";
import { isInteractionLocked } from "./interactionLock.js";
import { isCardUseBanned, isScriptedInputBlocked } from "./ruleHooks.js";
import { RETROGRADE_CARD_ID } from "./specialCardIds.js";
import { showTransientNotice } from "./uiNotice.js";
import { isGameOver } from "./turnEvents.js";
import { applyRandomCrackHoles } from "./cardVisuals.js";
import { cancelCurrentSelection, getCurrentSelection, mainSelection } from "./selection.js";
import { onWorldRestored, world } from "./world.js";

/** 当前被选中（抬起）的卡牌元素。全局同时只允许选中一张。 */
let selectedCardElement: HTMLLIElement | null = null;

/** 只有显式提供完整描述的卡牌才展示额外文本框。 */
function getFullDescription(card: ActionCard): string | null {
    if (card.fullDescription === null || card.fullDescription.length === 0) return null;
    return card.fullDescription;
}

/**
 * 取消当前选中的卡牌，并关闭对应的完整描述文本框。
 */
export function clearSelectedCard() {
    if (selectedCardElement !== null && selectedCardElement.isConnected) {
        selectedCardElement.style.transform = "translateY(0)";
        selectedCardElement.setAttribute("selected", "false");
    }
    selectedCardElement = null;
    descriptionPanel.closeTag("action-card");
    hideCardShowcase();
}

export class Player {
    actionCards: ActionCard[] = [];
    team: string = "none";

    constructor(team: string) {
        this.team = team;
    }

    /**
     * 展示当前玩家的行为卡
     * @param usable 本轮是否可以使用展示的行为卡
     * @returns
     */
    showActionCards(usable: boolean = true) {
        let targetUlElement = document.getElementById(this.team + "-action-cards-list");
        if (!targetUlElement) return;

        // 重新渲染会移除旧卡牌元素，旧的完整描述随之失效。
        descriptionPanel.refresh();
        descriptionPanel.closeTag("action-card");
        selectedCardElement = null;
        hideCardShowcase();
        targetUlElement.innerHTML = "";

        /*
        一个行为卡的 HTML 大致如下
        <div class="action-card-frame">
            <div class="action-card-title">名称</div>
            <div class="action-card-description">简略描述</div>
            <div class="action-card-footer">持续 ? 回合</div>
        </div>
        */

        for (let i = 0; i < this.actionCards.length; i++) {
            let card = this.actionCards[i];
            let targetLiElement = document.createElement("li");
            // 传奇卡加上稀有度与主题类名，由 style.css 提供专属流动光效与配色。
            const frameClasses = ["action-card-frame"];
            if (card.rarity === "legendary") {
                frameClasses.push("legendary", `legendary-${card.theme}`);
            }
            targetLiElement.innerHTML = `<div class="${frameClasses.join(" ")}">
<div class="action-card-title">${card.name}</div>
<div class="action-card-description">${card.description}</div>
</div>`;
            targetUlElement.appendChild(targetLiElement);
            if (card.rarity === "legendary" && card.theme === "crack") {
                const frameEl = targetLiElement.querySelector(".action-card-frame") as HTMLElement | null;
                if (frameEl) applyRandomCrackHoles(frameEl);
            }

            // 点击后向上位移或移回原位；特别地，对于可用卡牌，选中后再次点击则会使用。
            // 当选中了一个卡牌，则会复原当前所有的已选中卡牌。
            // 选中卡牌后、选取目标前，在额外文本框展示完整描述。
            const banned = isCardUseBanned(card.id);
            if (banned) targetLiElement.classList.add("card-use-banned");
            targetLiElement.addEventListener("click", () => {
                // 生之印演出 / 教程弹窗 / 追忆自动重演 / 对局已结束时不接受操作。
                if (isInteractionLocked() || isScriptedInputBlocked() || isGameOver()) return;
                if (selectedCardElement === targetLiElement) {
                    // 「逆时之人」无选子环节，但防误用：必须放大后点击棋盘任意处才会施放。
                    if (card.id === RETROGRADE_CARD_ID && usable && !isCardUseBanned(card.id)) {
                        showTransientNotice("请点击棋盘任意处使用「逆时之人」");
                        return;
                    }
                    if (usable && !isCardUseBanned(card.id)) {
                        const generationBefore = world.generation;
                        card.apply();
                        if (world.generation !== generationBefore) {
                            // 卡牌效果内部已整体替换世界（如「逆时之人」回溯）：
                            // 旧 Player 实例不再属于当前世界，不能对其 splice 或重画手牌覆盖新世界界面。
                            clearSelectedCard();
                            return;
                        }
                        const targetSelection = getCurrentSelection();
                        const isTargeting =
                            targetSelection !== null && targetSelection !== mainSelection;
                        this.actionCards.splice(i, 1);
                        clearSelectedCard();
                        this.showActionCards();
                        // 进入「请选择对象」阶段：在右栏正中悬浮展示放大的卡牌与卡牌故事。
                        if (isTargeting) {
                            showCardShowcase(card, () => {
                                // 点击灰色背景 = 取消这次选目标：走正常取消流程退回卡牌。
                                cancelCurrentSelection();
                                clearSelectedCard();
                            });
                        }
                    } else {
                        clearSelectedCard();
                    }
                    return;
                }

                clearSelectedCard();
                targetLiElement.style.transform = `translateY(-20%)`; // 选中
                targetLiElement.setAttribute("selected", "true");
                selectedCardElement = targetLiElement;

                const fullDescription = getFullDescription(card);
                if (fullDescription !== null && card.id !== RETROGRADE_CARD_ID) {
                    descriptionPanel.open(card.name, fullDescription, {
                        tag: "action-card",
                        source: card,
                        // 文本框显示在这张卡牌旁边。
                        anchor: targetLiElement,
                        isValid: () =>
                            targetLiElement.isConnected &&
                            targetLiElement.getAttribute("selected") === "true",
                    });
                }

                // 「逆时之人」没有选子环节，仍先放大卡牌展示效果与故事，
                // 再等玩家点击棋盘任意处确认使用，避免误用。
                if (card.id === RETROGRADE_CARD_ID && usable && !isCardUseBanned(card.id)) {
                    showCardShowcase(
                        card,
                        () => {
                            // 点击悬浮卡外的灰色背景 = 取消，不消耗卡牌。
                            clearSelectedCard();
                        },
                        {
                            allowReconstruct: false,
                            confirmHint: "点击棋盘任意处使用「逆时之人」",
                        }
                    );
                    setShowcaseBoardConfirmHandler(() => {
                        const generationBefore = world.generation;
                        card.apply();
                        if (world.generation !== generationBefore) {
                            // 回溯替换了整个世界，旧 Player 实例不能覆盖新世界手牌。
                            clearSelectedCard();
                            return;
                        }
                        const index = this.actionCards.indexOf(card);
                        if (index >= 0) this.actionCards.splice(index, 1);
                        clearSelectedCard();
                        this.showActionCards();
                    });
                }
            });
        }
    }
}


// 世界被整体还原时，收起上一局残留的卡牌选中状态、完整描述与施放动画。
onWorldRestored(() => {
    cancelCardShowcaseEffects();
    clearSelectedCard();
});
