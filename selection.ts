import { consumeShowcaseBoardConfirm } from "./cardShowcase.js";
import { Position } from "./position.js";
import { Piece, pieces } from "./piece.js";
import { getCurrentTeam, nextRound } from "./round.js";
import { showPiece, showDefaultPiece } from "./pieceFrame.js";
import { runAllSchedules } from "./schedule.js";
import { descriptionPanel } from "./descriptionPanel.js";
import { isInteractionLocked } from "./interactionLock.js";
import { isScriptedInputBlocked, recordTrajectoryAction, runSwapExecute, runSwapTargets } from "./ruleHooks.js";
import { isGameOver } from "./turnEvents.js";
import { onWorldRestored } from "./world.js";
import { predictAttackRepelPosition } from "./repelPreview.js";
import type { Damage } from "./damage.js";

/**
 * 返回一个对象本身。
 * //并没有什么用途，只是多套一层会显得很高级
 * 用于统一直接传参和递推传参。
 */
const returnSelf = (obj: any) => obj;

/**
 * 正在进行的选择器。
 */
var currentSelection: SelectionManager | null = null;

/**
 * 调试模式的点击拦截器（?debug 下由 debugMode.ts 注册）。
 * 排在正常选择逻辑之前：返回 true 表示这次点击已经被调试工具处理，
 * 不再进入选子 / 卡牌瞄准流程；返回 false 则原样交还给正常逻辑。
 */
export interface DebugClickHandler {
    onPieceClick?(piece: Piece): boolean;
    onGameboardClick?(position: Position): boolean;
}

let debugClickHandler: DebugClickHandler | null = null;

export function setDebugClickHandler(handler: DebugClickHandler | null) {
    debugClickHandler = handler;
}

/**
 * 用于监听棋子的点击事件。
 * 将在棋子的eventListener中调用。见Piece.init函数(piece.ts)
 * 如果当前不是在选择棋子则忽略，由其他监听器处理。
 * @param piece 被点击的棋子。
 * @returns 是否处理了该点击事件。
 */
var PieceClickListener = (piece: Piece) => {
    let currentSingleSelection = currentSelection?.current;
    let item = new SelectedItem(piece);
    if (
        currentSingleSelection instanceof SingleSelection && // 一并排除 null 和 undefined
        currentSelection
    ) {
        if (currentSingleSelection.type == ItemType.Piece) {
            // 如果当前不是在选择棋子则忽略
            if (piece.selected) {
                // 如果选择已经被选中的棋子，则视为取消选择。
                piece.selected = false;
                currentSelection?.stop();
            } else if (currentSingleSelection.check(item)) {
                piece.selected = true;
                let r = null;
                if (currentSingleSelection.nextCallback != null) r = currentSingleSelection.nextCallback(item);
                currentSelection?.next(r);
                return true;
            } else if (currentSingleSelection.temp && currentSingleSelection.autoCancel) {
                // 如果当前选择器允许临时选择，则立即停止并开始替换项。
                currentSelection.stop(false);
                currentSingleSelection = currentSelection?.current;
                if (currentSelection === null) return false; // 没有替换项
                if (currentSingleSelection == null) return false; // 替换项不工作
                if (currentSingleSelection.type !== ItemType.Piece) {
                    // 不匹配
                    if (currentSingleSelection.type === ItemType.Grid) {
                        // 特别地，棋子可以退化成格点
                        // 即允许替换为一次格点点击

                        // 计算实际作用的结果
                        let r = null;
                        if (currentSingleSelection.nextCallback) {
                            r = currentSingleSelection.nextCallback(new SelectedItem(piece.position));
                        }
                        currentSelection.next(r);
                        return true;
                    }
                    return false;
                }

                // 进行选择
                piece.selected = true;
                let r = null;
                if (currentSingleSelection.nextCallback) {
                    r = currentSingleSelection.nextCallback(item);
                }
                currentSelection.next(r);
                return true;
            } else {
                if (currentSingleSelection.autoCancel) currentSelection?.stop();
            }
        }
    }
    return false;
};

/**
 * 用于监听屏幕的点击事件。
 * 将在棋盘的eventListener中调用。翻multiplayer.ts去，我记不得在哪。
 * @param position 被点击的位置。
 * @returns 是否处理了该点击事件。
 */
var GameboardClickListener = (position: Position) => {
    let currentSingleSelection = currentSelection?.current;
    if (currentSingleSelection instanceof SingleSelection && currentSingleSelection.type == ItemType.Grid) {
        // 在「格点」与「方格内部」之间智能吸附：哪个候选合法且离点击位置最近就选哪个。
        const candidates: Position[] = [];
        const intPos = position.integerGrid();
        if (intPos.x >= 0 && intPos.x <= 8 && intPos.y >= 0 && intPos.y <= 9) candidates.push(intPos);
        const sqX = Math.floor(position.x) + 0.5;
        const sqY = Math.floor(position.y) + 0.5;
        if (sqX >= 0.5 && sqX <= 7.5 && sqY >= 0.5 && sqY <= 8.5) {
            const sqPos = new Position(sqX, sqY, true);
            if (!candidates.some((c) => c.equals(sqPos))) candidates.push(sqPos);
        }

        let chosen: Position = candidates[0] ?? position;
        let bestDist = Infinity;
        for (const c of candidates) {
            if (!currentSingleSelection.check(new SelectedItem(c))) continue;
            const dist = Math.hypot(position.x - c.x, position.y - c.y);
            if (dist < bestDist) {
                bestDist = dist;
                chosen = c;
            }
        }

        let item = new SelectedItem(chosen);
        if (currentSingleSelection.check(item)) {
            let r = null;
            if (currentSingleSelection.nextCallback != null) r = currentSingleSelection.nextCallback(item);
            currentSelection?.next(r);
            return true;
        } else {
            if (currentSingleSelection.autoCancel) currentSelection?.stop();
        }
    }
    return false;
};

/**
 * 选择器。
 *
 * 选择器用于组织单选项（SingleSelection，见下文）。
 */
export class SelectionManager {
    /**
     * 完成选择之后将会调用的回调函数。
     * 仅当所有单选项都正确选择后调用，中断选择不会调用该函数。
     * 当此项为null时，完成选择后不会有更多行为。
     */
    private afterSelection: ((results: SelectedItem[]) => void | any) | null = null;
    /**
     * 选择中断或取消之后将会调用的回调函数。
     * 当此项为null时，选择中断或取消后不会有更多行为。
     */
    private oncancelCallback: ((results: SelectedItem[]) => void | any) | null = null;
    /**
     * 回调函数的数组，每一项均用于递推计算下一个单选项。
     * 每个回调函数输入先前的选择结果作为参数，返回下一个单选项。
     *
     * 特别地，如果数组项直接为一个单选项(SingleSelection)对象，则会省略调用的过程，恒定使用该单选项。
     */
    private recursions: (((past: SelectedItem[]) => SingleSelection) | SingleSelection)[];
    /**
     * 当前单选项在recursions数组中的索引。
     * 可以用于确认当前的选择进度。
     */
    private index: number = 0;
    /**
     * 一个布尔值，表示选择器是否选择一次就结束。
     * @see this.cycle
     */
    private doOnce: boolean;
    /**
     * 当前正在进行选择的单选项。当选择器停止后，该值为null。
     */
    public current: SingleSelection | null = null;
    /**
     * 直至现在所有选择的结果。
     */
    private results: SelectedItem[] = [];
    /**
     * 选择器停止后用于替换的另一个选择器。
     * 如果为null，则不继续应用任何选择器
     */
    private _replaceWithFinally: SelectionManager | null = null;
    
    public temp: boolean = false;

    constructor(...singleSelections: SingleSelection[]) {
        this.recursions = singleSelections;
        this.doOnce = true;
        this.reset();
    }

    final(afterSelection: (results: SelectedItem[]) => void | any) {
        this.afterSelection = afterSelection;
        return this;
    }

    oncancel(oncancel: (results: SelectedItem[]) => void | any) {
        this.oncancelCallback = oncancel;
        return this;
    }

    then(recursion: ((past: SelectedItem[]) => SingleSelection) | SingleSelection) {
        this.recursions.push(recursion);
        return this;
    }

    once(once = true) {
        this.doOnce = once;
        return this;
    }

    cycle() {
        return this.once(false);
    }

    replaceWithFinally(manager: SelectionManager | null) {
        this._replaceWithFinally = manager;
        return this;
    }

    reset() {
        this.index = 0;
        this.results = [];
        let first = this.recursions[this.index];
        this.current = first instanceof SingleSelection ? first : first([]);
        // this.current.tip();
    }

    next(result: SelectedItem) {
        this.results.push(result);
        if (this.index >= this.recursions.length - 1) {
            this.stop(true);
        } else {
            this.index++;
            let future = this.recursions[this.index];
            this.current = future instanceof SingleSelection ? future : future(this.results);
            this.current.tip();
        }
    }

    stop(done = false) {
        // 删除现有的提示
        let action_bar = document.querySelector("#action-bar");
        if (action_bar instanceof HTMLElement) action_bar.style.display = "none";
        let action_bar_span = document.querySelector("#action-bar span");
        if (action_bar_span instanceof HTMLElement) action_bar_span.innerText = "";

        let results = this.results;
        this.reset();
        if (this.doOnce) currentSelection = null;
        else this.current?.tip();
        if (this.afterSelection != null && done) this.afterSelection(results);
        if (this.oncancelCallback != null && !done) this.oncancelCallback(results);
        console.log("stop: ", this);

        pieces.forEach((p) => (p.selected = false));

        if (this._replaceWithFinally != null) {
            this._replaceWithFinally.reset();
            setCurrentSelection(this._replaceWithFinally);
        }

        // 卡牌的完整描述可能依赖当前选择器；选择结束后检查是否应当收起。
        descriptionPanel.refresh();
    }

    /**
     * 静默终止选择：不调用 afterSelection，也不调用 oncancelCallback（因此不会退回/返还卡牌）。
     * 用于「重构」牺牲正在选目标的卡牌：手牌早已在点击第二次时移除，必须保持移除状态且不触发退卡。
     */
    stopSilently() {
        let action_bar = document.querySelector("#action-bar");
        if (action_bar instanceof HTMLElement) action_bar.style.display = "none";
        let action_bar_span = document.querySelector("#action-bar span");
        if (action_bar_span instanceof HTMLElement) action_bar_span.innerText = "";

        this.reset();
        currentSelection = null;
        pieces.forEach((p) => (p.selected = false));

        if (this._replaceWithFinally != null) {
            this._replaceWithFinally.reset();
            setCurrentSelection(this._replaceWithFinally);
        } else {
            setCurrentSelection(mainSelection);
        }
        descriptionPanel.refresh();
    }

    setTemp(temp = true) {
        this.temp = temp;
        return this;
    }
}

/**
 * @description: Describe the type of single-selection item
 */
export class ItemType {
    static Grid = "grid";

    static Piece = "piece";

    static Custom = "custom";
}

/**
 * @property {string} type - the type of the item
 * @property {Position|Piece} data - the selected position/piece
 */
export class SelectedItem {
    data: Position | Piece;
    type: string;

    constructor(data: Position | Piece, type = null) {
        if (type != null) this.type = type;
        else {
            if (data instanceof Position) this.type = ItemType.Grid;
            else if (data instanceof Piece) this.type = ItemType.Piece;
            else this.type = ItemType.Custom;
        }
        this.data = data;
    }

    position() {
        return this.data instanceof Position ? this.data : this.data.position;
    }
}

/**
 * @property {Array{Position}} positions - the positions to be highlighted
 * @property {Function} checkCallback - a function to check if the selection is valid
 * @property {string} type - the type of the item
 * @property {string} description - will show on action bar
 * @property {Function?} nextCallback - a function to be called when the selection is valid
 * @property {boolean} autoCancel - whether to cancel the selection automatically when the selection is not valid
 */
export class SingleSelection {
    positions: Position[];
    type: string;
    description: string;
    checkCallback: ((item: SelectedItem) => boolean) | null;
    autoCancel: boolean;
    nextCallback: Function | null;
    /**
     * 是否将选项标记为“临时”。
     * 临时选项被取消后，则会把取消操作直接应用到进一步操作上（若有）。
     */
    temp: boolean = false;

    constructor(
        positions: Position[],
        type: string,
        description: string | null = null,
        checkCallback: ((item: SelectedItem) => boolean) | null = null,
        nextCallback: Function | null = null,
        autoCancel = true
    ) {
        this.positions = positions;
        this.type = type;
        this.description =
            description === null ? (type === ItemType.Piece ? "请选择一个棋子" : "请选择一个格点") : description;
        this.checkCallback = checkCallback;
        this.autoCancel = autoCancel;
        this.nextCallback = nextCallback === null ? returnSelf : nextCallback;
    }

    check(item: SelectedItem) {
        if (this.checkCallback != null) {
            return this.checkCallback(item);
        } else {
            return this.positions.some((pos) => pos.nearby(item.position()));
        }
    }

    tip() {
        let element = document.querySelector("#action-bar span");
        if (element instanceof HTMLElement) {
            element.innerText = this.description;
            if (element.parentElement instanceof HTMLElement) element.parentElement.style.display = "block";
        }
    }

    setTemp(temp = true) {
        this.temp = temp;
        return this;
    }
}

export class PieceMoveSelection extends SingleSelection {
    constructor(piece: Piece) {
        super(piece.destinations, ItemType.Piece);
    }
}

export function setPieceClickListener(listener: (piece: Piece) => boolean) {
    PieceClickListener = listener;
}

export function setGameboardClickListener(listener: (pos: Position) => boolean) {
    GameboardClickListener = listener;
}

export function onPieceClick(piece: Piece) {
    // 演出（生之印的赋予 / 结算）与教程弹窗、追忆自动重演期间不接受操作。
    if (isInteractionLocked() || isScriptedInputBlocked() || isGameOver()) return false;
    // 悬浮大卡等待「点击棋盘任意处确认使用」时，先消费这次点击，不走正常选子。
    if (consumeShowcaseBoardConfirm()) return true;
    if (debugClickHandler?.onPieceClick?.(piece)) return true;
    if (PieceClickListener != null) {
        return PieceClickListener(piece);
    }
    return false;
}

export function onGameboardClick(pos: Position) {
    if (isInteractionLocked() || isScriptedInputBlocked() || isGameOver()) return false;
    if (consumeShowcaseBoardConfirm()) return true;
    if (debugClickHandler?.onGameboardClick?.(pos)) return true;
    if (GameboardClickListener != null) {
        return GameboardClickListener(pos);
    }
    return false;
}

export function setCurrentSelection(selection: SelectionManager | null) {
    currentSelection = selection;
    currentSelection?.current?.tip();
}

export function getCurrentSelection() {
    return currentSelection;
}

export function cancelCurrentSelection(continueMainSelection = true) {
    currentSelection?.stop(false);
    if (continueMainSelection) {
        setCurrentSelection(mainSelection);
    }
}

/** 静默取消当前选择（不触发退卡等 oncancel 回调），回到主选择器。 */
export function cancelCurrentSelectionSilently() {
    currentSelection?.stopSilently();
    setCurrentSelection(mainSelection);
}

const cleanMainSelection = () => {
    showDefaultPiece();
    pieces.forEach((piece) => piece.exitDamageFrame());
    const hiPos = document.getElementById("highlight-positions");
    if (hiPos instanceof HTMLElement) {
        hiPos.innerHTML = "";
    }
}

/**
 * 为一次可预期的非零击退渲染箭头：从目标原位置指向击退落点，与可攻击高亮点一样闪烁。
 * 容器为 `#highlight-positions`，由 cleanMainSelection 统一清空。
 */
export function renderRepelArrow(attacker: Piece, target: Piece, damage?: Damage): HTMLElement | null {
    const destination = predictAttackRepelPosition(attacker, target, damage);
    if (destination === null) return null;

    const fromX = target.position.screenX;
    const fromY = target.position.screenY;
    const toX = destination.screenX;
    const toY = destination.screenY;
    const dx = toX - fromX;
    const dy = toY - fromY;
    const length = Math.hypot(dx, dy);
    if (length <= 0) return null;

    const element = document.createElement("div");
    element.classList.add("repel-arrow", "blink");
    element.style.left = `${fromX}px`;
    element.style.top = `${fromY}px`;
    element.style.width = `${length}px`;
    element.style.transform = `translateY(-50%) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI}deg)`;
    element.style.transformOrigin = "0 50%";
    element.dataset.fromGridX = String(target.position.x);
    element.dataset.fromGridY = String(target.position.y);
    element.dataset.toGridX = String(destination.x);
    element.dataset.toGridY = String(destination.y);
    document.getElementById("highlight-positions")?.appendChild(element);
    return element;
}

/**
 * @description 主要选择器，在几乎整个游戏周期内使用，用于移动棋子和控制攻击
 */
export const mainSelection = new SelectionManager(
    new SingleSelection([], ItemType.Piece, "请选择要移动的棋子", (piece) => true)
)
    .then((past) => {
        let selectedPiece = past[0].data as Piece;
        if (getCurrentTeam() !== selectedPiece.team) {
            showPiece(selectedPiece);
            return new SingleSelection([], ItemType.Piece, "查看棋子信息", (grid) => false).setTemp();
        }
        const exactPositions = (list: Position[]): Position[] => {
            const seen = new Set<string>();
            const out: Position[] = [];
            for (const p of list) {
                const pos = new Position(p.x, p.y, true);
                const key = `${pos.x},${pos.y}`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push(pos);
            }
            return out;
        };
        const validMove = exactPositions(selectedPiece.destinations);
        const validTarget = exactPositions(
            selectedPiece.attackTargets.filter((pos) => {
                const piece = pos.exactOwner;
                return piece !== null && piece.team !== selectedPiece.team;
            })
        );
        // 友军换位目标（空之隙规则）：单独收集，不做伤害预览，也不算敌方攻击目标。
        const swapPieces = runSwapTargets(selectedPiece).filter(
            (p) => !p.dead && p !== selectedPiece && p.team === selectedPiece.team
        );
        const validSwap = exactPositions(swapPieces.map((p) => p.position));
        showPiece(selectedPiece);

        for (const pos of validTarget) {
            const piece = pos.exactOwner;
            if (piece === null) continue;
            const damage = selectedPiece.SimulateAttack(piece);
            piece.damageFrame(damage);
            renderRepelArrow(selectedPiece, piece, damage);
        }

        const highlightPosition = (pos: Position) => {
            const element = document.createElement("div");
            element.classList.add("highlight-position", "blink");

            const x = pos.screenX;
            const y = pos.screenY;

            element.style.left = `${x}px`;
            element.style.top = `${y}px`;
            document.getElementById("highlight-positions")?.appendChild(element);
        };

        validMove.forEach(highlightPosition);
        validTarget.forEach(highlightPosition);
        validSwap.forEach(highlightPosition);

        const allowedPositions = exactPositions([...validMove, ...validTarget, ...validSwap]);
        return new SingleSelection(
            allowedPositions,
            ItemType.Grid,
            "请选择要移动到的位置",
            (selectedGrid) => {
                const pos = selectedGrid.data as Position;
                return allowedPositions.some((item) => item.nearby(pos));
            }
        );
    })
    .final((results) => {
        const selectedPiece = results[0].data as Piece;
        const rawTarget = results[1].data as Position;
        const selectedTarget = new Position(rawTarget.x, rawTarget.y, true);
        const targetPiece = selectedTarget.exactOwner;
        let success = false;

        if (targetPiece !== null && targetPiece.team !== selectedPiece.team) {
            if (selectedPiece.attackTargets.some((item) => item.nearby(selectedTarget))) {
                recordTrajectoryAction({
                    kind: "attack",
                    pieceId: selectedPiece.id,
                    targetPieceId: targetPiece.id,
                    targetX: targetPiece.position.x,
                    targetY: targetPiece.position.y,
                });
                success = selectedPiece.attack(targetPiece);
            }
            console.log(selectedPiece, "attack", targetPiece, success);
        } else if (targetPiece !== null && targetPiece.team === selectedPiece.team) {
            if (runSwapTargets(selectedPiece).includes(targetPiece)) {
                recordTrajectoryAction({ kind: "swap", pieceId: selectedPiece.id, targetPieceId: targetPiece.id });
                success = runSwapExecute(selectedPiece, targetPiece);
            }
            console.log(selectedPiece, "swap", targetPiece, success);
        } else if (selectedPiece.destinations.some((item) => item.nearby(selectedTarget))) {
            recordTrajectoryAction({
                kind: "move",
                pieceId: selectedPiece.id,
                x: selectedTarget.x,
                y: selectedTarget.y,
            });
            success = selectedPiece.move(selectedTarget);
            console.log(selectedPiece, "move", selectedTarget, success);
        }

        if (success) {
            nextRound();
            runAllSchedules();
        }
        cleanMainSelection();
    })
    .oncancel(cleanMainSelection)
    .cycle();

/**
 * 悔棋 / 读档之后，把选择流程强制打回「请选择要移动的棋子」。
 *
 * 局面会被存档整体换掉，但选择器是有状态的：玩家可能已经点过棋子、正停在第二步
 * 「请选择要移动到的位置」，里面还存着悔棋前那颗棋子和它的可走格点、攻击目标。
 * 仅把 currentSelection 重新指回 mainSelection 并不会清掉这些残留 —— 之后随手点
 * 一下棋盘，就会拿旧数据走一次移动，目标格可能已被别的棋子占住，回合数也跟着乱跳。
 */
export function resetMainSelection() {
    // 这里不调 stop()：停住的也可能是某张卡牌的目标选择，停止会触发 oncancel 把卡牌
    // 退回手牌，而存档已经把手牌整体还回来了，会凭空多出一张。只丢弃选择状态即可。
    mainSelection.reset();
    pieces.forEach((piece) => (piece.selected = false));
    cleanMainSelection();
    setCurrentSelection(mainSelection);
    // 卡牌的完整描述依赖「当前选择器」，选择被丢弃后应当收起。
    descriptionPanel.refresh();
}


// 世界被整体还原（悔棋 / 读档）后，选择器必须回到「选棋子」的起点。
onWorldRestored(() => resetMainSelection());
