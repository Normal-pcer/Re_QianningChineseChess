/**
 * 新手互动教程（伪装象棋 -> 黑屏四印记 -> 生命仪式 -> 抽卡/忍俊不禁/一马平川 -> 追思之印抢夺与四系结算）自测
 * 零第三方依赖，使用真实 Edge / Chrome + CDP 点击。
 *
 * 用法：先执行 tsc，再执行 npm run test:guided-tutorial
 * 可选：--screenshots=<目录> 保存关键步骤截图；环境变量 EDGE_PATH 指定浏览器路径。
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const flagKey = "qianning.guidedTutorial.v1";
const skinKey = "qianning.uiSkin.v1";

const screenshotArg = process.argv.find((arg) => arg.startsWith("--screenshots="));
const screenshotDir = screenshotArg ? path.resolve(screenshotArg.slice("--screenshots=".length)) : null;
if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

const out = (text) => process.stdout.write(text + "\n");
let failed = 0;
function check(condition, message) {
    out(`${condition ? "✅" : "❌"} ${message}`);
    if (!condition) failed++;
}

function findBrowser() {
    const candidates = [
        process.env.EDGE_PATH,
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    ].filter(Boolean);
    return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
};

function startStaticServer() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const rawPath = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
            const rel = rawPath === "/" ? "index.html" : rawPath.replace(/^\/+/, "");
            const full = path.resolve(projectRoot, rel);
            if (!full.startsWith(projectRoot + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
                res.writeHead(404).end("not found");
                return;
            }
            res.writeHead(200, {
                "Content-Type": MIME[path.extname(full).toLowerCase()] ?? "application/octet-stream",
                "Cache-Control": "no-store",
            });
            fs.createReadStream(full).pipe(res);
        });
        server.listen(0, "127.0.0.1", () => {
            resolve({ server, port: server.address().port });
        });
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CdpClient {
    constructor(url) {
        this.url = url;
        this.nextId = 1;
        this.pending = new Map();
    }

    async connect() {
        this.ws = new WebSocket(this.url);
        await new Promise((resolve, reject) => {
            this.ws.addEventListener("open", resolve, { once: true });
            this.ws.addEventListener("error", reject, { once: true });
        });
        this.ws.addEventListener("message", (event) => {
            const raw = typeof event.data === "string" ? event.data : String(event.data);
            const message = JSON.parse(raw);
            if (!message.id) return;
            const entry = this.pending.get(message.id);
            if (!entry) return;
            this.pending.delete(message.id);
            if (message.error) entry.reject(new Error(`${entry.method}: ${JSON.stringify(message.error)}`));
            else entry.resolve(message.result);
        });
    }

    send(method, params = {}) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, method });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    close() {
        try { this.ws?.close(); } catch { /* ignore */ }
    }
}

async function run() {
    const browserPath = findBrowser();
    if (!browserPath) throw new Error("未找到 Edge / Chrome；可通过 EDGE_PATH 指定浏览器路径。");

    const { server, port } = await startStaticServer();
    const origin = `http://127.0.0.1:${port}`;
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-tutorial-profile-"));
    const proc = spawn(
        browserPath,
        [
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--disable-dev-shm-usage",
            "--remote-debugging-port=0",
            `--user-data-dir=${profileDir}`,
            "--window-size=1440,960",
            "about:blank",
        ],
        { stdio: "ignore" }
    );

    let cdp = null;
    try {
        const portFile = path.join(profileDir, "DevToolsActivePort");
        let debugPort = null;
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline && !debugPort) {
            if (fs.existsSync(portFile)) {
                const firstLine = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/)[0];
                if (/^\d+$/.test(firstLine)) debugPort = Number(firstLine);
            }
            if (!debugPort) await sleep(100);
        }
        if (!debugPort) throw new Error("浏览器调试端口启动超时");

        let pageTarget = null;
        for (let i = 0; i < 40 && !pageTarget; i++) {
            try {
                const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
                pageTarget = targets.find((target) => target.type === "page");
            } catch { /* ignore */ }
            if (!pageTarget) await sleep(100);
        }
        if (!pageTarget) throw new Error("找不到浏览器页面 target");

        cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send("Page.enable");
        await cdp.send("Runtime.enable");

        async function evalJs(expression) {
            const result = await cdp.send("Runtime.evaluate", {
                expression,
                awaitPromise: true,
                returnByValue: true,
            });
            if (result.exceptionDetails) {
                const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
                throw new Error(`页面脚本异常：${detail}\n表达式：${expression}`);
            }
            return result.result?.value;
        }

        async function waitFor(expression, label, timeoutMs = 20000) {
            const end = Date.now() + timeoutMs;
            let lastError = "";
            while (Date.now() < end) {
                try {
                    const value = await evalJs(expression);
                    if (value) return value;
                    lastError = `返回值类型=${typeof value} 值=${String(value).slice(0, 80)}`;
                } catch (err) {
                    lastError = String(err?.message ?? err).slice(0, 300);
                }
                await sleep(120);
            }
            out(`最后一次求值信息：${lastError}`);
            const extra = await evalJs(`(async () => { const m = await import('/dist/piece.js'); const sel = await import('/dist/selection.js'); const gun = m.pieces.find((p) => p.id === 'red-gun2'); const pawn = m.pieces.find((p) => p.id === 'black-pawn3'); return JSON.stringify({ gunPos: gun?.position.toString(), gunDests: gun?.destinations.map((d) => d.toString()), pawnHp: pawn?.health, pawnDead: pawn?.dead, pawnPos: pawn?.position.toString(), markers: Array.from(document.querySelectorAll('.guide-marker')).map((e) => e.className), selectionClass: sel.getCurrentSelection()?.constructor?.name, selectedAttr: document.getElementById('black-pawn3')?.outerHTML.slice(0, 220) }); })()`).catch(String);
            out(`详细现场：${extra}`);
            const state = await evalJs(`(async () => { const m = await import('/dist/piece.js'); return JSON.stringify({url: location.href, title: document.querySelector('#guide-title')?.textContent, status: document.querySelector('.guide-status')?.textContent, gun2: m.pieces.find((p) => p.id === 'red-gun2')?.position.toString(), cards: Array.from(document.querySelectorAll('#red-action-cards-list li')).map((x) => x.textContent.slice(0, 12))}); })()`).catch((e) => String(e));
            out(`超时时的状态：${state}`);
            throw new Error(`等待超时：${label}\n条件：${expression}`);
        }

        async function navigate(url) {
            await cdp.send("Page.navigate", { url });
            await sleep(300);
        }

        async function clickPoint(x, y) {
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
            await sleep(40);
        }

        async function clickSelector(selector, index = 0) {
            const point = await evalJs(`(() => {
                const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
                if (!el) return null;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            if (!point) throw new Error(`元素不可见或不存在：${selector} [${index}]`);
            await clickPoint(point.x, point.y);
        }

        async function clickCardById(cardId) {
            const idx = await evalJs(`(async () => { const {Team, getPlayerFromTeam} = await import('/dist/team.js'); return getPlayerFromTeam(Team.Red).actionCards.findIndex((c) => c.id === ${JSON.stringify(cardId)}); })()`);
            if (idx < 0) throw new Error(`手牌里没有卡牌：${cardId}`);
            await clickSelector("#red-action-cards-list li", idx);
        }

        async function clickButtonText(containerSelector, text) {
            const point = await evalJs(`(() => {
                const root = document.querySelector(${JSON.stringify(containerSelector)});
                if (!root) return null;
                const button = Array.from(root.querySelectorAll('button')).find((b) => b.textContent.trim() === ${JSON.stringify(text)});
                if (!button) return null;
                const r = button.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            if (!point) throw new Error(`找不到按钮：${containerSelector} 内的「${text}」`);
            await clickPoint(point.x, point.y);
        }

        async function shot(name) {
            if (!screenshotDir) return;
            const result = await cdp.send("Page.captureScreenshot", { format: "png" });
            fs.writeFileSync(path.join(screenshotDir, `${name}.png`), Buffer.from(result.data, "base64"));
        }

        const piecePos = (id) =>
            evalJs(`(async () => { const m = await import('/dist/piece.js'); return m.pieces.find((p) => p.id === ${JSON.stringify(id)})?.position.toString() ?? null; })()`);
        const pieceHp = (id) =>
            evalJs(`(async () => { const m = await import('/dist/piece.js'); return m.pieces.find((p) => p.id === ${JSON.stringify(id)})?.health ?? null; })()`);
        const guideTitle = () => evalJs(`document.querySelector('#guide-title')?.textContent ?? ''`);
        const guidePanelText = () => evalJs(`document.querySelector('#guide-panel')?.innerText ?? ''`);
        const flagValue = () => evalJs(`localStorage.getItem(${JSON.stringify(flagKey)})`);

        const IDLE = `document.querySelector('.guide-status')?.textContent.includes('轮到你')`;
        const posIs = (id, pos) => `(async () => { const m = await import('/dist/piece.js'); return (m.pieces.find((p) => p.id === '${id}')?.position.toString() === ${JSON.stringify(pos)}) && (${IDLE}); })()`;
        const effectOk = (id, eff) => `(async () => { const m = await import('/dist/piece.js'); return Boolean(m.pieces.find((p) => p.id === '${id}')?.statusEffects.some((e) => e.id === '${eff}' && e.available)) && (${IDLE}); })()`;

        async function playMove(pieceId, expectedPos) {
            await clickSelector(`#${pieceId}`);
            await waitFor("!!document.querySelector('.guide-marker-target')", `选中 ${pieceId} 后显示落点`);
            await clickSelector(".guide-marker-target");
            await waitFor(posIs(pieceId, expectedPos), `${pieceId} 到达 ${expectedPos} 且轮到玩家`, 20000);
        }

        async function installObservers() {
            await evalJs(`(() => {
                window.__whisperSeen = window.__whisperSeen || [];
                window.__settleSeen = [];
                const obs = new MutationObserver(() => {
                    for (const el of document.querySelectorAll('.guide-whisper')) {
                        const text = el.textContent;
                        if (text && window.__whisperSeen[window.__whisperSeen.length - 1] !== text) {
                            // 避免轮询期间同一元素反复 push：只有最新一条不等于 text 且该 text 未在最近两条内
                            window.__whisperSeen.push(text);
                        }
                    }
                    const nameEl = document.querySelector('#guide-settle-stage .settle-name');
                    if (nameEl && nameEl.textContent && window.__settleSeen[window.__settleSeen.length - 1] !== nameEl.textContent) {
                        window.__settleSeen.push(nameEl.textContent);
                    }
                });
                obs.observe(document.body, { subtree: true, childList: true, characterData: true });
            })()`);
        }

        async function useCardFlow(cardId, targetId, effectId, effectTargetId) {
            await waitFor(`${IDLE} && Array.from(document.querySelectorAll('.guide-action')).some((el) => getComputedStyle(el).display !== 'none' && el.textContent.includes('连点两次'))`, `进入 ${cardId} 使用引导`);
            await clickCardById(cardId);
            await sleep(130);
            await clickCardById(cardId);
            await waitFor("!!document.querySelector('.card-showcase')", `卡牌 ${cardId} 进入选目标`);
            await clickSelector(`#${targetId}`);
            await waitFor(effectOk(effectTargetId, effectId), `卡牌 ${cardId} 效果落在 ${effectTargetId} 上`, 20000);
        }

        /* ---------------- 1. 伪装期与位置属性 ---------------- */
        await navigate(`${origin}/index.html`);
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "首次自动进入新手教程", 15000);
        check(true, "首次无标记打开主页自动跳转到 tutorial.html");
        check((await guideTitle()).includes("第一步") && !(await guideTitle()).includes("第一课"), "第一课已改名为「第一步」");

        await clickButtonText("#guide-intro", "跳过教程");
        await waitFor("location.pathname.endsWith('/index.html')", "跳过教程返回主页");
        await sleep(500);
        check((await flagValue()) === "skipped" && (await evalJs("location.pathname.endsWith('/index.html')")), "跳过写 skipped 且回主页不循环");

        await clickSelector("#guided-tutorial a");
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "主页新手入口可手动进入");
        await clickButtonText("#guide-intro", "开始教程");
        await waitFor("!document.getElementById('guide-intro')", "关闭开场说明");
        await installObservers();

        const realWhitelistOk = await evalJs(`(async () => {
            const { GUIDED_NODES, BLACKOUT_LINES } = await import('/dist/tutorial.js');
            const titles = new Set(['', '第一步', '第一步 生命值', '第二步 抽卡', '第三步 追思之印', '结束']);
            const texts = new Set([
                '',
                '棋子周围的弧形指示棋子的生命值，棋子的攻击不再一击致命，而是根据伤害扣除生命值。',
                '消耗一轮的行动，抽取一张卡牌。\\n故去的追忆，追忆之中的力量，在此展现。\\n这些力量，能用来做什么？',
                '……这些力量不仅仅在刀锋之上。\\n那是一个传奇，也是一句哀叹。\\n看似牢不可破的规则，或许并非不会被改变。',
                '……这些力量不仅仅在刀锋之上。\\n看似牢不可破的规则，或许并非不会被改变。',
                '可以通过「攻击」在棋子间抢夺的印记，流转着不甘与幽思。\\n印记每隔一段时间进行结算，持有印记较多的一方可以获得对应的奖励。\\n那是一个传奇，也是一句哀叹。',
                '接下来的旅途，由你自己来完成。\\n这里还有很多东西值得去探索。\\n但请不必担忧，不必迷茫。',
            ]);
            const whispers = new Set([
                '「……『独一不死、住在人不能靠近的光里』的那一位。死亡，不能……」',
                '「我造日头管昼，造月亮星宿管夜。」',
                '「凡事都有定期，天下万务都有定时。」',
                '获得卡牌：『忍俊不禁』',
                '「我实在告诉你，你只可到这里，不可越过。」',
                '「空间不能藏住你们，我充满天地。」',
            ]);
            const bad = [];
            for (const n of GUIDED_NODES.filter((x) => x.stage === 'real')) {
                if (!titles.has(n.title)) bad.push('title:' + n.title);
                if (!titles.has(n.nextPanelTitle ?? '')) bad.push('nextTitle:' + n.nextPanelTitle);
                if (!texts.has(n.text)) bad.push('text:' + n.text);
                if (n.nextPanelText !== undefined && !texts.has(n.nextPanelText)) bad.push('nextText:' + n.nextPanelText);
                for (const w of n.whispers ?? []) if (!whispers.has(w)) bad.push('whisper:' + w);
            }
            return { ok: bad.length === 0, bad, blackoutCount: BLACKOUT_LINES.length };
        })()`);
        check(realWhitelistOk.ok && realWhitelistOk.blackoutCount === 7, `第三幕全部标题/正文/低语均严格属于剧本原文（白名单外条目：${JSON.stringify(realWhitelistOk.bad)}）`);

        const pretendCheck = await evalJs(`(() => {
            const vis = (el) => el && getComputedStyle(el).display !== 'none';
            const visibleLis = Array.from(document.querySelectorAll('#data-list li')).filter(vis).map((li) => li.textContent.trim());
            const gunSvg = document.querySelector('#red-gun2 > svg');
            return {
                panelVisible: vis(document.querySelector('#piece-info')),
                caption: document.querySelector('.piece-showcase-caption')?.textContent,
                visibleLis,
                lootHidden: getComputedStyle(document.querySelector('#loot-card-button')).display === 'none',
                hpHidden: gunSvg ? getComputedStyle(gunSvg).opacity === '0' : false,
            };
        })()`);
        check(
            pretendCheck.panelVisible &&
                pretendCheck.caption === "当前选中棋子" &&
                pretendCheck.visibleLis.length === 1 &&
                pretendCheck.visibleLis[0].includes("位置") &&
                pretendCheck.lootHidden &&
                pretendCheck.hpHidden,
            `左上角展示当前选中棋子但属性只有「位置」，无血环无抽卡（属性：${JSON.stringify(pretendCheck.visibleLis)}）`
        );
        await shot("01-pretend-position-only");

        await clickSelector("#red-pawn1");
        await sleep(200);
        check((await piecePos("red-pawn1")) === "A3", "点错棋子被拦截不移动");

        await playMove("red-gun2", "E2");
        await playMove("red-horse1", "C2");
        await playMove("red-pawn3", "E4");
        await clickSelector("#red-chariot2");
        await waitFor("!!document.querySelector('.guide-marker-target')", "选中第四课红車");
        await clickSelector(".guide-marker-target");
        await waitFor("!!document.getElementById('guide-fake-finish')", "四步后弹假结局");
        check((await piecePos("red-chariot2")) === "I1" && (await piecePos("black-elephant1")) === "E7", "伪装四步红黑预设棋全部落位正确");
        check((await flagValue()) !== "done", "假结局不写 done");

        /* ---------------- 2. 黑屏独白：句边四印 -> 摆圆 -> 天降 ---------------- */
        await clickButtonText("#guide-fake-finish", "完成教学，开始下棋");
        await waitFor("!!document.getElementById('guide-blackout')", "进入黑屏独白");

        await waitFor(
            "(() => { const s = document.querySelector('.blackout-mark-slot[data-slot-kind=\"time\"]'); return !!s && !!s.querySelector('svg') && Number(getComputedStyle(s).opacity) > 0.9; })()",
            "「时与空」句旁亮起时/空印记",
            30000
        );
        const slotsOk = await evalJs(`['life', 'death', 'time', 'space'].every((k) => {
            const slot = document.querySelector('.blackout-mark-slot[data-slot-kind="' + k + '"]');
            return !!slot && !!slot.querySelector('svg') && Number(getComputedStyle(slot).opacity) > 0.9;
        })`);
        check(slotsOk, "生/死与时/空四枚印记分别在对应句子旁边亮起");
        await shot("02-blackout-marks-beside-text");

        await waitFor("!!document.querySelector('#guide-mark-flight .flying-mark-ring')", "其他台词消失后四印进入圆环飞行层", 45000);
        await sleep(1500);
        const circleGeom = await evalJs(`(() => {
            const marks = Array.from(document.querySelectorAll('#guide-mark-flight .flying-mark')).map((el) => {
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            });
            const cx = innerWidth / 2, cy = innerHeight / 2;
            const dists = marks.map((m) => Math.round(Math.hypot(m.x - cx, m.y - cy)));
            const avg = dists.reduce((a, b) => a + b, 0) / dists.length;
            return { count: marks.length, dists, consistent: avg > 60 && dists.every((d) => Math.abs(d - avg) < 45) };
        })()`);
        check(circleGeom.count === 4 && circleGeom.consistent, `四枚印记摆成一个圆（距圆心 ${circleGeom.dists.join("/")}）`);
        await shot("03-blackout-marks-circle");

        // 等黑幕消失、四印记从天而降并进入加血仪式
        await waitFor("document.querySelector('#guide-title')?.textContent.trim() === '第一步'", "黑幕散去后进入生命仪式（只显示第一步）", 30000);
        const earlyBlood = await evalJs(`(() => {
            const vis = (el) => el && getComputedStyle(el).display !== 'none';
            const lis = Array.from(document.querySelectorAll('#data-list li')).filter(vis).map((li) => li.textContent.trim());
            const masterSvg = document.querySelector('#red-master1 > svg');
            const gunSvg = document.querySelector('#red-gun2 > svg');
            const textVisible = vis(document.getElementById('guide-text')) && document.getElementById('guide-text').textContent.trim().length > 0;
            return {
                lis,
                masterHpOn: masterSvg && getComputedStyle(masterSvg).opacity !== '0',
                otherHpOn: gunSvg && getComputedStyle(gunSvg).opacity !== '0',
                textVisible,
                quadOnVictim: document.querySelectorAll('#black-pawn2 .guide-quad-slot').length,
            };
        })()`);
        check(earlyBlood.quadOnVictim === 4, "黑幕消失后四枚印记已作为四角印记落到指定敌子（C6 黑卒）上");
        check(earlyBlood.lis.length === 2 && earlyBlood.lis.some((t) => t.includes("位置")) && earlyBlood.lis.some((t) => t.includes("生命值")), `生命仪式左侧只显示位置与生命值（${JSON.stringify(earlyBlood.lis)}）`);
        check(earlyBlood.masterHpOn && !earlyBlood.otherHpOn, "加血初期只亮双方将帅血环");
        const panelMinimal = await evalJs(`(() => {
            const hidden = (sel) => { const el = document.querySelector(sel); return !el || getComputedStyle(el).display === 'none'; };
            return hidden('#guide-title') === false && hidden('.guide-step') && hidden('.guide-status') && hidden('.guide-progress-track') && hidden('.guide-text') && hidden('.guide-action');
        })()`);
        check(panelMinimal && !earlyBlood.textVisible, "左上角只显示「第一步」，其余标题外内容全部不显示");
        check((await evalJs("document.querySelector('#guide-whisper-layer')?.textContent || ''")).includes("「你们当听：凡有血气的，不过如草……」"), "弹出带直角引号的「你们当听：凡有血气的，不过如草……」");

        const hpSamples = [];
        for (let i = 0; i < 34; i++) {
            hpSamples.push(Math.round(await pieceHp("red-master1")));
            await sleep(150);
            if ((await guideTitle()).includes("生命值")) break;
        }
        const uniqHp = [...new Set(hpSamples)];
        check(
            uniqHp.join(",") === "1,501,2001,4501,7500",
            `将帅从 1 点起严格按 +500/+1500/+2500/+2999 四跳加血（唯一血量序列：${uniqHp.join(" → ")}）`
        );
        check((await pieceHp("black-master1")) === 7500, "双方将帅都完成加血至 7500");

        await waitFor("document.querySelector('#guide-title')?.textContent === '第一步 生命值'", "进入「第一步 生命值」", 12000);
        const lifeBodyOk = (await evalJs("document.querySelector('.guide-text')?.textContent")) === "棋子周围的弧形指示棋子的生命值，棋子的攻击不再一击致命，而是根据伤害扣除生命值。";
        check(lifeBodyOk, "「第一步 生命值」正文与原文一字不差");
        const allHpOn = await evalJs("(() => { const s = document.querySelector('#red-gun2 > svg'); return s && getComputedStyle(s).opacity !== '0' && getComputedStyle(s).visibility !== 'hidden'; })()");
        check(allHpOn, "跳完之后所有棋子的生命条同时亮起");
        await shot("04-life-first-step");

        // 「生命值」一步红方先行动一次（红车 A0->A1），随后黑方行动一次（黑车 A8->B8）
        await playMove("red-chariot1", "A1");
        check(await piecePos("red-chariot1") === "A1", "生命值步骤红方先行动一次（红车 A0->A1）");
        await waitFor("window.__whisperSeen && window.__whisperSeen.some((t) => t === '「……『独一不死、住在人不能靠近的光里』的那一位。死亡，不能……」') && " + IDLE, "黑方走完并弹出「独一不死」低语后进入第二步抽卡", 25000);
        check((await piecePos("black-chariot1")) === "B8", "生命值步骤黑方再行动一次（黑车 A8->B8）");

        const draw1Body = await evalJs("document.querySelector('.guide-text')?.textContent");
        check(
            draw1Body === "消耗一轮的行动，抽取一张卡牌。\n故去的追忆，追忆之中的力量，在此展现。\n这些力量，能用来做什么？",
            "「第二步 抽卡」三段正文与原文一字不差"
        );
        check(!(await guidePanelText()).includes("必定获得"), "第一次抽卡界面文案不显示「必定获得」");
        await shot("05-draw-step");

        /* ---------------- 3. 力量药水 -> 攻击 -> 忍俊不禁 ---------------- */
        await clickSelector("#loot-card-button");
        await useCardFlow("streangthPotion", "red-gun2", "strength", "red-gun2");
        check((await piecePos("black-chariot1")) === "C8", "抽力量药水后黑方预设走一步（B8->C8）");

        await clickSelector("#red-gun2");
        await waitFor("!!document.querySelector('.guide-marker-attack')", "选中红砲标出攻击目标");
        await clickSelector("#black-pawn3");
        await waitFor("window.__whisperSeen && window.__whisperSeen.some((t) => t.includes('我造日头管昼，造月亮星宿管夜。'))", "攻击后弹出「我造日头管昼，造月亮星宿管夜。」", 15000);
        await shot("06b-whisper-sun-moon");

        const textBeforeLaugh = await evalJs("document.querySelector('.guide-text')?.textContent");
        check(
            textBeforeLaugh === "……这些力量不仅仅在刀锋之上。\n那是一个传奇，也是一句哀叹。\n看似牢不可破的规则，或许并非不会被改变。",
            "忍俊不禁段「第二步 抽卡」三句正文与原文一字不差"
        );
        await useCardFlow("superLaughing", "black-horse2", "superLaughing", "black-horse2");
        check(true, "成功引导使用「忍俊不禁」并生效");
        const whispersSoFar = await evalJs("window.__whisperSeen");
        check(
            whispersSoFar.includes("「凡事都有定期，天下万务都有定时。」") &&
                whispersSoFar.includes("获得卡牌：『忍俊不禁』") &&
                whispersSoFar.indexOf("「我造日头管昼，造月亮星宿管夜。」") < whispersSoFar.indexOf("「凡事都有定期，天下万务都有定时。」") &&
                whispersSoFar.indexOf("「凡事都有定期，天下万务都有定时。」") < whispersSoFar.indexOf("获得卡牌：『忍俊不禁』"),
            `「我造日头」「凡事都有定期」与「获得卡牌：『忍俊不禁』」依次弹出（实际：${whispersSoFar.join(" / ")}）`
        );

        /* ---------------- 4. 抽一马平川 -> 用卡跳马 ---------------- */
        await waitFor(`${IDLE} && document.querySelector('#guide-title')?.textContent === '第二步 抽卡' && document.querySelector('.guide-action')?.textContent.includes('抽卡')`, "忍俊不禁后进入再抽一张步骤", 15000);
        check(!(await guidePanelText()).includes("必定获得") && (await evalJs("document.querySelector('.guide-text')?.textContent")) === "", "第二次抽卡界面无「必定获得」且无额外旁白");
        await clickSelector("#loot-card-button");
        await waitFor(`${IDLE} && Array.from(document.querySelectorAll('.guide-action')).some((el) => getComputedStyle(el).display !== 'none' && el.textContent.includes('一马平川') && el.textContent.includes('连点两次'))`, "第二次抽卡与两句低语后进入对马使用一马平川步骤", 25000);
        const horseBodyOk = (await evalJs("document.querySelector('.guide-text')?.textContent")) === "……这些力量不仅仅在刀锋之上。\n看似牢不可破的规则，或许并非不会被改变。";
        check(horseBodyOk, "一马平川段「第二步 抽卡」两句正文与原文一字不差（不含「传奇」句）");
        await useCardFlow("limitlessHorse", "red-horse1", "limitlessHorse", "red-horse1");

        await clickSelector("#red-horse1");
        await waitFor("!!document.querySelector('.guide-marker-target')", "选中红马显示 D4 落点");
        await clickSelector(".guide-marker-target");
        await waitFor(`${posIs("red-horse1", "D4")} && document.querySelector('#guide-title')?.textContent === '第三步 追思之印'`, "红马跳过 C3 挡腿兵落到 D4 并进入第三步 追思之印", 20000);
        check(true, "用一马平川后马无视蹩马腿从 C2 跳到 D4");

        /* ---------------- 5. 追思之印抢夺与四系结算 ---------------- */
        check(
            (await evalJs("document.querySelector('.guide-text')?.textContent")) ===
                "可以通过「攻击」在棋子间抢夺的印记，流转着不甘与幽思。\n印记每隔一段时间进行结算，持有印记较多的一方可以获得对应的奖励。\n那是一个传奇，也是一句哀叹。",
            "第三步追思之印正文与原文一字不差"
        );
        await shot("08-seize-step");

        await clickSelector("#red-horse1");
        await waitFor("!!document.querySelector('.guide-marker-attack')", "选中 D4 红马显示攻击目标");
        await clickSelector("#black-pawn2");
        await waitFor(
            "document.querySelectorAll('#red-horse1 .guide-quad-slot').length === 4 && document.querySelectorAll('#black-pawn2 .guide-quad-slot').length === 0",
            "攻击后四枚印记转移到己方红马",
            20000
        );
        check(true, "引导攻击抢印记成功：敌方四印全部归玩家棋子");

        await waitFor("document.querySelector('#guide-title')?.textContent === '结束'", "进入结束仪式面板", 15000);
        check(
            (await evalJs("document.querySelector('.guide-text')?.textContent")) ===
                "接下来的旅途，由你自己来完成。\n这里还有很多东西值得去探索。\n但请不必担忧，不必迷茫。",
            "结束面板三句旅途寄语与原文一字不差"
        );
        await waitFor("window.__whisperSeen && window.__whisperSeen.includes('「撼动世界之人」……')", "弹出「撼动世界之人」……低语", 12000);
        await waitFor("!!document.getElementById('guide-settle-stage')", "开始四系印记结算动画", 20000);
        await shot("09-settle-animation");

        await waitFor("!!document.getElementById('guide-finish')", "四系结算完成弹出最终结束页", 45000);
        const settleSeen = await evalJs("window.__settleSeen");
        check(
            settleSeen.join("|").includes(["生之印 · 结算", "死之印 · 结算", "时之印 · 结算", "空之印 · 结算"].join("|")),
            `依次播放生/死/时/空四系结算动画（实际：${settleSeen.join(" -> ")}）`
        );
        const finalCards = await evalJs("(async () => { const {Team, getPlayerFromTeam} = await import('/dist/team.js'); return getPlayerFromTeam(Team.Red).actionCards.map((c) => c.name); })()");
        check(
            ["渎死之人", "噬生之人", "逆时之人", "裂空之人"].every((name) => finalCards.includes(name)),
            `四系结算依次发放对应奖励卡（实际手牌：${finalCards.join("、")}）`
        );
        check((await flagValue()) === "done", "全流程完成后写入 done");
        await shot("10-final-finish");

        await clickButtonText("#guide-finish", "返回主页");
        await waitFor("location.pathname.endsWith('/index.html')", "返回主页");
        await sleep(500);
        check(await evalJs("location.pathname.endsWith('/index.html')"), "回主页不再自动进入教程");

        /* ---------------- 6. 经典皮肤与存储兜底 ---------------- */
        await clickSelector("#guided-tutorial a");
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "再次进入教程");
        await clickButtonText("#guide-intro", "开始教程");
        await clickSelector("#guide-skip-button");
        await waitFor("location.pathname.endsWith('/index.html')", "中途跳过回主页");
        check((await flagValue()) === "skipped", "中途跳过记 skipped");

        await evalJs(`localStorage.setItem(${JSON.stringify(skinKey)}, 'classic')`);
        await navigate(`${origin}/tutorial.html`);
        await waitFor("!!document.getElementById('guide-intro')", "经典皮肤打开教程", 15000);
        await clickButtonText("#guide-intro", "开始教程");
        const layout = await evalJs(`(() => {
            const left = document.getElementById('left-column').getBoundingClientRect();
            const panel = document.getElementById('guide-panel').getBoundingClientRect();
            const board = document.getElementById('gameboard').getBoundingClientRect();
            return { fitsLeft: panel.left >= left.left - 1 && panel.right <= left.right + 1, clearOfBoard: panel.right <= board.left };
        })()`);
        check(layout.fitsLeft && layout.clearOfBoard, "经典界面下引导面板不遮挡棋盘");

        const injected = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
            source: `(() => {
                const origGet = Storage.prototype.getItem;
                const origSet = Storage.prototype.setItem;
                Storage.prototype.getItem = function (key) {
                    if (key === ${JSON.stringify(flagKey)}) throw new Error('storage disabled');
                    return origGet.call(this, key);
                };
                Storage.prototype.setItem = function (key, value) {
                    if (key === ${JSON.stringify(flagKey)}) throw new Error('storage disabled');
                    return origSet.call(this, key, value);
                };
            })();`,
        });
        await navigate(`${origin}/index.html`);
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "存储禁用时仍进教程", 15000);
        await clickButtonText("#guide-intro", "跳过教程");
        await waitFor("location.pathname.endsWith('/index.html') && /[?&]tutorialSeen=1/.test(location.search)", "存储禁用带参回主页", 15000);
        await sleep(500);
        check(await evalJs("location.pathname.endsWith('/index.html') && /[?&]tutorialSeen=1/.test(location.search)"), "存储禁用跳过后不死循环");
        await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: injected.identifier });

        out("");
        out(failed === 0 ? "全部通过 ✅" : `失败 ${failed} 项 ❌`);
    } finally {
        cdp?.close();
        try { proc.kill(); } catch { /* ignore */ }
        await new Promise((resolve) => {
            if (proc.exitCode !== null) resolve();
            else proc.once("exit", resolve);
        }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
        try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 系统清理 */ }
    }

    if (failed > 0) process.exit(1);
}

run().catch((error) => {
    console.error(error?.stack ?? error);
    process.exit(1);
});
