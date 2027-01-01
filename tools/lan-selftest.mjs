/**
 * 局域网联机自测：真实启动 tools/lan-server.mjs，拉起红 / 黑两个模拟客户端
 * （tools/lan-sim.mjs：假 DOM 里跑 dist/online.js，走真实 SSE + POST）。
 *
 * 剧本：红走炮 → 黑抽卡 → 红抽卡 → 黑出牌 → 黑炮打红马 → 红出牌 → 红兵前进。
 * 断言：
 * - 不是自己回合时交互被锁、点不动；远端回放结束后轮到谁谁就能行动；
 * - 两端每一步的 captureWorld() 逐字节一致，且与服务端最新快照一致；
 * - 对手的动作是被「逐条重演」的（回放统计 moves / draws / cards / attacks 增加），
 *   且没有一次回放失败或退回静默装载（failures === 0，fallbacks === 0）；
 * - 服务器静态托管只放行白名单文件；
 * - 聊天室接口：POST /api/chat 校验 / 限频 / 截断，SSE 广播，新连接首帧带历史。
 *
 * 用法：先 tsc 编译，再 node tools/lan-selftest.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outDir = path.join(__dirname, ".tmp-lan-selftest");
const serverPath = path.join(__dirname, "lan-server.mjs");
const simPath = path.join(__dirname, "lan-sim.mjs");

let failed = 0;
function check(condition, message) {
    console.log(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
    fs.rmSync(outDir, { recursive: true, force: true });
} catch {}
fs.mkdirSync(outDir, { recursive: true });

/* ------------------------------ 启动服务器 ------------------------------ */

const server = spawn(process.execPath, [serverPath, "0"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
});

let serverOut = "";
let serverErr = "";
const portReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`服务器未在 5 秒内就绪\n${serverOut}\n${serverErr}`)), 5000);
    server.stdout.on("data", (chunk) => {
        serverOut += chunk.toString();
        const match = /LAN_SERVER_READY (\{.*\})/.exec(serverOut);
        if (match) {
            clearTimeout(timer);
            try {
                resolve(JSON.parse(match[1]).port);
            } catch (error) {
                reject(error);
            }
        }
    });
    server.stderr.on("data", (chunk) => {
        serverErr += chunk.toString();
    });
    server.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`服务器提前退出（code=${code}）\n${serverErr}`));
    });
});

let port;
try {
    port = await portReady;
} catch (error) {
    console.error(String(error?.message ?? error));
    try {
        server.kill();
    } catch {}
    process.exit(1);
}
const base = `http://127.0.0.1:${port}`;
console.log(`服务器已启动：${base}`);

/* ------------------------------ 模拟客户端 ------------------------------ */

function startSim(team) {
    const child = spawn(process.execPath, [simPath, "--team", team, "--base", base, "--out", outDir], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let readyResolve;
    const ready = new Promise((resolve) => {
        readyResolve = resolve;
    });
    child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (/\[sim:red\] READY/.test(output)) readyResolve();
    });
    child.stderr.on("data", (chunk) => {
        output += chunk.toString();
    });
    const done = new Promise((resolve) => {
        child.on("exit", (code) => resolve(code));
    });
    return { child, ready, done, output: () => output };
}

async function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

const redSim = startSim("red");
let blackSim = null;

try {
    await withTimeout(redSim.ready, 15000, "红方就绪");
    blackSim = startSim("black");
    const [redCode, blackCode] = await withTimeout(
        Promise.all([redSim.done, blackSim.done]),
        90000,
        "模拟客户端完成"
    );

    if (redCode !== 0) console.log(`--- 红方输出 ---\n${redSim.output()}`);
    if (blackCode !== 0) console.log(`--- 黑方输出 ---\n${blackSim.output()}`);
    check(redCode === 0 && blackCode === 0, `红黑双方模拟客户端正常退出（red=${redCode}, black=${blackCode}）`);

    const readJson = (name) => {
        const file = path.join(outDir, `${name}.json`);
        if (!fs.existsSync(file)) return null;
        return JSON.parse(fs.readFileSync(file, "utf8"));
    };
    const snapshotText = (value) => JSON.stringify(value?.snapshot ?? null);
    const statsOf = (value) => value?.stats ?? {};
    const cardsOf = (value, seat) => value?.snapshot?.players?.[seat]?.actionCards?.length ?? -1;

    const redStep1 = readJson("red-step1");
    const redStep2 = readJson("red-step2");
    const redStep3 = readJson("red-step3");
    const redStep4 = readJson("red-step4");
    const redFinal = readJson("red-final");
    const blackStep1 = readJson("black-step1");
    const blackAfterLoot = readJson("black-after-loot");
    const blackStep2 = readJson("black-step2");
    const blackAfterCard = readJson("black-after-card");
    const blackAfterAttack = readJson("black-after-attack");
    const blackFinal = readJson("black-final");

    check(
        Boolean(
            redStep1 &&
                redStep2 &&
                redStep3 &&
                redStep4 &&
                redFinal &&
                blackStep1 &&
                blackAfterLoot &&
                blackStep2 &&
                blackAfterCard &&
                blackAfterAttack &&
                blackFinal
        ),
        "全部步骤快照文件都已写出"
    );

    // 1. 红走炮 → 黑收到
    if (redStep1 && blackStep1) {
        check(redStep1.round === 1, `红方走子后进入第 1 回合（实际 ${redStep1.round}）`);
        check(redStep1.lockedAfterMove === true, "红方走子结束后（轮到黑方）交互锁立即生效");
        check(redStep1.blockedWhileWaiting === false, "非自己回合点击棋子被拦截");
        check(
            blackStep1.lockedAtStart === true && blackStep1.earlyClick === false && blackStep1.unchangedAtStart === true,
            "黑方开局不是自己的回合：交互锁生效，点击无效且局面不变"
        );
        check(blackStep1.round === 1, `黑方收到红方走子后的局面（round=${blackStep1.round}）`);
        check(snapshotText(blackStep1) === snapshotText(redStep1), "黑方世界快照与红方走子后的快照逐字节一致");
        check(
            statsOf(blackStep1).moves === 1 && statsOf(blackStep1).actions === 1 && statsOf(blackStep1).failures === 0,
            `黑方把红方走子当作真人操作重演了 1 次（moves=${statsOf(blackStep1).moves}, actions=${statsOf(blackStep1).actions}, failures=${statsOf(blackStep1).failures}）`
        );
    }

    // 2. 黑抽卡 → 红收到
    if (redStep2 && blackAfterLoot) {
        check(redStep2.round === 2 && blackAfterLoot.round === 2, `黑方抽卡后进入第 2 回合（red=${redStep2.round}, black=${blackAfterLoot.round}）`);
        check(redStep2.lockedAfterRemote === false, "远端回放结束、轮到红方：交互锁已释放");
        check(snapshotText(redStep2) === snapshotText(blackAfterLoot), "红方装载后的快照与黑方抽卡后的快照逐字节一致");
        check(
            statsOf(redStep2).draws === 1 && statsOf(redStep2).failures === 0,
            `红方把黑方抽卡重演了 1 次（draws=${statsOf(redStep2).draws}, failures=${statsOf(redStep2).failures}）`
        );
        check(cardsOf(redStep2, "black") === 1 && cardsOf(redStep2, "red") === 0, `黑方手牌 1 张并同步给红方（红 ${cardsOf(redStep2, "red")} / 黑 ${cardsOf(redStep2, "black")}）`);
    }

    // 3. 黑出牌（不结束回合）→ 红回放出牌
    if (blackAfterCard && redStep3) {
        const blackCard = blackAfterCard.blackCard ?? {};
        check(blackAfterCard.round === 3, `黑方出牌不消耗回合（仍为第 ${blackAfterCard.round} 回合）`);
        check(
            cardsOf(blackAfterCard, "black") === 0 && cardsOf(blackAfterCard, "red") === 1,
            `黑方打出「${blackCard.cardId}」（目标 ${blackCard.targetId}）后手牌归零，红方仍有 1 张`
        );
        check(
            statsOf(redStep3).cards === 1 && statsOf(redStep3).attacks === 1 && statsOf(redStep3).failures === 0,
            `红方把黑方出牌重演了 1 次（cards=${statsOf(redStep3).cards}），随后还会重演攻击（attacks=${statsOf(redStep3).attacks}）`
        );
    }

    // 4. 黑炮打红马 → 红回放攻击
    if (redStep3 && blackAfterAttack) {
        check(redStep3.round === 4 && blackAfterAttack.round === 4, `黑方攻击后进入第 4 回合（red=${redStep3.round}, black=${blackAfterAttack.round}）`);
        check(snapshotText(redStep3) === snapshotText(blackAfterAttack), "红方回放「出牌 + 攻击」后的快照与黑方逐字节一致");
        check(
            statsOf(redStep3).attacks === 1 && statsOf(redStep3).failures === 0,
            `红方把黑方攻击重演了 1 次（attacks=${statsOf(redStep3).attacks}, failures=${statsOf(redStep3).failures}）`
        );
    }

    // 5. 红出牌（红方自己的出牌是本地真人操作，不记入回放统计；回放统计仍只累计黑方那张卡）
    if (redStep4) {
        check(redStep4.round === 4, `红方出牌不消耗回合（round=${redStep4.round}）`);
        check(
            cardsOf(redStep4, "red") === 0 && statsOf(redStep4).cards === 1 && statsOf(redStep4).failures === 0,
            `红方打出自己的卡后手牌归零；回放统计仍为 1 张（黑方那张，cards=${statsOf(redStep4).cards}）`
        );
    }

    // 6. 红兵前进 → 黑回放
    if (redFinal && blackFinal) {
        check(redFinal.round === 5 && blackFinal.round === 5, `双方最终都停在第 5 回合（round=${redFinal.round}/${blackFinal.round}）`);
        check(redFinal.lockedAfterMyMove === true, "红方走子结束后（轮到黑方）交互锁重新生效");
        check(snapshotText(redFinal) === snapshotText(blackFinal), "两端最终的世界快照逐字节一致");
        const rs = statsOf(redFinal);
        const bs = statsOf(blackFinal);
        check(
            rs.draws === 1 && rs.cards === 1 && rs.attacks === 1 && rs.moves === 0 && rs.failures === 0 && rs.fallbacks === 0,
            `红方回放统计：抽卡 ${rs.draws} / 出牌 ${rs.cards} / 攻击 ${rs.attacks} / 走子 ${rs.moves}，失败 ${rs.failures}，兜底 ${rs.fallbacks}`
        );
        check(
            bs.moves === 2 && bs.draws === 1 && bs.cards === 1 && bs.attacks === 0 && bs.failures === 0 && bs.fallbacks === 0,
            `黑方回放统计：走子 ${bs.moves} / 抽卡 ${bs.draws} / 出牌 ${bs.cards} / 攻击 ${bs.attacks}，失败 ${bs.failures}，兜底 ${bs.fallbacks}`
        );
    }

    // 服务端最新快照（直接读一次 SSE 首帧）
    const sync = await readFirstSync(base);
    check(sync !== null && sync.snapshot !== null, "服务端保存了最新快照");
    check(
        sync !== null && snapshotText({ snapshot: sync.snapshot }) === snapshotText(redFinal),
        "服务端最新快照与两端最终快照一致"
    );
    const roomResponse = await fetch(`${base}/api/room`);
    const roomData = await roomResponse.json();
    check(
        roomData.rev === 8 && roomData.seats.red === false && roomData.seats.black === false,
        `服务端 rev=8 且客户端退出后座位已释放（rev=${roomData.rev}）`
    );

    // 简易聊天室：SSE 首帧带历史、POST 校验 / 限频 / 截断、广播到达其他连接
    const chatReader = openStream("clientId=selftest-chat-reader&team=red");
    const chatSyncBefore = await chatReader.next((m) => m.type === "sync", 3000, "聊天 SSE 首帧");
    check(chatSyncBefore !== null && Array.isArray(chatSyncBefore.chat), "聊天：首帧 sync 带 chat 数组（初始为空历史）");

    const postChat = async (payload) => {
        const response = await fetch(`${base}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        let data = null;
        try {
            data = await response.json();
        } catch {}
        return { status: response.status, data };
    };

    const firstChat = await postChat({ clientId: "chat-probe-a", team: "black", text: "  你好，<b>世界</b>  " });
    check(firstChat.status === 200 && firstChat.data?.ok === true, "聊天：POST /api/chat 发送成功");
    check(
        firstChat.data?.message?.text === "你好，<b>世界</b>",
        `聊天：压空白但原样保存文本（尖括号不转义）：${JSON.stringify(firstChat.data?.message?.text)}`
    );
    check(
        firstChat.data?.message?.team === "black" && Number.isInteger(firstChat.data?.message?.id) && typeof firstChat.data?.message?.ts === "number",
        "聊天：消息带发送方座位、自增 id 与服务端时间戳"
    );
    const chatBroadcast = await chatReader.next(
        (m) => m.type === "chat" && m.message?.id === firstChat.data?.message?.id,
        3000,
        "聊天广播"
    );
    check(chatBroadcast?.message?.text === "你好，<b>世界</b>", "聊天：其他连接通过 SSE 收到广播");

    const emptyChat = await postChat({ clientId: "chat-probe-b", team: "red", text: "   \n\t " });
    check(emptyChat.status === 400 && emptyChat.data?.ok === false, "聊天：空白消息被拒绝（400）");
    const nonStringChat = await postChat({ clientId: "chat-probe-b", team: "red", text: 12345 });
    check(nonStringChat.status === 400 && nonStringChat.data?.ok === false, "聊天：非字符串内容被拒绝（400）");
    const tooFastChat = await postChat({ clientId: "chat-probe-a", team: "black", text: "第二条" });
    check(tooFastChat.status === 429 && tooFastChat.data?.ok === false, `聊天：同一客户端连发被限频（${tooFastChat.status}）`);

    await sleep(450);
    const longText = "长".repeat(260);
    const longChat = await postChat({ clientId: "chat-probe-b", team: "red", text: longText });
    check(
        longChat.status === 200 && longChat.data?.message?.text?.length === 200,
        `聊天：超长消息按 200 字截断（实际 ${longChat.data?.message?.text?.length}）`
    );

    // 新加入者的首帧带聊天历史（按时间顺序）
    const lateChatReader = openStream("clientId=selftest-chat-late&team=black");
    const lateSync = await lateChatReader.next((m) => m.type === "sync", 3000, "聊天历史 SSE 首帧");
    check(
        Array.isArray(lateSync?.chat) &&
            lateSync.chat.length === 2 &&
            lateSync.chat[0]?.text === "你好，<b>世界</b>" &&
            lateSync.chat[1]?.text === longChat.data?.message?.text,
        `聊天：新加入者首帧带历史消息（${lateSync?.chat?.length} 条）`
    );
    chatReader.close();
    lateChatReader.close();
    await sleep(100);

    // 静态托管白名单
    const statusOf = async (p) => (await fetch(`${base}${p}`)).status;
    check((await statusOf("/online.html")) === 200, "静态托管：/online.html 可访问");
    check((await statusOf("/dist/online.js")) === 200 && (await statusOf("/dist/onlineReplay.js")) === 200, "静态托管：/dist/online.js、onlineReplay.js 可访问");
    check((await statusOf("/style.css")) === 200 && (await statusOf("/gameboard.png")) === 200, "静态托管：样式与棋盘图可访问");
    check((await statusOf("/")) === 200, "静态托管：根路径指向联机页面");
    check((await statusOf("/online.ts")) === 404, "静态托管：不暴露 TS 源码");
    check((await statusOf("/package.json")) === 404, "静态托管：不暴露 package.json");
    check((await statusOf("/.workbuddy/memory/MEMORY.md")) === 404, "静态托管：不暴露 .workbuddy 目录");
} catch (error) {
    console.log(`❌ 自测异常：${error?.stack ?? error}`);
    failed++;
    if (redSim.output()) console.log(`--- 红方输出 ---\n${redSim.output()}`);
    if (blackSim?.output()) console.log(`--- 黑方输出 ---\n${blackSim.output()}`);
    try {
        redSim.child.kill();
        blackSim?.child.kill();
    } catch {}
} finally {
    try {
        server.kill();
    } catch {}
    await sleep(200);
    try {
        fs.rmSync(outDir, { recursive: true, force: true });
    } catch {}
}

async function readFirstSync(baseUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
        const response = await fetch(`${baseUrl}/api/stream?clientId=selftest-reader`, { signal: controller.signal });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf("\n\n")) >= 0) {
                const block = buffer.slice(0, index);
                buffer = buffer.slice(index + 2);
                const dataLine = block.split(/\r?\n/).find((line) => line.startsWith("data:"));
                if (!dataLine) continue;
                const msg = JSON.parse(dataLine.slice(5).trimStart());
                controller.abort();
                return msg.type === "sync" ? msg : null;
            }
        }
        return null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** 打开一条 SSE 连接，按需等待匹配的消息（用于聊天室接口测试）。 */
function openStream(query) {
    const controller = new AbortController();
    const decoder = new TextDecoder();
    const pending = [];
    const waiters = [];
    let buffer = "";
    const dispatch = (msg) => {
        for (let i = 0; i < waiters.length; i++) {
            if (waiters[i].predicate(msg)) {
                const waiter = waiters.splice(i, 1)[0];
                clearTimeout(waiter.timer);
                waiter.resolve(msg);
                return;
            }
        }
        pending.push(msg);
    };
    void (async () => {
        try {
            const response = await fetch(`${base}/api/stream?${query}`, { signal: controller.signal });
            const reader = response.body.getReader();
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let index;
                while ((index = buffer.indexOf("\n\n")) >= 0) {
                    const block = buffer.slice(0, index);
                    buffer = buffer.slice(index + 2);
                    const dataLine = block.split(/\r?\n/).find((line) => line.startsWith("data:"));
                    if (!dataLine) continue;
                    try {
                        dispatch(JSON.parse(dataLine.slice(5).trimStart()));
                    } catch {
                        // 忽略非法数据行
                    }
                }
            }
        } catch {
            // 主动关闭
        }
    })();
    return {
        next(predicate, timeoutMs = 3000, label = "SSE 消息") {
            const hitIndex = pending.findIndex(predicate);
            if (hitIndex >= 0) return Promise.resolve(pending.splice(hitIndex, 1)[0]);
            return new Promise((resolve, reject) => {
                const waiter = { predicate, resolve, timer: null };
                waiter.timer = setTimeout(() => {
                    const index = waiters.indexOf(waiter);
                    if (index >= 0) waiters.splice(index, 1);
                    reject(new Error(`${label}超时（${timeoutMs}ms）`));
                }, timeoutMs);
                waiters.push(waiter);
            });
        },
        close() {
            controller.abort();
        },
    };
}

console.log(failed === 0 ? "\n✅ 局域网联机自测通过" : `\n❌ 局域网联机自测失败（${failed} 项）`);
process.exitCode = failed === 0 ? 0 : 1;
