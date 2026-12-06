import { getTeamMaster, Piece } from "./piece.js";
import { Position } from "./position.js";
import { getCurrentTeam, round } from "./round.js";
import { Team } from "./team.js";
import { descriptionPanel } from "./descriptionPanel.js";

export function showPiece(piece: Piece) {
    if (!piece.htmlElement) return;
    const pieceFrameElement = document.getElementById("piece-frame") as HTMLDivElement;
    // let clonePiece = new Piece(
    //     piece.team,
    //     piece.type,
    //     new Position(
    //         pieceFrameElement.clientLeft + pieceFrameElement.clientWidth / 2,
    //         pieceFrameElement.clientTop + pieceFrameElement.clientHeight / 2,
    //         false
    //     ),
    //     pieceFrameElement
    // );
    pieceFrameElement.innerHTML = piece.htmlElement.innerHTML;
    const positionElement = document.getElementById("frame-position") as HTMLSpanElement;
    const healthElement = document.getElementById("frame-health") as HTMLSpanElement;
    const healthMaxElement = document.getElementById("frame-health-max") as HTMLSpanElement;
    const attackElement = document.getElementById("frame-attack") as HTMLSpanElement;
    const defenseElement = document.getElementById("frame-defense") as HTMLSpanElement;
    const criticalElement = document.getElementById("frame-critical") as HTMLSpanElement;
    const criticalDamageElement = document.getElementById(
        "frame-critical-damage"
    ) as HTMLSpanElement;
    const weight = document.getElementById("frame-weight") as HTMLSpanElement;

    positionElement.innerText = piece.position.toString();
    healthElement.innerText = Math.round(piece.health).toString();
    healthMaxElement.innerText = piece.maxHealth.toExpression();
    attackElement.innerText = piece.attackDamage.toExpression();
    defenseElement.innerText = piece.defense.toExpression();
    criticalElement.innerText = Math.round(piece.criticalRate.result * 100).toString();
    criticalDamageElement.innerText = Math.round(piece.criticalDamage.result * 100).toString();
    weight.innerText = piece.weight.toExpression();

    pieceFrameElement.classList.add(piece.team + "-piece");
    pieceFrameElement.classList.remove(Team.enemy(piece.team) + "-piece");

    const effectsListElement = document.getElementById("effect-list") as HTMLUListElement;
    effectsListElement.innerHTML = "";
    for (let index = 0; index < piece.statusEffects.length; index++) {
        let effect = piece.statusEffects[index];
        if (!effect.available) {
            // 直接删除
            piece.statusEffects.splice(index, 1);
            index--;
            continue;
        }
        const effectElement = document.createElement("li");
        const fullDescription = effect.fullDescription;
        const hasDetail = fullDescription !== null && fullDescription.length > 0;

        effectElement.innerHTML = `<span style="color: ${
            effect.isNegative() ? "darkred" : "black"
        }">${effect.displayName()}</span>(${
            effect.expire === Infinity
                ? "持久"
                : "剩余" + (effect.expire - round + 1).toString() + "轮"
        }): <span class="description-text">${effect.description}</span>${
            hasDetail ? '<span class="effect-detail-hint">[详情]</span>' : ""
        }`;

        // 只有显式提供完整描述的效果才可单击展开。
        if (hasDetail) {
            effectElement.classList.add("effect-has-detail");
            effectElement.title = "点击查看完整描述";
            effectElement.addEventListener("click", () => {
                descriptionPanel.toggle(effect.displayName(), fullDescription, {
                    tag: "status-effect",
                    source: effect,
                    // 文本框显示在这条效果旁边。
                    anchor: effectElement,
                    isValid: () =>
                        effect.available &&
                        piece.statusEffects.includes(effect) &&
                        effectElement.isConnected,
                });
            });
        }
        effectsListElement.appendChild(effectElement);
    }
    if (effectsListElement.children.length === 0) effectsListElement.innerHTML = "暂无";

    // 重绘效果列表后，检查已打开的完整描述是否仍然有效。
    descriptionPanel.refresh();
}

export function showDefaultPiece() {
    const currentTeam = getCurrentTeam();
    const master = getTeamMaster(currentTeam);
    if (master) showPiece(master);
}
