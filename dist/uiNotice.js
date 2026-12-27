/**
 * 简单的屏幕悬浮提示（零依赖）。
 * - showTransientNotice：短暂显示后自动消失（用于悔棋被拒等提示）。
 * - setFateGuidanceBanner：在「追忆」自动重演某一方回合期间持续显示 / 隐藏
 *   「接受「命运」的指引……」提示条。
 */
export function showTransientNotice(text, durationMs = 1800) {
    if (typeof document === "undefined" || typeof window === "undefined")
        return;
    const el = document.createElement("div");
    el.className = "rule-floating-notice";
    el.innerText = text;
    document.body.appendChild(el);
    void el.offsetWidth;
    el.classList.add("is-visible");
    window.setTimeout(() => {
        el.classList.remove("is-visible");
        window.setTimeout(() => {
            if (el.parentElement)
                el.parentElement.removeChild(el);
        }, 240);
    }, durationMs);
}
let fateBannerEl = null;
export function setFateGuidanceBanner(visible) {
    if (typeof document === "undefined")
        return;
    if (!visible) {
        if (fateBannerEl && fateBannerEl.parentElement)
            fateBannerEl.parentElement.removeChild(fateBannerEl);
        fateBannerEl = null;
        return;
    }
    if (fateBannerEl && fateBannerEl.parentElement)
        return;
    const el = document.createElement("div");
    el.className = "rule-floating-notice fate-theme fate-guidance-banner is-visible";
    el.innerText = "接受「命运」的指引……";
    document.body.appendChild(el);
    fateBannerEl = el;
}
//# sourceMappingURL=uiNotice.js.map