import { pieces } from "./piece.js";
import { showDefaultPiece } from "./pieceFrame.js";
import { saveCurrent } from "./save.js";
import { runAllSchedules } from "./schedule.js";
import { getPlayerFromTeam, Team } from "./team.js";
import { emitTurnChange } from "./turnEvents.js";
import { tickLifeMarks } from "./lifeMark.js";
import { playLifeMarkSequence } from "./lifeMarkAnimation.js";
export let round = 0;
export const roundMap = [Team.Red, Team.Black];
export function nextRound() {
    saveCurrent();
    round++;
    newRound();
}
/**
 * 新的一轮次开始时，执行部分初始操作
 */
export function newRound() {
    console.log(`Round ${round}`);
    runAllSchedules();
    // 「生之印」的赋予与结算。放在这里是因为悔棋 / 读档也会走 newRound()，
    // 这样回退到触发回合时能重新算出同一份结果（tickLifeMarks 内部有防重复处理）。
    // 规则同步算完，演出异步播放：演出期间会锁住操作，但不会阻塞逻辑。
    const lifeMarkResult = tickLifeMarks(round);
    if (lifeMarkResult !== null)
        void playLifeMarkSequence(lifeMarkResult);
    // 展示技能卡
    getPlayerFromTeam(getCurrentTeam()).showActionCards();
    getPlayerFromTeam(Team.enemy(getCurrentTeam())).showActionCards(false);
    // 轮次提示
    let round_tip = document.querySelector("#round-tip > span");
    round_tip.innerText = getCurrentTeam();
    // 展示默认棋子
    showDefaultPiece();
    pieces.forEach((p) => {
        // 执行状态效果持续动作
        p.statusEffects.forEach((eff) => {
            eff.runContinuedAction(p);
        });
        // 重绘棋子
        p.draw();
    });
    // 通知订阅者（例如人机对战需要在 AI 回合自动行动）
    emitTurnChange({ round, team: getCurrentTeam() });
}
export function getCurrentTeam() {
    return roundMap[round % 2];
}
export function setRound(r) {
    round = r;
}
//# sourceMappingURL=round.js.map