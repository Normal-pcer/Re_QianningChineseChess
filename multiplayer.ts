import * as Selection from "./selection.js";
import { pieces, PieceType } from "./piece.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { clearSelectedCard } from "./player.js";
import { getCurrentTeam } from "./round.js";
import { lootCard } from "./cardLooting.js";
import { getRecallBlockMessage, isRecallButtonDisabled, loadSave, recall, storeSave } from "./save.js";
import { initGameModules, registerResizeHandler, setupGame } from "./gameSetup.js";
import { isGameOver, onGameOver, onTurnChange } from "./turnEvents.js";
import { isScriptedInputBlocked } from "./ruleHooks.js";
import { showTransientNotice } from "./uiNotice.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { isInteractionLocked } from "./interactionLock.js";
import { setRound } from "./round.js";
import { initExperimental } from "./experimental.js";
import { initDebugMode } from "./debugMode.js";
import { playSettlementAnimation } from "./settlementAnimation.js";

// 初始化模块
initGameModules();

/**
 * 游戏结束：停止选择，显示胜利者并播放结算动画。
 */
onGameOver((victor) => {
    Selection.setCurrentSelection(null);
    let victor_tip_bar = document.querySelector("#victor-tip span");
    if (victor_tip_bar !== null) victor_tip_bar.innerHTML = victor + "赢了";
    playSettlementAnimation({ victor });
});

window.onload = () => {
    // 显示游戏界面
    let container = document.getElementById("game-container");
    if (container !== null) container.style.display = "block";

    // 实验性功能：仅多人模式读取首页开关；人机入口不会调用 initExperimental
    const experiment = initExperimental();
    const badge = document.getElementById("experimental-badge");
    if (experiment !== null && badge !== null) {
        badge.innerText = `实验性功能：${experiment.name}`;
        badge.title = experiment.description;
        badge.style.display = "block";
    }

    Selection.setCurrentSelection(Selection.mainSelection);

    // 放置棋子、绑定棋盘点击、初始化棋子与初始之护、建立起始存档
    setupGame({ onBoardClick: (position) => Selection.onGameboardClick(position) });
    registerResizeHandler();

    // URL 调试模式（?debug）：只给多人对战提供跳回合 / 自由移动 / 杀死棋子的测试工具
    initDebugMode();

    // 作弊框相关内容
    let submit_cheating = document.getElementById("submit-cheating");
    if (submit_cheating instanceof HTMLElement)
        submit_cheating.onclick = (event) => {
            let input = document.querySelector("#cheating input");
            let text = input instanceof HTMLInputElement ? input.value : "0";
            if (text == Team.Red || text == Team.Black) {
                pieces
                    .filter((piece) => piece.type === PieceType.Master && piece.team != text)[0]
                    .damaged();
            }
            // if (text === "/high") {
            //     highGunActionCard.apply();
            // }
            // if (text === "/limitlessHorse") {
            //     limitlessHorseActionCard.apply();
            // }
            if (text === "/recall") {
                recall();
                // 局面整体换掉，选择器必须回到「选棋子」的起点。
                Selection.resetMainSelection();
            }
            if (text === "/store") {
                storeSave();
            }
            if (text === "/load") {
                loadSave();
                Selection.resetMainSelection();
            }
        };

    const refreshRecallButton = () => {
        const btn = document.getElementById("recall-button") as HTMLElement | null;
        if (!btn) return;
        if (isRecallButtonDisabled()) btn.classList.add("disabled");
        else btn.classList.remove("disabled");
    };
    refreshRecallButton();
    onTurnChange(() => refreshRecallButton());

    const humanInputBlocked = () => isInteractionLocked() || isScriptedInputBlocked() || isGameOver();

    // 注册按钮的点击事件（演出 / 教程 / 追忆重演期间不接受操作）
    (document.getElementById("loot-card-button") as HTMLElement).onclick = () => {
        if (humanInputBlocked()) return;
        lootCard();
        getPlayerFromTeam(getCurrentTeam()).showActionCards();
        refreshRecallButton();
    };
    (document.getElementById("recall-button") as HTMLElement).onclick = () => {
        if (humanInputBlocked()) return;
        if (isRecallButtonDisabled()) {
            refreshRecallButton();
            return;
        }
        const blockMessage = getRecallBlockMessage();
        if (blockMessage !== null) {
            showTransientNotice(blockMessage);
            return;
        }
        recall();
        // 悔棋之后局面整体换掉，选择器要回到「选棋子」的起点，否则会拿旧数据走子。
        Selection.resetMainSelection();
        refreshRecallButton();
        console.log("recall");
    };
    (document.getElementById("store-button") as HTMLElement).onclick = () => {
        if (humanInputBlocked()) return;
        storeSave();
        (document.getElementById("store-button") as HTMLElement).style.color = "gray";
        setTimeout(() => {
            (document.getElementById("store-button") as HTMLElement).style.color = "black";
        }, 1000);
    };
    (document.getElementById("load-button") as HTMLElement).onclick = () => {
        if (humanInputBlocked()) return;
        if (isRecallButtonDisabled()) {
            showTransientNotice("无法重新回到追忆之中……");
            return;
        }
        loadSave();
        (document.getElementById("load-button") as HTMLElement).style.color = "gray";
        setTimeout(() => {
            (document.getElementById("load-button") as HTMLElement).style.color = "black";
        }, 1000);
    };
    (document.getElementById("action-bar") as HTMLElement).onclick = (event) => {
        if (humanInputBlocked()) return;
        Selection.cancelCurrentSelection();
        clearSelectedCard(); // 取消选择时一并收起卡牌的完整描述
    };

    // 调试用：按下alt+k调用以下调试函数
    const ActivatedDebug = () => {
        console.log("Debug!");
        setRound(38);
    };
    document.addEventListener("keydown", (event) => {
        if (isInteractionLocked()) return;
        if (event.altKey && event.key === "k") {
            ActivatedDebug();

        }
    });
};
