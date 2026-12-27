#!/usr/bin/env node
/**
 * 千宁象棋 · GPT 对局桥（tools/gpt-relay.mjs）
 *
 * 作用：让「在浏览器里下棋的玩家」和「在聊天窗口里思考的 GPT」共用同一局棋。
 *
 *   1. 静态托管项目文件（与 server.py 等价，只监听 127.0.0.1），
 *      所以只启动这一个进程就能打开 http://localhost:1930/gpt.html 下棋；
 *   2. 提供一组同源 JSON 接口：
 *        POST /api/turn   { turnId, state }              轮到 GPT：页面发布局面
 *        GET  /api/plan?turnId=N                         页面轮询 GPT 的着法计划
 *        POST /api/plan   { turnId, plan }               GPT 这边（CLI）提交计划
 *        POST /api/result { turnId, ok, error, state }   页面回报执行结果
 *        POST /api/state  { state }                      页面同步最新局面（开局/悔棋）
 *        POST /api/over   { winner, state }              页面报告终局
 *        GET  /api/status                                汇总状态（CLI status）
 *        GET  /api/state                                 最新局面快照（CLI board/moves）
 *        GET  /api/wait?timeout=ms                       阻塞到「有回合在等 GPT」或超时
 *        POST /api/reset                                 清空对局桥里的记录
 *   3. 提供命令行子命令（给 GPT 在终端里用）：
 *        node tools/gpt-relay.mjs serve [port]   启动对局桥（默认 1930）
 *        node tools/gpt-relay.mjs status         查看当前对局状态
 *        node tools/gpt-relay.mjs board          打印棋盘、棋子属性、手牌
 *        node tools/gpt-relay.mjs moves          列出黑方全部合法行动
 *        node tools/gpt-relay.mjs play '<plan>'  提交着法计划（JSON，或 @文件）
 *        node tools/gpt-relay.mjs wait [秒]      等到有回合在等 GPT
 *        node tools/gpt-relay.mjs reset          清空记录
 *
 * 数据持久化在 .workbuddy/gpt-relay/relay.json：桥重启后仍能接上页面正在等待的回合。
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, ".workbuddy", "gpt-relay");
const DATA_FILE = path.join(DATA_DIR, "relay.json");
const DEFAULT_PORT = 1930;
const SNAPSHOT_VERSION = 3;

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
};

const TEAM_LABEL = { red: "红方", black: "黑方", none: "无" };
const teamOfRound = (round) => (round % 2 === 0 ? "red" : "black");

/* ============================== 数据 ============================== */

function emptyDb() {
    return {
        seq: 0,
        latestState: null,
        /**
         * 当前（或最近一次）GPT 回合：
         * { turnId, status: "waiting" | "planned" | "done", state, plan, ok, error, createdAt, updatedAt, plannedAt }
         */
        turn: null,
        last: null,
        history: [],
        gameOver: null,
    };
}

function loadDb(dataFile) {
    try {
        const parsed = JSON.parse(fs.readFileSync(dataFile, "utf8"));
        if (parsed && typeof parsed === "object") return { ...emptyDb(), ...parsed };
    } catch {
        // 首次运行或文件损坏：从空记录开始
    }
    return emptyDb();
}

/* ============================== 小工具 ============================== */

function sendJson(res, status, data) {
    const text = JSON.stringify(data);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(text),
    });
    res.end(text);
}

function readJson(req, limit = 16 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new Error("请求体过大"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const text = Buffer.concat(chunks).toString("utf8") || "{}";
                resolve(JSON.parse(text));
            } catch {
                reject(new Error("请求体不是合法 JSON"));
            }
        });
        req.on("error", reject);
    });
}

function validateState(state) {
    if (!state || typeof state !== "object") return "缺少 state";
    if (state.version !== SNAPSHOT_VERSION) return `不支持的快照版本：${state.version}`;
    if (!Number.isInteger(state.round) || state.round < 0) return "state.round 无效";
    if (!Array.isArray(state.pieces) || !state.players) return "state 结构不完整";
    return null;
}

function validatePlan(plan) {
    if (!plan || typeof plan !== "object") return "计划必须是对象";
    if (!Array.isArray(plan.steps) || plan.steps.length === 0) return "计划里至少要有一个步骤";
    if (plan.steps.length > 16) return "计划步骤太多（至多 16 步）";
    for (let i = 0; i < plan.steps.length; i++) {
        const step = plan.steps[i];
        const where = `第 ${i + 1} 步`;
        if (!step || typeof step !== "object") return `${where}不是对象`;
        if (step.type === "draw") continue;
        if (step.type === "move") {
            if (typeof step.pieceId !== "string" || !step.pieceId) return `${where}缺少 pieceId`;
            if (!Number.isInteger(step.x) || step.x < 0 || step.x > 8) return `${where}的 x 必须是 0..8 的整数`;
            if (!Number.isInteger(step.y) || step.y < 0 || step.y > 9) return `${where}的 y 必须是 0..9 的整数`;
            continue;
        }
        if (step.type === "attack") {
            if (typeof step.pieceId !== "string" || !step.pieceId) return `${where}缺少 pieceId`;
            if (typeof step.targetId !== "string" || !step.targetId) return `${where}缺少 targetId`;
            continue;
        }
        if (step.type === "card") {
            if (typeof step.cardId !== "string" || !step.cardId) return `${where}缺少 cardId`;
            if (step.targetId !== undefined && typeof step.targetId !== "string") {
                return `${where}的 targetId 必须是字符串`;
            }
            continue;
        }
        return `${where}的 type 只能是 card / move / attack / draw`;
    }
    return null;
}

/* ============================== 对局桥服务 ============================== */

/**
 * 启动对局桥。
 * @param {{ port?: number, dataFile?: string, quiet?: boolean }} options
 * @returns {Promise<{ server: import("node:http").Server, port: number, close: () => Promise<void> }>}
 */
export async function startRelay(options = {}) {
    const port = options.port ?? DEFAULT_PORT;
    const dataFile = options.dataFile ?? DATA_FILE;
    const quiet = Boolean(options.quiet);

    let db = loadDb(dataFile);
    let waiters = [];

    const persist = () => {
        try {
            fs.mkdirSync(path.dirname(dataFile), { recursive: true });
            fs.writeFileSync(dataFile, JSON.stringify(db));
        } catch (error) {
            if (!quiet) console.warn(`[对局桥] 写入数据失败：${error.message}`);
        }
    };

    const wake = () => {
        const pending = waiters;
        waiters = [];
        for (const notify of pending) notify();
    };

    const commit = () => {
        db.seq = (db.seq ?? 0) + 1;
        persist();
        wake();
    };

    function statusPayload() {
        const state = db.latestState;
        const turn = db.turn;
        return {
            ok: true,
            seq: db.seq,
            now: Date.now(),
            hasState: state !== null,
            round: state ? state.round : null,
            team: state ? teamOfRound(state.round) : null,
            turn: turn
                ? {
                      turnId: turn.turnId,
                      status: turn.status,
                      hasPlan: turn.plan !== null,
                      planSummary: turn.plan?.summary ?? null,
                      steps: turn.plan?.steps?.length ?? 0,
                      ok: turn.ok ?? null,
                      error: turn.error ?? null,
                      createdAt: turn.createdAt ?? null,
                      updatedAt: turn.updatedAt ?? null,
                  }
                : null,
            last: db.last,
            gameOver: db.gameOver,
            blackCards: state?.players?.black?.actionCards ?? [],
            redCards: state?.players?.red?.actionCards ?? [],
        };
    }

    function waitForWaitingTurn(timeoutMs) {
        return new Promise((resolve) => {
            let timer = null;
            const cleanup = () => {
                if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                }
                waiters = waiters.filter((fn) => fn !== check);
            };
            const finish = (value) => {
                cleanup();
                resolve(value);
            };
            const check = () => {
                if (db.turn && db.turn.status === "waiting") finish(true);
            };
            waiters.push(check);
            timer = setTimeout(() => finish(false), Math.max(0, Math.min(timeoutMs, 60000)));
            check();
        });
    }

    /* ----------------------------- API 处理 ----------------------------- */

    async function handleApi(req, res, url) {
        const route = `${req.method} ${url.pathname}`;

        if (route === "GET /api/ping") {
            sendJson(res, 200, { ok: true, name: "qianning-gpt-relay", seq: db.seq });
            return;
        }

        if (route === "GET /api/status") {
            sendJson(res, 200, statusPayload());
            return;
        }

        if (route === "GET /api/state") {
            sendJson(res, 200, {
                ok: true,
                seq: db.seq,
                last: db.last,
                gameOver: db.gameOver,
                turn: db.turn
                    ? { turnId: db.turn.turnId, status: db.turn.status, ok: db.turn.ok ?? null }
                    : null,
                state: db.latestState,
            });
            return;
        }

        if (route === "GET /api/wait") {
            const timeout = Number(url.searchParams.get("timeout") ?? 25000);
            const waiting = await waitForWaitingTurn(Number.isFinite(timeout) ? timeout : 25000);
            sendJson(res, 200, { ...statusPayload(), waiting });
            return;
        }

        if (route === "POST /api/turn") {
            const body = await readJson(req);
            if (!Number.isInteger(body.turnId) || body.turnId < 0) {
                sendJson(res, 400, { ok: false, error: "turnId 无效" });
                return;
            }
            const stateError = validateState(body.state);
            if (stateError) {
                sendJson(res, 400, { ok: false, error: stateError });
                return;
            }
            const now = Date.now();
            const turn = db.turn;
            if (turn && turn.turnId === body.turnId && turn.status === "waiting") {
                // 同一回合重复发布（例如只出牌后的续等）：刷新局面即可
                turn.state = body.state;
                turn.updatedAt = now;
            } else {
                db.turn = {
                    turnId: body.turnId,
                    status: "waiting",
                    state: body.state,
                    plan: null,
                    ok: null,
                    error: null,
                    createdAt: now,
                    updatedAt: now,
                };
            }
            db.latestState = body.state;
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq, turnId: body.turnId });
            return;
        }

        if (route === "GET /api/plan") {
            const turnId = Number(url.searchParams.get("turnId"));
            const turn = db.turn;
            if (!turn) {
                sendJson(res, 200, { status: "none" });
                return;
            }
            if (turn.turnId !== turnId) {
                sendJson(res, 200, { status: "stale", currentTurnId: turn.turnId });
                return;
            }
            if (turn.status === "done") {
                sendJson(res, 200, { status: "done", ok: turn.ok, error: turn.error });
                return;
            }
            if (turn.plan === null) {
                sendJson(res, 200, { status: "waiting", turnId });
                return;
            }
            if (turn.status === "waiting") {
                turn.status = "planned";
                turn.plannedAt = Date.now();
                turn.updatedAt = turn.plannedAt;
                commit();
            }
            sendJson(res, 200, { status: "plan", turnId, plan: turn.plan });
            return;
        }

        if (route === "POST /api/plan") {
            const body = await readJson(req);
            const turn = db.turn;
            if (!turn) {
                sendJson(res, 409, { ok: false, error: "现在还没有收到局面：玩家还没走完进入 GPT 回合的那一步" });
                return;
            }
            if (body.turnId !== undefined && body.turnId !== turn.turnId) {
                sendJson(res, 409, {
                    ok: false,
                    error: `turnId 不匹配：当前等 GPT 的回合是 ${turn.turnId}，收到 ${body.turnId}`,
                    currentTurnId: turn.turnId,
                });
                return;
            }
            if (turn.status === "done") {
                sendJson(res, 409, { ok: false, error: `第 ${turn.turnId} 回合的 GPT 行动已经结束`, currentTurnId: turn.turnId });
                return;
            }
            if (turn.plan !== null) {
                sendJson(res, 409, { ok: false, error: `第 ${turn.turnId} 回合已经提交过计划了`, currentTurnId: turn.turnId });
                return;
            }
            const planError = validatePlan(body.plan);
            if (planError) {
                sendJson(res, 400, { ok: false, error: planError });
                return;
            }
            const plan = {
                summary: typeof body.plan.summary === "string" ? body.plan.summary : "",
                steps: body.plan.steps,
            };
            turn.plan = plan;
            turn.status = "planned";
            turn.plannedAt = Date.now();
            turn.updatedAt = turn.plannedAt;
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq, turnId: turn.turnId, summary: plan.summary });
            return;
        }

        if (route === "POST /api/result") {
            const body = await readJson(req);
            const stateError = body.state === undefined ? null : validateState(body.state);
            if (stateError) {
                sendJson(res, 400, { ok: false, error: stateError });
                return;
            }
            const now = Date.now();
            if (body.state !== undefined) db.latestState = body.state;
            const turn = db.turn;
            if (turn && turn.turnId === body.turnId) {
                turn.status = "done";
                turn.ok = Boolean(body.ok);
                turn.error = typeof body.error === "string" ? body.error : null;
                turn.updatedAt = now;
                if (body.state !== undefined) turn.state = body.state;
                db.last = {
                    turnId: body.turnId,
                    ok: turn.ok,
                    error: turn.error,
                    summary: turn.plan?.summary ?? "",
                    at: now,
                };
                db.history.push({
                    turnId: body.turnId,
                    ok: turn.ok,
                    error: turn.error,
                    summary: turn.plan?.summary ?? "",
                    steps: turn.plan?.steps ?? [],
                    at: now,
                });
                if (db.history.length > 100) db.history.splice(0, db.history.length - 100);
            }
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq });
            return;
        }

        if (route === "POST /api/state") {
            const body = await readJson(req);
            const stateError = validateState(body.state);
            if (stateError) {
                sendJson(res, 400, { ok: false, error: stateError });
                return;
            }
            db.latestState = body.state;
            if (db.turn && db.turn.turnId !== body.state.round) {
                // 新开一局 / 悔棋 / 红方回合里同步来的局面：旧的等待记录已经作废
                db.turn = null;
            }
            if (db.gameOver) db.gameOver = null;
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq });
            return;
        }

        if (route === "POST /api/over") {
            const body = await readJson(req);
            const stateError = body.state === undefined ? null : validateState(body.state);
            if (stateError) {
                sendJson(res, 400, { ok: false, error: stateError });
                return;
            }
            if (body.state !== undefined) db.latestState = body.state;
            db.gameOver = {
                winner: typeof body.winner === "string" ? body.winner : null,
                at: Date.now(),
                round: db.latestState?.round ?? null,
            };
            if (db.turn && db.turn.status !== "done") {
                db.turn.status = "done";
                db.turn.updatedAt = Date.now();
            }
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq });
            return;
        }

        if (route === "POST /api/reset") {
            db = emptyDb();
            commit();
            sendJson(res, 200, { ok: true, seq: db.seq });
            return;
        }

        sendJson(res, 404, { ok: false, error: `未知接口：${route}` });
    }

    /* ----------------------------- 静态文件 ----------------------------- */

    function handleStatic(req, res, url) {
        if (req.method !== "GET" && req.method !== "HEAD") {
            sendJson(res, 405, { ok: false, error: "只支持 GET" });
            return;
        }
        let pathname;
        try {
            pathname = decodeURIComponent(url.pathname);
        } catch {
            sendJson(res, 400, { ok: false, error: "路径编码无效" });
            return;
        }
        if (pathname === "/") pathname = "/index.html";
        const target = path.resolve(ROOT, `.${pathname}`);
        if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
            sendJson(res, 403, { ok: false, error: "禁止访问项目目录之外的文件" });
            return;
        }
        fs.stat(target, (error, stat) => {
            if (error || !stat.isFile()) {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("404 Not Found");
                return;
            }
            res.writeHead(200, {
                "Content-Type": MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream",
                "Content-Length": stat.size,
                "Cache-Control": "no-store",
            });
            if (req.method === "HEAD") {
                res.end();
                return;
            }
            fs.createReadStream(target).pipe(res);
        });
    }

    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname.startsWith("/api/")) {
            handleApi(req, res, url).catch((error) => {
                try {
                    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
                } catch {
                    // 响应已发出
                }
            });
        } else {
            handleStatic(req, res, url);
        }
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve());
    });

    const actualPort = server.address().port;
    return {
        server,
        port: actualPort,
        close: () =>
            new Promise((resolve) => {
                for (const notify of waiters) notify();
                server.close(() => resolve());
                server.closeAllConnections?.();
            }),
    };
}

/* ============================== 命令行（GPT 用） ============================== */

const HELP = `千宁象棋 · GPT 对局桥

用法：
  node tools/gpt-relay.mjs serve [端口]        启动对局桥（默认 ${DEFAULT_PORT}，同时托管对局页面）
  node tools/gpt-relay.mjs status              查看当前对局状态
  node tools/gpt-relay.mjs board [--json]      打印棋盘、棋子属性与双方手牌
  node tools/gpt-relay.mjs moves [--json]      列出黑方（GPT）全部合法行动
  node tools/gpt-relay.mjs play '<计划JSON>'   提交 GPT 的着法计划（也可用 @文件路径）
  node tools/gpt-relay.mjs wait [秒]           等到有回合在等 GPT（默认 25 秒）
  node tools/gpt-relay.mjs reset               清空对局桥记录

计划 JSON 示例：
  {"summary":"炮二平五","steps":[{"type":"move","pieceId":"black-gun1","x":4,"y":7}]}
  {"summary":"高射炮+中卒前进","steps":[
      {"type":"card","cardId":"highGun","targetId":"black-gun1"},
      {"type":"move","pieceId":"black-pawn3","x":4,"y":5}]}
  {"summary":"吃兵","steps":[{"type":"attack","pieceId":"black-gun1","targetId":"red-pawn3"}]}
  {"summary":"抽一张卡","steps":[{"type":"draw"}]}

步骤：card 出牌（不消耗回合）→ move 走空格 / attack 攻击 / draw 抽卡（消耗回合，放最后）。
只出牌（没有消耗回合的步骤）也可以：页面执行完会把新局面重新发布，等下一步计划。

环境变量：GPT_RELAY_PORT（默认 ${DEFAULT_PORT}）、GPT_RELAY_URL（完整地址，优先于端口）。`;

function stripOptions(args) {
    const flags = new Set();
    const rest = [];
    for (const arg of args) {
        if (arg.startsWith("--")) flags.add(arg);
        else rest.push(arg);
    }
    return { flags, rest };
}

function cliBaseUrl(args) {
    if (process.env.GPT_RELAY_URL) return process.env.GPT_RELAY_URL.replace(/\/$/, "");
    let port = process.env.GPT_RELAY_PORT;
    for (const arg of args) {
        if (arg.startsWith("--port=")) port = arg.slice("--port=".length);
    }
    return `http://127.0.0.1:${Number(port) || DEFAULT_PORT}`;
}

async function requestJson(baseUrl, method, endpoint, body) {
    let response;
    try {
        response = await fetch(baseUrl + endpoint, {
            method,
            headers: body === undefined ? undefined : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new Error(`连不上对局桥（${baseUrl}）。请先运行：node tools/gpt-relay.mjs serve`);
    }
    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error(`对局桥返回了无法解析的内容（HTTP ${response.status}）`);
    }
    return { status: response.status, data };
}

function describeTurn(turn) {
    if (!turn) return "无（还没有轮到 GPT 的回合记录）";
    if (turn.status === "waiting") return `等待 GPT 提交着法（turnId=${turn.turnId}）`;
    if (turn.status === "planned") return `已提交着法，等页面执行（turnId=${turn.turnId}）`;
    if (turn.status === "done") {
        return `第 ${turn.turnId} 回合已结束（${turn.ok === false ? "执行失败：" + (turn.error ?? "") : "执行成功"}）`;
    }
    return `turnId=${turn.turnId}，状态 ${turn.status}`;
}

function printStatus(position, s, prefix = "") {
    const lines = [];
    if (!s.hasState) {
        lines.push("对局尚未开始：还没收到任何局面（等玩家在页面上下第一步）");
    } else {
        const side = s.team === "red" ? "红方（玩家）" : "黑方（GPT）";
        lines.push(`第 ${s.round} 回合 · 轮到 ${side}`);
    }
    lines.push(`GPT 回合记录：${describeTurn(s.turn)}`);
    if (s.last) {
        lines.push(
            `最近一次结果：第 ${s.last.turnId} 回合 ${s.last.ok ? "执行成功" : "执行失败（" + (s.last.error ?? "") + "）"}${
                s.last.summary ? " · " + s.last.summary : ""
            }`
        );
    }
    if (s.gameOver) {
        const winner = s.gameOver.winner ? TEAM_LABEL[s.gameOver.winner] ?? s.gameOver.winner : "未知";
        lines.push(`对局结束：${winner}获胜（第 ${s.gameOver.round ?? "?"} 回合）`);
    }
    lines.push(`黑方（GPT）手牌：${s.blackCards.length ? s.blackCards.join(", ") : "（空）"}`);
    lines.push(`红方（玩家）手牌：${s.redCards.length ? s.redCards.join(", ") : "（空）"}`);
    out(prefix + lines.join("\n" + prefix));
}

const out = (text) => process.stdout.write(text + "\n");

async function runCli(argv) {
    const command = argv[0] ?? "status";
    const { flags, rest } = stripOptions(argv.slice(1));
    const baseUrl = cliBaseUrl(argv);

    if (command === "help" || flags.has("--help") || flags.has("-h")) {
        out(HELP);
        return 0;
    }

    if (command === "serve") {
        const portArg = rest[0] ?? process.env.GPT_RELAY_PORT ?? DEFAULT_PORT;
        const port = Number(portArg);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
            console.error(`端口无效：${portArg}`);
            return 1;
        }
        try {
            const relay = await startRelay({ port });
            out(`🐾 千宁象棋 · GPT 对局桥已启动`);
            out(`   对局页面：http://localhost:${relay.port}/gpt.html`);
            out(`   数据文件：${path.relative(ROOT, DATA_FILE)}`);
            out(`   按 Ctrl+C 停止`);
            return 0;
        } catch (error) {
            console.error(`启动失败：${error.message}${error.code === "EADDRINUSE" ? `（端口 ${port} 已被占用，换一个：node tools/gpt-relay.mjs serve 1931）` : ""}`);
            return 1;
        }
    }

    if (command === "reset") {
        const { data } = await requestJson(baseUrl, "POST", "/api/reset", {});
        out(`已清空对局桥记录（seq=${data.seq}）`);
        return 0;
    }

    if (command === "status") {
        const { data } = await requestJson(baseUrl, "GET", "/api/status");
        printStatus(out, data);
        return 0;
    }

    if (command === "wait") {
        const seconds = Number(rest[0] ?? 25);
        const timeout = Math.round((Number.isFinite(seconds) ? Math.min(Math.max(seconds, 1), 60) : 25) * 1000);
        const { data } = await requestJson(baseUrl, "GET", `/api/wait?timeout=${timeout}`);
        printStatus(out, data);
        if (!data.waiting) {
            out("（等待超时：目前没有正在等 GPT 的回合）");
            return 2;
        }
        return 0;
    }

    if (command === "board" || command === "moves") {
        const { data } = await requestJson(baseUrl, "GET", "/api/state");
        if (!data.state) {
            console.error("还没有收到局面：玩家还没在页面上下第一步。");
            return 2;
        }
        const { analyzeState, renderBoard, renderMoves } = await import("./gpt-headless.mjs");
        const analysis = await analyzeState(data.state);
        analysis.turn = data.turn;
        analysis.last = data.last;
        analysis.gameOver = data.gameOver;
        const text = command === "board" ? renderBoard(analysis, data.state) : renderMoves(analysis);
        if (flags.has("--json")) out(JSON.stringify(analysis, null, 2));
        else out(text);
        return 0;
    }

    if (command === "play") {
        let raw = rest[0];
        if (!raw) {
            console.error("用法：node tools/gpt-relay.mjs play '<计划JSON>'（或 @文件路径）");
            return 1;
        }
        if (raw.startsWith("@")) {
            try {
                raw = fs.readFileSync(raw.slice(1), "utf8");
            } catch (error) {
                console.error(`读取计划文件失败：${error.message}`);
                return 1;
            }
        }
        let plan;
        try {
            plan = JSON.parse(raw);
        } catch (error) {
            console.error(`计划不是合法 JSON：${error.message}`);
            return 1;
        }
        if (Array.isArray(plan)) plan = { steps: plan };
        // 先确认当前确实在等 GPT
        const status = (await requestJson(baseUrl, "GET", "/api/status")).data;
        if (!status.turn || status.turn.status !== "waiting") {
            console.error("现在没有在等 GPT 提交的回合：");
            printStatus(console.error, status);
            return 2;
        }
        let turnId = status.turn.turnId;
        for (const flag of flags) {
            if (flag.startsWith("--turn=")) turnId = Number(flag.slice("--turn=".length));
        }
        const { status: httpStatus, data } = await requestJson(baseUrl, "POST", "/api/plan", {
            turnId,
            plan,
        });
        if (!data.ok) {
            console.error(`提交失败：${data.error}`);
            return httpStatus === 200 ? 0 : 1;
        }
        out(`已提交第 ${data.turnId} 回合的计划${data.summary ? "「" + data.summary + "」" : ""}，页面会在一秒内执行。`);
        return 0;
    }

    console.error(`未知子命令：${command}\n`);
    console.error(HELP);
    return 1;
}

const isMain =
    process.argv[1] &&
    path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
    runCli(process.argv.slice(2))
        .then((code) => {
            if (code) process.exitCode = code;
        })
        .catch((error) => {
            console.error(error.message ?? error);
            process.exitCode = 1;
        });
}
