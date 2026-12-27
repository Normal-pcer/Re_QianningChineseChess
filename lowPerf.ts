/**
 * 独立的「低性能模式」开关。
 *
 * 只降低画质与特效：棋子波浪浮光、粒子/连线/印记飞行动画、卡牌流光与缺角动画、
 * 结算动画及 CSS 阴影/滤镜/过渡。规则、数值、判定与存档语义完全不变。
 *
 * 与「实验性功能」开关相互独立，使用自己的 localStorage 键。
 */

/** 与 index.html 中写入 localStorage 的键保持一致。 */
export const LOW_PERF_STORAGE_KEY = "qianning.lowPerf.v1";

/** null 表示尚未读取过 localStorage；读取后缓存，避免每次渲染都访问存储。 */
let enabledOverride: boolean | null = null;
const listeners = new Set<(on: boolean) => void>();

function readStored(): boolean {
    try {
        return typeof localStorage !== "undefined" && localStorage.getItem(LOW_PERF_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

function syncBodyClass(on: boolean): void {
    if (typeof document === "undefined" || !document.body) return;
    const classList = document.body.classList;
    if (!classList || typeof classList.toggle !== "function") return;
    classList.toggle("low-perf", on);
}

/** 当前是否处于低性能模式（默认关闭）。 */
export function isLowPerformanceMode(): boolean {
    if (enabledOverride === null) enabledOverride = readStored();
    return enabledOverride;
}

/** 从 localStorage 重新读取并同步 body 类名；页面初始化时调用一次。 */
export function initLowPerformanceMode(): boolean {
    enabledOverride = readStored();
    syncBodyClass(enabledOverride);
    return enabledOverride;
}

/**
 * 实时切换低性能模式并（默认）持久化。
 * 会通知所有监听者，便于立即停止正在运行的动画循环或重绘界面。
 */
export function setLowPerformanceMode(on: boolean, persist: boolean = true): void {
    enabledOverride = on;
    if (persist) {
        try {
            if (on) localStorage.setItem(LOW_PERF_STORAGE_KEY, "1");
            else localStorage.removeItem(LOW_PERF_STORAGE_KEY);
        } catch {
            // 无痕模式等禁用 localStorage 的环境下，仅本次切换生效
        }
    }
    syncBodyClass(on);
    for (const listener of [...listeners]) listener(on);
}

/** 切换并返回切换后的状态。 */
export function toggleLowPerformanceMode(): boolean {
    const next = !isLowPerformanceMode();
    setLowPerformanceMode(next);
    return next;
}

/** 监听实时切换，返回取消订阅函数。 */
export function onLowPerformanceModeChange(listener: (on: boolean) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
