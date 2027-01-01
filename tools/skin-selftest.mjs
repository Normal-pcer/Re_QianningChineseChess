/**
 * 界面皮肤（默认新版 / 可选「经典」）自测：
 * 验证 uiSkin.ts 的默认值、持久化、切换与通知，各页面 <head> 同步脚本的行为，
 * 以及 skin.css 的作用域隔离（新版规则只在 html.ui-refined 下生效，传奇卡不被新版样式命中）。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-skin-test-"));

for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 最小假 DOM ------------------------------ */

class FakeClassList {
    constructor() { this.names = new Set(); }
    add(...ns) { ns.forEach((n) => this.names.add(n)); }
    remove(...ns) { ns.forEach((n) => this.names.delete(n)); }
    contains(n) { return this.names.has(n); }
    toggle(n, f) {
        const on = f === undefined ? !this.names.has(n) : Boolean(f);
        if (on) this.names.add(n); else this.names.delete(n);
        return on;
    }
    get value() { return [...this.names].join(" "); }
}

const documentElement = { classList: new FakeClassList() };
globalThis.HTMLElement = class HTMLElement {};
globalThis.document = {
    documentElement,
    body: { classList: new FakeClassList() },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({}),
    createElementNS: () => ({}),
    addEventListener() {},
};
globalThis.window = globalThis;

const memoryStorage = () => ({
    store: new Map(),
    getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
    setItem(k, v) { this.store.set(k, String(v)); },
    removeItem(k) { this.store.delete(k); },
});
globalThis.localStorage = memoryStorage();

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;
const skin = await import(moduleUrl("uiSkin.js"));
const {
    UI_SKIN_STORAGE_KEY,
    UI_REFINED_CLASS,
    getUiSkin,
    isClassicUi,
    initUiSkin,
    setUiSkin,
    toggleUiSkin,
    onUiSkinChange,
} = skin;

let failed = 0;
function check(cond, msg) {
    console.log(`${cond ? "✅" : "❌"} ${msg}`);
    if (!cond) failed++;
}

console.log("=== 1. 常量与默认值 ===");
check(UI_SKIN_STORAGE_KEY === "qianning.uiSkin.v1", "存储键为 qianning.uiSkin.v1（与各 HTML 内联脚本一致）");
check(UI_REFINED_CLASS === "ui-refined", "新版界面类名为 ui-refined");
check(initUiSkin() === "refined", "默认使用新版界面（refined）");
check(getUiSkin() === "refined" && !isClassicUi(), "getUiSkin / isClassicUi 默认返回新版");
check(documentElement.classList.contains("ui-refined"), "初始化后 <html> 带 ui-refined 类");
check(localStorage.getItem(UI_SKIN_STORAGE_KEY) === null, "默认不写入 localStorage（保持干净）");

console.log("=== 2. 切换到经典界面与持久化 ===");
const events = [];
const off = onUiSkinChange((value) => events.push(value));

setUiSkin("classic");
check(getUiSkin() === "classic" && isClassicUi(), "setUiSkin('classic') 后为经典界面");
check(localStorage.getItem(UI_SKIN_STORAGE_KEY) === "classic", "经典选择写入 localStorage");
check(!documentElement.classList.contains("ui-refined"), "经典界面移除 <html> 的 ui-refined 类");
check(events.length === 1 && events[0] === "classic", "切换时通知监听者");

check(initUiSkin() === "classic", "从存储重新初始化仍为经典界面");
check(!documentElement.classList.contains("ui-refined"), "重新初始化后仍不添加 ui-refined 类");

console.log("=== 3. 切回新版界面与 toggle ===");
check(toggleUiSkin() === "refined", "toggleUiSkin 从经典切回新版并返回新值");
check(getUiSkin() === "refined" && documentElement.classList.contains("ui-refined"), "切回后恢复 ui-refined 类");
check(localStorage.getItem(UI_SKIN_STORAGE_KEY) !== "classic", "切回新版后存储不再标记 classic");
check(events.length === 2 && events[1] === "refined", "切回新版同样通知监听者");
check(toggleUiSkin() === "classic" && toggleUiSkin() === "refined", "连续 toggle 在新版 / 经典之间往返");

const eventsBeforeOff = events.length;
off();
setUiSkin("classic");
check(events.length === eventsBeforeOff, "取消订阅后不再收到通知");

console.log("=== 4. 兼容与防御 ===");
setUiSkin("refined");
localStorage.setItem(UI_SKIN_STORAGE_KEY, "modern");
check(initUiSkin() === "refined", "存储为未知值时退回新版界面");
localStorage.setItem(UI_SKIN_STORAGE_KEY, "classic");
setUiSkin("refined", false);
check(localStorage.getItem(UI_SKIN_STORAGE_KEY) === "classic" && getUiSkin() === "refined",
    "persist=false 时只切换本次外观，不改写 localStorage");
setUiSkin("nonsense");
check(getUiSkin() === "refined", "非法皮肤值按新版处理");

const savedStorage = globalThis.localStorage;
globalThis.localStorage = {
    getItem() { throw new Error("storage disabled"); },
    setItem() { throw new Error("storage disabled"); },
    removeItem() { throw new Error("storage disabled"); },
};
let threw = false;
try {
    check(initUiSkin() === "refined", "localStorage 不可用时退回新版界面");
    setUiSkin("classic");
    check(getUiSkin() === "classic", "localStorage 不可用时切换仍生效（仅不持久化）");
} catch {
    threw = true;
}
check(!threw, "localStorage 抛错时不会中断切换");
globalThis.localStorage = savedStorage;
setUiSkin("refined");

console.log("=== 5. 各页面 <head> 同步脚本与接线 ===");
const pages = ["index.html", "ai.html", "multiplayer.html", "online.html", "gpt.html"];
for (const page of pages) {
    const html = fs.readFileSync(path.join(projectRoot, page), "utf8");
    const headEnd = html.indexOf("</head>");
    const head = html.slice(0, headEnd);
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(head);
    const skinLink = html.indexOf('href="skin.css"');
    check(Boolean(scriptMatch) && skinLink > 0 && scriptMatch.index < skinLink,
        `${page}：<head> 内联脚本位于 skin.css 之前（避免首屏闪烁）`);
    check(html.includes('qianning.uiSkin.v1') && html.includes('ui-refined'),
        `${page}：使用统一存储键与 ui-refined 类`);

    // 实际执行 <head> 内联脚本，验证默认 / 经典 / 存储异常三种分支
    if (scriptMatch) {
        const code = scriptMatch[1];
        const runHead = () => {
            documentElement.classList = new FakeClassList();
            new Function(code)();
            return documentElement.classList.contains("ui-refined");
        };

        globalThis.localStorage = memoryStorage();
        check(runHead() === true, `${page}：未选择时默认加上 ui-refined`);

        globalThis.localStorage = memoryStorage();
        globalThis.localStorage.setItem("qianning.uiSkin.v1", "classic");
        check(runHead() === false, `${page}：存储为 classic 时不加 ui-refined`);

        globalThis.localStorage = memoryStorage();
        globalThis.localStorage.setItem("qianning.uiSkin.v1", "refined");
        check(runHead() === true, `${page}：存储为其他值时为新版界面`);

        globalThis.localStorage = { getItem() { throw new Error("storage disabled"); } };
        check(runHead() === true, `${page}：读取 localStorage 抛错时仍默认新版界面`);
        globalThis.localStorage = memoryStorage();
    }
}

const indexHtml = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
check(indexHtml.includes('id="classic-ui-option"') && indexHtml.includes('id="classic-ui-toggle"'),
    "首页有「经典界面」复选框（classic-ui-option / classic-ui-toggle）");
check(indexHtml.includes("UI_SKIN_KEY") && indexHtml.includes("classicToggle.addEventListener"),
    "首页脚本处理经典界面勾选并写入存储");
for (const page of ["ai.html", "multiplayer.html", "online.html", "gpt.html"]) {
    const html = fs.readFileSync(path.join(projectRoot, page), "utf8");
    check(html.includes('id="classic-ui-toggle"'), `${page}：右栏有对局内「经典」快捷开关`);
}

const gameSetupTs = fs.readFileSync(path.join(projectRoot, "gameSetup.ts"), "utf8");
const setupBody = gameSetupTs.slice(gameSetupTs.indexOf("export function setupGame"));
check(gameSetupTs.includes("function bindClassicUiToggle") && setupBody.includes("bindClassicUiToggle()"),
    "gameSetup.ts：setupGame 会绑定对局内「经典」开关");
check(gameSetupTs.includes('document.getElementById("classic-ui-toggle")') &&
    gameSetupTs.includes("onUiSkinChange") && gameSetupTs.includes("initUiSkin"),
    "gameSetup.ts：开关初始化皮肤、响应切换并同步文案");
const gameSetupJs = fs.readFileSync(path.join(distDir, "gameSetup.js"), "utf8");
check(gameSetupJs.includes("classic-ui-toggle") && gameSetupJs.includes("bindClassicUiToggle"),
    "dist/gameSetup.js 已重新编译并包含开关绑定");

console.log("=== 6. skin.css 作用域与传奇卡隔离 ===");
const css = fs.readFileSync(path.join(projectRoot, "skin.css"), "utf8");
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
// 关键帧内部的 0% / 18% 等不是选择器，先整段移除 @keyframes，再解析规则头。
const cssWithoutKeyframes = cssNoComments.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
const blocks = cssWithoutKeyframes.split("}").map((b) => b.trim()).filter((b) => b.includes("{"));
const selectors = [];
for (const block of blocks) {
    const header = block.slice(0, block.indexOf("{")).trim();
    if (!header || header.startsWith("@")) continue;
    for (const part of header.split(",")) {
        const s = part.trim();
        if (s) selectors.push(s);
    }
}
check(selectors.length > 100, `成功解析 skin.css 规则（${selectors.length} 条选择器）`);

const unscoped = selectors.filter((s) =>
    !s.startsWith("html.ui-refined") &&
    !s.startsWith("html:not(.ui-refined)") &&
    s !== "#buttons .classic-toggle" &&
    !s.startsWith("#buttons .classic-toggle[")
);
check(unscoped.length === 0, `所有新版样式都以 html.ui-refined 限定（未限定：${unscoped.slice(0, 3).join(" | ") || "无"}）`);

const hideRules = selectors.filter((s) => s.startsWith("html:not(.ui-refined)"));
const decorClasses = [
    "hero-emblem", "title-eyebrow", "title-sub", "entry-seal", "entry-desc", "entry-arrow",
    "menu-settings-title", "option-hint", "panel-head", "sub-head", "piece-showcase-caption",
];
const missingDecor = decorClasses.filter((cls) => !hideRules.some((s) => s.endsWith("." + cls)));
check(missingDecor.length === 0, `经典模式会隐藏新界面专用装饰元素（缺失：${missingDecor.join("、") || "无"}）`);
check(hideRules.length === decorClasses.length, "经典模式隐藏列表与装饰元素一一对应");

const legendarySelectors = selectors.filter((s) => s.includes(".legendary"));
check(legendarySelectors.length > 0, "存在针对普通卡的卡牌重设计规则");
const directLegendary = legendarySelectors.filter((s) => !s.includes(":not(.legendary)"));
check(directLegendary.length === 0,
    `没有任何选择器直接命中传奇卡（问题选择器：${directLegendary.slice(0, 3).join(" | ") || "无"}）`);
check(selectors.some((s) => s.includes(".action-cards-list .action-card-frame") && !s.includes(":not(.legendary)")),
    "手牌仅共享尺寸几何，不改传奇卡配色 / 动效");

console.log("=== 6b. 飘字停留时长按皮肤换算 ===");
skin.setUiSkin("refined", false);
check(skin.resolveNumberDuration(750) === 1275 && skin.resolveNumberDuration(850) === 1445,
    "新版界面下伤害 / 回血飘字时长放大 1.7 倍");
skin.setUiSkin("classic", false);
check(skin.resolveNumberDuration(750) === 750 && skin.resolveNumberDuration(850) === 850,
    "经典界面保持原版飘字时长");
const damageTs = fs.readFileSync(path.join(projectRoot, "damage.ts"), "utf8");
const healTs = fs.readFileSync(path.join(projectRoot, "healVisuals.ts"), "utf8");
check(damageTs.includes("resolveNumberDuration(lastTime)") && healTs.includes("resolveNumberDuration(lastTime)"),
    "伤害与回血飘字的动画时长和移除定时器都使用换算后的时长");
skin.setUiSkin("refined", false);

console.log("=== 7. 旧主题方案已移除 ===");
check(!fs.existsSync(path.join(projectRoot, "uiTheme.ts")), "uiTheme.ts 已删除");
check(!fs.existsSync(path.join(projectRoot, "tools", "theme-selftest.mjs")), "旧 theme-selftest.mjs 已删除");
check(!fs.existsSync(path.join(distDir, "uiTheme.js")), "dist/uiTheme.js 已删除");
check(!css.includes("data-ui-theme") && !css.includes("ui-theme-toggle"),
    "skin.css 不包含旧主题选择器（独立重写而非在旧方案上打补丁）");
const styleCss = fs.readFileSync(path.join(projectRoot, "style.css"), "utf8");
check(!styleCss.includes("data-ui-theme") && !styleCss.includes("uiTheme"), "style.css 未被旧主题规则污染");
for (const page of pages) {
    const html = fs.readFileSync(path.join(projectRoot, page), "utf8");
    check(!html.includes("ui-theme-toggle") && !html.includes("qianning.uiTheme.v1"),
        `${page}：不再引用旧主题开关 / 存储键`);
}

if (failed > 0) {
    console.log(`\n❌ 界面皮肤自测失败 ${failed} 项`);
    process.exit(1);
}
console.log("\n✅ 界面皮肤自测全部通过");
