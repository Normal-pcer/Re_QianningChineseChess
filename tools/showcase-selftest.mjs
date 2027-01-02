/**
 * 卡牌展示 / 卡牌故事 / 施放动画自测（不依赖浏览器）。
 *
 * 覆盖：
 *   1. 卡牌故事文案逐字匹配（含传奇卡、「///」遮蔽与占位文案）
 *   2. 进入选目标阶段时在右栏悬浮放大卡：标题、完整描述、故事、传奇主题类名、模糊背板类
 *   3. 取消 / 隐藏时清理 DOM 与背板类
 *   4. 目标屏幕坐标换算（棋子元素、棋盘格点）
 *   5. 串行施放动画：动画期间上锁、命中瞬间才结算、结束后清理画布并解锁
 *   6. 动画被强制取消（读档 / 悔棋）时不补结算但一定释放锁
 *   7. 无 canvas 环境（无头 / 测试）与「减少动态效果」时的降级路径
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-showcase");

fs.rmSync(tempDir, { recursive: true, force: true });
fs.mkdirSync(tempDir, { recursive: true });
for (const file of fs.readdirSync(distDir)) {
    if (!file.endsWith(".js")) continue;
    fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
}
fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));

/* ------------------------------ 假 DOM ------------------------------ */

class FakeClassList {
    constructor(owner) {
        this.owner = owner;
    }
    names() {
        return new Set(String(this.owner._className ?? "").split(/\s+/).filter(Boolean));
    }
    write(set) {
        this.owner._className = [...set].join(" ");
    }
    add(...names) {
        const set = this.names();
        for (const name of names) set.add(name);
        this.write(set);
    }
    remove(...names) {
        const set = this.names();
        for (const name of names) set.delete(name);
        this.write(set);
    }
    contains(name) {
        return this.names().has(name);
    }
    toggle(name, force) {
        const set = this.names();
        const want = force === undefined ? !set.has(name) : force;
        if (want) set.add(name);
        else set.delete(name);
        this.write(set);
        return want;
    }
}

let canvasSupported = true;

function makeContext(canvas) {
    const record = (name) => () => {
        canvas.calls.push(name);
    };
    return {
        globalAlpha: 1,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "butt",
        setTransform: record("setTransform"),
        clearRect: record("clearRect"),
        beginPath: record("beginPath"),
        arc: record("arc"),
        fill: record("fill"),
        stroke: record("stroke"),
        moveTo: record("moveTo"),
        lineTo: record("lineTo"),
        createRadialGradient: () => ({ addColorStop() {} }),
    };
}

class FakeElement {
    constructor(tag = "div") {
        this.tagName = tag.toUpperCase();
        this.id = "";
        this._className = "";
        this.textContent = "";
        this.children = [];
        this.parentElement = null;
        this.classList = new FakeClassList(this);
        this._rect = { left: 0, top: 0, width: 0, height: 0 };
        this.offsetWidth = 120;
        this.style = {};
        this.calls = [];
        this.listeners = new Map();
    }
    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }
    dispatch(type, event) {
        for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
    get className() {
        return this._className;
    }
    set className(value) {
        this._className = String(value ?? "");
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentElement = null;
        return child;
    }
    remove() {
        this.parentElement?.removeChild(this);
    }
    getBoundingClientRect() {
        const r = this._rect;
        return {
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            right: r.left + r.width,
            bottom: r.top + r.height,
        };
    }
    querySelector(selector) {
        if (!selector.startsWith(".")) return null;
        return findByClass(this, selector.slice(1));
    }
    getContext() {
        return canvasSupported ? makeContext(this) : null;
    }
}

function findByClass(root, className) {
    for (const child of root.children ?? []) {
        if (String(child.className).split(/\s+/).includes(className)) return child;
        const nested = findByClass(child, className);
        if (nested !== null) return nested;
    }
    return null;
}

function textOf(element) {
    if (element === null || element === undefined) return "";
    if (element.children && element.children.length > 0) {
        return element.children.map((child) => textOf(child)).join("");
    }
    return element.textContent ?? "";
}

/** 假时钟、定时器与 requestAnimationFrame */
let fakeClock = 0;
let nextTimerId = 0;
let nextRafId = 0;
const timers = new Map();
const rafQueue = new Map();
let reducedMotion = false;

function advance(ms) {
    fakeClock += ms;
    while (true) {
        let picked = null;
        for (const [id, timer] of timers) {
            if (timer.due <= fakeClock && (picked === null || timer.due < picked.timer.due)) {
                picked = { id, timer };
            }
        }
        if (picked === null) break;
        timers.delete(picked.id);
        picked.timer.fn();
    }
}

function runFrame() {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, fn] of entries) fn(fakeClock);
}

const elementsById = new Map();
const boardImage = new FakeElement("img");
boardImage._rect = { left: 100, top: 50, width: 545, height: 603 };
const body = new FakeElement("body");

function elementById(id) {
    if (!elementsById.has(id)) {
        const element = new FakeElement("div");
        element.id = id;
        elementsById.set(id, element);
    }
    return elementsById.get(id);
}

globalThis.document = {
    getElementById: (id) => elementById(id),
    querySelector: (selector) => (String(selector).includes("img") ? boardImage : null),
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag),
    addEventListener() {},
    body,
};
globalThis.window = globalThis;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 720;
globalThis.devicePixelRatio = 1;
globalThis.setTimeout = (fn, ms = 0) => {
    const id = ++nextTimerId;
    timers.set(id, { fn, due: fakeClock + ms });
    return id;
};
globalThis.clearTimeout = (id) => {
    timers.delete(id);
};
globalThis.requestAnimationFrame = (fn) => {
    const id = ++nextRafId;
    rafQueue.set(id, fn);
    return id;
};
globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
};
globalThis.matchMedia = () => ({ matches: reducedMotion });
Object.defineProperty(globalThis, "performance", {
    value: { now: () => fakeClock },
    configurable: true,
    writable: true,
});

const moduleUrl = (name) => pathToFileURL(path.join(tempDir, name)).href;

function resetEnvironment() {
    fakeClock = 0;
    timers.clear();
    rafQueue.clear();
    canvasSupported = true;
    reducedMotion = false;
    for (const element of elementsById.values()) {
        element.children.length = 0;
        element.className = "";
        element.textContent = "";
    }
    body.children.length = 0;
    body.className = "";
}

/* ------------------------------ 断言 ------------------------------ */

const out = (text) => process.stdout.write(text + "\n");
let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}
function near(actual, expected, message) {
    check(
        Math.abs(actual - expected) < 0.01,
        `${message}（实际 ${Number(actual).toFixed(2)}，期望 ${expected.toFixed(2)}）`
    );
}

/* ------------------------------ 开始 ------------------------------ */

const { getCardStory, DEFAULT_CARD_STORY, listCardStoryIds } = await import(
    moduleUrl("cardStory.js")
);
const {
    showCardShowcase,
    hideCardShowcase,
    castCardToTarget,
    cancelCardShowcaseEffects,
    screenPointOfGrid,
    screenPointOfPiece,
} = await import(moduleUrl("cardShowcase.js"));
const { isInteractionLocked } = await import(moduleUrl("interactionLock.js"));

/* 1. 故事文案 */
const devourStory = getCardStory("devourPerson");
check(
    !devourStory.isPlaceholder &&
        devourStory.text ===
            "飞鸟终将落下，火焰终将熄灭，新芽终将凋零。\n" +
                "至于家国覆灭，生灵涂炭……\n" +
                "无所谓，于他而言早已不是第一次。\n" +
                "须知一切尽毁是万物的肇始。",
    "「噬生之人」故事逐字匹配"
);
const desecrationStory = getCardStory("desecrationPerson");
check(
    !desecrationStory.isPlaceholder &&
        desecrationStory.text ===
            "「生」不可永恒持续，「死」亦非不可亵渎。\n" +
                "「死」将生命化作灰烬，「生」的微光仍在闪烁。\n" +
                "最后在烈焰中浴火重生。\n" +
                "灰烬中如果留下了最初的心，那他就达成了///的真实。",
    "「渎死之人」故事逐字匹配（含更新后的第三、四句与 ///）"
);
const retrogradeStory = getCardStory("retrogradePerson");
check(
    !retrogradeStory.isPlaceholder &&
        retrogradeStory.text ===
            "「时间」，从来不讲道理。\n" +
                "时间流转，如同贪婪的盗贼，剥夺着世间之人的希望。\n" +
                "逆转时间，才能摆脱「命运」的桎梏，夺回本该属于我们的希望……\n" +
                "告诉他——风向，是由人们决定的。",
    "「逆时之人」故事逐字匹配"
);
const crackStory = getCardStory("crackPerson");
check(
    !crackStory.isPlaceholder &&
        crackStory.text ===
            "海中的游鱼离不开水的浸泡，地上的走兽永远被重力束缚。\n" +
                "人们总以为世界是自由的，却无法决定自己的下一步。\n" +
                "暴虐的神明，让本应联通的世界，成为一条条经纬。\n" +
                "揭开表象，那深不可测的裂隙，是世界的真貌。",
    "「裂空之人」故事逐字匹配"
);
check(
    getCardStory("superLaughing").text === "「此为赐福。你手脚应受禁锢，不得作恶。」",
    "「忍俊不禁」故事逐字匹配"
);
check(
    getCardStory("determinedResistance").text ===
        "有人说，胜利是七分的力量和三分的坚毅。\n如果缺少力量，那就用「勇气」补足吧。",
    "「决意流搏」故事逐字匹配"
);
check(
    getCardStory("areaGun").text ===
        "相传，曾有人用火炮使千年古城一夜倾覆。\n当然，这只是传说。",
    "「威震四方」故事逐字匹配"
);
check(
    getCardStory("highGun").text ===
        "守城者在城墙之外又筑起了一道新的城墙，以抵御炮火。\n" +
            "他思索了片刻。\n" +
            "「如果炮弹不能穿透这防线，就让它贯穿星辰。」",
    "「高射炮」故事逐字匹配"
);
check(
    getCardStory("limitlessHorse").text ===
        "山川、江河、险关、绝路……人们在地图上绘制出无数界限。\n所幸，马儿并不识字。",
    "「一马平川」故事逐字匹配"
);
check(
    getCardStory("streangthPotion").text ===
        "凭借这一瓶药剂，就可以成为传说中的英雄？\n" +
            "「当然不能……」\n" +
            "「除非，你已经有了成为『英雄』的理由」",
    "「力量药水」故事逐字匹配"
);
check(
    getCardStory("regenerationPotion").text ===
        "医者曾在寸草不生的战场上种下一株幼苗。\n" +
            "多年以后，他回到这里，发现此处已经是一片树林。\n" +
            "「生命自有其延续的方式，只是人们常常缺乏等待的耐心。」",
    "「再生药水」故事逐字匹配"
);
check(
    getCardStory("potionPotion").text ===
        "法师与死神之间，似乎有着某种不为人知的约定。\n" +
            "无论毒素如何侵蚀生命，最后一息始终会被留下。\n" +
            "那不是他应当取走的东西。",
    "「剧毒药水」故事逐字匹配"
);
check(
    getCardStory("weaknessPotion").text ===
        "那位武人一生之中从未有过败绩。\n" +
            "他不需要最锋利的长剑，不需要最坚固的铠甲。\n" +
            "他只需要让眼前的敌人，再也无力举起武器。",
    "「虚弱药水」故事逐字匹配"
);
check(
    getCardStory("rampage").text === "「不知道，和我的钢铁洪流说去吧。」" &&
        !getCardStory("rampage").isPlaceholder,
    "「横冲直撞」故事逐字匹配"
);
check(
    getCardStory("withBellAndTripod").text ===
        "先王的宝鼎，庙堂的金钟。\n它们并不能借来什么神力，但是，「信仰」是有重量的。",
    "「戴钟之鼎」故事逐字匹配"
);
check(
    getCardStory("grafting").text ===
        "很多人都能做到「有福同享」，但能做到「有难同当」的人却是寥寥。\n也许是错觉，正是因为这种力量，连痛苦都减少了很多。" &&
        !getCardStory("grafting").isPlaceholder,
    "「移花接木」故事逐字匹配"
);
check(
    getCardStory("cavalryRaid").text ===
        "古代的将军曾经被困在万军之中，无法脱身。\n在生命的最后一刻，他发出了最后一声嗟叹，与自己最爱的战马告别。" &&
        !getCardStory("cavalryRaid").isPlaceholder,
    "「马踏连营」故事逐字匹配"
);
for (const [variant, base] of [
    ["strengthPotionEnhanced", "streangthPotion"],
    ["strengthPotionExtended", "streangthPotion"],
    ["potionPotionEnhanced", "potionPotion"],
]) {
    const story = getCardStory(variant);
    check(
        !story.isPlaceholder && story.text === getCardStory(base).text,
        `${variant} 与原始药水共用故事`
    );
}
for (const id of ["instantHealthPotion"]) {
    const placeholderStory = getCardStory(id);
    check(
        placeholderStory.isPlaceholder &&
            placeholderStory.text === DEFAULT_CARD_STORY &&
            DEFAULT_CARD_STORY === "一张破旧的卡牌，里面流转着故去的记忆。",
        `${id} 尚未写故事，使用占位故事`
    );
}
check(
    getCardStory("skyRocket").text ===
        "很久以前，人们就在想象，能不能乘坐炮弹飞到天上去。\n后来发现……真的可以做到。" &&
        !getCardStory("skyRocket").isPlaceholder,
    "「一飞冲天」故事逐字匹配"
);
check(
    listCardStoryIds().length === 22,
    "正式故事覆盖 22 张卡牌（19 篇独立故事 + 3 张共用原始故事的药水变体）"
);

/* 2. 悬浮大卡 */
const areaGunCard = {
    id: "areaGun",
    name: "威震四方",
    description: "一次性 - 选中的「炮」下次攻击造成范围伤害。",
    fullDescription: null,
    rarity: "common",
    theme: "none",
};
const devourCard = {
    id: "devourPerson",
    name: "噬生之人",
    description: "吞噬生命、带来凋亡之人……",
    fullDescription: "完整效果描述：选择一枚棋子……",
    rarity: "legendary",
    theme: "devour",
};
const desecrationCard = {
    id: "desecrationPerson",
    name: "渎死之人",
    description: "浴火并复苏……",
    fullDescription: "完整效果描述：选择棋盘格点……",
    rarity: "legendary",
    theme: "desecration",
};
const rampageCard = {
    id: "rampage",
    name: "横冲直撞",
    description: "选中的「车」下一次攻击造成的伤害与击退效果可以在直线内传递。",
    fullDescription: "详细：在本次攻击方向上的棋子将会尝试被推动……",
    rarity: "common",
    theme: "none",
};

resetEnvironment();
const host = elementById("right-column");
showCardShowcase(areaGunCard);
const root = findByClass(host, "card-showcase");
check(root !== null && host.classList.contains("card-showcase-open"), "悬浮卡挂载到右栏并给右栏加模糊类");
check(root !== null && root.classList.contains("is-shown"), "悬浮卡入场后带 is-shown 类");
const frame = findByClass(host, "card-showcase-card");
check(
    frame !== null &&
        frame.classList.contains("action-card-frame") &&
        !frame.classList.contains("legendary"),
    "普通卡使用基础卡框，不带传奇类"
);
check(findByClass(host, "action-card-title").textContent === "威震四方", "卡面标题正确");
check(
    findByClass(host, "action-card-description").textContent === areaGunCard.description,
    "没有完整描述时卡面显示简略描述"
);
check(findByClass(host, "card-story-label") === null, "底部不再显示「卡牌故事」标题");
check(
    findByClass(host, "action-card-story") !== null &&
        findByClass(host, "action-card-story").children.length === 1,
    "故事区只包含灰线与故事正文"
);
check(
    textOf(findByClass(host, "card-story-text")) === getCardStory("areaGun").text,
    "底部故事正文完整显示"
);

showCardShowcase(areaGunCard);
check(host.children.filter((child) => child.classList.contains("card-showcase")).length === 1, "对同一张卡重复展示不会堆叠");

hideCardShowcase();
check(findByClass(host, "card-showcase") === null && !host.classList.contains("card-showcase-open"), "收起后移除悬浮卡与模糊类");

showCardShowcase(devourCard);
const devourFrame = findByClass(host, "card-showcase-card");
check(
    devourFrame.classList.contains("legendary") && devourFrame.classList.contains("legendary-devour"),
    "「噬生之人」沿用传奇卡主题类"
);
check(
    findByClass(host, "action-card-description").textContent === devourCard.fullDescription,
    "有完整描述时卡面显示完整效果描述"
);
hideCardShowcase();

const instantHealthCard = {
    id: "instantHealthPotion",
    name: "治疗药水",
    description: "选中棋子回复 800 点生命值",
    fullDescription: null,
    rarity: "common",
    theme: "none",
};
showCardShowcase(instantHealthCard);
const placeholderText = findByClass(host, "card-story-text");
check(
    placeholderText.classList.contains("is-placeholder") &&
        textOf(placeholderText) === DEFAULT_CARD_STORY,
    "占位故事带 is-placeholder 样式类"
);
hideCardShowcase();

showCardShowcase(desecrationCard);
const veilFrame = findByClass(host, "card-showcase-card");
check(
    veilFrame.classList.contains("legendary-desecration"),
    "「渎死之人」沿用传奇卡主题类"
);
const storyText = findByClass(host, "card-story-text");
check(
    textOf(storyText) === getCardStory("desecrationPerson").text,
    "含 /// 的故事正文显示完整（字符未被改动）"
);
const veil = findByClass(storyText, "card-story-veil");
check(veil !== null && veil.textContent === "///", "/// 单独包一层样式且内容仍为 ///");
hideCardShowcase();

/* 3. 目标坐标 */
const bottomLeft = screenPointOfGrid({ x: 0, y: 0 });
near(bottomLeft.x, 139, "格点 (0,0) 的视口 X 坐标");
near(bottomLeft.y, 609, "格点 (0,0) 的视口 Y 坐标（底部）");
const topRight = screenPointOfGrid({ x: 8, y: 9 });
near(topRight.x, 100 + 39 + 471, "格点 (8,9) 的视口 X 坐标");
near(topRight.y, 50 + 39, "格点 (8,9) 的视口 Y 坐标（顶部）");

const pieceWithElement = {
    htmlElement: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 30, height: 40 }) },
    htmlElementId: "p",
    position: { x: 0, y: 0 },
};
near(screenPointOfPiece(pieceWithElement).x, 25, "棋子有 DOM 元素时取元素中心 X");
near(screenPointOfPiece(pieceWithElement).y, 40, "棋子有 DOM 元素时取元素中心 Y");
const pieceWithoutElement = { htmlElement: null, htmlElementId: null, position: { x: 0, y: 0 } };
near(screenPointOfPiece(pieceWithoutElement).x, 139, "棋子无 DOM 元素时退回棋盘格点换算");

/* 4. 串行粒子动画 */
function setCardRect() {
    const frameElement = findByClass(host, "card-showcase-card");
    frameElement._rect = { left: 900, top: 300, width: 145, height: 320 };
}

resetEnvironment();
showCardShowcase(areaGunCard);
setCardRect();
let impactCount = 0;
let impactSawLocked = false;
castCardToTarget(areaGunCard, { x: 300, y: 400 }, () => {
    impactCount++;
    impactSawLocked = isInteractionLocked();
});
const castRoot = findByClass(host, "card-showcase");
const canvas = findByClass(body, "card-cast-canvas");
check(impactCount === 0, "选中目标后不立即结算（串行等待动画）");
check(isInteractionLocked(), "动画期间持有交互锁");
check(castRoot !== null && castRoot.classList.contains("is-dissolving"), "卡牌进入模糊消散状态");
check(canvas !== null, "创建了全屏粒子画布");
check(timers.size === 2, "创建了命中结算与收尾两个定时器");
check(rafQueue.size >= 1, "已申请动画帧");

hideCardShowcase();
check(findByClass(host, "card-showcase") !== null, "动画进行中调用收起不会打断演出");
castRoot.dispatch("click", { target: castRoot });
check(findByClass(host, "card-showcase") !== null, "动画进行中点击背景不会打断演出");

advance(300);
runFrame();
check(canvas.calls.filter((name) => name === "arc").length > 10, "动画帧中绘制了粒子");
check(impactCount === 0, "720ms 之前尚未结算");

advance(420);
check(impactCount === 1, "粒子命中（720ms）时恰好结算一次");
check(impactSawLocked === true, "结算发生时交互锁仍持有，后续操作不会穿插");
check(isInteractionLocked(), "命中闪光尚未播完时仍保持锁定");
check(findByClass(host, "card-showcase") !== null, "命中瞬间悬浮卡尚未清理（等待闪光收尾）");

advance(240);
check(impactCount === 1, "整个动画期间结算只执行一次");
check(!isInteractionLocked(), "动画结束（960ms）后释放交互锁");
check(findByClass(host, "card-showcase") === null, "动画结束后移除悬浮卡");
check(!host.classList.contains("card-showcase-open"), "动画结束后移除右栏模糊类");
check(body.children.length === 0, "动画结束后移除粒子画布");
check(timers.size === 0 && rafQueue.size === 0, "动画结束后清理全部定时器与动画帧");

/* 5. 强制取消 */
resetEnvironment();
showCardShowcase(rampageCard);
setCardRect();
let cancelledImpact = 0;
castCardToTarget(rampageCard, { x: 320, y: 400 }, () => {
    cancelledImpact++;
});
check(isInteractionLocked(), "取消前动画持有交互锁");
cancelCardShowcaseEffects();
check(cancelledImpact === 0, "强制取消不会补结算卡牌效果");
check(!isInteractionLocked(), "强制取消会释放交互锁");
check(findByClass(host, "card-showcase") === null, "强制取消会移除悬浮卡");
check(body.children.length === 0, "强制取消会移除粒子画布");
check(timers.size === 0 && rafQueue.size === 0, "强制取消会清理定时器与动画帧");
advance(2000);
check(cancelledImpact === 0, "取消后时间继续推进也不会补结算");

/* 6. 降级路径：无 canvas 同步结算 */
resetEnvironment();
canvasSupported = false;
showCardShowcase(areaGunCard);
setCardRect();
let immediateCount = 0;
castCardToTarget(areaGunCard, { x: 300, y: 400 }, () => {
    immediateCount++;
});
check(immediateCount === 1, "无 canvas 环境直接同步结算");
check(!isInteractionLocked(), "无 canvas 环境不额外持锁");
check(findByClass(host, "card-showcase") === null, "无 canvas 环境结算后收起悬浮卡");
check(body.children.length === 0 && timers.size === 0, "无 canvas 环境不创建画布或定时器");

/* 7. 降级路径：「减少动态效果」快速淡出后结算 */
resetEnvironment();
reducedMotion = true;
showCardShowcase(areaGunCard);
setCardRect();
let fadeImpact = 0;
let fadeSawLocked = false;
castCardToTarget(areaGunCard, { x: 300, y: 400 }, () => {
    fadeImpact++;
    fadeSawLocked = isInteractionLocked();
});
check(fadeImpact === 0, "减少动态效果时仍先淡出再结算");
check(isInteractionLocked(), "淡出期间持有交互锁");
check(body.children.length === 0, "淡出降级不创建粒子画布");
advance(200);
check(fadeImpact === 1 && fadeSawLocked === true, "淡出结束（200ms）时结算");
check(!isInteractionLocked(), "淡出结束后释放交互锁");
check(findByClass(host, "card-showcase") === null, "淡出结束后收起悬浮卡");

/* 8. 没有悬浮卡（AI / 脚本）时同步结算 */
resetEnvironment();
let directCount = 0;
castCardToTarget(areaGunCard, { x: 1, y: 2 }, () => {
    directCount++;
});
check(directCount === 1 && !isInteractionLocked(), "没有悬浮卡时直接同步结算（不影响 AI 与脚本）");

/* ------------------------------ 结果 ------------------------------ */
out("");
if (failed === 0) {
    out("✅ 卡牌展示与故事自测全部通过");
    process.exit(0);
} else {
    out(`❌ 有 ${failed} 项未通过`);
    process.exit(1);
}
