/**
 * 一局棋的全部权威状态。
 *
 * 所有「全局单例」都收拢在这里：棋子、玩家手牌、修饰器表、触发器、延迟计划、
 * 回合数与生之印触发记录。模块里不再各自持有可变全局表。
 *
 * 悔棋 / 读档不再往旧对象里合并字段，而是用 snapshot.ts 从纯数据重新物化一个
 * 全新的 World，再把当前世界的绑定整体换成新世界（见 replaceWorld）。
 */
const pieceStore = [];
export { pieceStore as pieces };
export class World {
    round = 0;
    pieces = pieceStore;
    players = {};
    modifiers = {};
    nextModifierId = 1;
    triggers = [];
    schedules = [];
    lastTickedRound = -Infinity;
    /** 当前场上/即将赋予的印记种类："life" | "death" | "time" | "space"；null 表示尚未赋予过。 */
    markKind = null;
    /** 时之印 / 逆时等规则的世界级扩展数据（纯 JSON，随快照保存）。 */
    retrograde = null;
    /** 空之隙入口列表（纯数据：中心格点、阵营颜色、到期轮号等）。 */
    voidEntrances = [];
    /** 近期每手的行动意图日志（纯数据，供「逆时之人」提取既定轨迹；随快照保存）。 */
    actionHistory = [];
    seed = 0;
    /** 本局启用的实验性功能 id；标准规则为 null。随世界快照保存与还原。 */
    experiment = null;
    /** 世界被整体替换时自增，异步演出据此判断自己是否已经过期。 */
    generation = 0;
}
export let world = new World();
export let round = world.round;
export let schedules = world.schedules;
/** 世界被还原之后的运行时收尾钩子（选择器、描述面板、选中卡牌等）。 */
const restoredListeners = [];
export function onWorldRestored(listener) {
    restoredListeners.push(listener);
}
export function notifyWorldRestored() {
    for (const listener of restoredListeners.slice())
        listener();
}
/**
 * 把当前世界替换成 next。
 * 棋子数组沿用同一个容器，其余状态全部指向新世界。
 */
export function replaceWorld(next) {
    next.generation = world.generation + 1;
    next.pieces = pieceStore;
    world = next;
    round = next.round;
    schedules = next.schedules;
}
export function setWorldRound(value) {
    world.round = value;
    round = value;
}
export function setPiecesList(list) {
    pieceStore.length = 0;
    pieceStore.push(...list);
}
export function setSchedulesList(list) {
    world.schedules = list;
    schedules = list;
}
//# sourceMappingURL=world.js.map