import { TypeRegistry } from "./serialize.js";

/**
 * 快照值编解码。
 *
 * 快照里只允许出现纯 JSON 值（数字 / 字符串 / 布尔 / null / 数组 / 普通对象）。
 * 修饰器里可能保存的策略实例（走法、攻击、合并策略等）都是无状态类型，
 * 编码成 `{ $strategy: 类型名 }`，还原时从类型注册表新建。
 */
export type EncodedValue = number | string | boolean | null | { $strategy: string };

export function encodeValue(value: unknown): EncodedValue {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") {
        if (!Number.isFinite(value)) {
            throw new Error(`快照不接受非有限数字：${value}`);
        }
        return value;
    }
    if (typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "object" && typeof (value as any).__registeredType === "string") {
        return { $strategy: (value as any).__registeredType };
    }
    throw new Error(
        `快照只接受纯数据或已注册的无状态策略，遇到：${Object.prototype.toString.call(value)}`
    );
}

export function decodeValue(value: unknown): any {
    if (value !== null && typeof value === "object" && typeof (value as any).$strategy === "string") {
        const name = (value as any).$strategy as string;
        const Ctor = TypeRegistry.registry.get(name);
        if (!Ctor) throw new Error(`快照里出现未知的策略类型：${name}`);
        return new Ctor();
    }
    return value;
}

/** 过期回合号：null 表示永不过期（Infinity）。 */
export function encodeExpire(value: number): number | null {
    if (value === Infinity) return null;
    if (!Number.isFinite(value)) throw new Error(`快照不接受非有限的过期时间：${value}`);
    return value;
}

export function decodeExpire(value: number | null): number {
    return value === null || value === undefined ? Infinity : value;
}

/** 深拷贝一份纯 JSON 数据，保证快照不引用活对象上的任何数组或对象。 */
export function clonePlain<T>(value: T): T {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((item) => clonePlain(item)) as unknown as T;
    const result: any = {};
    for (const key of Object.keys(value as any)) {
        result[key] = clonePlain((value as any)[key]);
    }
    return result;
}
