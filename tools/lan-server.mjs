#!/usr/bin/env node
/**
 * 千宁象棋 · 局域网联机同步服务器（tools/lan-server.mjs）
 *
 * 只做四件事，不运行任何游戏规则、不解读局面内容：
 *   1. 静态托管页面（只放行页面运行必需的文件：online.html / style.css / 棋盘图 / dist 下的 js）；
 *   2. 保存「最新一份世界快照」并递增 rev，用 SSE 广播给所有连接的浏览器；
 *   3. 维护每个座位（红 / 黑）是否在线，供两端显示「等待对手加入」；
 *   4. 转发简易聊天：校验文本、限频、保存最近若干条并广播（不做任何鉴权）。
 *
 * 接口：
 *   GET  /api/stream?clientId=..&team=red|black   SSE：首帧 {type:"sync", rev, snapshot, seats, chat}，
 *                                                随后 {type:"snapshot", rev, origin, snapshot} / {type:"presence", seats}
 *                                                / {type:"chat", message}
 *   POST /api/push   {clientId, team, snapshot}  -> {ok:true, rev}
 *   POST /api/chat   {clientId, team, text}      -> {ok:true, message}
 *   GET  /api/room                                -> {rev, seats}
 *
 * 用法：node tools/lan-server.mjs [端口]（默认 1949，也可用环境变量 LAN_PORT）
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEFAULT_PORT = 1949;
/** 与 snapshot.ts 的 SNAPSHOT_VERSION 保持一致：版本不同的页面互相之间不能装载快照。 */
const SNAPSHOT_VERSION = 3;
const MAX_PUSH_BYTES = 8 * 1024 * 1024;
const HEARTBEAT_MS = 15000;
/** 聊天：只保留最近多少条历史、单条最大字数（按码点）、同一客户端两次发送的最小间隔。 */
const CHAT_HISTORY_LIMIT = 50;
const CHAT_MAX_LENGTH = 200;
const CHAT_MIN_INTERVAL_MS = 400;

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
};

/* ------------------------------ 参数 ------------------------------ */

function parsePort(argv) {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith("--port=")) return Number(arg.slice("--port=".length));
        if (arg === "--port") return Number(argv[i + 1]);
        if (/^\d+$/.test(arg)) return Number(arg);
    }
    if (process.env.LAN_PORT) return Number(process.env.LAN_PORT);
    return DEFAULT_PORT;
}

const requestedPort = parsePort(process.argv.slice(2));
if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    console.error(`无效端口：${requestedPort}`);
    process.exit(1);
}

/* ------------------------------ 房间状态（只在内存中） ------------------------------ */

/** 最新一份快照及递增版本号。服务器重启后清空，由客户端重新推上当前局面。 */
const room = {
    rev: 0,
    latest: null,
    /** 最近的聊天消息（只在内存中，重启后清空）。 */
    chat: [],
    chatSeq: 0,
};

/** clientId -> 上次发送聊天的时间戳，用于简单限频。 */
const chatRate = new Map();

/** clientId -> { res, team, clientId }，一个 clientId 只保留一条连接。 */
const clients = new Map();

/** 把聊天文本整理成单行纯文本：去控制字符、压缩空白、去首尾空白、超长按码点截断。 */
function normalizeChatText(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned) return "";
    const chars = Array.from(cleaned);
    return chars.length > CHAT_MAX_LENGTH ? chars.slice(0, CHAT_MAX_LENGTH).join("") : cleaned;
}

function seats() {
    const result = { red: false, black: false };
    for (const client of clients.values()) {
        if (client.team === "red" || client.team === "black") result[client.team] = true;
    }
    return result;
}

function writeEvent(res, payload) {
    try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
        // 连接已断开，close 事件会负责清理
    }
}

function broadcast(payload, except = null) {
    for (const client of clients.values()) {
        if (client.res === except) continue;
        writeEvent(client.res, payload);
    }
}

function broadcastPresence() {
    broadcast({ type: "presence", seats: seats() });
}

/* ------------------------------ HTTP 小工具 ------------------------------ */

function sendJson(res, status, data) {
    const text = JSON.stringify(data);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(text),
    });
    res.end(text);
}

function readJson(req, limit = MAX_PUSH_BYTES) {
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

function validateSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return "缺少 snapshot";
    if (snapshot.version !== SNAPSHOT_VERSION) return `不支持的快照版本：${snapshot.version}`;
    if (!Number.isInteger(snapshot.round) || snapshot.round < 0) return "snapshot.round 无效";
    if (!Array.isArray(snapshot.pieces) || typeof snapshot.players !== "object" || snapshot.players === null) {
        return "snapshot 结构不完整";
    }
    return null;
}

/* ------------------------------ API ------------------------------ */

function handleStream(req, res, url) {
    const clientId =
        (url.searchParams.get("clientId") || "").trim() || `anon-${crypto.randomUUID()}`;
    const teamParam = url.searchParams.get("team");
    const team = teamParam === "red" || teamParam === "black" ? teamParam : null;

    // 同一座位被另一个浏览器（不同 clientId）占用：拒绝并告知，不占位。
    if (team !== null) {
        for (const other of clients.values()) {
            if (other.team === team && other.clientId !== clientId) {
                res.writeHead(200, {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Cache-Control": "no-store, no-transform",
                    Connection: "keep-alive",
                });
                writeEvent(res, { type: "seat-taken", team });
                res.end();
                return;
            }
        }
    }

    // 同一 clientId 的旧连接（例如断线重连的旧 socket）直接替换掉。
    const previous = clients.get(clientId);
    if (previous) {
        clients.delete(clientId);
        try {
            previous.res.end();
        } catch {
            // 已关闭
        }
    }

    res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");

    const client = { res, team, clientId };
    clients.set(clientId, client);
    writeEvent(res, {
        type: "sync",
        rev: room.rev,
        snapshot: room.latest,
        seats: seats(),
        chat: room.chat,
    });
    broadcastPresence();

    const heartbeat = setInterval(() => {
        try {
            res.write(": ping\n\n");
        } catch {
            // 忽略
        }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    const cleanup = () => {
        clearInterval(heartbeat);
        if (clients.get(clientId) === client) {
            clients.delete(clientId);
            broadcastPresence();
        }
    };
    req.on("close", cleanup);
    req.on("error", cleanup);
}

async function handleApi(req, res, url) {
    const route = url.pathname.slice("/api/".length);

    if (route === "stream" && req.method === "GET") {
        handleStream(req, res, url);
        return;
    }

    if (route === "room" && req.method === "GET") {
        sendJson(res, 200, { ok: true, rev: room.rev, seats: seats() });
        return;
    }

    if (route === "push") {
        if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "只支持 POST" });
            return;
        }
        let body;
        try {
            body = await readJson(req);
        } catch (error) {
            sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
            return;
        }
        const invalid = validateSnapshot(body.snapshot);
        if (invalid !== null) {
            sendJson(res, 400, { ok: false, error: invalid });
            return;
        }
        const clientId = typeof body.clientId === "string" ? body.clientId : "";
        const team = body.team === "red" || body.team === "black" ? body.team : null;

        room.rev += 1;
        room.latest = body.snapshot;
        broadcast({
            type: "snapshot",
            rev: room.rev,
            origin: clientId,
            team,
            snapshot: room.latest,
        });
        sendJson(res, 200, { ok: true, rev: room.rev });
        return;
    }

    if (route === "chat") {
        if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "只支持 POST" });
            return;
        }
        let body;
        try {
            body = await readJson(req, 4096);
        } catch (error) {
            sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
            return;
        }
        const text = normalizeChatText(body?.text);
        if (!text) {
            sendJson(res, 400, { ok: false, error: "消息不能为空" });
            return;
        }
        const clientId = typeof body?.clientId === "string" ? body.clientId : "";
        const now = Date.now();
        const last = chatRate.get(clientId) ?? 0;
        if (now - last < CHAT_MIN_INTERVAL_MS) {
            sendJson(res, 429, { ok: false, error: "发得太快了，稍等半秒再发" });
            return;
        }
        chatRate.set(clientId, now);
        if (chatRate.size > 200) {
            for (const [key, time] of chatRate) {
                if (now - time > CHAT_MIN_INTERVAL_MS) chatRate.delete(key);
            }
        }
        // 座位以当前 SSE 连接绑定的座位为准；断线时退回请求里带的 team。
        const connectedTeam = clients.get(clientId)?.team ?? null;
        const bodyTeam = body?.team === "red" || body?.team === "black" ? body.team : null;
        const team = connectedTeam ?? bodyTeam ?? "red";
        const message = { id: (room.chatSeq += 1), team, text, ts: now };
        room.chat.push(message);
        if (room.chat.length > CHAT_HISTORY_LIMIT) {
            room.chat.splice(0, room.chat.length - CHAT_HISTORY_LIMIT);
        }
        broadcast({ type: "chat", message });
        sendJson(res, 200, { ok: true, message });
        return;
    }

    sendJson(res, 404, { ok: false, error: `未知接口：${route}` });
}

/* ------------------------------ 静态文件（白名单） ------------------------------ */

const ROOT_ASSET_EXT = new Set([".html", ".css", ".png", ".jpg", ".jpeg", ".svg", ".ico"]);
const DIST_EXT = new Set([".js", ".map"]);

/**
 * 只放行页面运行必需的文件，不暴露源码、工具、存档与工作目录。
 * 允许：根目录下的页面/样式/图片；dist/ 下一层的 js 与 map。
 */
function isAllowedStatic(pathname) {
    if (pathname.startsWith("/dist/")) {
        const rest = pathname.slice("/dist/".length);
        if (rest.includes("/") || rest.startsWith(".")) return false;
        return DIST_EXT.has(path.extname(rest).toLowerCase());
    }
    const rest = pathname.slice(1);
    if (!rest || rest.includes("/")) return false;
    if (rest.startsWith(".")) return false;
    return ROOT_ASSET_EXT.has(path.extname(rest).toLowerCase());
}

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
    if (pathname === "/") pathname = "/online.html";
    if (!isAllowedStatic(pathname)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("404 Not Found");
        return;
    }
    const target = path.resolve(ROOT, `.${pathname}`);
    if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("403 Forbidden");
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

/* ------------------------------ 启动 ------------------------------ */

const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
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

function lanAddresses() {
    const list = [];
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
        for (const entry of entries ?? []) {
            if (entry.family === "IPv4" && !entry.internal) list.push(entry.address);
        }
    }
    return list;
}

server.once("error", (error) => {
    if (error.code === "EADDRINUSE") {
        console.error(`端口 ${requestedPort} 已被占用：请换一个端口，例如 node tools/lan-server.mjs ${requestedPort + 1}`);
    } else {
        console.error(`服务器启动失败：${error.message}`);
    }
    process.exit(1);
});

server.listen(requestedPort, "0.0.0.0", () => {
    const port = server.address().port;
    const lan = lanAddresses();
    console.log("");
    console.log("千宁象棋 · 局域网联机服务器已启动");
    console.log(`  本机（红方）：http://localhost:${port}/online.html?team=red`);
    console.log(`  本机（黑方）：http://localhost:${port}/online.html?team=black`);
    if (lan.length === 0) {
        console.log("  未找到局域网地址：请确认这台电脑已连接 Wi-Fi / 网线");
    } else {
        for (const ip of lan) {
            console.log(`  对手（红方）：http://${ip}:${port}/online.html?team=red`);
            console.log(`  对手（黑方）：http://${ip}:${port}/online.html?team=black`);
        }
    }
    console.log("  不带 team 参数打开时会自动选择一个空座位。");
    console.log("  Windows 首次启动如弹出防火墙提示，请允许 Node 通过「专用网络」。");
    console.log("  按 Ctrl+C 停止服务器（房间里的最新局面只在内存中，重启后清空）。");
    console.log("");
    // 给自测脚本识别端口
    console.log(`LAN_SERVER_READY ${JSON.stringify({ port })}`);
});

function shutdown() {
    for (const client of clients.values()) {
        try {
            client.res.end();
        } catch {
            // 忽略
        }
    }
    clients.clear();
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
