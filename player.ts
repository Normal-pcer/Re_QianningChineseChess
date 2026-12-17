import { ActionCard } from "./actionCard.js";
import { descriptionPanel } from "./descriptionPanel.js";
import { isInteractionLocked } from "./interactionLock.js";
import { getCurrentSelection, mainSelection } from "./selection.js";
import { onWorldRestored } from "./world.js";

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

            // 点击后向上位移或移回原位；特别地，对于可用卡牌，选中后再次点击则会使用。
            // 当选中了一个卡牌，则会复原当前所有的已选中卡牌。
            // 选中卡牌后、选取目标前，在额外文本框展示完整描述。
            targetLiElement.addEventListener("click", () => {
                // 生之印演出 / 教程弹窗期间不接受操作，避免动画底下把牌打出去。
                if (isInteractionLocked()) return;
                if (selectedCardElement === targetLiElement) {
                    if (usable) {
                        card.apply();
                        // 若这张卡还需要选择目标，完整描述保留到目标选择结束。
                        const targetSelection = getCurrentSelection();
                        const fullDescription = getFullDescription(card);
                        this.actionCards.splice(i, 1);
                        clearSelectedCard();
                        this.showActionCards();
                        if (
                            fullDescription !== null &&
                            targetSelection !== null &&
                            targetSelection !== mainSelection
                        ) {
                            descriptionPanel.open(card.name, fullDescription, {
                                tag: "action-card",
                                source: card,
                                // 卡牌本身已被移除，贴在卡牌列表上继续显示。
                                anchor: targetUlElement,
                                isValid: () => getCurrentSelection() === targetSelection,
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
                if (fullDescription !== null) {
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
            });
        }
    }
}


// 世界被整体还原时，收起上一局残留的卡牌选中状态与完整描述。
onWorldRestored(() => clearSelectedCard());
