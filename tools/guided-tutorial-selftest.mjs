/**
 * 新手互动教程自测（零第三方依赖，使用真实 Edge / Chrome + CDP）。
 *
 * 覆盖：
 *  1. 首次打开主页自动进入 tutorial.html；跳过写入标记并回主页，不再循环跳转
 *  2. 主页常驻「新手教程」入口可手动进入；错误棋子点击被拦下且不改变棋局
 *  3. 红方六步真实点击（走子、抽卡、两次点卡 + 选目标、隔子攻击、开车）与四手黑方预设走法
 *  4. 悬浮大卡背景误触 / 重构按钮不会破坏用卡引导；完成后写入 done 并展示结算弹窗
 *  5. 引导中点「跳过教程」也能回主页；经典界面下引导面板布局不溢出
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
    if (!browserPath) {
        throw new Error("未找到 Edge / Chrome；可通过 EDGE_PATH 指定浏览器路径。");
    }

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
            } catch { /* 等待 DevTools 就绪 */ }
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

        async function waitFor(expression, label, timeoutMs = 12000) {
            const end = Date.now() + timeoutMs;
            while (Date.now() < end) {
                try {
                    const value = await evalJs(expression);
                    if (value) return value;
                } catch { /* 导航中执行上下文短暂销毁属正常 */ }
                await sleep(100);
            }
            const url = await evalJs("location.href").catch(() => "unknown");
            const state = await evalJs(`JSON.stringify({title: document.querySelector('#guide-title')?.textContent, action: document.querySelector('.guide-action')?.textContent})`).catch(() => "");
            out(`超时时的引导面板状态：${state}`);
            throw new Error(`等待超时：${label}\n当前 URL：${url}\n条件：${expression}`);
        }

        async function navigate(url) {
            await cdp.send("Page.navigate", { url });
            await waitFor("document.readyState === 'complete'", `页面加载 ${url}`);
        }

        async function clickPoint(x, y) {
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
            await sleep(40);
        }

        async function clickSelector(selector, index = 0) {
            const point = await evalJs(`(() => {
                const nodes = document.querySelectorAll(${JSON.stringify(selector)});
                const el = nodes[${index}];
                if (!el) return null;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`);
            if (!point) throw new Error(`元素不可见或不存在：${selector} [${index}]`);
            await clickPoint(point.x, point.y);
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

        async function clickAtRectOrigin(selector) {
            const point = await evalJs(`(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { x: r.left + 8, y: r.top + 8 };
            })()`);
            if (!point) throw new Error(`元素不存在：${selector}`);
            await clickPoint(point.x, point.y);
        }

        async function shot(name) {
            if (!screenshotDir) return;
            const result = await cdp.send("Page.captureScreenshot", { format: "png" });
            fs.writeFileSync(path.join(screenshotDir, `${name}.png`), Buffer.from(result.data, "base64"));
        }

        const piecePos = (id) =>
            evalJs(`import('/dist/piece.js').then((m) => m.pieces.find((p) => p.id === ${JSON.stringify(id)})?.position.toString() ?? null)`);
        const guideTitle = () => evalJs(`document.querySelector('#guide-title')?.textContent ?? ''`);
        const flagValue = () => evalJs(`localStorage.getItem(${JSON.stringify(flagKey)})`);

        /* ---------------- 1. 首次自动跳转与跳过 ---------------- */
        await navigate(`${origin}/index.html`);
        await waitFor(
            "location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')",
            "首次打开主页自动进入新手教程"
        );
        check(true, "首次无标记打开主页自动跳转到 tutorial.html");
        check((await guideTitle()).includes("第一步"), "引导面板预载了第一步内容");
        await shot("01-intro");

        await clickButtonText("#guide-intro", "跳过教程");
        await waitFor("location.pathname.endsWith('/index.html')", "跳过教程返回主页");
        await sleep(400);
        check((await flagValue()) === "skipped", "跳过写入 localStorage 标记 skipped");
        check(await evalJs("location.pathname.endsWith('/index.html')"), "跳过后回主页不会再次自动跳回教程");
        check(await evalJs("!!document.getElementById('guided-tutorial')"), "主页存在「新手教程」常驻入口");

        /* ---------------- 2. 主页手动重进与错误输入拦截 ---------------- */
        await navigate(`${origin}/index.html`);
        await sleep(400);
        check(await evalJs("location.pathname.endsWith('/index.html')"), "已有标记后再次访问主页不再自动跳转");
        await shot("02-home-entry");

        await clickSelector("#guided-tutorial a");
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "从主页点击新手教程入口");
        check(true, "主页「新手教程」入口可再次打开教程");
        await clickButtonText("#guide-intro", "开始教程");
        await waitFor("!document.getElementById('guide-intro')", "关闭开场说明开始教程");

        await clickSelector("#red-pawn1");
        await sleep(200);
        check((await piecePos("red-pawn1")) === "A3", "点错棋子不会移动棋子（红兵仍在 A3）");
        check((await guideTitle()).includes("第一步"), "点错棋子不会推进引导步骤");

        /* ---------------- 3. 六步完整实操 ---------------- */
        // 第一步：红右炮 H2 -> E2
        await clickSelector("#red-gun2");
        await waitFor("!!document.querySelector('.guide-marker-target')", "选中红炮后显示落点光圈");
        await shot("03-move-cannon-guide");
        await clickSelector(".guide-marker-target");
        await waitFor(
            `document.querySelector('#guide-title')?.textContent.includes('第二步') && document.querySelectorAll('.guide-marker-piece').length > 0`,
            "黑方预设马步完成并进入第二步"
        );
        check((await piecePos("red-gun2")) === "E2", "玩家红炮已走到 E2");
        check((await piecePos("black-horse2")) === "G7", "黑方预设走法：黑马 H9 -> G7");

        // 第二步：中兵 E3 -> E4
        await clickSelector("#red-pawn3");
        await waitFor("!!document.querySelector('.guide-marker-target')", "选中红中兵后显示落点");
        await clickSelector(".guide-marker-target");
        await waitFor("document.querySelector('#guide-title')?.textContent.includes('第三步')", "黑车回应完成并进入抽卡步");
        check((await piecePos("red-pawn3")) === "E4", "红中兵已走到 E4 作为炮架");
        check((await piecePos("black-chariot1")) === "A8", "黑方预设走法：黑车 A9 -> A8");

        // 第三步：抽卡（固定力量药水）
        await clickSelector("#loot-card-button");
        await waitFor("document.querySelector('#guide-title')?.textContent.includes('第四步')", "抽卡与黑象回应后进入用卡步");
        check((await piecePos("black-elephant1")) === "E7", "黑方预设走法：黑象 C9 -> E7");
        check(
            await evalJs(`import('/dist/team.js').then(async ({Team}) => {
                const {getPlayerFromTeam} = await import('/dist/team.js');
                return getPlayerFromTeam(Team.Red).actionCards.length === 1 && getPlayerFromTeam(Team.Red).actionCards[0].id === 'streangthPotion';
            })`),
            "抽卡步骤固定获得 1 张「力量药水」并消耗一手"
        );
        check(
            await evalJs("document.querySelector('#red-action-cards-list li')?.classList.contains('guide-card-highlight')"),
            "力量药水手牌有引导高亮"
        );
        await shot("04-card-highlight");

        // 第四步：连点两次力量药水，再点 E2 红炮
        await clickSelector("#red-action-cards-list li");
        await sleep(120);
        check(await evalJs("document.querySelector('#red-action-cards-list li')?.getAttribute('selected') === 'true'"), "第一次点击成功抬起手牌");
        await clickSelector("#red-action-cards-list li");
        await waitFor("!!document.querySelector('.card-showcase')", "第二次点击力量药水进入选目标阶段");

        // 误点悬浮大卡背景不应取消目标选择
        await clickAtRectOrigin(".card-showcase");
        await sleep(150);
        check(
            await evalJs("!!document.querySelector('.card-showcase')") &&
                (await guideTitle()).includes("第四步"),
            "误点悬浮卡背景被取消保护拦下，不会退回手牌或卡死步骤"
        );
        await shot("05-card-targeting");

        await clickSelector("#red-gun2");
        await waitFor("document.querySelector('#guide-title')?.textContent.includes('第五步')", "力量药水命中并进入攻击步", 10000);
        check(
            await evalJs(`import('/dist/piece.js').then((m) => {
                const gun = m.pieces.find((p) => p.id === 'red-gun2');
                return gun.statusEffects.some((e) => e.id === 'strength' && e.available) && gun.attackDamage.result > 2250;
            })`),
            "力量药水效果实际加到红炮上（不消耗回合）"
        );

        // 第五步：红炮 E2 隔 E4 红兵攻击 E6 黑卒
        await clickSelector("#red-gun2");
        await waitFor("!!document.querySelector('.guide-marker-attack')", "选中红炮后标出攻击目标");
        await shot("06-attack-preview");
        await clickSelector("#black-pawn3");
        await waitFor("document.querySelector('#guide-title')?.textContent.includes('第六步')", "炮击黑卒与黑车横移后进入最后一步");
        check(
            await evalJs(`import('/dist/piece.js').then((m) => {
                const pawn = m.pieces.find((p) => p.id === 'black-pawn3');
                return pawn.dead || pawn.health < 2250;
            })`),
            "初始之护消退后红炮实际打出了伤害"
        );
        check((await piecePos("black-chariot1")) === "B8", "黑方预设走法：黑车 A8 -> B8");

        // 第六步：右车 I0 -> I1
        await clickSelector("#red-chariot2");
        await waitFor("!!document.querySelector('.guide-marker-target')", "选中右车显示落点");
        await clickSelector(".guide-marker-target");
        await waitFor("!!document.getElementById('guide-finish')", "完成最后一步弹出完成页");
        check((await piecePos("red-chariot2")) === "I1", "右车成功从 I0 走到 I1");
        check((await flagValue()) === "done", "完成教程写入 localStorage 标记 done");
        await shot("07-finish");

        await clickButtonText("#guide-finish", "返回主页");
        await waitFor("location.pathname.endsWith('/index.html')", "完成页返回主页");
        await sleep(400);
        check(await evalJs("location.pathname.endsWith('/index.html')"), "完成后回主页不会再自动进入教程");

        /* ---------------- 4. 引导中跳过 & 经典皮肤布局 ---------------- */
        await clickSelector("#guided-tutorial a");
        await waitFor("location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')", "再次进入教程测中途跳过");
        await clickButtonText("#guide-intro", "开始教程");
        await clickSelector("#guide-skip-button");
        await waitFor("location.pathname.endsWith('/index.html')", "中途跳过回主页");
        check((await flagValue()) === "skipped", "中途跳过同样记录 skipped 并回主页");

        await evalJs(`localStorage.setItem(${JSON.stringify(skinKey)}, 'classic')`);
        await navigate(`${origin}/tutorial.html`);
        await waitFor("!!document.getElementById('guide-intro')", "经典皮肤打开教程");
        await clickButtonText("#guide-intro", "开始教程");
        const layout = await evalJs(`(() => {
            const left = document.getElementById('left-column').getBoundingClientRect();
            const panel = document.getElementById('guide-panel').getBoundingClientRect();
            const board = document.getElementById('gameboard').getBoundingClientRect();
            return { fitsLeft: panel.left >= left.left - 1 && panel.right <= left.right + 1, clearOfBoard: panel.right <= board.left };
        })()`);
        check(layout.fitsLeft && layout.clearOfBoard, "经典界面下引导面板在左栏内且不遮挡棋盘");
        await shot("08-classic-guide");

        /* ---------------- 5. localStorage 禁用时的兜底与主页不重叠 ---------------- */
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
        await waitFor(
            "location.pathname.endsWith('/tutorial.html') && !!document.getElementById('guide-intro')",
            "localStorage 读取抛错时首次仍进入教程"
        );
        await clickButtonText("#guide-intro", "跳过教程");
        await waitFor(
            "location.pathname.endsWith('/index.html') && /[?&]tutorialSeen=1/.test(location.search)",
            "localStorage 写入抛错时带 tutorialSeen=1 回主页"
        );
        await sleep(500);
        check(
            await evalJs("location.pathname.endsWith('/index.html') && /[?&]tutorialSeen=1/.test(location.search)"),
            "localStorage 禁用时跳过后不会陷入无限跳转"
        );
        await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: injected.identifier });

        // 经典皮肤主页同样检查新手入口可见且版本号不压设置面板。
        await navigate(`${origin}/index.html?tutorialSeen=1`);
        const classicHome = await evalJs(`(() => {
            const entry = document.querySelector('#guided-tutorial');
            const r = entry.getBoundingClientRect();
            const footer = document.querySelector('footer').getBoundingClientRect();
            const settings = document.querySelector('.menu-settings').getBoundingClientRect();
            return { visible: r.width > 0 && r.height > 0 && entry.textContent.includes('新手教程'), overlap: !(footer.bottom <= settings.top || footer.top >= settings.bottom) };
        })()`);
        check(classicHome.visible && !classicHome.overlap, "经典皮肤主页新手入口可见且页脚不遮挡设置面板");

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
        try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 临时目录由系统清理 */ }
    }

    if (failed > 0) process.exit(1);
}

run().catch((error) => {
    console.error(error?.stack ?? error);
    process.exit(1);
});
