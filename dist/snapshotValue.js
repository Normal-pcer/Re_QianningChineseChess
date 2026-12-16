import { TypeRegistry } from "./serialize.js";
export function encodeValue(value) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === "number") {
        if (!Number.isFinite(value)) {
            throw new Error(`快照不接受非有限数字：${value}`);
        }
        return value;
    }
    if (typeof value === "string" || typeof value === "boolean")
        return value;
    if (typeof value === "object" && typeof value.__registeredType === "string") {
        return { $strategy: value.__registeredType };
    }
    throw new Error(`快照只接受纯数据或已注册的无状态策略，遇到：${Object.prototype.toString.call(value)}`);
}
export function decodeValue(value) {
    if (value !== null && typeof value === "object" && typeof value.$strategy === "string") {
        const name = value.$strategy;
        const Ctor = TypeRegistry.registry.get(name);
        if (!Ctor)
            throw new Error(`快照里出现未知的策略类型：${name}`);
        return new Ctor();
    }
    return value;
}
/** 过期回合号：null 表示永不过期（Infinity）。 */
export function encodeExpire(value) {
    if (value === Infinity)
        return null;
    if (!Number.isFinite(value))
        throw new Error(`快照不接受非有限的过期时间：${value}`);
    return value;
}
export function decodeExpire(value) {
    return value === null || value === undefined ? Infinity : value;
}
/** 深拷贝一份纯 JSON 数据，保证快照不引用活对象上的任何数组或对象。 */
export function clonePlain(value) {
    if (value === null || typeof value !== "object")
        return value;
    if (Array.isArray(value))
        return value.map((item) => clonePlain(item));
    const result = {};
    for (const key of Object.keys(value)) {
        result[key] = clonePlain(value[key]);
    }
    return result;
}
//# sourceMappingURL=snapshotValue.js.map