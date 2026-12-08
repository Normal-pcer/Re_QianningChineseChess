var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var Save_1;
import { pieces } from "./piece.js";
import { newRound, round, setRound } from "./round.js";
import { getPlayerFromTeam, mergePlayerFromTeam, Team } from "./team.js";
import { deepCopy, deepMerge } from "./utils.js";
import { getCallback, getCallbackRegistryKey } from "./callbackRegister.js";
import { TriggerManager } from "./trigger.js";
import { schedules } from "./schedule.js";
import { Serializable, TypeRegistry } from "./serialize.js";
import { getLastTickedRound, setLastTickedRound } from "./lifeMark.js";
import { getAttributeModifierById } from "./attributeProvider.js";
const saves = [];
/**
 * 按存档整体还原「状态效果」与「属性修饰器」。
 *
 * deepMerge 是按数组下标合并的：只要某个状态效果（例如初始之护）在存档之后过期并被移除，
 * 后面所有效果的下标就会整体前移，合并时会把 A 的效果套到 B 身上。
 * 生之印是长期存在的效果，一旦串位，「哪个棋子带几枚印」就全乱了，所以这里不合并、直接重建。
 */
function restoreProvider(live, saved) {
    if (!live || !saved || !Array.isArray(saved.multiplicationAreas))
        return;
    saved.multiplicationAreas.forEach((savedArea, index) => {
        const area = live.area(index); // NumberAttributeProvider 会自动补齐乘区
        if (!area)
            return;
        area.base = savedArea.base;
        const restored = [];
        (savedArea.modifiers ?? []).forEach((entry) => {
            if (entry === null || entry === undefined)
                return;
            // 修饰器是全局表里的单例（StatusEffect 通过 id 查表），优先复用已有对象。
            const existing = typeof entry.id === "number" ? getAttributeModifierById(entry.id) : undefined;
            if (!existing) {
                restored.push(entry);
                return;
            }
            existing.amount = entry.amount;
            existing.expire = entry.expire;
            existing.enabled = entry.enabled;
            existing.clearOnExpire = entry.clearOnExpire;
            existing.clearOnDisable = entry.clearOnDisable;
            restored.push(existing);
        });
        area.modifiers = restored;
    });
}
function restorePieceSnapshot(live, saved) {
    live.statusEffects = deepCopy(saved.statusEffects);
    const providers = [
        [live.attackDamage, saved.attackDamage],
        [live.defense, saved.defense],
        [live.criticalRate, saved.criticalRate],
        [live.criticalDamage, saved.criticalDamage],
        [live.maxHealth, saved.maxHealth],
        [live.weight, saved.weight],
    ];
    providers.forEach(([target, source]) => restoreProvider(target, source));
}
let Save = Save_1 = class Save extends Serializable {
    pieces = [];
    players = {};
    round = 0;
    triggers = [];
    schedules = [];
    /**
     * 最后一个已经处理过「生之印」的回合。
     * 悔棋 / 读档回到触发回合时要靠它判断是否已经结算过，避免重复赋予与复苏。
     */
    lastTickedRound = -Infinity;
    constructor(pieces, players, round, triggers, schedules) {
        super();
        this.pieces = deepCopy(pieces);
        this.players = deepCopy(players);
        this.round = round;
        this.triggers = deepCopy(triggers);
        this.schedules = deepCopy(schedules);
        this.lastTickedRound = getLastTickedRound();
    }
    /**
     * 将存档转换为 JSON 字符串。
     * 这个过程可以通过 parse 方法无损复原。
     */
    stringify() {
        let str = JSON.stringify(this, (key, value) => {
            if (value instanceof Serializable) {
                return value.serialize();
            }
            if (typeof value === "function") {
                let registryKey = getCallbackRegistryKey(value);
                if (registryKey) {
                    return "<REGISTERED FUNCTION>" + registryKey;
                }
                console.warn("未注册的函数：" + value.name);
                return "<STRINGIFIED FUNCTION>" + value.toString();
            }
            return value;
        });
        return str;
    }
    /**
     * 将 JSON 字符串转换为存档。
     *
     * @param str JSON 字符串
     */
    static parse(str) {
        let obj = JSON.parse(str, (key, value) => {
            if (typeof value === "string") {
                if (value.startsWith("<REGISTERED FUNCTION>")) {
                    let key = value.substring("<REGISTERED FUNCTION>".length);
                    return getCallback(key);
                }
                else if (value.startsWith("<STRINGIFIED FUNCTION>")) {
                    let code = value.substring("<STRINGIFIED FUNCTION>".length);
                    return new Function(code);
                }
            }
            return value;
        });
        let result = TypeRegistry.revive(obj);
        if (result instanceof Save_1) {
            return result;
        }
        else {
            throw new Error("Cannot load save.");
        }
    }
    /**
     * 将存档应用到当前游戏局面
     */
    apply() {
        mergePlayerFromTeam(Team.Black, this.players[Team.Black]);
        mergePlayerFromTeam(Team.Red, this.players[Team.Red]);
        deepMerge(pieces, this.pieces, true);
        // 状态效果与属性修饰器按数组下标合并会串位，这里逐棋子按存档重建。
        pieces.forEach((piece, index) => {
            const snapshot = this.pieces[index];
            if (snapshot)
                restorePieceSnapshot(piece, snapshot);
        });
        setRound(this.round);
        // 旧存档没有这个字段，读出来是 undefined，按「从未触发」处理。
        setLastTickedRound(Number.isFinite(this.lastTickedRound) ? this.lastTickedRound : -Infinity);
        newRound(); // 刷新显示
    }
};
Save = Save_1 = __decorate([
    TypeRegistry.register(),
    __metadata("design:paramtypes", [Array, Object, Number, Array, Array])
], Save);
export { Save };
/**
 * 清空悔棋栈。重开一局或自测时用来避免沿用上一局的存档。
 */
export function clearSaves() {
    saves.length = 0;
}
/**
 * 保存当前的游戏局面。
 */
export function saveCurrent() {
    let save = new Save(pieces, {
        [Team.Red]: getPlayerFromTeam(Team.Red),
        [Team.Black]: getPlayerFromTeam(Team.Black),
    }, round, TriggerManager.triggers, schedules);
    saves.push(save);
}
/**
 * 回退一次操作
 */
export function recall() {
    if (saves.length === 0)
        return;
    if (round === 0)
        return;
    // 假设当前位于 Round n，玩家尚未操作。
    // 当前的 saves 中，上一个元素应该是 Round n-1，存储着玩家现在看见的局面。
    // 希望玩家位于 Round n-1，看到 Round n-1 开始的局面。
    saves.pop();
    // 现在上一个元素是 Round n-2，存储着 Round n-1 开始的局面。
    if (saves.length === 0)
        throw new Error("无法找到上一个局面");
    let save = saves[saves.length - 1];
    save.round = round - 1; // Round n-1 初始。
    save.apply();
}
/**
 * 把当前状态存储到 LocalStorage 中
 */
export function storeSave() {
    console.log("storeSave");
    let save = saves[saves.length - 1];
    localStorage.setItem("save", save.stringify());
    console.log("str: ", localStorage.getItem("save"));
}
export function loadSave() {
    let str = localStorage.getItem("save");
    if (str === null)
        return;
    let save = Save.parse(str);
    save.apply();
}
//# sourceMappingURL=save.js.map