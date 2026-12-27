/**
 * 「生之印 / 死之印」的演出。
 *
 * 规则与数据在 lifeMark.ts，这里只负责把它演给人看：
 *
 * 赋予：
 *   1. 被选中的棋子先亮起金光；
 *   2. 印记图标（生之印四叶草 / 死之印羽毛）按 0.25s 的间隔，一个一个「啪」地砸在棋子的右上角，
 *      全部打完之后再散到四个角上（四象限顺序）。
 *
 * 结算：
 *   1. 败者的印记碎裂四散；
 *   2. 胜者的复苏格点亮起；
 *   3. 散落在各棋子身上的印记聚拢到格点，排成三角 / 四边形 / 五边形 / 六边形；
 *   4. 在 1 秒内绕格点转一圈；
 *   5. 复苏的棋子出现。
 *
 * 演出期间会锁住操作（interactionLock），并且会等教程弹窗之类的锁先释放，
 * 避免「教程还没看完，棋就动起来了」。
 *
 * 演出的输入是「已经算完的结果」：规则同步跑完，动画只是把结果复盘一遍。
 * 这样存档 / 悔棋 / 无头自测都不需要等动画。
 */

import { acquireInteractionLock, waitUntilInteractable } from "./interactionLock.js";
import { isLowPerformanceMode } from "./lowPerf.js";
import {
    LifeMarkGrantStep,
    LifeMarkReviveStep,
    LifeMarkShatterStep,
    LifeMarkTickResult,
    MarkKind,
    lifeMarkIconElement,
    markGhostClass,
    markIconSvg,
} from "./lifeMark.js";

/** 金光展示的时间。 */
const GLOW_DURATION = 620;
/** 相邻两枚印记出现的间隔。 */
const GRANT_INTERVAL = 250;
/** 最后一枚出现后留一点时间让动画播完。 */
const GRANT_TAIL = 320;
/** 碎裂动画时长。 */
const SHATTER_DURATION = 780;
/** 复苏格点高亮的时长。 */
const SPOT_HIGHLIGHT_DURATION = 430;
/** 印记飞到格点的时长。 */
const GATHER_DURATION = 520;
/** 绕格点旋转一周的时长。 */
const ORBIT_DURATION = 1000;
/** 棋子出现后的收尾。 */
const REVEAL_DURATION = 430;
/** 聚集形成的多边形半径（像素）。 */
const POLYGON_RADIUS = 20;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function nextFrame(): Promise<void> {
    return new Promise<void>((resolve) => {
        const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => void })
            .requestAnimationFrame;
        if (typeof raf === "function") raf(() => resolve());
        else window.setTimeout(resolve, 16);
    });
}

/**
 * 页面具备演出条件吗？
 * 无头自测里没有真正的棋盘，直接跳过，避免调度一堆定时器。
 */
function canAnimate() {
    if (isLowPerformanceMode()) return false;
    if (typeof document === "undefined") return false;
    if (typeof window === "undefined") return false;
    return document.getElementById("gameboard") !== null && document.getElementById("effects") !== null;
}

function createLayer(): HTMLElement | null {
    const host = document.getElementById("effects");
    if (!host) return null;
    const layer = document.createElement("div");
    layer.className = "life-mark-fx";
    host.appendChild(layer);
    return layer;
}

function placeAt(element: HTMLElement, x: number, y: number) {
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
}

function createGhost(className: string, kind: MarkKind = "life") {
    const icon = document.createElement("span");
    icon.className = `life-mark-ghost ${className}${markGhostClass(kind)}`;
    icon.innerHTML = markIconSvg(kind);
    return icon;
}

/* ------------------------------ 赋予 ------------------------------ */

async function playGrant(grants: LifeMarkGrantStep[]) {
    if (grants.length === 0) return;

    // 1. 金光：所有被选中的棋子一起亮起来。
    grants.forEach((grant) =>
        grant.piece.htmlElement?.classList.add("mark-granting", `mark-granting-${grant.kind ?? "life"}`)
    );
    // 2. 新印记先藏好，等轮到它再出现。
    grants.forEach((grant) => {
        lifeMarkIconElement(grant.piece, grant.before)?.classList.add("life-mark-icon-pending");
    });

    await sleep(GLOW_DURATION);

    for (const grant of grants) {
        const icon = lifeMarkIconElement(grant.piece, grant.before);
        if (icon !== null) {
            icon.classList.remove("life-mark-icon-pending");
            icon.classList.add("life-mark-icon-pop");
            icon.addEventListener(
                "animationend",
                () => icon.classList.remove("life-mark-icon-pop"),
                { once: true }
            );
        }
        await sleep(GRANT_INTERVAL);
    }

    await sleep(GRANT_TAIL);
    grants.forEach((grant) => {
        grant.piece.htmlElement?.classList.remove("mark-granting", `mark-granting-${grant.kind ?? "life"}`);
        lifeMarkIconElement(grant.piece, grant.before)?.classList.remove(
            "life-mark-icon-pop",
            "life-mark-icon-pending"
        );
    });
}

/* ------------------------------ 结算 ------------------------------ */

/** 败者的印记在原地碎裂。 */
function spawnShatter(layer: HTMLElement, entries: LifeMarkShatterStep[], fallbackKind: MarkKind = "life") {
    let created = 0;
    for (const entry of entries) {
        const element = entry.piece.htmlElement;
        const x = entry.piece.position.screenX;
        const y = entry.piece.position.screenY;
        if (!element || !Number.isFinite(x) || !Number.isFinite(y)) continue;

        const visible = Math.min(entry.count, 4);
        for (let index = 0; index < visible; index++) {
            const ghost = createGhost("shatter", entry.kind ?? fallbackKind);
            placeAt(ghost, x, y);
            // 向四个斜角飞散，看起来像被打碎。
            const angle = (index / Math.max(1, visible)) * Math.PI * 2 + Math.PI / 4;
            ghost.style.setProperty("--dx", `${Math.cos(angle) * 26}px`);
            ghost.style.setProperty("--dy", `${Math.sin(angle) * 26}px`);
            ghost.style.animationDelay = `${index * 55}ms`;
            layer.appendChild(ghost);
            created++;
        }
    }
    return created;
}

/**
 * 一次复苏：格点高亮 → 印记聚拢成多边形 → 绕格点转一圈 → 棋子出现。
 */
async function playRevive(layer: HTMLElement, revive: LifeMarkReviveStep) {
    const element = revive.piece.htmlElement;
    const spotX = revive.spot.screenX;
    const spotY = revive.spot.screenY;

    // 棋子先藏起来，等印记转完再登场。
    element?.classList.add("piece-reviving");

    // 1. 选定复苏格点。
    const marker = document.createElement("div");
    marker.className = "life-mark-revive-spot";
    placeAt(marker, spotX, spotY);
    layer.appendChild(marker);
    await sleep(SPOT_HIGHLIGHT_DURATION);

    // 2. 印记从原来的棋子身上飞向格点。
    const sources: { x: number; y: number; count: number }[] = [];
    for (const entry of revive.sources) {
        const x = entry.piece.position.screenX;
        const y = entry.piece.position.screenY;
        if (Number.isFinite(x) && Number.isFinite(y)) sources.push({ x, y, count: entry.count });
    }

    const total = Math.max(1, Math.min(revive.spent, 24));
    const group = document.createElement("div");
    group.className = "life-mark-gather";
    placeAt(group, spotX, spotY);
    layer.appendChild(group);

    // group 是一个 0×0 的容器，子元素的位置都相对格点计算。
    const ghosts: HTMLElement[] = [];
    let taken = 0;
    for (const source of sources) {
        for (let index = 0; index < Math.min(source.count, 4) && taken < total; index++) {
            const ghost = createGhost("gather");
            placeAt(ghost, source.x - spotX, source.y - spotY);
            group.appendChild(ghost);
            ghosts.push(ghost);
            taken++;
        }
    }
    // 印记比来源多（理论上不会）时，从格点附近补足。
    while (taken < total) {
        const angle = (taken / total) * Math.PI * 2;
        const ghost = createGhost("gather");
        placeAt(ghost, Math.cos(angle) * 46, Math.sin(angle) * 46);
        group.appendChild(ghost);
        ghosts.push(ghost);
        taken++;
    }

    // 3. 排成多边形：3 枚三角、4 枚四方、5 枚五方、6 枚六方。
    const sides = Math.max(3, Math.min(total, 6));
    await nextFrame();
    ghosts.forEach((ghost) => {
        void ghost.offsetWidth; // 强制回流，保证过渡生效
    });
    await nextFrame();
    ghosts.forEach((ghost, index) => {
        const angle = ((index % sides) / sides) * Math.PI * 2 - Math.PI / 2;
        placeAt(ghost, Math.cos(angle) * POLYGON_RADIUS, Math.sin(angle) * POLYGON_RADIUS);
    });

    await sleep(GATHER_DURATION);

    // 4. 绕格点旋转一周。
    group.classList.add("orbit");
    await sleep(ORBIT_DURATION);

    // 5. 棋子登场。
    group.style.opacity = "0";
    element?.classList.remove("piece-reviving");
    await sleep(REVEAL_DURATION);
    if (group.parentElement) group.parentElement.removeChild(group);
    else layer.removeChild(group);
}

async function playSettlement(layer: HTMLElement, result: LifeMarkTickResult) {
    if (result.shattered.length > 0) {
        const created = spawnShatter(layer, result.shattered, result.settledKind ?? "life");
        if (created > 0) await sleep(SHATTER_DURATION);
    }
    for (const revive of result.revives) {
        await playRevive(layer, revive);
    }
}

/* ------------------------------ 入口 ------------------------------ */

/**
 * 播放一次完整演出。规则已经算完，这里只是复盘。
 * 没有 DOM 时（无头自测）立即返回。
 */
export async function playLifeMarkSequence(result: LifeMarkTickResult): Promise<void> {
    if (!canAnimate()) return;

    // 教程弹窗等可能正占着操作权：先等它关掉，再开始演出。
    await waitUntilInteractable();

    const layer = createLayer();
    if (layer === null) return;

    const release = acquireInteractionLock();
    try {
        await playSettlement(layer, result);
        await playGrant(result.grants);
    } finally {
        // 万一中途被打断，别把棋子的金光和隐藏的图标留在场上。
        result.grants.forEach((grant) => {
            grant.piece.htmlElement?.classList.remove("mark-granting", `mark-granting-${grant.kind ?? "life"}`);
            lifeMarkIconElement(grant.piece, grant.before)?.classList.remove(
                "life-mark-icon-pop",
                "life-mark-icon-pending"
            );
        });
        if (layer.parentElement) layer.parentElement.removeChild(layer);
        release();
    }
}
