function isObject(obj: unknown): obj is object {
    return typeof obj === "object" && obj !== null;
}

/**
 * 深拷贝一个对象
 * @param value 原始值
 * @param seen 用于存储中间状态
 * @returns 生成的副本
 */
export function deepCopy<T>(value: T, seen: WeakMap<any, any> = new WeakMap()): T {
    // 处理基本类型和函数
    if (typeof value !== "object" || value === null) {
        return value;
    }

    // 处理循环引用
    if (seen.has(value)) {
        return seen.get(value);
    }

    // DOM 元素直接返回本身。它是「界面」不是「数据」：
    // 逐属性克隆出来的是一个没有布局、没有事件的空壳，
    // 存档拿它没用，合并回局面时还会把真实元素换掉。
    if (typeof HTMLElement !== "undefined" && value instanceof HTMLElement) {
        return value;
    }

    // 处理 Date 对象
    if (value instanceof Date) {
        const copy = new Date(value) as T;
        seen.set(value, copy);
        return copy;
    }

    // 处理 RegExp 对象
    if (value instanceof RegExp) {
        const copy = new RegExp(value.source, value.flags) as T;
        seen.set(value, copy);
        return copy;
    }

    // 处理 Set
    if (value instanceof Set) {
        const copy = new Set() as Set<any>;
        seen.set(value, copy);
        value.forEach((v) => copy.add(deepCopy(v, seen)));
        return copy as T;
    }

    // 处理 Map
    if (value instanceof Map) {
        const copy = new Map() as Map<any, any>;
        seen.set(value, copy);
        value.forEach((v, k) => copy.set(deepCopy(k, seen), deepCopy(v, seen)));
        return copy as T;
    }

    // 处理 Array
    if (Array.isArray(value)) {
        const copy: any[] = [];
        seen.set(value, copy);
        value.forEach((v, i) => (copy[i] = deepCopy(v, seen)));
        return copy as T;
    }

    // 处理普通对象
    const copy = Object.create(Object.getPrototypeOf(value));
    seen.set(value, copy);

    // 复制所有属性（包括 Symbol 属性）
    Reflect.ownKeys(value).forEach((key) => {
        copy[key] = deepCopy((value as any)[key], seen);
    });

    return copy;
}

export function notNull(value: any) {
    return value !== null && value !== undefined;
}
