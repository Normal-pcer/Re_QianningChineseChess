/**
 * 世界快照：显式的纯数据映射（capture / materialize）。
 *
 * 这里不再使用 deepCopy / deepMerge，也不再用 Serializable 的反射式 revive：
 * - toJSON 只输出 JSON 能表达的字段（数字 / 字符串 / 布尔 / null / 数组 / 普通对象）；
 * - 函数、DOM、闭包、类实例不会进入快照；
 * - 永久有效写成 null（Infinity 无法进 JSON）；
 * - 引用关系一律用稳定 id（棋子 id、修饰器 id、效果 id、卡牌 id、策略类型名）。
 *
 * 还原时创建一个全新的 World（棋子对象沿用稳定的 32 个外壳并在其上进行
 * 白名单全量重置，其他状态全部新建），旧世界的玩家、效果、修饰器、卡牌、触发器
 * 与计划全部被丢弃。
 */

import { world, pieces, replaceWorld, World } from "./world.js";
import { ensurePieceElement, Piece } from "./piece.js";
import { Position } from "./position.js";
import { Player } from "./player.js";
import { Team } from "./team.js";
import { StatusEffect, type EffectData } from "./effect.js";
import {
    AttributeModifier,
    callbackProviderFromData,
    modifierFromData,
    modifierToData,
    numberProviderFromData,
    providerToData,
    type ModifierData,
    type ModifierLookup,
    type ProviderData,
} from "./attributeProvider.js";
import {
    triggerFromData,
    triggerToData,
    type TriggerDecodeContext,
} from "./trigger.js";
import { createActionCard } from "./actionCard.js";
import { clonePlain } from "./snapshotValue.js";
import type { ScheduleRecord } from "./schedule.js";

// v3：存档改为「读档时已是结算完本回合规则的当前局面」，不再在 loadSave 里重跑回合规则。
export const SNAPSHOT_VERSION = 3;

export interface PieceData {
    id: string;
    team: string;
    type: string;
    position: { x: number; y: number };
    health: number;
    dead: boolean;
    damageType: number;
    maxHealth: ProviderData;
    attackDamage: ProviderData;
    defense: ProviderData;
    criticalRate: ProviderData;
    criticalDamage: ProviderData;
    weight: ProviderData;
    moving: ProviderData;
    attacking: ProviderData;
    action: ProviderData;
    statusEffects: EffectData[];
}

export interface PlayerData {
    team: string;
    /** 手牌只记录卡牌 id，还原时按 id 新建卡牌实例。 */
    actionCards: string[];
}

export interface WorldData {
    version: number;
    round: number;
    seed: number;
    /** 实验性功能 id；旧存档没有该字段，视为标准规则（null）。 */
    experiment?: string | null;
    /** null 表示 -Infinity（从未触发）。 */
    lastTickedRound: number | null;
    /** 印记轮换状态；旧存档没有该字段。 */
    markKind?: "life" | "death" | "time" | "space" | null;
    /** 逆时 / 追忆全局状态（纯数据）。 */
    retrograde?: any;
    /** 空之隙入口列表（纯数据）。 */
    voidEntrances?: any[];
    /** 近期行动意图日志（纯数据）。 */
    actionHistory?: any[];
    nextModifierId: number;
    modifiers: ModifierData[];
    pieces: PieceData[];
    players: { [team: string]: PlayerData };
    triggers: any[];
    schedules: ScheduleRecord[];
}

/* ------------------------------ capture ------------------------------ */

function pieceToData(piece: Piece): PieceData {
    return {
        id: piece.id,
        team: piece.team,
        type: piece.type,
        position: { x: piece.position.x, y: piece.position.y },
        health: piece.health,
        dead: piece.dead,
        damageType: piece.damageType,
        maxHealth: providerToData(piece.maxHealth),
        attackDamage: providerToData(piece.attackDamage),
        defense: providerToData(piece.defense),
        criticalRate: providerToData(piece.criticalRate),
        criticalDamage: providerToData(piece.criticalDamage),
        weight: providerToData(piece.weight),
        moving: providerToData(piece.movingDestinationsCallbackProvider),
        attacking: providerToData(piece.attackingTargetsCallback),
        action: providerToData(piece.attackActionCallbackProvider),
        statusEffects: piece.statusEffects.map((effect) => effect.toData()),
    };
}

/** 捕获当前世界的纯数据快照（每次返回全新对象，不与活对象共享任何可变引用）。 */
export function captureWorld(): WorldData {
    const modifiers = Object.values(world.modifiers)
        .filter((modifier): modifier is AttributeModifier<any> => modifier !== undefined && modifier !== null)
        .map(modifierToData)
        .sort((a, b) => a.id - b.id);

    const players: { [team: string]: PlayerData } = {};
    for (const key of Object.keys(world.players)) {
        const player = world.players[key];
        if (!player) continue;
        players[key] = {
            team: player.team,
            actionCards: player.actionCards.map((card) => card.id),
        };
    }

    return {
        version: SNAPSHOT_VERSION,
        round: world.round,
        seed: world.seed,
        experiment: world.experiment,
        lastTickedRound: Number.isFinite(world.lastTickedRound) ? world.lastTickedRound : null,
        markKind: world.markKind,
        retrograde: world.retrograde === null || world.retrograde === undefined ? null : clonePlain(world.retrograde),
        voidEntrances: clonePlain(world.voidEntrances ?? []),
        actionHistory: clonePlain(world.actionHistory ?? []),
        nextModifierId: world.nextModifierId,
        modifiers,
        pieces: world.pieces.map(pieceToData),
        players,
        triggers: world.triggers.map((trigger) => triggerToData(trigger)),
        schedules: world.schedules.map((entry) => ({
            time: entry.time,
            kind: entry.kind,
            payload: clonePlain(entry.payload),
        })),
    };
}

/* ------------------------------ materialize ------------------------------ */

function applyPieceData(piece: Piece, data: PieceData, lookup: ModifierLookup) {
    piece.id = data.id;
    piece.team = data.team;
    piece.type = data.type;
    piece.position = new Position(data.position.x, data.position.y, true);
    piece.health = data.health;
    piece.dead = data.dead;
    piece.damageType = data.damageType;

    piece.maxHealth = numberProviderFromData(data.maxHealth, lookup);
    piece.attackDamage = numberProviderFromData(data.attackDamage, lookup);
    piece.defense = numberProviderFromData(data.defense, lookup);
    piece.criticalRate = numberProviderFromData(data.criticalRate, lookup);
    piece.criticalDamage = numberProviderFromData(data.criticalDamage, lookup);
    piece.weight = numberProviderFromData(data.weight, lookup);

    piece.movingDestinationsCallbackProvider = callbackProviderFromData(data.moving, lookup);
    piece.attackingTargetsCallback = callbackProviderFromData(data.attacking, lookup);
    piece.attackActionCallbackProvider = callbackProviderFromData(data.action, lookup);

    piece.statusEffects = data.statusEffects.map((effectData) => StatusEffect.fromData(effectData));
}

/**
 * 由纯数据构造一个全新的 World 实例，但不安装到全局（由调用方 replaceWorld）。
 * 棋子沿用现有的 32 个对象外壳，只替换它们的全部状态字段与内部对象。
 */
export function worldFromData(data: WorldData): World {
    if (!data || typeof data !== "object") throw new Error("存档内容不是对象");
    if (data.version !== SNAPSHOT_VERSION) {
        throw new Error(`不兼容的存档版本：${(data as any).version}`);
    }
    if (
        data.experiment !== undefined &&
        data.experiment !== null &&
        typeof data.experiment !== "string"
    ) {
        throw new Error("存档里的实验性功能标记无效");
    }

    // 1. 修饰器表先重建，供各效果、提供器按 id 引用。
    const modifiers: { [id: number]: AttributeModifier<any> } = {};
    for (const modifierData of data.modifiers) {
        const modifier = modifierFromData(modifierData);
        if (modifiers[modifier.id] !== undefined) {
            throw new Error(`存档中修饰器 id 重复：${modifier.id}`);
        }
        modifiers[modifier.id] = modifier;
    }
    const lookup: ModifierLookup = (id) => {
        const modifier = modifiers[id];
        if (!modifier) throw new Error(`存档引用了不存在的修饰器 id=${id}`);
        return modifier;
    };

    // 2. 棋子：按稳定 id 复用现有对象（DOM 绑定与外部引用保持有效），缺失则新建。
    const existing = new Map<string, Piece>();
    const oldPieces = pieces.slice();
    for (const piece of oldPieces) {
        if (piece.id) existing.set(piece.id, piece);
    }
    const nextPieces: Piece[] = [];
    const createdPieces: Piece[] = [];
    for (const pieceData of data.pieces) {
        let live = existing.get(pieceData.id) ?? null;
        if (live === null) {
            const element = pieceData.id
                ? ensurePieceElement(pieceData.id, pieceData.team, pieceData.type)
                : null;
            live = new Piece(
                pieceData.team,
                pieceData.type,
                new Position(pieceData.position.x, pieceData.position.y, true),
                element
            );
            live.htmlElementId = pieceData.id;
            createdPieces.push(live);
        }
        applyPieceData(live, pieceData, lookup);
        nextPieces.push(live);
    }
    for (const piece of createdPieces) {
        piece.init();
    }

    // 回溯到「额外棋子尚未生成」的存档时，把不再存在的棋子元素从棋盘上清掉。
    const nextIds = new Set(nextPieces.map((piece) => piece.id));
    for (const old of oldPieces) {
        if (nextIds.has(old.id)) continue;
        if (old.htmlElement) {
            old.htmlElement.style.display = "none";
            old.htmlElement.parentElement?.removeChild?.(old.htmlElement);
        }
        old.htmlElement = null;
    }

    // 棋子容器保持同一数组对象，只整体替换内容。
    pieces.length = 0;
    pieces.push(...nextPieces);

    // 3. 玩家与手牌：按卡牌 id 重新构造实例。
    const players: { [team: string]: Player } = {};
    for (const key of Object.keys(data.players ?? {})) {
        const playerData = data.players[key];
        const player = new Player(playerData.team);
        player.actionCards = playerData.actionCards.map((cardId) => createActionCard(cardId));
        players[key] = player;
    }
    for (const team of [Team.Red, Team.Black, Team.None]) {
        if (!players[team]) players[team] = new Player(team);
    }

    // 4. 世界本体。
    const next = new World();
    next.round = data.round;
    next.seed = data.seed ?? 0;
    next.experiment = data.experiment ?? null;
    next.lastTickedRound =
        data.lastTickedRound === null || data.lastTickedRound === undefined
            ? -Infinity
            : data.lastTickedRound;
    next.markKind =
        data.markKind === "life" ||
        data.markKind === "death" ||
        data.markKind === "time" ||
        data.markKind === "space"
            ? data.markKind
            : null;
    next.retrograde = data.retrograde === undefined || data.retrograde === null ? null : clonePlain(data.retrograde);
    next.voidEntrances = clonePlain(data.voidEntrances ?? []);
    next.actionHistory = clonePlain(data.actionHistory ?? []);
    next.modifiers = modifiers;
    next.nextModifierId = data.nextModifierId;
    next.pieces = pieces;
    next.players = players;
    next.schedules = (data.schedules ?? []).map((entry) => ({
        time: entry.time,
        kind: entry.kind,
        payload: clonePlain(entry.payload),
    }));

    // 5. 触发器：按记录里的稳定 id 绑定到新世界里的棋子 / 效果 / 修饰器。
    const pieceById = new Map(nextPieces.map((piece) => [piece.id, piece]));
    const context: TriggerDecodeContext = {
        getPiece: (id) => pieceById.get(id) ?? null,
        getEffect: (pieceId, effectId) => {
            if (effectId === null) return null;
            const piece = pieceById.get(pieceId);
            if (!piece) return null;
            return piece.statusEffects.find((effect) => effect.id === effectId) ?? null;
        },
        getModifier: (id) => modifiers[id] ?? null,
    };
    next.triggers = (data.triggers ?? []).map((triggerData) =>
        triggerFromData(triggerData, context)
    );

    validateWorld(next);
    return next;
}

/* ------------------------------ invariants ------------------------------ */

function pieceProviders(piece: Piece): any[] {
    return [
        piece.maxHealth,
        piece.attackDamage,
        piece.defense,
        piece.criticalRate,
        piece.criticalDamage,
        piece.weight,
        piece.movingDestinationsCallbackProvider,
        piece.attackingTargetsCallback,
        piece.attackActionCallbackProvider,
    ];
}

/** 还原完成后的不变量检查：发现错位或副本引用时尽早报错。 */
export function validateWorld(candidate: World) {
    const pieceIds = new Set<string>();
    for (const piece of candidate.pieces) {
        if (!piece.id) throw new Error("棋子缺少稳定 id");
        if (pieceIds.has(piece.id)) throw new Error(`棋子 id 重复：${piece.id}`);
        pieceIds.add(piece.id);

        for (const provider of pieceProviders(piece)) {
            for (const area of provider.multiplicationAreas) {
                for (const modifier of area.modifiers) {
                    if (!modifier) throw new Error(`棋子 ${piece.id} 的乘区里有空修饰器`);
                    if (candidate.modifiers[modifier.id] !== modifier) {
                        throw new Error(
                            `棋子 ${piece.id} 的修饰器 ${modifier.id} 不是当前世界表里的对象`
                        );
                    }
                }
            }
        }
        for (const effect of piece.statusEffects) {
            for (const modifier of effect.relatedModifiers) {
                if (!modifier) throw new Error(`效果 ${effect.id} 引用了不存在的修饰器`);
            }
        }
    }
    const seenIds = new Set<number>();
    for (const key of Object.keys(candidate.modifiers)) {
        const modifier = candidate.modifiers[Number(key)];
        if (!modifier) continue;
        if (seenIds.has(modifier.id)) throw new Error(`修饰器 id 重复：${modifier.id}`);
        seenIds.add(modifier.id);
        if (String(modifier.id) !== key) {
            throw new Error(`修饰器表键 ${key} 与修饰器 id ${modifier.id} 不一致`);
        }
    }
}

/**
 * 用快照数据替换当前世界，并通知运行时收尾（选择器、描述面板等）。
 * 调用方之后负责 renderWorld()。
 */
export function applyWorldData(data: WorldData): World {
    const next = worldFromData(data);
    replaceWorld(next);
    return next;
}
