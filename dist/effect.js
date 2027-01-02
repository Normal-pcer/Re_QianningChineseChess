var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var StatusEffect_1;
import { getAttributeModifierById } from "./attributeProvider.js";
import { world } from "./world.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { registerScheduleHandler } from "./schedule.js";
const ROMAN_NUMBER_LIMIT = 25; // 小于等于此数值的等级将使用罗马数字表示
const toRomanNumber = (number) => {
    const HARD_LIMIT = 3999;
    if (number > ROMAN_NUMBER_LIMIT || number > HARD_LIMIT) {
        return number.toString();
    }
    const ones = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
    const tens = ["", "X", "XX", "XXX", "XL", "L", "LX", "LXX", "LXXX", "XC"];
    const hundreds = ["", "C", "CC", "CCC", "CD", "D", "DC", "DCC", "DCCC", "CM"];
    const thousands = ["", "M", "MM", "MMM"];
    return (thousands[Math.floor(number / 1000)] +
        hundreds[Math.floor((number % 1000) / 100)] +
        tens[Math.floor((number % 100) / 10)] +
        ones[Math.floor(number % 10)]);
};
/**
 * 策略类，用于指定状态效果在每一轮进行后都需要进行的操作。
 */
export class TickActionStrategy extends Serializable {
    /** 序列化为纯数据（默认只记录已注册的类型名）。 */
    serializeData() {
        return { kind: this.__registeredType };
    }
}
const tickActionFactories = new Map();
export function registerTickActionFactory(kind, factory) {
    tickActionFactories.set(kind, factory);
}
export function tickActionFromData(data) {
    if (data === null || data === undefined)
        throw new Error("缺少 tickAction 数据");
    const factory = tickActionFactories.get(data.kind);
    if (!factory)
        throw new Error(`未知的持续动作类型：${data.kind}`);
    return factory(data);
}
/** 只拷贝纯 JSON 数据，防止快照冻结活对象上的状态。 */
function clonePlainData(value) {
    if (value === null || typeof value !== "object")
        return value;
    if (Array.isArray(value))
        return value.map((item) => clonePlainData(item));
    const result = {};
    for (const key of Object.keys(value)) {
        result[key] = clonePlainData(value[key]);
    }
    return result;
}
const levelDescriptionFactories = new Map();
export function registerLevelDescriptionFactory(id, factory) {
    levelDescriptionFactories.set(id, factory);
}
let StatusEffect = StatusEffect_1 = class StatusEffect extends Serializable {
    name = "";
    id = "";
    /** 平时展示的简化文字。 */
    description = "";
    /**
     * 单击效果时展示的完整描述。
     * 为 null 时不展示额外文本框——大多数状态效果都属于这种情况。
     */
    fullDescription = null;
    /**
     * 状态效果的等级。
     * 如果为空，表示不应用等级机制。
     * 部分效果会在持续期间改变等级，此时描述应通过 setLevelDescriptionFactory 提供。
     */
    level = null;
    /**
     * 所有相关属性修改器的 ID。
     */
    relatedModifierIds = [];
    /**
     * 状态效果的过期时间。请使用 getter 和 setter 操作。
     */
    expire_ = Infinity;
    /**
     * 当前状态效果是否启用。
     */
    enabled = true;
    /**
     * 是否为负面效果。
     */
    negative = false;
    /**
     * 是否展示等级。
     * 如果 level 为 null，忽略此字段。
     */
    showLevel = true;
    /**
     * 每一轮结束后希望执行的动作。
     * 将会调用 action 方法。
     */
    tickAction = null;
    /**
     * 按等级生成描述的策略 id（见 registerLevelDescriptionFactory）。
     * 为 null 时，描述在构造后不再改变。
     */
    descriptionFactoryId = null;
    /**
     * 机制私有的纯数据状态。只允许放可 JSON 序列化的纯数据，
     * 会随快照一起保存与还原。
     */
    extra = null;
    /**
     * 构造一个状态效果（StatusEffect）。
     *
     * @param name - 状态效果的名称。
     * @param id - 状态效果的标识符。
     * @param description - 状态效果的描述。
     * @param relatedModifiers - 与该状态效果相关的属性修改器。这些修改器将会根据状态效果本身的状态自动启用或禁用。
     * @param level - 状态效果的等级。如果为 null，将不会应用等级机制。
     * @param expire - 状态效果的到期时间。如果为 null，将会自动推断到期时间。即使用相关属性修改器的最小到期时间。
     * @param expireOffset - 到期时间偏移量。如果为数字，将会在当前时间之后经过 expire - offset 回合后过期；如果为 null，expire 参数直接作为过期回合号，与当前时间无关。
     * @param fullDescription - 单击效果时展示的完整描述。为 null 时不展示额外文本框。
     */
    constructor(name, id, description = "", relatedModifiers = [], level = null, expire = null, expireOffset = -1, fullDescription = null) {
        super();
        this.name = name;
        this.id = id;
        this.description = description;
        this.fullDescription = fullDescription;
        this.relatedModifierIds = relatedModifiers.map((modifier) => modifier.id);
        if (expire === null) {
            // 自动推断过期时间
            let minExpire = Math.min(...relatedModifiers.map((modifier) => modifier.expire));
            this.expire = minExpire;
            relatedModifiers.forEach((modifier) => {
                modifier.expire = this.expire;
            });
        }
        else {
            if (expireOffset === null)
                this.expire = expire;
            else
                this.expire = world.round + expire + expireOffset;
        }
        this.level = level;
        if (this.expire !== Infinity) {
            relatedModifiers.forEach((modifier) => {
                modifier.expire = this.expire;
            });
        }
    }
    get expire() {
        return this.expire_;
    }
    /**
     * 设置过期时间。
     * 将会改变所有相关属性修改器的过期时间。
     */
    set expire(value) {
        this.expire_ = value;
        this.relatedModifiers.forEach((modifier) => {
            modifier.expire = value;
        });
    }
    /**
     * 获取所有相关的属性修改器。
     */
    get relatedModifiers() {
        return this.relatedModifierIds.map((id) => {
            return getAttributeModifierById(id);
        });
    }
    /**
     * 在效果持续期间追加一个关联修饰器（如按轮累计的防御加成）。
     * 追加后会随效果一起启用、禁用与序列化；效果有期限时同步该期限。
     */
    addRelatedModifier(modifier) {
        if (!this.relatedModifierIds.includes(modifier.id)) {
            this.relatedModifierIds.push(modifier.id);
        }
        if (this.expire !== Infinity) {
            modifier.expire = this.expire;
        }
    }
    /**
     * 获取效果的显示名称。
     * @returns - 显示名称。类似 {name}{level} 的形式，其中 level 用罗马数字显示或为空。
     */
    displayName() {
        if (this.level === null || !this.showLevel) {
            return this.name; // 不展示等级
        }
        let roman = toRomanNumber(this.level);
        return this.name + roman;
    }
    /**
     * 获取效果是否可用。
     */
    get available() {
        return this.enabled && world.round <= this.expire;
    }
    /**
     * 启用一个状态效果。
     * 将会一并启用关联的修改器。
     */
    enable() {
        this.enabled = true;
        this.relatedModifiers.forEach((modifier) => {
            modifier.enable();
        });
        return this;
    }
    /**
     * 禁用一个状态效果。
     * 将会禁用关联的修改器。
     */
    disable() {
        this.enabled = false;
        this.relatedModifiers.forEach((modifier) => {
            modifier.disable();
        });
        return this;
    }
    /**
     * 将一个状态效果设置为负面。
     * 将会影响渲染方式。
     */
    setNegative() {
        this.negative = true;
        return this;
    }
    isNegative() {
        return this.negative;
    }
    setTickAction(strategy) {
        this.tickAction = strategy;
    }
    /**
     * 设置状态效果，不渲染它的等级信息。
     */
    setHideLevel() {
        this.showLevel = false;
        return this;
    }
    /**
     * 设置按等级生成描述文字的策略，并立即按当前等级刷新一次描述。
     * 用于等级会在持续期间变化的效果（例如「决意流搏」）。
     */
    setLevelDescriptionFactory(id, factory) {
        registerLevelDescriptionFactory(id, factory);
        this.descriptionFactoryId = id;
        this.refreshDescription();
        return this;
    }
    /**
     * 改变状态效果的等级，并按需刷新描述文字。
     * 不会改变持续时间，也不影响已关联的属性修改器数值。
     */
    setLevel(level) {
        this.level = level;
        this.refreshDescription();
        return this;
    }
    /** 按当前等级重新生成描述文字。 */
    refreshDescription() {
        if (this.descriptionFactoryId === null || this.level === null)
            return;
        const factory = levelDescriptionFactories.get(this.descriptionFactoryId);
        if (factory === undefined)
            return;
        const texts = factory(this.level);
        this.description = texts.description;
        this.fullDescription = texts.fullDescription;
    }
    runContinuedAction(target) {
        if (!this.available) {
            return; // 剔除不可用的效果
        }
        if (this.tickAction !== null) {
            this.tickAction.action(target, this);
        }
    }
    /** 导出为纯数据快照。 */
    toData() {
        return {
            name: this.name,
            id: this.id,
            description: this.description,
            fullDescription: this.fullDescription,
            level: this.level,
            expire: this.expire_ === Infinity ? null : this.expire_,
            enabled: this.enabled,
            negative: this.negative,
            showLevel: this.showLevel,
            relatedModifierIds: this.relatedModifierIds.slice(),
            tickAction: this.tickAction === null ? null : this.tickAction.serializeData(),
            descriptionFactoryId: this.descriptionFactoryId,
            ...(this.extra === null || this.extra === undefined
                ? {}
                : { extra: clonePlainData(this.extra) }),
        };
    }
    /**
     * 从纯数据还原。不经过构造函数：不读取回合、不改写修饰器的过期时间。
     * 相关修饰器由调用方先行还原到当前世界的修饰器表中。
     */
    static fromData(data) {
        const effect = Object.create(StatusEffect_1.prototype);
        const raw = effect;
        raw.name = data.name;
        raw.id = data.id;
        raw.description = data.description;
        raw.fullDescription = data.fullDescription;
        raw.level = data.level;
        raw.relatedModifierIds = data.relatedModifierIds.slice();
        raw.expire_ = data.expire === null || data.expire === undefined ? Infinity : data.expire;
        raw.enabled = data.enabled;
        raw.negative = data.negative;
        raw.showLevel = data.showLevel;
        raw.tickAction = data.tickAction === null || data.tickAction === undefined
            ? null
            : tickActionFromData(data.tickAction);
        raw.descriptionFactoryId = data.descriptionFactoryId ?? null;
        raw.extra =
            data.extra === null || data.extra === undefined ? null : clonePlainData(data.extra);
        return effect;
    }
    /**
     * 旧版通用反序列化钩子保留：Infinity（永不过期）被 JSON 编成 null 时补回去。
     */
    afterRevive() {
        if (this.expire_ === null || this.expire_ === undefined)
            this.expire_ = Infinity;
    }
};
StatusEffect = StatusEffect_1 = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [String, String, String, Array, Object, Object, Object, Object])
], StatusEffect);
export { StatusEffect };
/**
 * 计划表「重新施加低等级效果」的处理器。
 * 原先是 pushEffects 里塞进计划表的闭包，现在只存纯数据，由这里解释执行。
 */
registerScheduleHandler("reapplyEffect", (payload) => {
    const piece = world.pieces.find((item) => item.id === payload.pieceId);
    if (!piece)
        return;
    const effect = StatusEffect.fromData(payload.effect);
    if (world.round > effect.expire)
        return;
    effect.enable();
    piece.pushEffects(effect);
});
//# sourceMappingURL=effect.js.map