/**
 * 左下角的印记轮次进度条。
 *
 * 显示当前 Round 编号与下一个印记触发点（该轮开始时先结算已有印记，
 * 再施加新的印记），进度条从上一个触发点走到下一个触发点。
 */
import { EXPERIMENT_FIRST_TRIGGER_ROUND, EXPERIMENT_TRIGGER_INTERVAL, nextLifeMarkTriggerRound, } from "./lifeMark.js";
import { registerWorldRenderHook } from "./round.js";
import { world } from "./world.js";
export function renderRoundProgress() {
    const currentEl = document.getElementById("round-progress-current");
    const nextEl = document.getElementById("round-progress-next");
    const trackEl = document.getElementById("round-progress-track");
    const fillEl = document.getElementById("round-progress-fill");
    if (!currentEl || !nextEl || !trackEl || !fillEl)
        return;
    const currentRound = Math.max(0, Math.floor(world.round));
    const nextRound = nextLifeMarkTriggerRound(currentRound);
    const previousRound = nextRound === EXPERIMENT_FIRST_TRIGGER_ROUND
        ? 0
        : nextRound - EXPERIMENT_TRIGGER_INTERVAL;
    const span = Math.max(1, nextRound - previousRound);
    const passed = Math.max(0, Math.min(span, currentRound - previousRound));
    const percent = (passed / span) * 100;
    currentEl.textContent = `Round ${currentRound}`;
    nextEl.textContent = `下一结算：Round ${nextRound}`;
    fillEl.style.width = `${percent}%`;
    trackEl.setAttribute("aria-valuemin", "0");
    trackEl.setAttribute("aria-valuemax", String(span));
    trackEl.setAttribute("aria-valuenow", String(passed));
    trackEl.setAttribute("aria-valuetext", `Round ${currentRound}，下一结算 Round ${nextRound}`);
}
registerWorldRenderHook(() => renderRoundProgress());
//# sourceMappingURL=roundProgress.js.map