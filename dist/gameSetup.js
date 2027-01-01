/**
 * 共享的对局初始化。
 *
 * 多人对战（multiplayer.ts）与人机对战（ai.ts）共用这里的全部流程：
 * 摆子、初始化棋子元素、注册触发器与初始之护、绑定棋盘点击、建立起始存档。
 * 两个入口页面需要提供相同的棋盘结构（.html 中的棋子 id 一致）。
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
import { Position } from "./position.js";
import { Piece, PieceType, pieces } from "./piece.js";
import { Team } from "./team.js";
import { seed } from "./random.js";
import { initDefaultMovingBehaviors } from "./defaultMovingBehaviors.js";
import { initCardLooting } from "./cardLooting.js";
import { AttributeModifier } from "./attributeProvider.js";
import { StatusEffect } from "./effect.js";
import { DamageTrigger, TriggerManager, registerTriggerCodec } from "./trigger.js";
import { TypeRegistry } from "./serialize.js";
import { saveCurrent } from "./save.js";
import { showDefaultPiece } from "./pieceFrame.js";
import { applyInitialProtection } from "./initialProtection.js";
import { applyExperimentalSetup } from "./experimental.js";
import { LifeMarkTrigger } from "./lifeMark.js";
import { initTutorialUI } from "./tutorials.js";
import { ensureCrackCardTicker } from "./cardVisuals.js";
import { initLowPerformanceMode, isLowPerformanceMode, onLowPerformanceModeChange, setLowPerformanceMode, } from "./lowPerf.js";
import { getUiSkin, initUiSkin, onUiSkinChange, toggleUiSkin, } from "./uiSkin.js";
import { renderWorld } from "./round.js";
// 副作用导入：注册实验规则的两张特殊卡、状态效果与伤害钩子。
import "./desecration.js";
import "./blight.js";
import "./crackSpace.js";
import "./retrograde.js";
import "./reconstruct.js";
import "./roundProgress.js";
import { seedRetrogradeInitialSnapshot } from "./retrograde.js";
export { applyInitialProtection };
/**
 * 初始化与 DOM 无关的游戏模块。
 * 每个入口页面在加载时调用一次即可。
 */
export function initGameModules() {
    seed();
    initDefaultMovingBehaviors();
    initCardLooting();
}
/**
 * 触发器，用于触发御守三晖状态效果。
 */
let MasterSelfDefenseTrigger = class MasterSelfDefenseTrigger extends DamageTrigger {
    action(damage) {
        // 如果「将」被攻击
        if (damage.target?.type === PieceType.Master) {
            /**
             * x从0到3141.6，防御力增量从0到300%；x足够大时，防御力增量固定为300%。
             * 前半段曲线为余弦函数，后半段曲线为直线。
             */
            const defenseImproveCalculation = (x) => {
                return x >= 1000 * Math.PI ? 3 : -1.5 * Math.cos(x / 1000) + 1.5;
            };
            // x从0到3000，防御力增量次数从0到3；x足够大时，防御力增量次数固定为3。
            const defenseLastCalculation = (x) => {
                return x >= 3000 ? 3 : Math.ceil(x / 1000);
            };
            let defense = defenseImproveCalculation(damage.amount);
            let last = defenseLastCalculation(damage.amount);
            if (last === 0)
                return; // 伤害过低（<0.5）无需触发御守三晖
            let effect = new StatusEffect("御守三晖", "masterSelfDefense", `防御力提升${Math.round(defense * 100)}%`, [
                damage.target.defense
                    .area(1)
                    .modify(new AttributeModifier(defense, last)),
            ], Math.round(defense)).setHideLevel();
            damage.target.pushEffects(effect);
        }
    }
};
MasterSelfDefenseTrigger = __decorate([
    TypeRegistry.register()
], MasterSelfDefenseTrigger);
export { MasterSelfDefenseTrigger };
registerTriggerCodec(MasterSelfDefenseTrigger, {
    type: "masterSelfDefense",
    encode() {
        return { type: "masterSelfDefense" };
    },
    decode() {
        return new MasterSelfDefenseTrigger();
    },
});
/* prettier-ignore */
export const putPieces = () => {
    pieces.push(new Piece(Team.Red, PieceType.Master, new Position(4, 0, true), document.getElementById("red-master1")));
    pieces.push(new Piece(Team.Red, PieceType.Guard, new Position(3, 0, true), document.getElementById("red-guard1")));
    pieces.push(new Piece(Team.Red, PieceType.Guard, new Position(5, 0, true), document.getElementById("red-guard2")));
    pieces.push(new Piece(Team.Red, PieceType.Elephant, new Position(2, 0, true), document.getElementById("red-elephant1")));
    pieces.push(new Piece(Team.Red, PieceType.Elephant, new Position(6, 0, true), document.getElementById("red-elephant2")));
    pieces.push(new Piece(Team.Red, PieceType.Horse, new Position(1, 0, true), document.getElementById("red-horse1")));
    pieces.push(new Piece(Team.Red, PieceType.Horse, new Position(7, 0, true), document.getElementById("red-horse2")));
    pieces.push(new Piece(Team.Red, PieceType.Chariot, new Position(0, 0, true), document.getElementById("red-chariot1")));
    pieces.push(new Piece(Team.Red, PieceType.Chariot, new Position(8, 0, true), document.getElementById("red-chariot2")));
    pieces.push(new Piece(Team.Red, PieceType.Gun, new Position(1, 2, true), document.getElementById("red-gun1")));
    pieces.push(new Piece(Team.Red, PieceType.Gun, new Position(7, 2, true), document.getElementById("red-gun2")));
    pieces.push(new Piece(Team.Red, PieceType.Pawn, new Position(0, 3, true), document.getElementById("red-pawn1")));
    pieces.push(new Piece(Team.Red, PieceType.Pawn, new Position(2, 3, true), document.getElementById("red-pawn2")));
    pieces.push(new Piece(Team.Red, PieceType.Pawn, new Position(4, 3, true), document.getElementById("red-pawn3")));
    pieces.push(new Piece(Team.Red, PieceType.Pawn, new Position(6, 3, true), document.getElementById("red-pawn4")));
    pieces.push(new Piece(Team.Red, PieceType.Pawn, new Position(8, 3, true), document.getElementById("red-pawn5")));
    pieces.push(new Piece(Team.Black, PieceType.Master, new Position(4, 9, true), document.getElementById("black-master1")));
    pieces.push(new Piece(Team.Black, PieceType.Guard, new Position(3, 9, true), document.getElementById("black-guard1")));
    pieces.push(new Piece(Team.Black, PieceType.Guard, new Position(5, 9, true), document.getElementById("black-guard2")));
    pieces.push(new Piece(Team.Black, PieceType.Elephant, new Position(2, 9, true), document.getElementById("black-elephant1")));
    pieces.push(new Piece(Team.Black, PieceType.Elephant, new Position(6, 9, true), document.getElementById("black-elephant2")));
    pieces.push(new Piece(Team.Black, PieceType.Horse, new Position(1, 9, true), document.getElementById("black-horse1")));
    pieces.push(new Piece(Team.Black, PieceType.Horse, new Position(7, 9, true), document.getElementById("black-horse2")));
    pieces.push(new Piece(Team.Black, PieceType.Chariot, new Position(0, 9, true), document.getElementById("black-chariot1")));
    pieces.push(new Piece(Team.Black, PieceType.Chariot, new Position(8, 9, true), document.getElementById("black-chariot2")));
    pieces.push(new Piece(Team.Black, PieceType.Gun, new Position(1, 7, true), document.getElementById("black-gun1")));
    pieces.push(new Piece(Team.Black, PieceType.Gun, new Position(7, 7, true), document.getElementById("black-gun2")));
    pieces.push(new Piece(Team.Black, PieceType.Pawn, new Position(0, 6, true), document.getElementById("black-pawn1")));
    pieces.push(new Piece(Team.Black, PieceType.Pawn, new Position(2, 6, true), document.getElementById("black-pawn2")));
    pieces.push(new Piece(Team.Black, PieceType.Pawn, new Position(4, 6, true), document.getElementById("black-pawn3")));
    pieces.push(new Piece(Team.Black, PieceType.Pawn, new Position(6, 6, true), document.getElementById("black-pawn4")));
    pieces.push(new Piece(Team.Black, PieceType.Pawn, new Position(8, 6, true), document.getElementById("black-pawn5")));
};
/**
 * 初始化棋子：绑定 HTML 元素、点击监听器与血条。
 * 必须在棋盘尺寸计算完成之后调用。
 */
export function initPieceElements() {
    pieces.forEach((piece) => {
        piece.init();
    });
}
/**
 * 注册「御守三晖」触发器。
 */
export function registerMasterSelfDefenseTrigger() {
    TriggerManager.addTrigger(new MasterSelfDefenseTrigger());
}
/**
 * 注册对局需要的全部触发器。
 * 设置 initialProtection 的 registerMasterSelfDefenseTrigger 保留原样，
 * 供只关心御守三晖的旧调用方使用。
 */
export function registerGameTriggers() {
    TriggerManager.addTrigger(new MasterSelfDefenseTrigger());
    TriggerManager.addTrigger(new LifeMarkTrigger());
}
/**
 * 把棋盘上的点击转换为格点坐标，并交给回调处理。
 */
export function bindGameboardClick(handler) {
    let gameboard = document.getElementById("gameboard");
    if (gameboard instanceof HTMLElement)
        gameboard.onclick = (event) => {
            const rect = document.getElementById("gameboard")?.offsetParent?.getBoundingClientRect();
            if (!rect)
                return;
            const x = event.clientX - rect.left;
            const y = event.clientY - rect.top;
            if (0 <= x && x <= rect.width && 0 <= y && y <= rect.height) {
                const pos = new Position(x, y, false);
                handler(pos);
            }
        };
}
let lowPerfUiBound = false;
/** 绑定对局内「低性能」快捷开关；可在对局中随时实时切换，不影响规则。 */
function bindLowPerfToggle() {
    if (lowPerfUiBound)
        return;
    lowPerfUiBound = true;
    initLowPerformanceMode();
    const button = document.getElementById("low-perf-toggle");
    if (!button)
        return;
    const syncLabel = () => {
        const on = isLowPerformanceMode();
        button.textContent = on ? "低性能：开" : "低性能：关";
        button.setAttribute("aria-pressed", on ? "true" : "false");
    };
    syncLabel();
    button.onclick = () => setLowPerformanceMode(!isLowPerformanceMode());
    onLowPerformanceModeChange(() => {
        syncLabel();
        // 立即重绘当前世界，使浮光/场地/入口等图层按新画质重建或清除。
        if (document.getElementById("gameboard"))
            renderWorld();
    });
}
let classicUiBound = false;
/** 绑定对局内「经典界面」快捷开关；只切换外观，不动规则、布局尺寸与特效逻辑。 */
function bindClassicUiToggle() {
    if (classicUiBound)
        return;
    classicUiBound = true;
    initUiSkin();
    const button = document.getElementById("classic-ui-toggle");
    if (!button)
        return;
    const syncLabel = () => {
        const classic = getUiSkin() === "classic";
        button.textContent = classic ? "经典：开" : "经典：关";
        button.setAttribute("aria-pressed", classic ? "true" : "false");
    };
    syncLabel();
    button.onclick = () => {
        toggleUiSkin();
    };
    onUiSkinChange((_skin) => syncLabel());
}
/**
 * 建立一局新对局。
 * 调用前应当先初始化选子系统（Selection.setCurrentSelection）。
 */
export function setupGame(options = {}) {
    // 左下角的教程入口。必须尽早建立，否则首次解锁时弹窗无处可弹。
    initTutorialUI();
    bindLowPerfToggle();
    bindClassicUiToggle();
    putPieces(); // 放置棋子
    Position._calculateGameboardSize();
    if (options.onBoardClick)
        bindGameboardClick(options.onBoardClick);
    initPieceElements();
    registerGameTriggers();
    // 标准流程会施加初始之护；开启了实验性功能时由实验的 setup 钩子决定是否保留或改写。
    applyExperimentalSetup();
    ensureCrackCardTicker();
    // 第零轮开始
    saveCurrent();
    seedRetrogradeInitialSnapshot();
    showDefaultPiece();
}
/**
 * 窗口尺寸变化时重新计算棋盘大小并重绘棋子。
 */
export function registerResizeHandler() {
    window.onresize = () => {
        Position._calculateGameboardSize(); // 重新计算棋盘大小
        pieces.forEach((piece) => {
            piece.draw(); // 重新绘制棋子，移动到正确的位置
        });
    };
}
//# sourceMappingURL=gameSetup.js.map