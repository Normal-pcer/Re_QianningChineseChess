import { DefaultMovingBehaviors } from "./defaultMovingBehaviors.js";
import { isHalfIntegerValue, Position } from "./position.js";
import {
    runAfterPieceMoveHooks,
    runExtraAttackTargets,
    runExtraMoveDestinations,
} from "./ruleHooks.js";
import { onPieceClick } from "./selection.js";
import { emitGameOver } from "./turnEvents.js";
import { defaultPieceConfigs, PieceConfig } from "./defaultPieceConfig.js";
import { Damage } from "./damage.js";
import { DamageType } from "./damageType.js";
import { Team } from "./team.js";
import { AttributeProvider, NumberAttributeProvider } from "./attributeProvider.js";
import { StatusEffect } from "./effect.js";
import { schedule } from "./schedule.js";
import { fixedRandom } from "./random.js";
import { round } from "./round.js";
import { pieces, setPiecesList, world } from "./world.js";
import { PieceMovingStrategy, DefaultPieceMovingStrategy, PieceAttackingStrategy, DefaultPieceAttackingStrategy, PieceActionStrategy, DefaultPieceActionStrategy } from "./pieceStrategy.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { descriptionPanel } from "./descriptionPanel.js";
import { runPreDamageHooks } from "./damageEvents.js";
import { renderPieceGlimmers } from "./pieceGlimmer.js";
import { renderBlightField } from "./blightField.js";

/**
 * 伤害浮动范围。伤害浮动在暴击之后结算，会影响Damage对象的amount属性。
 * 0.02表示伤害浮动会造成原始伤害的98%到102%。
 */
export const damageFloatLimit = 0.02;

export { pieces };

export function modifyPieces(newList: Piece[]) {
    setPiecesList(newList);
}

/** 按稳定 id 查找当前世界里的棋子。 */
export function findPieceById(id: string | null): Piece | null {
    if (id === null) return null;
    return pieces.find((piece) => piece.id === id) ?? null;
}

/**
 * 用来确定棋子被点击时应该执行什么动作。
 */
abstract class ClickListenerStrategy extends Serializable {
    abstract onClick(piece: Piece, ev: MouseEvent): void;
}

class Piece {
    /**
     * 棋子的稳定标识（通常沿用其 HTML 元素的 id）。
     * 快照与触发器都用它来引用棋子，而不是互相持有对象引用。
     */
    id: string;
    /**
     * 棋子的阵营，为Team枚举值(team.ts)中的一个。
     * Team.Red表示红方，Team.Black表示黑方，Team.None表示无阵营（仅用于特殊棋子）。
     */
    team: string;
    /**
     * 棋子的类型，为PieceType枚举值(当前文件下方)中的一个。
     * 例如：PieceType.Horse表示「马」
     */
    type: string;
    /**
     * 棋子所处的位置，为Position对象(position.ts)。
     */
    position: Position;
    /**
     * 棋子的HTML元素，为HTMLElement对象，可以为空。
     * 如果为空时，包括点击事件在内的一些交互功能将不可用。
     */
    htmlElement: HTMLElement | null;
    /**
     * 棋子的HTML元素的ID，为字符串，可以为空。
     * 仅在一些不能存储HTMLElement对象的场合使用。
     */
    htmlElementId: string | null;

    /**
     * 棋子的生命值。
     *
     * TODO: 更改为Getter和Setter，用于防止溢出、增加生命值上限时自动提升等。
     */
    health: number = 0;
    /**
     * 棋子是否已经死亡
     */
    dead: boolean = false;

    /**
     * 棋子的最大生命值，为一个数值提供器(attributeProvider.ts)。
     */
    maxHealth: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的攻击力，为一个数值提供器(attributeProvider.ts)。
     */
    attackDamage: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的防御力，为一个数值提供器(attributeProvider.ts)。
     * 防御力会降低棋子受到的伤害，计算方式见damage.ts。
     */
    defense: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的暴击率，为一个数值提供器(attributeProvider.ts)。
     * 暴击率表示棋子攻击时暴击的概率。1表示一定暴击，0表示不可能暴击。
     */
    criticalRate: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的暴击伤害倍率，为一个数值提供器(attributeProvider.ts)。
     * 暴击伤害倍率表示棋子暴击时伤害的加成。0表示暴击伤害等于普通伤害，1表示暴击伤害是普通伤害的两倍。
     * 暴击增伤在攻击力之后结算。
     */
    criticalDamage: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的重量，为一个数值提供器(attributeProvider.ts)。
     * 重量会影响棋子被击退的行为。重量高的棋子有更高的概率减免击退，见defaultDamageBehavior.ts。
     * 重量**不会**影响棋子的主动移动。
     */
    weight: NumberAttributeProvider = new NumberAttributeProvider(0);
    /**
     * 棋子的伤害类型，为DamageType枚举值(damageType.ts)中的一个。
     * 伤害类型会影响棋子攻击时的自身移动和击退。
     */
    damageType: DamageType = DamageType.None;

    /**
     * 一个属性提供器，返回值为一个回调函数，用于获取棋子可能移动到的位置。
     */
    movingDestinationsCallbackProvider: AttributeProvider<PieceMovingStrategy>;
    /**
     * 一个属性提供器，返回值为一个回调函数，用于获取棋子可能攻击到的棋子。
     */
    attackingTargetsCallback: AttributeProvider<PieceAttackingStrategy>;
    /**
     * 一个属性提供器，返回值为一个回调函数，用于执行棋子的攻击动作。
     * 回调函数的返回值表示攻击成功与否。攻击失败的原因可能是攻击目标不是敌方棋子等。
     */
    attackActionCallbackProvider: AttributeProvider<PieceActionStrategy>;

    /**
     * 棋子的点击事件监听器，为回调函数，可以为空。
     */
    clickListener: null | ClickListenerStrategy = null;
    /**
     * 棋子的状态效果列表。
     */
    statusEffects: StatusEffect[] = [];

    constructor(
        team: string,
        type: string,
        position: Position,
        htmlElement: HTMLElement | null,
        config: PieceConfig | null = null
    ) {
        this.team = team;
        this.type = type;
        this.position = position;
        this.htmlElement = htmlElement;
        this.htmlElementId = htmlElement?.id ?? null;
        this.id = htmlElement?.id ?? "";

        // 根据棋子类型获取默认初始数值
        config = config ?? defaultPieceConfigs[this.type];
        if (config) {
            this.attackDamage = new NumberAttributeProvider(config.attackDamage);
            this.defense = new NumberAttributeProvider(config.defense);
            this.criticalRate = new NumberAttributeProvider(config.criticalChance);
            this.criticalDamage = new NumberAttributeProvider(config.criticalDamage);
            this.damageType = config.damageType;
            this.maxHealth = new NumberAttributeProvider(config.maxHealth);
            this.health = this.maxHealth.result;
            this.weight = new NumberAttributeProvider(config.weight);
        }

        // 初始化回调函数提供器
        this.movingDestinationsCallbackProvider = new AttributeProvider(
            new DefaultPieceMovingStrategy()
        );
        this.attackingTargetsCallback = new AttributeProvider(
            new DefaultPieceAttackingStrategy()
        );
        this.attackActionCallbackProvider = new AttributeProvider(
            new DefaultPieceActionStrategy()
        );
    }

    /**
     * 选中或取消选中棋子。
     * 如果棋子的htmlElement为空，则不执行任何操作。
     */
    toggleSelected() {
        if (!this.htmlElement) return;
        if (this.htmlElement.classList.contains("selected-piece")) {
            this.htmlElement.classList.remove("selected-piece");
        } else {
            const selected = document.getElementsByClassName("selected-piece");
            if (selected != undefined)
                for (let index = 0; index < selected.length; index++) {
                    selected[index].classList.remove("selected-piece");
                }
            this.htmlElement.classList.add("selected-piece");
        }
    }

    /**
     * 初始化棋子。会将棋子绑定到对应的html元素上，并添加点击事件监听器和血条。
     */
    init() {
        if (!this.htmlElement) {
            if (!this.htmlElementId) return;
            this.htmlElement = document.getElementById(this.htmlElementId);
            if (!this.htmlElement) return;
        }
        this.clickListener = new DefaultClickListenerStrategy();
        // 用 onclick 属性而不是 addEventListener：赋值会覆盖旧监听器，
        // 而且点击时按元素 id 去当前世界里找棋子，世界整体替换后不会操作到旧棋子。
        this.htmlElement.onclick = (ev: MouseEvent) => {
            const live = findPieceById(this.htmlElementId) ?? this;
            live.clickListener?.onClick?.(live, ev);
        };

        // 创建血条（如果没有）
        if (!this.htmlElement.querySelector(".health-bar")) {
            this.htmlElement.innerHTML += `<svg viewBox="0 0 200 200" width="100%" height="100%">
        <path
            d="M 100,10 A 90,90 0 1,1 10,100"
            fill="none"
            stroke="black"
            stroke-width="4"
            class="health-bar"
        />
        <path
            class="decreasing-bar",
            fill="none"
            stroke="black"
            stroke-width="4"
            d=""
        >
        </svg>`;
            this.htmlElement.querySelector(".health-bar")?.setAttribute("stroke", this.team);
            this.htmlElement.querySelector(".decreasing-bar")?.setAttribute("stroke", this.team);
        }
        this.draw();
    }

    /**
     * 绘制棋子的生命值部分。
     * 正常绘制模式和“伤害展现模式”共用逻辑。
     * 
     * @param health 棋子扣除之后的生命值。
     * @param decreasing 本次扣除的生命值大小。
     */
    drawHealthBar(health: number, decreasing: number) {
        if (!this.htmlElement) return;

        let healthProp = health / this.maxHealth.result;
        if (healthProp >= 1) healthProp = 0.99999; // 防止血条消失
        const arc = healthProp * 2 * Math.PI;
        const sin = Math.sin(arc);
        const cos = Math.cos(arc);
        const y = 100 - 90 * cos;
        const x = 100 + 90 * sin;
        const largeArcFlag = arc > Math.PI ? 1 : 0;
        const d = `M 100,10 A 90,90 0 ${largeArcFlag},1 ${x},${y}`;
        this.htmlElement.querySelector(".health-bar")?.setAttribute("d", d);

        // 在原位置接续上新的弧
        if (decreasing === 0) {
            const decreasingBar = this.htmlElement.querySelector(".decreasing-bar");
            decreasingBar?.setAttribute("d", "");
            decreasingBar?.classList.remove("blink");
            return;
        }
        const decProp = decreasing / this.maxHealth.result;
        const arc2 = decProp * 2 * Math.PI;
        const sin2 = Math.sin(arc + arc2);
        const cos2 = Math.cos(arc + arc2);
        const y2 = 100 - 90 * cos2;
        const x2 = 100 + 90 * sin2;
        const largeArcFlag2 = arc2 > Math.PI ? 1 : 0;
        const d2 = `M ${x},${y} A 90,90 0 ${largeArcFlag2},1 ${x2},${y2}`;
        const decreasingBar = this.htmlElement.querySelector(".decreasing-bar");
        decreasingBar?.setAttribute("d", d2);
        decreasingBar?.classList.add("blink");
    }

    /**
     * 绘制棋子。将会更新棋子html元素的位置和一些状态。
     * 如果棋子死亡或者htmlElement为空，则不执行任何操作。
     *
     * 具体流程：
     * - 移动到正确的位置。
     * - 更新血条。将会用一个圆心角不等的圆弧来表示生命值的比例。
     * - 检查是否有状态效果，并添加对应类名。
     *
     * TODO 拆分不同流程至不同函数
     */
    draw() {
        // 「凋零」场地特效画在所有棋子下方，按当前全部棋子的状态重绘。
        renderBlightField(pieces);
        if (this.dead || !this.htmlElement) return;
        else this.htmlElement.style.display = "flex";
        // 计算位置
        this.htmlElement.style.left = this.position.getScreenPos()[0] + "px";
        this.htmlElement.style.top = this.position.getScreenPos()[1] + "px";
        // 计算、刷新血条
        this.drawHealthBar(this.health, 0);
        
        // 检查是否有有效的状态效果
        this.statusEffects = this.statusEffects.filter((effect) => effect.available);
        // 效果过期或被移除时，自动收起对应的完整描述。
        descriptionPanel.refresh();
        // 浮光效果：正/负面普通效果与特殊效果各自独立叠加，统一在 pieceGlimmer.ts 里按效果归类。
        renderPieceGlimmers(this);

        // 清理旧版单层金边 / 红边类名（已由浮光效果取代）。
        this.htmlElement.classList.remove("has-effect");
        this.htmlElement.classList.remove("has-negative-effect");
    }

    /**
     * 添加状态效果。
     * 将会自动处理相同效果的覆盖问题。具体来讲，id相同的效果被视为相同效果，应用以下逻辑：
     * - 如果效果等级相同，或不应用等级机制（即level为空），则效果过期时间取最大值，即刷新时间
     * - 如果效果等级不同，则高等级效果会替代低等级。特别地，如果低等级效果更晚过期，则在高等级效果过期后重新应用。
     * 同时，这种情况下，会自动禁用被替代效果及其关联的修饰符。
     * 特别地，「不可用」的效果将被忽略。
     */
    pushEffects(...effects: StatusEffect[]) {
        for (let i = 0; i < effects.length; i++) {
            const effect = effects[i];
            if (!effect.available) return; // 忽略不可用效果
            const exist = this.statusEffects.find((e) => e.id == effect.id);
            if (!exist) {
                this.statusEffects.push(effect);
            } else {
                if (exist.level === effect.level || effect.level === null || exist.level === null) {
                    exist.expire = Math.max(exist.expire, effect.expire);
                    effect.disable();
                } else {
                    const higherLevel = exist.level > effect.level ? exist : effect;
                    const lowerLevel = exist.level > effect.level ? effect : exist;
                    lowerLevel.disable(); // 临时禁用已经存在的效果
                    this.statusEffects.splice(this.statusEffects.indexOf(exist), 1);
                    this.statusEffects.push(higherLevel);
                    this.statusEffects[this.statusEffects.length - 1].enable(); // 启用新的效果
                    // 解释上述操作的原因
                    // 如果原先的效果更强，则会被移除、重新加入和启用，新效果则被禁用。
                    // 如果新的效果更强，原效果被禁用和移除，新效果被加入和启用。
                    // 如果不进行这样的操作，原效果关联的修饰符会持续启用，导致效果实际上会叠加

                    if (lowerLevel.expire > higherLevel.expire) {  // 计划重新启用
                        schedule(
                            "reapplyEffect",
                            { pieceId: this.id, effect: lowerLevel.toData() },
                            higherLevel.expire + 1
                        );
                    }
                }
            }
        }
        this.draw();
    }

    /**
     * 显式清理各属性乘区里已失效或已过期的修饰器。
     * 规则层每回合调用一次；读取 result 时不再顺手改数组。
     */
    pruneModifiers() {
        const providers: any[] = [
            this.maxHealth,
            this.attackDamage,
            this.defense,
            this.criticalRate,
            this.criticalDamage,
            this.weight,
            this.movingDestinationsCallbackProvider,
            this.attackingTargetsCallback,
            this.attackActionCallbackProvider,
        ];
        for (const provider of providers) {
            for (const area of provider.multiplicationAreas) {
                area.prune();
            }
        }
    }

    /**
     * 移动到指定位置，并自动重绘以更新位置。
     * @param forced 是否为击退、追击等被动位移（被动位移不会触发依赖主动走子的投送效果）。
     * @returns 是否移动成功。失败的原因可能为目标位置已经有棋子。
     */
    move(targetPosition: Position, forced: boolean = false) {
        if (this.dead) return false;
        let target: Position;
        if (isHalfIntegerValue(targetPosition.x) && isHalfIntegerValue(targetPosition.y)) {
            if (
                targetPosition.x < 0.5 ||
                targetPosition.x > 7.5 ||
                targetPosition.y < 0.5 ||
                targetPosition.y > 8.5
            ) {
                return false;
            }
            target = new Position(targetPosition.x, targetPosition.y, true);
        } else {
            target = targetPosition.integerGrid();
            if (target.x < 0 || target.x > 8 || target.y < 0 || target.y > 9) return false;
        }
        if (target.owner !== null) return false;
        const fromPosition = Position.of(this.position);
        this.position = target;
        runAfterPieceMoveHooks(this, fromPosition, forced);
        this.draw();
        return true;
    }

    /**
     * 「模拟」对一个棋子进行攻击，并返回伤害对象。
     * 该操作仅有数值上的计算，不会造成实际影响。
     * @param targetPiece 被攻击的棋子。必须提供，用于构造伤害对象，和用于生成随机值。
     * @returns 本次攻击的伤害对象。
     */
    SimulateAttack(targetPiece: Piece) {
        let damageAmount = this.attackDamage.result;
        const isCritical =
            fixedRandom(
                "criticalCheck",
                round,
                this.position.toString(),
                targetPiece.position.toString()
            ) < this.criticalRate.result;
        if (isCritical) damageAmount *= this.criticalDamage.result + 1;
        const float =
            fixedRandom(
                "damageFloat",
                round,
                this.position.toString(),
                targetPiece.position.toString()
            ) *
                damageFloatLimit *
                2 +
            (1 - damageFloatLimit);
        const damageObject = new Damage(
            this.damageType,
            damageAmount * float,
            this,
            targetPiece,
            isCritical
        );
        return damageObject;
    }

    /**
     * 转化为伤害展现模式。
     * 在选中棋子、即将攻击时，将可攻击的棋子切换为此模式，向玩家可视化地展示伤害大小。
     * 即显示这个棋子经过攻击后的生命值。
     * 
     * 具体地，将会计算出棋子经过攻击后的生命值，然后进行以下渲染：
     * - 将生命条减损为新的生命值。
     * - 使用透明度较低的弧闪烁效果，来展示扣除的生命值部分。
     */
    damageFrame(damage: Damage) {
        let amount = damage.realAmount;
        let newHealth = this.health - amount;

        if (newHealth <= 0) {
            amount = this.health;
            newHealth = 0;
        }

        this.drawHealthBar(newHealth, amount);
    }

    /**
     * 退出伤害展现模式。
     */
    exitDamageFrame() {
        this.drawHealthBar(this.health, 0);
    }

    /**
     * 攻击一个目标棋子。
     * 将会获取棋子的「攻击行为」回调参数并调用，并返回其返回值。
     * @returns 回调参数的返回值。应当表示是否攻击成功。
     */
    attack(targetPiece: Piece) {
        return this.attackActionCallbackProvider.result.attack(this, targetPiece);
    }

    /**
     * 被摧毁/杀死。
     * 这不会移除棋子，而是将其设为无效，移至无效位置，并隐藏其HTML元素。
     */
    destroyed() {
        if (this.htmlElement) {
            this.htmlElement.style.display = "none"; // 隐藏棋子
        }
        this.position = new Position(-10, -10, true);
        this.dead = true;
        renderBlightField(pieces);

        // 胜负判定交给各个入口页面处理（多人对战显示胜者，人机对战停止 AI 行动）
        if (this.type === PieceType.Master) emitGameOver(Team.enemy(this.team));
    }

    /**
     * 受到一次伤害。
     * 将会自动计算生命值，若生命值小于等于0，则自动调用死亡方法。
     * @param damage 伤害对象。如果为null，则表示受到无伤害。
     * @returns 伤害是否「致命」，即导致棋子死亡。
     */
    damaged(damage: Damage | null = null) {
        if (damage === null) return;
        const realAmount = damage.realAmount; // 1000 防御伤害减半
        const healthBefore = this.health;
        let healthAfter = healthBefore - realAmount;
        let saved = false;
        if (healthAfter <= 0) {
            const intercepted = runPreDamageHooks({
                target: this,
                damage,
                amount: realAmount,
                healthBefore,
            });
            if (intercepted !== null) {
                healthAfter = intercepted.healthAfter;
                saved = true;
            }
        }
        this.health = healthAfter;
        const died = this.health <= 0;
        if (died) this.destroyed();
        damage.healthBefore = healthBefore;
        damage.healthAfter = this.health;
        damage.actualLoss = Math.max(0, healthBefore - this.health);
        damage.targetDied = died;
        damage.savedFromDeath = saved;
        return died;
    }

    /**
     * 创建一个虚拟棋子。
     * 虚拟棋子没有阵营、类型、HTML元素等属性，仅作占位用途。
     * @param piecePosition
     * @returns 新的棋子对象
     */
    static virtualPiece(piecePosition: Position) {
        return new Piece(Team.None, PieceType.None, piecePosition, null);
    }

    /**
     * 加入到棋子列表中。
     * 如果棋子已经存在，则不会重复添加。
     */
    join() {
        if (!pieces.includes(this)) pieces.push(this);
    }

    /**
     * 是否被选中。
     * 如果棋子没有HTML元素，则永远返回false。
     */
    get selected() {
        if (!this.htmlElement) return false;
        return this.htmlElement.classList.contains("selected-piece");
    }

    /**
     * 设置是否被选中。
     * 如果棋子没有HTML元素，则不会做任何操作。
     */
    set selected(value) {
        if (!this.htmlElement) return;
        if (value) {
            this.htmlElement.classList.add("selected-piece");
        } else {
            this.htmlElement.classList.remove("selected-piece");
        }
    }

    /**
     * 获取棋子可能的移动目标位置。
     * 将会获取棋子的「移动行为」回调参数并调用，并返回其返回值。
     */
    get destinations() {
        const base = this.movingDestinationsCallbackProvider.result.getPosition(this);
        const extra = runExtraMoveDestinations(this);
        if (extra.length === 0) return base.map((pos) => new Position(pos.x, pos.y, true));
        const seen = new Set<string>();
        const out: Position[] = [];
        for (const pos of [...base, ...extra]) {
            const key = `${pos.x},${pos.y}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(new Position(pos.x, pos.y, true));
        }
        return out;
    }

    /**
     * 获取棋子可能的攻击目标位置。
     * 将会获取棋子的「攻击行为」回调参数并调用，并返回其返回值。
     */
    get attackTargets() {
        const base = this.attackingTargetsCallback.result.getPosition(this);
        const extra = runExtraAttackTargets(this);
        if (extra.length === 0) return base.map((pos) => new Position(pos.x, pos.y, true));
        const seen = new Set<string>();
        const out: Position[] = [];
        for (const pos of [...base, ...extra]) {
            const key = `${pos.x},${pos.y}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(new Position(pos.x, pos.y, true));
        }
        return out;
    }
}

/**
 * 棋子类型。
 * TODO: 重构成typescript的enum类型
 */
class PieceType {
    static Master = "master";
    static Guard = "guard";
    static Elephant = "elephant";
    static Horse = "horse";
    static Chariot = "chariot";
    static Gun = "gun";
    static Pawn = "pawn";
    static None = "none";
}

export { Piece, PieceType };

/* ------------------------------ 额外棋子（浴火复苏可超过原上限） ------------------------------ */

const PIECE_DISPLAY_NAMES: { [team: string]: { [type: string]: string } } = {
    [Team.Red]: {
        [PieceType.Master]: "帥",
        [PieceType.Guard]: "仕",
        [PieceType.Elephant]: "相",
        [PieceType.Horse]: "馬",
        [PieceType.Chariot]: "車",
        [PieceType.Gun]: "砲",
        [PieceType.Pawn]: "兵",
    },
    [Team.Black]: {
        [PieceType.Master]: "将",
        [PieceType.Guard]: "士",
        [PieceType.Elephant]: "象",
        [PieceType.Horse]: "馬",
        [PieceType.Chariot]: "車",
        [PieceType.Gun]: "炮",
        [PieceType.Pawn]: "卒",
    },
};

/**
 * 取得或补建一个棋子的 HTML 元素。
 * 标准 32 个棋子在页面里已有元素；浴火生成额外棋子（或读档遇到额外棋子）时动态补建。
 */
export function ensurePieceElement(id: string, team: string, type: string): HTMLElement | null {
    if (typeof document === "undefined") return null;
    const existing = document.getElementById(id);
    if (existing) return existing;
    const element = document.createElement("div");
    element.id = id;
    element.className = `${team}-piece ${team}-${type} piece`;
    const label = PIECE_DISPLAY_NAMES[team]?.[type] ?? "";
    element.innerHTML = `<span class="piece-name">${label}</span>`;
    const container = document.getElementById(`${team}-pieces`);
    if (container) container.appendChild(element);
    else document.body?.appendChild(element);
    return element;
}

/**
 * 在棋盘上生成一个新的棋子（用于「浴火复苏可以超过棋子上限」）。
 * 会动态分配稳定 id（如 red-horse3）并创建对应元素。
 */
export function spawnPiece(team: string, type: string, position: Position): Piece {
    let suffix = 1;
    let id = `${team}-${type}${suffix}`;
    // 只按当前棋子表判重：无头测试的假 DOM 会对任意 id 自动造元素。
    while (pieces.some((piece) => piece.id === id)) {
        suffix++;
        id = `${team}-${type}${suffix}`;
    }
    const element = ensurePieceElement(id, team, type);
    const piece = new Piece(team, type, new Position(position.x, position.y, true), element);
    piece.htmlElementId = id;
    if (element !== null) piece.init();
    piece.join();
    piece.draw();
    return piece;
}

/**
 * 获取指定阵营的将或者帅。
 * @param team 阵营
 * @returns 获取到的棋子。如果没有找到，则返回null。
 */
export function getTeamMaster(team: Team) {
    return pieces.find((piece) => piece.team === team && piece.type === PieceType.Master) ?? null;
}

/**
 * 默认的点击监听器。
 */
@TypeRegistry.register()
class DefaultClickListenerStrategy extends ClickListenerStrategy {
    onClick(piece: Piece, event: MouseEvent): void {
        if (onPieceClick(piece)) event.stopPropagation();
    };
}