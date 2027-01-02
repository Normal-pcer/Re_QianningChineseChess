import { Piece } from "./piece.js";
import { Team } from "./team.js";
import { defaultQuasiMoveTargets, defaultRepelTargets } from "./defaultDamageBehaviors.js";
import { Position } from "./position.js";
import { DamageType } from "./damageType.js";
import { DamageTrigger, TriggerManager } from "./trigger.js";
import { runDamageAppliedHooks } from "./damageEvents.js";
import type { StatusEffect } from "./effect.js";
import { resolveNumberDuration } from "./uiSkin.js";

/** 演出期间暂停即时飘字，改由演出在合适的时机调用 showDamageNumberAt 补播。 */
let damageNumbersSuppressed = false;

export function setDamageNumbersSuppressed(suppressed: boolean) {
    damageNumbersSuppressed = suppressed;
}

export function isDamageNumbersSuppressed() {
    return damageNumbersSuppressed;
}

/**
 * 在指定屏幕坐标展示一个伤害数字。
 * @param sourceTeam 伤害来源阵营（null 视为无来源，沿用黑色字）；仅影响配色。
 * @param lastTime 特效持续时间，单位毫秒
 */
export function showDamageNumberAt(
    amount: number,
    screenX: number,
    screenY: number,
    sourceTeam: string | null,
    isCritical: boolean = false,
    lastTime: number = 750
) {
    if (typeof document === "undefined") return;
    let parent = document.getElementById("damage-numbers") as HTMLElement | null;
    if (!parent) return;
    let effectElement = document.createElement("div");
    effectElement.innerText = `${Math.round(amount)}`;
    const teamClass = sourceTeam === Team.Red ? "damage-effect-red" : "damage-effect-black";
    effectElement.className = `damage-effect ${teamClass}${isCritical ? " critical-damage-effect" : ""}`;
    // 新版界面下飘字停留更久（经典界面仍为传入的原始时长）
    const duration = resolveNumberDuration(lastTime);
    effectElement.style.animation = `damage-number ${duration}ms ease-out`;
    if (sourceTeam === Team.Red) {
        effectElement.style.color = "red";
        effectElement.style.textShadow = "0 0 3px aqua";
    } else {
        effectElement.style.color = "black";
        effectElement.style.textShadow = "0 0 3px white";
    }
    setTimeout(() => {
        if (effectElement.parentElement === parent) parent.removeChild(effectElement);
    }, Math.max(20, duration - 20)); // 提前20ms，防止来不及删

    parent.appendChild(effectElement);
    let realWidth = effectElement.offsetWidth;
    let realHeight = effectElement.offsetHeight;
    effectElement.style.left = `${screenX - realWidth / 2}px`;
    effectElement.style.top = `${screenY - realHeight / 2}px`;
}

/**
 * @description 展示一个伤害数字特效
 * @param lastTime 特效持续时间，单位毫秒
 */
function showEffect(damage: Damage, targetPosition: Position, lastTime: number = 750) {
    if (damageNumbersSuppressed) return;
    showDamageNumberAt(
        damage.realAmount,
        targetPosition.screenX,
        targetPosition.screenY,
        damage.source?.team ?? null,
        damage.isCritical,
        lastTime
    );
}

export class Damage {
    type: DamageType = DamageType.None;
    amount: number = 0;
    source: Piece | null = null;
    /**
     * 真正发动这次攻击的棋子。
     * 范围伤害等场合会使用虚拟棋子作为 source（避免误移动攻击者），
     * 此时通过 origin 保留实际攻击者，供「造成伤害」类的效果统计使用。
     */
    origin: Piece | null = null;
    target: Piece;
    isCritical: boolean = false;
    /**
     * 扣血下限比例：结算后目标的生命值不会低于「生命值上限 × 该比例」。
     * 0 表示没有下限，即这一击可以击杀目标。
     * 用于剧毒药水这类「至多把生命值压到某个比例」的伤害。
     */
    healthFloorRatio: number = 0;
    /** 是否是一次主动攻击的主伤害（范围溅射、毒伤、浴火等为 false）。 */
    isAttack: boolean = false;
    /** 结算前目标所在的格点；致命攻击会把目标移出棋盘，后续效果仍需要原位置。 */
    targetPositionBefore: Position | null = null;
    /** 结算信息，由 Piece.damaged 写入，供伤害后钩子读取。 */
    healthBefore: number = 0;
    healthAfter: number = 0;
    actualLoss: number = 0;
    targetDied: boolean = false;
    savedFromDeath: boolean = false;
    /** 若被「渎死」持有者自身的一击致死保护拦下，记录触发的那条效果。 */
    savedBy: StatusEffect | null = null;
    quasiMoveTarget: (piece: Piece, target: Piece) => Position;
    repelTarget: (piece: Piece, target: Piece) => Position;

    constructor(
        type: DamageType,
        amount: number,
        source: Piece | null,
        target: Piece,
        isCritical: boolean = false,
        quasiMoveTarget: ((piece: Piece, target: Piece) => Position) | null = null,
        repelTarget: ((piece: Piece, target: Piece) => Position) | null = null
    ) {
        this.type = type;
        this.amount = amount;
        this.source = source;
        this.target = target;
        this.isCritical = isCritical;
        this.quasiMoveTarget = quasiMoveTarget ?? defaultQuasiMoveTargets[type];
        this.repelTarget = repelTarget ?? defaultRepelTargets[type];
    }

    /**
     * 获取计算目标防御力的实际伤害值，即目标扣血量。
     * 计算公式：实际伤害 = 伤害值 * (1/2)^(目标防御力/1000)
     * 若设置了扣血下限，会被裁剪到「不会把生命值压到下限以下」，因此这里返回的
     * 同时也是这一击真正能扣掉的血量（飘字与实际扣血始终一致）。
     */
    get realAmount() {
        let defense = this.target.defense.result;
        if (this.type == DamageType.Magic)  defense /= 2;
        const rawAmount = this.amount * Math.pow(2, -defense / 1000);
        if (this.healthFloorRatio <= 0) return rawAmount;

        const floor = this.target.maxHealth.result * this.healthFloorRatio;
        const maxLoss = Math.max(0, this.target.health - floor);
        return Math.min(rawAmount, maxLoss);
    }

    /**
     * 设置扣血下限：结算后目标生命值不会低于「生命值上限 × ratio」。
     * 目标已经处于下限以下时，这一击不会造成任何伤害。
     */
    withHealthFloor(ratio: number): Damage {
        this.healthFloorRatio = ratio;
        return this;
    }

    public apply() {
        if (this.target === null) return;
        let position = this.target.position;
        this.targetPositionBefore = Position.of(position);
        showEffect(this, this.target.position);
        if (this.target.damaged(this) === true) {
            this.source?.move(position, true);
        } else {
            // 空之隙（方格内部半整数坐标）中的棋子不受任何击退；同时不触发非致死前压进入异常位置。
            if (!this.target.position.isVoidInterior()) {
                let virtualMarker = Piece.virtualPiece(this.target.position);
                this.source ? this.target.move(this.repelTarget(this.source, this.target), true) : null;
                this.source?.move(this.quasiMoveTarget(this.source, virtualMarker), true);
            }
        }
        TriggerManager.trigger(DamageTrigger.event, this);
        runDamageAppliedHooks({
            target: this.target,
            damage: this,
            healthBefore: this.healthBefore,
            healthAfter: this.healthAfter,
            actualLoss: this.actualLoss,
            died: this.targetDied,
            saved: this.savedFromDeath,
        });
        this.target?.draw();
    }
}
