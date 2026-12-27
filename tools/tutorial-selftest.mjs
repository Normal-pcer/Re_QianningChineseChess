/**
 * 教程系统自测。
 *
 * 验证的是「给玩家的承诺」，不是实现细节：
 *   1. 新设备上教程处于未解锁状态，入口仍然在（左下角常驻）
 *   2. 机制第一次触发 → 自动弹窗，且只弹一次
 *   3. 解锁记录写进 localStorage，重开一局不会重复弹
 *   4. 关掉之后随时能从入口翻出来
 *   5. 未解锁的教程打不开（不剧透）
 *   6. 弹窗期间输入被锁住，关掉后恢复
 *   7. 界面还没建好就解锁时，建好后补弹一次，不吞掉首次弹窗
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-tutorial");

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 假 DOM ------------------------------ */

const allElements = [];

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(...names) {
        names.forEach((name) => this.set.add(name));
    }
    remove(...names) {
        names.forEach((name) => this.set.delete(name));
    }
    contains(name) {
        return this.set.has(name);
    }
    toggle(name, force) {
        const want = force === undefined ? !this.set.has(name) : force;
        if (want) this.set.add(name);
        else this.set.delete(name);
        return want;
    }
}

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.id = "";
        this.className = "";
        this.classList = new FakeClassList();
        this.children = [];
        this.parentElement = null;
        this.style = {};
        this.textContent = "";
        this.title = "";
        this.type = "";
        this.disabled = false;
        this.offsetWidth = 0;
        this.isConnected = true;
        this.onclick = null;
        allElements.push(this);
    }
    get innerHTML() {
        return this._innerHTML ?? "";
    }
    set innerHTML(value) {
        this._innerHTML = value;
        if (value === "") this.children.length = 0;
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        return child;
    }
    remove() {
        this.parentElement?.removeChild(this);
    }
    setAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    /** 递归收集所有后代，方便断言。 */
    descendants() {
        const result = [];
        const walk = (node) => {
            node.children.forEach((child) => {
                result.push(child);
                walk(child);
            });
        };
        walk(this);
        return result;
    }
    /** 递归收集所有后代文字。 */
    text() {
        return this.descendants()
            .map((node) => node.textContent)
            .join("\n");
    }
}

const bodyElement = new FakeElement("body");
bodyElement.id = "body";

globalThis.document = {
    body: bodyElement,
    getElementById: (id) => allElements.find((element) => element.id === id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tagName) => new FakeElement(tagName),
    addEventListener() {},
};
globalThis.window = globalThis;
globalThis.HTMLElement = FakeElement;
globalThis.localStorage = {
    store: new Map(),
    getItem(key) {
        return this.store.has(key) ? this.store.get(key) : null;
    },
    setItem(key, value) {
        this.store.set(key, String(value));
    },
    removeItem(key) {
        this.store.delete(key);
    },
};

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

const tutorials = await import(moduleUrl("tutorials.js"));
const { isInteractionLocked } = await import(moduleUrl("interactionLock.js"));
const {
    TUTORIAL_LIFE_MARK,
    initTutorialUI,
    unlockTutorial,
    openTutorial,
    closeTutorial,
    isTutorialUnlocked,
    isTutorialOpen,
    listTutorials,
    resetTutorialProgress,
} = tutorials;

const quiet = () => {
    console.log = () => {};
};
const out = (text) => process.stdout.write(text + "\n");

let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

const dock = () => document.getElementById("tutorial-dock");
const modal = () => document.getElementById("tutorial-modal");
const dialogTitle = () => document.getElementById("tutorial-title");
const dialogBody = () => document.getElementById("tutorial-body");
const modalOpen = () => modal() !== null && modal().classList.contains("open");
const byClass = (name) => allElements.find((element) => element.className.includes(name)) ?? null;

quiet();

/* --------------------------- 1. 新设备 --------------------------- */

resetTutorialProgress();
check(!isTutorialUnlocked(TUTORIAL_LIFE_MARK), "新设备上「生之印」教程未解锁");
check(
    listTutorials().every((entry) => !entry.unlocked),
    "新设备上教程目录里全部是未解锁状态"
);

/* --------------------- 2. 界面没建就解锁的兜底 --------------------- */

const firstTime = unlockTutorial(TUTORIAL_LIFE_MARK);
check(firstTime === true, "第一次解锁返回 true");
check(dock() === null, "此时界面还没建起来（dom 为空）");
check(isTutorialUnlocked(TUTORIAL_LIFE_MARK), "解锁记录已经写入（不依赖界面）");

/* ------------------------- 3. 建界面并补弹 ------------------------- */

initTutorialUI();
check(dock() !== null, "建立了左下角入口 #tutorial-dock");
check(
    dock().parentElement === document.body,
    "入口直接挂在 body 下（左下角固定定位）"
);
check(dock().children.length === 1 && dock().children[0].className.includes("tutorial-toggle"),
    "入口是一个 .tutorial-toggle 按钮");

const toggleButton = dock().children[0];
check(
    typeof toggleButton.innerHTML === "string" && toggleButton.innerHTML.includes("<svg"),
    "入口图标是内联 SVG"
);
check(
    (toggleButton.innerHTML.match(/<circle/g) ?? []).length === 3,
    "入口图标是竖排三点（三个圆点）"
);
check(!toggleButton.innerHTML.includes("\u{1F340}"), "入口不再用 emoji 当图标（缺字会退化成别的字符）");
check(toggleButton.innerHTML.includes("教程"), "入口文字是「教程」");
check(modal() !== null && document.getElementById("tutorial-dialog") !== null, "建立了教程弹窗与对话框");
check(modalOpen(), "界面建好之后，补弹了那次首次解锁的弹窗");
check(isTutorialOpen(), "弹窗状态标记为打开");
check(dialogTitle().textContent === "印记与传说卡", "弹窗标题是「印记与传说卡」");

const firstParagraph = dialogBody().children[0]?.textContent ?? "";
check(
    firstParagraph.startsWith("棋局推进到一定阶段，双方随机棋子会被赋予印记"),
    "正文第一段是设计稿指定的引导语"
);
check(
    dialogBody().children.length === 1,
    `正文只有一段话（实际 ${dialogBody().children.length} 段）`
);

/* ------------------------- 4. 弹窗期间锁输入 ------------------------- */

check(isInteractionLocked(), "弹窗打开时输入被锁住");
closeTutorial();
check(!isInteractionLocked(), "关闭弹窗后解锁输入");
check(!modalOpen(), "关闭后弹窗不再处于 open 状态");

/* --------------------- 5. 第二次触发不再弹 --------------------- */

const secondTime = unlockTutorial(TUTORIAL_LIFE_MARK);
check(secondTime === false, "同一设备第二次触发返回 false");
check(!modalOpen(), "第二次触发不会自动弹窗");

/* ------------------------ 6. 持久化 ------------------------ */

const stored = localStorage.getItem("qianning.tutorials.v1");
check(
    typeof stored === "string" && stored.includes(TUTORIAL_LIFE_MARK),
    "解锁记录写进了 localStorage（关掉页面也记得）"
);
check(
    JSON.parse(stored).length === 1,
    "解锁记录里只有一条，没有重复追加"
);

/* --------------------- 7. 入口随时可翻 --------------------- */

const dockButton = dock().children[0];
dockButton.onclick();
check(modalOpen(), "点左下角入口能打开教程目录");
check(dialogTitle().textContent === "教程", "目录标题是「教程」");

const entries = dialogBody().children[0]?.children ?? [];
check(entries.length === 1, `目录里列出 ${entries.length} 条教程`);
const entryButton = entries[0]?.children[0];
check(entryButton !== undefined, "目录条目是一个按钮");
check(entryButton.disabled === false, "已解锁的条目可以点（未置灰）");
check(entryButton.textContent === "印记与传说卡", "条目显示教程标题");
check(entryButton.children.length === 0, "条目里不挂副标题等小字");
check(
    document.getElementById("tutorial-subtitle") === null,
    "弹窗不再有副标题元素"
);

entryButton.onclick();
check(dialogTitle().textContent === "印记与传说卡", "点条目能翻出正文");
const backButton = byClass("tutorial-back");
check(backButton !== null && backButton.style.display === "inline-block", "正文页显示了「全部教程」返回按钮");
backButton.onclick();
check(dialogTitle().textContent === "教程", "返回按钮回到目录");
closeTutorial();
check(!isInteractionLocked(), "目录关闭后输入解锁");

/* ------------------- 8. 未解锁的教程打不开 ------------------- */

resetTutorialProgress();
check(!isTutorialUnlocked(TUTORIAL_LIFE_MARK), "重置后回到未解锁状态");
openTutorial(TUTORIAL_LIFE_MARK);
check(!modalOpen(), "未解锁时调用 openTutorial 不会打开弹窗（防剧透）");

const lockedEntries = dialogBody().children[0]?.children ?? [];
const lockedEntry = listTutorials()[0];
check(lockedEntry.unlocked === false, "目录里标记为未解锁");
void lockedEntries;

/* ------------------ 9. 新设备再次触发会重新弹 ------------------ */

check(unlockTutorial(TUTORIAL_LIFE_MARK) === true, "重置后再次触发又算首次");
check(modalOpen(), "再次首次解锁会重新弹窗");
closeTutorial();

/* --------------------- 10. 重复建界面无副作用 --------------------- */

const dockCountBefore = document.body.children.filter((node) => node.id === "tutorial-dock").length;
initTutorialUI();
initTutorialUI();
const dockCountAfter = document.body.children.filter((node) => node.id === "tutorial-dock").length;
check(dockCountBefore === dockCountAfter, "重复调用 initTutorialUI 不会重复创建入口");

fs.rmSync(tempDir, { recursive: true, force: true });

out("");
out(failed === 0 ? "全部通过 ✅" : `失败 ${failed} 项 ❌`);
process.exit(failed === 0 ? 0 : 1);
