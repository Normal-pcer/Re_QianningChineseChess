/**
 * 千宁象棋 · 无头分析器（tools/gpt-headless.mjs）
 *
 * 在 Node 里把对局桥收到的局面快照（WorldData）还原成游戏世界，
 * 读出棋子的真实属性、手牌与全部合法行动，并渲染成 GPT 读得懂的文本：
 *   - analyzeState(state) → 结构化数据（JSON 可序列化）
 *   - renderBoard(analysis) → 棋盘 + 棋子属性 + 手牌
 *   - renderMoves(analysis) → 黑方合法移动 / 攻击（含预计伤害）/ 手牌可选项 / 抽卡说明
 *
 * 与其它无头自测一样：先把 dist/ 复制到临时目录并放一个 {"type":"module"}，
 * 再补一个极简 DOM 桩，然后动态 import 编译产物。
 * 规则全部来自游戏本体（棋子走法、攻击目标、伤害公式），这里不重复实现任何规则。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const tempDir = path.join(__dirname, ".tmp-gpt-headless");

const HAND_LIMIT = 6;

const GLYPH = {
    red: { master: "帅", guard: "仕", elephant: "相", horse: "马", chariot: "车", gun: "炮", pawn: "兵" },
    black: { master: "将", guard: "士", elephant: "象", horse: "马", chariot: "车", gun: "炮", pawn: "卒" },
};

/* ------------------------- 极简 DOM 桩 ------------------------- */

class FakeElement {
    constructor(tag = "div") {
        this.tagName = tag;
        this.id = "";
        this.className = "";
        this._innerHTML = "";
        this.innerText = "";
        this.textContent = "";
        this.children = [];
        this.offsetWidth = 100;
        this.offsetHeight = 100;
        this.offsetLeft = 0;
        this.offsetTop = 0;
        this.width = 545;
        this.height = 603;
        this.isConnected = true;
        this.parentElement = null;
        this.style = new Proxy(
            {},
            {
                get: (target, key) => (key in target ? target[key] : ""),
                set: (target, key, value) => {
                    target[key] = value;
                    return true;
                },
            }
        );
        this.classList = {
            add() {},
            remove() {},
            contains: () => false,
            toggle() {},
        };
    }
    appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
    }
    get innerHTML() {
        return this._innerHTML;
    }
    set innerHTML(value) {
        this._innerHTML = value;
        if (value === "") this.children = [];
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        return child;
    }
    setAttribute() {}
    getAttribute() {
        return null;
    }
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    querySelector() {
        return null;
    }
    querySelectorAll() {
        return [];
    }
    getElementsByClassName() {
        return [];
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    get offsetParent() {
        return this;
    }
}

function installDomStub() {
    if (globalThis.document) return;
    const elementsById = new Map();
    const elementById = (id) => {
        if (!elementsById.has(id)) {
            const element = new FakeElement();
            element.id = id;
            elementsById.set(id, element);
        }
        return elementsById.get(id);
    };
    const boardImage = new FakeElement("img");
    globalThis.HTMLElement = FakeElement;
    globalThis.HTMLSelectElement = class HTMLSelectElement extends FakeElement {};
    globalThis.HTMLInputElement = class HTMLInputElement extends FakeElement {};
    globalThis.document = {
        getElementById: elementById,
        querySelector: (selector) => (String(selector).includes("img") ? boardImage : null),
        querySelectorAll: () => [],
        getElementsByClassName: () => [],
        createElement: (tag) => new FakeElement(tag),
        addEventListener() {},
        body: new FakeElement("body"),
    };
    globalThis.window = globalThis;
    globalThis.localStorage = {
        store: new Map(),
        getItem(key) {
            return this.store.has(key) ? this.store.get(key) : null;
        },
        setItem(key, value) {
            this.store.set(key, String(value));
        },
        removeItem(key) {
            this.store.delete(key);
        },
    };
}

/* ------------------------- 载入游戏模块 ------------------------- */

let modulesPromise = null;

function loadModules() {
    if (modulesPromise) return modulesPromise;
    modulesPromise = (async () => {
        installDomStub();
        fs.rmSync(tempDir, { recursive: true, force: true });
        fs.mkdirSync(tempDir, { recursive: true });
        for (const file of fs.readdirSync(distDir)) {
            if (!file.endsWith(".js")) continue;
            fs.copyFileSync(path.join(distDir, file), path.join(tempDir, file));
        }
        fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
        const url = (name) => pathToFileURL(path.join(tempDir, name)).href;

        const pieceModule = await import(url("piece.js"));
        const worldModule = await import(url("world.js"));
        const snapshotModule = await import(url("snapshot.js"));
        const randomModule = await import(url("random.js"));
        const gameSetupModule = await import(url("gameSetup.js"));
        const teamModule = await import(url("team.js"));
        const roundModule = await import(url("round.js"));
        const actionCardModule = await import(url("actionCard.js"));
        const aiEngineModule = await import(url("aiEngine.js"));
        const turnEventsModule = await import(url("turnEvents.js"));

        // 注册默认走法 / 卡牌 / 触发器编解码器
        gameSetupModule.initGameModules();
        turnEventsModule.resetGameOver();

        return {
            pieces: pieceModule.pieces,
            PieceType: pieceModule.PieceType,
            worldModule,
            replaceWorld: worldModule.replaceWorld,
            worldFromData: snapshotModule.worldFromData,
            resetGeneratorFromWorld: randomModule.resetGeneratorFromWorld,
            getPlayerFromTeam: teamModule.getPlayerFromTeam,
            Team: teamModule.Team,
            getVictory: turnEventsModule.getVictory,
            SelectorActionCard: actionCardModule.SelectorActionCard,
            describePiece: aiEngineModule.describePiece,
            pieceName: aiEngineModule.pieceName,
        };
    })();
    return modulesPromise;
}

/* ------------------------- 分析 ------------------------- */

const fmt = (value) => {
    if (!Number.isFinite(value)) return String(value);
    return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, "");
};
const pct = (value) => `${fmt(value * 100)}%`;
const posLabel = (position) => position.toString();

function collectLegal(mod, team, state) {
    const moves = [];
    const attacks = [];
    for (const piece of mod.pieces) {
        if (piece.dead || piece.team !== team) continue;
        const seenDest = new Set();
        for (const position of piece.destinations ?? []) {
            const grid = position.integerGrid();
            if (grid.owner !== null) continue; // 吃子走「攻击」而不是移动
            const key = `${grid.x},${grid.y}`;
            if (seenDest.has(key)) continue;
            seenDest.add(key);
            moves.push({
                pieceId: piece.id,
                piece: mod.describePiece(piece),
                from: { x: piece.position.x, y: piece.position.y },
                to: { x: grid.x, y: grid.y },
                toLabel: posLabel(grid),
            });
        }
        const seenTarget = new Set();
        for (const position of piece.attackTargets ?? []) {
            const owner = position.integerGrid().owner;
            if (!owner || owner.dead || owner.team === piece.team) continue;
            if (seenTarget.has(owner.id)) continue;
            seenTarget.add(owner.id);
            const damage = piece.SimulateAttack(owner);
            attacks.push({
                pieceId: piece.id,
                piece: mod.describePiece(piece),
                from: { x: piece.position.x, y: piece.position.y },
                targetId: owner.id,
                target: mod.describePiece(owner),
                targetLabel: posLabel(owner.position),
                expectedDamage: Math.round(damage.realAmount * 10) / 10,
                fixedAmount: Math.round(damage.amount * 10) / 10,
                isCritical: Boolean(damage.isCritical),
                targetHealth: Math.round(owner.health * 10) / 10,
                targetMaxHealth: owner.maxHealth.result,
                lethal: damage.realAmount >= owner.health,
            });
        }
    }
    // 移动按棋子分组排序，便于阅读
    moves.sort((a, b) => (a.pieceId === b.pieceId ? 0 : a.pieceId < b.pieceId ? -1 : 1));
    attacks.sort((a, b) => (a.pieceId === b.pieceId ? 0 : a.pieceId < b.pieceId ? -1 : 1));
    return { moves, attacks };
}

function cardInfo(mod, card, index, team) {
    const isSelector = card instanceof mod.SelectorActionCard;
    const pieceType = isSelector ? card.pieceType : null;
    const eligible = [];
    if (isSelector) {
        for (const piece of mod.pieces) {
            if (piece.dead) continue;
            if (pieceType !== mod.PieceType.None && piece.type !== pieceType) continue;
            eligible.push({
                id: piece.id,
                name: mod.describePiece(piece),
                team: piece.team,
                label: posLabel(piece.position),
            });
        }
    }
    return {
        index,
        id: card.id,
        name: card.name,
        description: card.description,
        fullDescription: card.fullDescription ?? null,
        selector: isSelector,
        pieceType: isSelector ? pieceType : null,
        eligible: eligible.slice(0, 40),
    };
}

/**
 * 还原快照并做完整分析。返回的对象可以 JSON.stringify。
 */
export async function analyzeState(state) {
    const mod = await loadModules();
    // worldFromData 的校验会通过全局 world 查效果关联的修饰器 id；
    // 无头分析里旧世界是上一个快照（或空世界），先把快照里的修饰器 id 铺进去占位。
    const liveWorld = mod.worldModule.world;
    if (liveWorld) {
        const placeholders = {};
        for (const modifierData of state.modifiers ?? []) {
            placeholders[modifierData.id] = { id: modifierData.id };
        }
        liveWorld.modifiers = placeholders;
    }
    const next = mod.worldFromData(state);
    mod.replaceWorld(next);
    mod.resetGeneratorFromWorld();

    const teamToMove = state.round % 2 === 0 ? "red" : "black";

    const pieceList = mod.pieces
        .filter((piece) => piece.id)
        .map((piece) => ({
            id: piece.id,
            team: piece.team,
            type: piece.type,
            name: mod.describePiece(piece),
            glyph: GLYPH[piece.team]?.[piece.type] ?? "?",
            x: piece.position.x,
            y: piece.position.y,
            label: posLabel(piece.position),
            alive: !piece.dead,
            health: Math.round(piece.health * 10) / 10,
            maxHealth: piece.maxHealth.result,
            attack: piece.attackDamage.result,
            defense: piece.defense.result,
            critRate: piece.criticalRate.result,
            critDamage: piece.criticalDamage.result,
            weight: piece.weight.result,
            statusEffects: piece.statusEffects
                .filter((effect) => effect.available)
                .map((effect) => ({
                    id: effect.id,
                    name: effect.name,
                    description: effect.description,
                    level: effect.level ?? null,
                })),
        }))
        .sort((a, b) => {
            if (a.team !== b.team) return a.team === "black" ? -1 : 1;
            if (a.y !== b.y) return b.y - a.y;
            return a.x - b.x;
        });

    const cards = { black: [], red: [] };
    for (const team of ["black", "red"]) {
        const player = mod.getPlayerFromTeam(team);
        cards[team] = player.actionCards.map((card, index) => cardInfo(mod, card, index, team));
    }

    const black = collectLegal(mod, "black", state);
    const red = collectLegal(mod, "red", state);

    return {
        round: state.round,
        team: teamToMove,
        victory: mod.getVictory(),
        pieces: pieceList,
        cards,
        handLimit: HAND_LIMIT,
        legal: { black, red },
        draw: {
            handSize: cards.black.length,
            handLimit: HAND_LIMIT,
            full: cards.black.length >= HAND_LIMIT,
            note:
                cards.black.length >= HAND_LIMIT
                    ? "手牌已满：抽卡不会拿到新牌，只会消耗回合（跳过）"
                    : "抽卡会拿一张随机技能卡并消耗回合",
        },
    };
}

/* ------------------------- 文本渲染 ------------------------- */

function statusLine(analysis) {
    const side = analysis.team === "red" ? "红方（玩家）" : "黑方（GPT）";
    let text = `第 ${analysis.round} 回合 · 轮到 ${side}`;
    const turn = analysis.turn;
    if (turn && turn.turnId === analysis.round) {
        if (turn.status === "waiting") text += " · 状态：等待 GPT 提交着法";
        else if (turn.status === "planned") text += " · 状态：GPT 已提交着法，等页面执行";
        else if (turn.status === "done") text += " · 状态：GPT 这一轮已执行";
    }
    if (analysis.gameOver) {
        const winner = analysis.gameOver.winner === "red" ? "红方" : analysis.gameOver.winner === "black" ? "黑方" : "未知";
        text += ` · 对局结束：${winner}获胜`;
    }
    return text;
}

function boardLines(analysis) {
    const grid = Array.from({ length: 10 }, () => Array(9).fill(null));
    for (const piece of analysis.pieces) {
        if (!piece.alive) continue;
        if (piece.y < 0 || piece.y > 9 || piece.x < 0 || piece.x > 8) continue;
        grid[piece.y][piece.x] = piece;
    }
    // 按显示宽度对齐（汉字算 2 列，"·" 算 1 列）
    const displayPad = (text, width) => {
        let used = 0;
        for (const ch of text) used += ch.codePointAt(0) > 255 ? 2 : 1;
        return text + " ".repeat(Math.max(0, width - used));
    };
    const lines = [];
    lines.push("     A   B   C   D   E   F   G   H   I");
    lines.push("   +----------------------------------+");
    for (let y = 9; y >= 0; y--) {
        const cells = [];
        for (let x = 0; x <= 8; x++) {
            const piece = grid[y][x];
            cells.push(displayPad(piece ? piece.glyph : "·", 2));
        }
        lines.push(`${y}  |  ${cells.join("  ")}|  ${y}`);
        if (y === 5) lines.push("   | - - - - - 楚 河  汉 界 - - - - - |");
    }
    lines.push("   +----------------------------------+");
    lines.push("     A   B   C   D   E   F   G   H   I");
    lines.push("（上方 y=9 是黑方底线，下方 y=0 是红方底线；列 A-I 对应 x=0-8）");
    return lines;
}

function effectText(piece) {
    if (!piece.statusEffects.length) return "";
    return (
        "  状态：" +
        piece.statusEffects
            .map((effect) => `${effect.name}${effect.description ? "（" + effect.description + "）" : ""}`)
            .join("；")
    );
}

function rosterLines(analysis, team) {
    const title = team === "black" ? "黑方（GPT）棋子" : "红方（玩家）棋子";
    const lines = [`${title}：`];
    for (const piece of analysis.pieces) {
        if (piece.team !== team) continue;
        const head = piece.alive ? " " : "†";
        const status = piece.alive
            ? `生命 ${fmt(piece.health)}/${fmt(piece.maxHealth)}  攻 ${fmt(piece.attack)}  防 ${fmt(piece.defense)}  暴击 ${pct(piece.critRate)}  暴伤 ${pct(piece.critDamage)}  重量 ${fmt(piece.weight)}`
            : "已阵亡";
        lines.push(
            `${head} ${piece.id.padEnd(15)} ${piece.name} ${piece.label.padEnd(3)}  ${status}${piece.alive ? effectText(piece) : ""}`
        );
    }
    return lines;
}

function handLines(analysis, team) {
    const title = team === "black" ? "黑方（GPT）手牌" : "红方（玩家）手牌";
    const cards = analysis.cards[team];
    if (!cards.length) return [`${title}：（空）`];
    const lines = [`${title}：`];
    for (const card of cards) {
        const limit = card.selector
            ? card.pieceType && card.pieceType !== "none"
                ? ` ｜只能指定 ${card.pieceType}`
                : " ｜可指定任意存活棋子"
            : "";
        lines.push(`  - ${card.name} [${card.id}]${limit}：${card.description}`);
    }
    return lines;
}

export function renderBoard(analysis) {
    const lines = [statusLine(analysis), "", ...boardLines(analysis), ""];
    lines.push(...rosterLines(analysis, "black"), "");
    lines.push(...rosterLines(analysis, "red"), "");
    lines.push(...handLines(analysis, "black"), "");
    lines.push(...handLines(analysis, "red"));
    if (analysis.team === "black" && (!analysis.turn || analysis.turn.status !== "waiting")) {
        lines.push("", "提示：当前没有等待 GPT 提交的回合记录（玩家可能还没走完进入 GPT 回合的那一步，可以用 wait 等一等）。");
    }
    return lines.join("\n");
}

export function renderMoves(analysis) {
    const lines = [`=== 黑方（GPT）合法行动 · 第 ${analysis.round} 回合 ===`];
    const { moves, attacks } = analysis.legal.black;

    lines.push("", `一、移动（只能走到空格，共 ${moves.length} 个）`);
    const moveGroups = new Map();
    for (const move of moves) {
        if (!moveGroups.has(move.pieceId)) moveGroups.set(move.pieceId, []);
        moveGroups.get(move.pieceId).push(move);
    }
    for (const [pieceId, list] of moveGroups) {
        const info = analysis.pieces.find((piece) => piece.id === pieceId);
        lines.push(`  ${pieceId}（${list[0].piece} @ ${info ? info.label : "?"}）`);
        lines.push("    可走到：" + list.map((move) => move.toLabel).join(" "));
    }

    lines.push("", `二、攻击（共 ${attacks.length} 个；伤害为按当前数值与固定种子推算的预计值）`);
    let currentPiece = null;
    for (const attack of attacks) {
        if (attack.pieceId !== currentPiece) {
            currentPiece = attack.pieceId;
            const info = analysis.pieces.find((piece) => piece.id === attack.pieceId);
            lines.push(`  ${attack.pieceId}（${attack.piece} @ ${info ? info.label : "?"}）`);
        }
        const crit = attack.isCritical ? "暴击" : "不暴击";
        const after = Math.max(0, Math.round((attack.targetHealth - attack.expectedDamage) * 10) / 10);
        lines.push(
            `    → ${attack.target} ${attack.targetId} @ ${attack.targetLabel}：预计 ${fmt(attack.expectedDamage)} 伤害（${crit}）；目标生命 ${fmt(attack.targetHealth)}/${fmt(attack.targetMaxHealth)} → ${fmt(after)}${attack.lethal ? "，致死" : ""}`
        );
    }

    lines.push("", "三、手牌（出牌不消耗回合，可以放在走子/攻击/抽卡之前，可连续出多张）");
    if (!analysis.cards.black.length) {
        lines.push("  （空）");
    } else {
        for (const card of analysis.cards.black) {
            const limit = card.selector
                ? card.pieceType && card.pieceType !== "none"
                    ? `只能指定 ${card.pieceType}`
                    : "可指定任意存活棋子"
                : "无需目标";
            lines.push(`  - ${card.name} [${card.id}]（${limit}）：${card.description}`);
            if (card.selector && card.eligible.length) {
                lines.push(
                    "      可选目标：" +
                        card.eligible.map((target) => `${target.id}(${target.name}@${target.label})`).join("、")
                );
            }
        }
    }

    lines.push("", `四、抽卡：${analysis.draw.note}（手牌 ${analysis.draw.handSize}/${analysis.draw.handLimit}）`);
    return lines.join("\n");
}
