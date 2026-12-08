/**
 * 教程系统。
 *
 * 设计目标：
 * 1. 只有当本设备上「第一次」碰到某个带教程的机制时，才自动弹窗讲解一次。
 * 2. 教程本身永远可以查：左下角常驻一个入口，随时能翻。
 *
 * 「本设备」用 localStorage 记录，所以换浏览器会重新解锁，
 * 同一个浏览器里重开一局不会反复弹窗。
 *
 * 机制想接入教程时只需要两步：
 *   - 在 TUTORIALS 里加一条定义；
 *   - 在机制第一次触发时调用 unlockTutorial("id")，返回 true 表示这是首次。
 */

import { acquireInteractionLock } from "./interactionLock.js";
import { MORE_VERTICAL_SVG } from "./icons.js";

export const TUTORIAL_LIFE_MARK = "lifeMark";

export interface TutorialDefinition {
    id: string;
    title: string;
    subtitle: string;
    /** 正文段落。第一段是引导性的介绍，后面是规则细节。 */
    paragraphs: string[];
}

const TUTORIALS: TutorialDefinition[] = [
    {
        id: TUTORIAL_LIFE_MARK,
        title: "生之印",
        subtitle: "用印记争夺，把阵亡的棋子救回来",
        paragraphs: [
            "当棋局进行到一定的阶段，将会定期为双方随机的棋子施加“生之印”。通过攻击争夺生之印，可以获得复苏己方棋子的机会……",
        ],
    },
];

const STORAGE_KEY = "qianning.tutorials.v1";

/* ------------------------------ 解锁记录 ------------------------------ */

let unlockedIds: Set<string> | null = null;

function readUnlocked(): Set<string> {
    if (unlockedIds !== null) return unlockedIds;
    unlockedIds = new Set<string>();
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw !== null) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                parsed.forEach((id) => {
                    if (typeof id === "string") unlockedIds!.add(id);
                });
            }
        }
    } catch {
        // 存储被禁用或内容损坏时，按「什么都没解锁」处理，不影响对局。
    }
    return unlockedIds;
}

function writeUnlocked() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(readUnlocked())));
    } catch {
        // 忽略写入失败（隐私模式等）。
    }
}

export function isTutorialUnlocked(id: string) {
    return readUnlocked().has(id);
}

/**
 * 清空本设备的解锁记录。仅供调试与自测使用，对局中不会调用。
 */
export function resetTutorialProgress() {
    unlockedIds = new Set<string>();
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch {
        // 忽略。
    }
}

/**
 * 解锁一个教程。
 * @returns 是否是「本次新解锁」。只有这种情况才需要自动弹窗。
 */
export function unlockTutorial(id: string): boolean {
    const definitions = TUTORIALS.find((item) => item.id === id);
    if (!definitions) return false;
    if (readUnlocked().has(id)) return false;

    readUnlocked().add(id);
    writeUnlocked();

    if (dom !== null) {
        dom.dockButton.classList.add("has-new");
        // 首次解锁：直接把正文摆到玩家面前。
        openTutorial(id);
    } else {
        pendingPopupId = id;
    }
    return true;
}

export function listTutorials() {
    const unlocked = readUnlocked();
    return TUTORIALS.map((definition) => ({
        definition,
        unlocked: unlocked.has(definition.id),
    }));
}

/* ------------------------------ 界面 ------------------------------ */

interface TutorialDom {
    dock: HTMLElement;
    dockButton: HTMLButtonElement;
    modal: HTMLElement;
    title: HTMLElement;
    subtitle: HTMLElement;
    body: HTMLElement;
    backButton: HTMLButtonElement;
}

let dom: TutorialDom | null = null;
/** 当前正在展示的教程 id；为 null 时展示目录。 */
let currentId: string | null = null;
/** 弹窗是否处于打开状态。 */
let modalOpen = false;
/** 弹窗占用的那把锁的释放函数。 */
let modalLockRelease: (() => void) | null = null;
/**
 * 还没来得及建界面就解锁的教程。
 * 正常流程里 setupGame() 会先建界面，这里是兜底：
 * 万一解锁发生在建界面之前，也不能白白吞掉这次首次弹窗。
 */
let pendingPopupId: string | null = null;

function createButton(className: string, text: string) {
    const button = document.createElement("button") as HTMLButtonElement;
    button.type = "button";
    button.className = className;
    button.textContent = text;
    return button;
}

/**
 * 建立左下角入口与教程弹窗。
 * 由 setupGame() 调用，重复调用不会重复创建。
 */
export function initTutorialUI() {
    if (dom !== null) return;
    if (typeof document === "undefined") return;
    if (!document.body) return;

    const dock = document.createElement("div");
    dock.id = "tutorial-dock";

    // 图标用内联 SVG，不用 emoji：emoji 缺字时会退化成别的字符。
    const dockButton = createButton("tutorial-toggle", "");
    dockButton.innerHTML = `${MORE_VERTICAL_SVG}<span class="tutorial-toggle-text">教程</span>`;
    dockButton.setAttribute("aria-label", "查看教程");
    dock.appendChild(dockButton);

    const modal = document.createElement("div");
    modal.id = "tutorial-modal";

    const dialog = document.createElement("div");
    dialog.id = "tutorial-dialog";

    const header = document.createElement("div");
    header.className = "tutorial-header";
    const title = document.createElement("h2");
    title.id = "tutorial-title";
    const closeButton = createButton("tutorial-close", "×");
    closeButton.title = "关闭";
    header.appendChild(title);
    header.appendChild(closeButton);

    const subtitle = document.createElement("p");
    subtitle.id = "tutorial-subtitle";

    const body = document.createElement("div");
    body.id = "tutorial-body";

    const footer = document.createElement("div");
    footer.className = "tutorial-footer";
    const backButton = createButton("tutorial-back", "全部教程");
    footer.appendChild(backButton);

    dialog.appendChild(header);
    dialog.appendChild(subtitle);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    modal.appendChild(dialog);

    document.body.appendChild(dock);
    document.body.appendChild(modal);

    dom = { dock, dockButton, modal, title, subtitle, body, backButton };

    dockButton.onclick = () => {
        if (currentId === null && modalOpen) closeTutorial();
        else openTutorialList();
    };
    closeButton.onclick = () => closeTutorial();
    backButton.onclick = () => {
        currentId = null;
        renderList();
    };
    // 点击遮罩关闭，点对话框内部不关闭。
    modal.onclick = (event) => {
        if (event.target === modal) closeTutorial();
    };

    // 建界面之前就解锁过的教程，等界面到位再补弹一次。
    if (pendingPopupId !== null) {
        const id = pendingPopupId;
        pendingPopupId = null;
        dom.dockButton.classList.add("has-new");
        openTutorial(id);
    }
}

function renderList() {
    if (dom === null) return;
    dom.title.textContent = "教程";
    dom.subtitle.textContent = "本设备已经解锁的机制说明，随时可以回来翻。";
    dom.backButton.style.display = "none";
    dom.body.innerHTML = "";

    const entries = listTutorials();
    if (entries.length === 0) {
        const empty = document.createElement("p");
        empty.className = "tutorial-empty";
        empty.textContent = "暂时还没有教程。";
        dom.body.appendChild(empty);
        return;
    }

    const list = document.createElement("ul");
    list.className = "tutorial-list";
    entries.forEach(({ definition, unlocked }) => {
        const item = document.createElement("li");
        item.className = unlocked ? "tutorial-entry" : "tutorial-entry locked";
        const button = createButton("tutorial-entry-button", definition.title);
        button.disabled = !unlocked;
        const hint = document.createElement("span");
        hint.className = "tutorial-entry-hint";
        hint.textContent = unlocked ? definition.subtitle : "尚未在对局中解锁";
        button.appendChild(hint);
        if (unlocked) {
            button.onclick = () => openTutorial(definition.id);
        }
        item.appendChild(button);
        list.appendChild(item);
    });
    dom.body.appendChild(list);
}

function renderTutorial(definition: TutorialDefinition) {
    if (dom === null) return;
    const container = dom.body;
    dom.title.textContent = definition.title;
    dom.subtitle.textContent = definition.subtitle;
    dom.backButton.style.display = "inline-block";
    container.innerHTML = "";

    definition.paragraphs.forEach((text) => {
        const paragraph = document.createElement("p");
        paragraph.className = "tutorial-paragraph";
        paragraph.textContent = text;
        container.appendChild(paragraph);
    });
}

/**
 * 打开某个教程。未解锁的教程会被忽略（避免从控制台误调用时剧透）。
 */
export function openTutorial(id: string) {
    const definition = TUTORIALS.find((item) => item.id === id);
    if (!definition) return;
    if (!isTutorialUnlocked(id)) return;
    if (dom === null) return;

    currentId = id;
    renderTutorial(definition);
    dom.modal.classList.add("open");
    dom.dockButton.classList.remove("has-new");
    if (!modalOpen) {
        modalOpen = true;
        modalLockRelease = acquireInteractionLock();
    }
}

/** 打开教程目录。 */
export function openTutorialList() {
    if (dom === null) return;
    currentId = null;
    renderList();
    dom.modal.classList.add("open");
    dom.dockButton.classList.remove("has-new");
    if (!modalOpen) {
        modalOpen = true;
        modalLockRelease = acquireInteractionLock();
    }
}

export function closeTutorial() {
    if (dom === null) return;
    dom.modal.classList.remove("open");
    currentId = null;
    modalOpen = false;
    if (modalLockRelease !== null) {
        modalLockRelease();
        modalLockRelease = null;
    }
}

export function isTutorialOpen() {
    return modalOpen;
}
