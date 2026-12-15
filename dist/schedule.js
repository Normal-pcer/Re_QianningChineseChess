import { setSchedulesList, world } from "./world.js";
export { schedules } from "./world.js";
const handlers = new Map();
export function registerScheduleHandler(kind, handler) {
    handlers.set(kind, handler);
}
export function schedule(kind, payload, time, timeOffset = null) {
    const dueTime = time + (timeOffset ? timeOffset + world.round : 0);
    world.schedules.push({ time: dueTime, kind, payload });
}
export function runAllSchedules() {
    const due = world.schedules.filter((entry) => entry.time <= world.round);
    if (due.length === 0)
        return;
    // 先全部取出来并从计划表移除，处理器内部再追加计划也不会打乱这次遍历。
    for (const entry of due) {
        const index = world.schedules.indexOf(entry);
        if (index >= 0)
            world.schedules.splice(index, 1);
    }
    for (const entry of due) {
        const handler = handlers.get(entry.kind);
        if (!handler)
            throw new Error(`未知的计划类型：${entry.kind}`);
        handler(entry.payload);
    }
}
export function setSchedules(schedules_) {
    setSchedulesList(schedules_);
}
//# sourceMappingURL=schedule.js.map