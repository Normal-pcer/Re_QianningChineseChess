/**
 * 交互锁。
 *
 * 播放动画（生之印的赋予与结算）或弹出教程时，玩家不应该能操作棋盘。
 * 这里用一个计数器实现「谁都别动」：持有锁的一方负责在演出结束后释放，
 * 其余想操作的地方调用 isInteractionLocked() 直接忽略，
 * 需要「等演出结束再继续」的地方（例如 AI）用 waitUntilInteractable() 排队。
 *
 * 这个模块刻意不 import 任何东西：它会被选子系统、页面入口和动画模块同时引用，
 * 保持零依赖可以避免循环引用。
 */

let lockCount = 0;
let waiters: Array<() => void> = [];

/**
 * 取得一把锁，返回释放函数。
 * 重复调用释放函数不会出错，也不会把计数减成负数。
 */
export function acquireInteractionLock(): () => void {
    lockCount++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        lockCount = Math.max(0, lockCount - 1);
        if (lockCount === 0) {
            const pending = waiters;
            waiters = [];
            pending.forEach((resolve) => resolve());
        }
    };
}

/** 当前是否有人占着操作权。 */
export function isInteractionLocked() {
    return lockCount > 0;
}

/**
 * 等到没有任何锁为止。
 * 注意：这里只是「等到那一刻」，醒来之后锁可能又被别人抢走，所以
 * 真正要操作前请用 waitUntilInteractable()。
 */
export function whenInteractionUnlocked(): Promise<void> {
    if (lockCount === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
        waiters.push(resolve);
    });
}

/**
 * 一直等到「确实可以操作」的时候。
 *
 * 多个等待者会在同一时刻被唤醒，谁先抢到锁谁先干活；
 * 醒过来发现锁又被抢走的一方会继续等，而不是直接开跑。
 */
export async function waitUntilInteractable(): Promise<void> {
    while (lockCount > 0) {
        await whenInteractionUnlocked();
    }
}
