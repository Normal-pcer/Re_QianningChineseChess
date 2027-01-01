/**
 * 界面皮肤开关：默认使用重做后的「新版界面」，用户可随时勾选「经典」
 * 退回原版外观（仅通过 html.ui-refined 类切换 CSS，不改动玩法、布局逻辑与特效）。
 *
 * 与「低性能模式」「实验性功能」相互独立，使用自己的 localStorage 键。
 * 页面 <head> 里有一段同步读取同一键名的小脚本，用于在样式加载前
 * 给 <html> 加上 ui-refined，避免首屏闪烁；修改键名时请同步修改各 HTML。
 */

export type UiSkin = "refined" | "classic";

/** 与各 HTML 中写入 localStorage 的键保持一致。 */
export const UI_SKIN_STORAGE_KEY = "qianning.uiSkin.v1";

/** 新版界面挂在 <html> 上的类名（skin.css 全部以 html.ui-refined 限定作用域）。 */
export const UI_REFINED_CLASS = "ui-refined";

/** null 表示尚未读取过 localStorage；读取后缓存，避免每次渲染都访问存储。 */
let currentSkin: UiSkin | null = null;
const listeners = new Set<(skin: UiSkin) => void>();

function readStored(): UiSkin {
    try {
        if (typeof localStorage === "undefined") return "refined";
        return localStorage.getItem(UI_SKIN_STORAGE_KEY) === "classic" ? "classic" : "refined";
    } catch {
        return "refined";
    }
}

function syncDocumentSkin(skin: UiSkin): void {
    if (typeof document === "undefined") return;
    // 假 DOM（无头自测）里可能没有 documentElement / classList，缺什么就跳过。
    const root = (document as Document).documentElement as HTMLElement | undefined | null;
    const classList = root?.classList;
    if (!root || !classList || typeof classList.toggle !== "function") return;
    classList.toggle(UI_REFINED_CLASS, skin === "refined");
}

/** 当前界面皮肤（默认 refined，即重做后的新版界面）。 */
export function getUiSkin(): UiSkin {
    if (currentSkin === null) currentSkin = readStored();
    return currentSkin;
}

/** 当前是否使用经典（原版）界面。 */
export function isClassicUi(): boolean {
    return getUiSkin() === "classic";
}

/** 从 localStorage 重新读取并同步到 <html>；页面初始化时调用一次。 */
export function initUiSkin(): UiSkin {
    currentSkin = readStored();
    syncDocumentSkin(currentSkin);
    return currentSkin;
}

/** 设置界面皮肤并（默认）持久化，同时通知监听者。 */
export function setUiSkin(skin: UiSkin, persist: boolean = true): void {
    const next: UiSkin = skin === "classic" ? "classic" : "refined";
    currentSkin = next;
    if (persist) {
        try {
            if (typeof localStorage !== "undefined") localStorage.setItem(UI_SKIN_STORAGE_KEY, next);
        } catch {
            // 无痕模式等禁用 localStorage 的环境下，仅本次切换生效
        }
    }
    syncDocumentSkin(next);
    for (const listener of [...listeners]) listener(next);
}

/** 切换经典 / 新版界面并返回切换后的皮肤。 */
export function toggleUiSkin(): UiSkin {
    const next: UiSkin = getUiSkin() === "classic" ? "refined" : "classic";
    setUiSkin(next);
    return next;
}

/** 新版界面下伤害 / 回血飘字的停留时长倍率（经典界面保持原版时长）。 */
export const REFINED_NUMBER_DURATION_SCALE = 1.7;

/**
 * 按当前皮肤换算飘字持续时间（毫秒）：新版界面停留更久，经典界面原样返回。
 * 仅影响飘字动画与其移除定时器，不改变任何结算节奏。
 */
export function resolveNumberDuration(baseMs: number): number {
    if (isClassicUi()) return baseMs;
    return Math.round(baseMs * REFINED_NUMBER_DURATION_SCALE);
}

/** 监听皮肤切换，返回取消订阅函数。 */
export function onUiSkinChange(listener: (skin: UiSkin) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
