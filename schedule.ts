import { setSchedulesList, world } from "./world.js";

export { schedules } from "./world.js";

/**
 * 延迟计划记录。
 * 只保存纯数据（时间 + 处理器 kind + payload），不再保存捕获了棋子和修饰器的闭包，
 * 这样才能原样进快照，悔棋 / 读档后也不会残留上一局的回调。
 */
export interface ScheduleRecord {
    time: number;
    kind: string;
    payload: any;
}

const handlers = new Map<string, (payload: any) => void>();

export function registerScheduleHandler(kind: string, handler: (payload: any) => void) {
    handlers.set(kind, handler);
}

export function schedule(
    kind: string,
    payload: any,
    time: number,
    timeOffset: number | null = null
) {
    const dueTime = time + (timeOffset ? timeOffset + world.round : 0);
    world.schedules.push({ time: dueTime, kind, payload });
}

export function runAllSchedules() {
    const due = world.schedules.filter((entry) => entry.time <= world.round);
    if (due.length === 0) return;

    // 先全部取出来并从计划表移除，处理器内部再追加计划也不会打乱这次遍历。
    for (const entry of due) {
        const index = world.schedules.indexOf(entry);
        if (index >= 0) world.schedules.splice(index, 1);
    }
    for (const entry of due) {
        const handler = handlers.get(entry.kind);
        if (!handler) throw new Error(`未知的计划类型：${entry.kind}`);
        handler(entry.payload);
    }
}

export function setSchedules(schedules_: ScheduleRecord[]) {
    setSchedulesList(schedules_);
}
