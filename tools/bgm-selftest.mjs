/**
 * 背景音乐（bgm.ts / bgm.ogg）自测
 * 零第三方依赖，使用真实 Edge / Chrome + CDP 操作滑杆与喇叭按钮。
 *
 * 用法：先执行 tsc，再执行 npm run test:bgm
 * 环境变量 EDGE_PATH 可指定浏览器路径。
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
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
    ".ogg": "audio/ogg",
    ".json": "application/json; charset=utf-8",
};

const audioRequests = [];
function startStaticServer() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const rawPath = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
            // 循环区间跨页测试用的种子页：同源但不加载 bgm.js，离开时不会把刚写入的进度覆盖掉
            if (rawPath === "/__seed.html") {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
                res.end('<!doctype html><meta charset="utf-8"><title>bgm seed</title>');
                return;
            }
            if (rawPath.endsWith("/bgm.ogg")) audioRequests.push(rawPath);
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
        server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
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
            const message = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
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
        try {
            this.ws?.close();
        } catch {
            /* ignore */
        }
    }
}

const LOOP_START = 56.161995;
const LOOP_END = 274.103175;
const FADE_IN = 10;

async function run() {
    // 1. 文件本体：Ogg Vorbis 容器 + 内嵌循环标签
    const oggPath = path.join(projectRoot, "bgm.ogg");
    check(fs.existsSync(oggPath), "bgm.ogg 存在");
    const ogg = fs.readFileSync(oggPath);
    check(ogg.subarray(0, 4).toString("ascii") === "OggS", "bgm.ogg 是 Ogg 容器");
    const oggText = ogg.subarray(0, 8192).toString("latin1");
    check(oggText.includes("vorbis"), "bgm.ogg 为 Vorbis 编码");
    check(oggText.includes("LOOPSTART=1238372"), "内嵌 LOOPSTART=1238372（采样点）");
    check(oggText.includes("LOOPLENGTH=4805603"), "内嵌 LOOPLENGTH=4805603（采样点）");
    check(ogg.length > 500 * 1024 && ogg.length < 8 * 1024 * 1024, `bgm.ogg 体积合理（${(ogg.length / 1024 / 1024).toFixed(2)} MB）`);

    const browserPath = findBrowser();
    if (!browserPath) throw new Error("未找到 Edge / Chrome；可通过 EDGE_PATH 指定浏览器路径。");

    const { server, port } = await startStaticServer();
    const origin = `http://127.0.0.1:${port}`;
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "qianning-bgm-profile-"));
    const proc = spawn(
        browserPath,
        [
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--autoplay-policy=no-user-gesture-required",
            "--remote-debugging-port=0",
            `--user-data-dir=${profileDir}`,
            "--window-size=1440,900",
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
                const first = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/)[0];
                if (/^\d+$/.test(first)) debugPort = Number(first);
            }
            if (!debugPort) await sleep(100);
        }
        if (!debugPort) throw new Error("浏览器调试端口启动超时");

        let pageTarget = null;
        for (let i = 0; i < 40 && !pageTarget; i++) {
            try {
                const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
                pageTarget = targets.find((target) => target.type === "page");
            } catch {
                /* ignore */
            }
            if (!pageTarget) await sleep(100);
        }
        if (!pageTarget) throw new Error("找不到浏览器页面 target");

        cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send("Page.enable");
        await cdp.send("Runtime.enable");
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

        async function evalJs(expression) {
            const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) {
                const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
                throw new Error(`页面脚本异常：${detail}\n表达式：${expression}`);
            }
            return result.result?.value;
        }

        async function waitFor(expression, label, timeoutMs = 15000) {
            const end = Date.now() + timeoutMs;
            let last;
            while (Date.now() < end) {
                try {
                    last = await evalJs(expression);
                    if (last) return last;
                } catch (err) {
                    last = String(err?.message ?? err);
                }
                await sleep(100);
            }
            throw new Error(`等待超时：${label}（最后值：${String(last).slice(0, 200)}）`);
        }

        async function navigate(pagePath, query = "tutorialSeen=1") {
            const url = pagePath.startsWith("about:") ? pagePath : `${origin}/${pagePath}?${query}`;
            await cdp.send("Page.navigate", { url });
            await sleep(400);
        }

        async function clickPoint(x, y) {
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
            await sleep(60);
        }

        async function centerOf(selector) {
            return evalJs(`(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return null;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
            })()`);
        }

        const stateExpr = `(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState(); })()`;
        const getState = () => evalJs(stateExpr);
        const rectsExpr = `JSON.stringify(Object.fromEntries(["#bgm-control", "#round-progress", "#tutorial-dock"].map((s) => { const el = document.querySelector(s); if (!el) return [s, null]; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return [s, cs.display === "none" ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }]; })))`;
        const overlaps = (a, b) => a && b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

        /* ---------- 干净环境：默认静音，不加载音频 ---------- */
        await navigate("index.html", "tutorialSeen=1&fresh=1");
        await evalJs(`(() => { localStorage.clear(); sessionStorage.clear(); })()`);
        await navigate("index.html", `tutorialSeen=1&fresh=${Date.now()}`);
        await waitFor(`!!document.querySelector("#bgm-control")`, "首页出现音量控件");
        await waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().supported; })()`, "浏览器支持 Web Audio");

        let slider = await evalJs(`(() => { const el = document.querySelector("#bgm-volume"); return { value: el.value, min: el.min, max: el.max, label: document.querySelector("#bgm-volume-label").textContent, mutedClass: document.querySelector("#bgm-control").classList.contains("is-muted") }; })()`);
        check(slider.value === "0" && slider.min === "0" && slider.max === "100", "默认滑杆值为 0（0–100）");
        check(slider.label === "静音" && slider.mutedClass, "默认显示静音状态");
        let st = await getState();
        check(st.volume === 0 && !st.sourceStarted && !st.bufferLoaded && st.contextState === null, "默认静音时不创建音频上下文、不加载音频");
        check(audioRequests.length === 0, `默认静音时没有请求 bgm.ogg（请求数 ${audioRequests.length}）`);

        /* ---------- 点击屏幕任意处不会起播 ---------- */
        await clickPoint(720, 450);
        await sleep(250);
        const afterScreenClick = await getState();
        check(!afterScreenClick.sourceStarted && afterScreenClick.contextState === null && audioRequests.length === 0, "点击屏幕任意处不会开始播放 BGM");

        /* ---------- 存过音量但无续播会话：加载页面不自动起播，调成非零才起播并从那一刻淡入 ---------- */
        await evalJs(`localStorage.setItem("qianning.bgm.volume.v1", "50"); sessionStorage.clear();`);
        await navigate("index.html", `tutorialSeen=1&stored=${Date.now()}`);
        await waitFor(`!!document.querySelector("#bgm-control")`, "存过音量页面出现控件");
        await sleep(300);
        const storedOnly = await getState();
        check(storedOnly.volume === 50 && !storedOnly.sourceStarted && storedOnly.contextState === null, "存过音量但无续播会话时，页面加载不自动起播");
        check(audioRequests.length === 0, "存过音量但无续播会话时不请求 bgm.ogg");
        await clickPoint(720, 450);
        await sleep(250);
        const storedScreenClick = await getState();
        check(!storedScreenClick.sourceStarted && storedScreenClick.contextState === null && audioRequests.length === 0, "存过音量时点击屏幕任意处也不会起播");
        const storedRange = await centerOf("#bgm-volume");
        await clickPoint(storedRange.left + storedRange.width * 0.4, storedRange.y);
        await waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().sourceStarted; })()`, "调音量到非零后起播", 20000);
        await sleep(300);
        const fadeFromAdjust = await getState();
        check(fadeFromAdjust.volume > 0 && fadeFromAdjust.fadeGain > 0 && fadeFromAdjust.fadeGain < 0.12, `淡入从调音量那一刻开始（增益 ${fadeFromAdjust.fadeGain.toFixed(3)}，而非随页面加载走完）`);
        check(audioRequests.length === 1, `调音量到非零后才请求 bgm.ogg（请求数 ${audioRequests.length}）`);

        // 回到干净环境继续主流程
        await navigate("about:blank", "");
        await sleep(200);
        try {
            await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "local_storage,session_storage" });
        } catch {
            await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
        }
        audioRequests.length = 0;
        await navigate("index.html", `tutorialSeen=1&fresh=${Date.now()}`);
        await waitFor(`!!document.querySelector("#bgm-control")`, "重新开始：首页出现音量控件");

        /* ---------- 拖动滑杆：开始播放 + 10 秒淡入 + 循环点 ---------- */
        const rangeRect = await centerOf("#bgm-volume");
        check(!!rangeRect, "找到音量滑杆");
        await clickPoint(rangeRect.left + rangeRect.width * 0.5, rangeRect.y);
        await waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().sourceStarted; })()`, "点击滑杆后开始播放", 20000);
        st = await getState();
        const sliderAfter = Number(await evalJs(`document.querySelector("#bgm-volume").value`));
        check(sliderAfter >= 40 && sliderAfter <= 60, `点击滑杆中点后音量约为 50（实际 ${sliderAfter}）`);
        check(st.volume === sliderAfter, "播放器音量与滑杆一致");
        check(audioRequests.length === 1, "开始播放后才请求 bgm.ogg");
        check(st.loopEnabled === true, "启用循环播放");
        check(Math.abs(st.loopStart - LOOP_START) < 0.001, `循环起点 = ${LOOP_START}s（实际 ${st.loopStart.toFixed(6)}）`);
        check(Math.abs(st.loopEnd - LOOP_END) < 0.001, `循环终点 = ${LOOP_END}s（实际 ${st.loopEnd.toFixed(6)}）`);
        check(Math.abs(st.bufferDuration - LOOP_END) < 0.002, `音频总长 = ${LOOP_END}s（实际 ${st.bufferDuration?.toFixed(6)}）`);
        check(Math.abs(st.loopStart * st.sampleRate - 1238372) <= 1.5, `循环起点对应第 ${Math.round(st.loopStart * st.sampleRate)} 个采样点（期望 1238372）`);
        check(Math.abs(st.loopEnd * st.sampleRate - 6043975) <= 1.5, `循环终点对应第 ${Math.round(st.loopEnd * st.sampleRate)} 个采样点（期望 6043975）`);

        // 淡入：随时间线性上升，10 秒后到 1
        const t0 = Date.now();
        await sleep(1200);
        const s1 = await getState();
        const fade1 = s1.fadeGain;
        const expectedFade1 = (Date.now() - t0) / 1000 / FADE_IN;
        check(fade1 > 0.04 && fade1 < 0.35, `淡入进行中：约 1.2 秒时增益 ${fade1.toFixed(3)}`);
        check(Math.abs(fade1 - (s1.position / FADE_IN)) < 0.08, `淡入进度与时间轴位置一致（增益 ${fade1.toFixed(3)}，位置 ${s1.position.toFixed(2)}s）`);
        await sleep(1000);
        const s2 = await getState();
        check(s2.fadeGain > fade1, `淡入持续上升（${fade1.toFixed(3)} → ${s2.fadeGain.toFixed(3)}）`);
        const posDelta = s2.position - s1.position;
        check(posDelta > 0.7 && posDelta < 1.4, `播放位置随真实时间前进（+${posDelta.toFixed(2)}s）`);
        check(Math.abs(s2.masterGain - s2.volume / 100) < 0.03, `主增益与音量匹配（${s2.masterGain.toFixed(3)} ≈ ${(s2.volume / 100).toFixed(2)}）`);
        check(s2.fadeGain < 1 && s2.fadeGain > fade1, "5 秒前淡入尚未结束");

        // 等到 10 秒淡入完成（从源开始播放算起）
        const elapsedSinceStart = Date.now() - t0;
        await sleep(Math.max(0, 10600 - elapsedSinceStart));
        const s3 = await getState();
        check(s3.fadeGain >= 0.999, `10 秒后淡入完成（增益 ${s3.fadeGain.toFixed(4)}，位置 ${s3.position.toFixed(2)}s）`);
        check(s3.position > 10 && s3.position < 13, `淡入结束位置仍在前奏区间（${s3.position.toFixed(2)}s）`);

        /* ---------- 喇叭按钮：静音 / 恢复 ---------- */
        const toggleRect = await centerOf("#bgm-toggle");
        const posBeforeMute = s3.position;
        await clickPoint(toggleRect.x, toggleRect.y);
        await sleep(450);
        const sMuted = await getState();
        check(sMuted.volume === 0 && (await evalJs(`document.querySelector("#bgm-volume").value`)) === "0", "点击喇叭后静音，滑杆归零");
        check(await evalJs(`document.querySelector("#bgm-volume-label").textContent === "静音"`), "静音标签更新");
        check(sMuted.masterGain < 0.02, `静音后主增益趋近 0（${sMuted.masterGain.toFixed(4)}）`);
        check(sMuted.sourceStarted && sMuted.position > posBeforeMute + 0.25, "静音期间时间轴继续走，不重新开始");
        await clickPoint(toggleRect.x, toggleRect.y);
        await sleep(450);
        const sUnmuted = await getState();
        check(sUnmuted.volume === sliderAfter, `再次点击喇叭恢复到静音前音量（${sUnmuted.volume}）`);
        check(sUnmuted.masterGain > sUnmuted.volume / 100 - 0.05, "取消静音后主增益恢复");
        check(sUnmuted.fadeGain >= 0.999, "取消静音不会重放 10 秒淡入");
        const storedVolume = await evalJs(`localStorage.getItem("qianning.bgm.volume.v1")`);
        check(storedVolume === String(sUnmuted.volume), "音量写入 localStorage");

        /* ---------- 拖动滑杆到 35% 并跨页面续播 ---------- */
        const rangeRect2 = await centerOf("#bgm-volume");
        await clickPoint(rangeRect2.left + rangeRect2.width * 0.35, rangeRect2.y);
        await sleep(300);
        const s35 = await getState();
        check(s35.volume >= 28 && s35.volume <= 42, `拖动滑杆到约 35%（实际 ${s35.volume}）`);
        await sleep(600);
        const beforeNav = await getState();
        await navigate("multiplayer.html", `tutorialSeen=1&nav=${Date.now()}`);
        await waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().sourceStarted; })()`, "跳转页面后自动接上播放", 20000);
        await sleep(200);
        const afterNav = await getState();
        check(afterNav.volume === beforeNav.volume, `跨页面保留音量（${afterNav.volume}）`);
        check((await evalJs(`document.querySelector("#bgm-volume").value`)) === String(beforeNav.volume), "新页面滑杆同步为保存的音量");
        check(afterNav.position > beforeNav.position && afterNav.position < beforeNav.position + 8, `跨页面从上一位置续播（${beforeNav.position.toFixed(2)}s → ${afterNav.position.toFixed(2)}s）`);
        check(afterNav.masterGain > afterNav.volume / 100 - 0.05 && afterNav.fadeGain >= 0.999, "续播时保持音量和淡入完成状态");
        check(audioRequests.length === 2, `每个页面只请求一次 bgm.ogg（累计 ${audioRequests.length}）`);

        /* ---------- 对局页左下角布局（新版界面） ---------- */
        const rects = JSON.parse(await evalJs(rectsExpr));
        check(await evalJs(`document.querySelector("#bgm-control").classList.contains("bgm-with-panel")`), "对局页控件带 bgm-with-panel 类");
        check(rects["#bgm-control"].left < 1440 * 0.3 && rects["#bgm-control"].bottom > 900 * 0.7, "新版对局页控件位于左下角");
        check(!overlaps(rects["#bgm-control"], rects["#round-progress"]), "控件不与回合进度条重叠");
        check(!overlaps(rects["#bgm-control"], rects["#tutorial-dock"]), "控件不与教程入口重叠");
        await sleep(400);
        const afterNavLater = await getState();
        check(afterNavLater.position > afterNav.position + 0.2, "新页面持续播放");

        /* ---------- 经典界面 ---------- */
        await evalJs(`localStorage.setItem("qianning.uiSkin.v1", "classic")`);
        await navigate("multiplayer.html", `tutorialSeen=1&classic=${Date.now()}`);
        await waitFor(`!!document.querySelector("#bgm-control")`, "经典界面出现音量控件");
        await waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().sourceStarted; })()`, "经典界面继续播放", 20000);
        const classicRects = JSON.parse(await evalJs(rectsExpr));
        check(!overlaps(classicRects["#bgm-control"], classicRects["#round-progress"]), "经典界面控件不与回合进度条重叠");
        check(!overlaps(classicRects["#bgm-control"], classicRects["#tutorial-dock"]), "经典界面控件不与教程入口重叠");
        check(classicRects["#bgm-control"].left < 1440 * 0.3 && classicRects["#bgm-control"].bottom > 900 * 0.7, "经典界面控件位于左下角");

        /* ---------- 再次回到干净环境：确认默认仍然静音 ---------- */
        // 先离开当前页面（pagehide 会写续播记录），再清空该 origin 的全部存储，最后重新进入
        await navigate("about:blank", "");
        await sleep(200);
        try {
            await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "local_storage,session_storage" });
        } catch {
            await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
        }
        audioRequests.length = 0;
        await navigate("index.html", `tutorialSeen=1&reset=${Date.now()}`);
        await waitFor(`!!document.querySelector("#bgm-control")`, "重置后出现音量控件");
        await sleep(500);
        const freshState = await getState();
        check(freshState.volume === 0 && !freshState.sourceStarted, "清空存储后默认静音、不播放");
        check(audioRequests.length === 0, "清空存储后不请求 bgm.ogg");

        /* ---------- 其他页面脚本可正常加载 ---------- */
        for (const pagePath of ["tutorial.html", "online.html", "gpt.html", "ai.html"]) {
            await navigate(pagePath, `tutorialSeen=1&p=${Date.now()}`);
            await waitFor(`!!document.querySelector("#bgm-control")`, `${pagePath} 加载背景音乐控件`);
        }
        check(await evalJs(`document.querySelectorAll("#bgm-control").length === 1`), "每个页面只挂载一个音量控件");

        /* ---------- 循环区间内的跨页续播 ---------- */
        // 通过不挂 bgm.js 的种子页写入会话进度，模拟上一页在循环区间内留下的 sessionStorage
        const seedSession = async (position, savedAtAgoMs = 0, storedVolume = 30) => {
            await navigate("__seed.html", `seed=${Date.now()}`);
            await evalJs(`(() => {
                localStorage.setItem("qianning.bgm.volume.v1", "${storedVolume}");
                sessionStorage.setItem("qianning.bgm.session.v1", JSON.stringify({ position: ${position}, savedAt: Date.now() - ${savedAtAgoMs} }));
            })()`);
        };
        const waitStarted = () => waitFor(`(async () => { const m = await import('/dist/bgm.js'); return m.getBgmState().sourceStarted; })()`, "跨页续播开始播放", 20000);

        // 0) 前奏中段（音乐 30s）进入新页面：按曲目进度 30s 继续，而不是按新页面时间从 0 重来
        await seedSession(30);
        await navigate("index.html", `tutorialSeen=1&midintro=${Date.now()}`);
        await waitStarted();
        const midIntro = await getState();
        await sleep(800);
        const midIntroLater = await getState();
        check(midIntro.position >= 30 && midIntro.position <= 33.5, `音乐 30s 时进入新页面：从 ${midIntro.position.toFixed(2)}s 继续（没有按页面时间重新开始）`);
        check(midIntro.fadeGain >= 0.999, "音乐 30s 时进页面不重放 10 秒淡入");
        check(midIntroLater.position > midIntro.position + 0.5 && midIntroLater.position < midIntro.position + 1.4, `30s 进页面后沿曲目进度继续前进（${midIntro.position.toFixed(2)}s → ${midIntroLater.position.toFixed(2)}s）`);

        // 1) 从循环起点 / 循环中段续播：不回到前奏、不重放淡入、位置继续前进
        for (const seedPos of [LOOP_START, LOOP_START + 20]) {
            await seedSession(seedPos);
            await navigate("multiplayer.html", `tutorialSeen=1&loop=${Date.now()}`);
            await waitStarted();
            const head = await getState();
            await sleep(800);
            const tail = await getState();
            const advanced = tail.position - head.position;
            check(head.position >= seedPos - 0.05 && head.position <= seedPos + 3.5, `循环区间内跨页续播：${seedPos.toFixed(3)}s → ${head.position.toFixed(3)}s（没有回到前奏）`);
            check(head.position >= LOOP_START - 0.01 && head.position <= LOOP_END + 0.01, `循环区间续播后位置仍落在循环区间内（${head.position.toFixed(3)}s）`);
            check(head.fadeGain >= 0.999, "循环区间续播不重放 10 秒淡入");
            check(advanced > 0.5 && advanced < 1.4, `循环区间续播后继续前进（+${advanced.toFixed(2)}s）`);
        }

        // 2) 从循环末尾附近续播：先播完末尾，再回绕到循环起点，回绕期间音频不中断、不误入前奏
        await seedSession(LOOP_END - 2);
        await navigate("index.html", `tutorialSeen=1&wrap=${Date.now()}`);
        await waitStarted();
        const wrapSamples = [];
        const wrapEnd = Date.now() + 3800;
        while (Date.now() < wrapEnd) {
            wrapSamples.push(await getState());
            await sleep(110);
        }
        const wrapPositions = wrapSamples.map((sample) => sample.position);
        const sawLoopTail = wrapPositions.some((p) => p > LOOP_END - 1.9 && p <= LOOP_END);
        const wrapIndex = wrapPositions.findIndex((p, i) => i > 0 && wrapPositions[i - 1] > LOOP_END - 0.5 && p >= LOOP_START - 0.01 && p < LOOP_START + 5);
        check(sawLoopTail, `从循环末尾前续播，先播完循环末尾（起点 ${wrapPositions[0]?.toFixed(3)}s）`);
        check(wrapIndex > 0, `播到循环末尾后回绕到循环起点（${wrapIndex > 0 ? `${wrapPositions[wrapIndex - 1].toFixed(3)}s → ${wrapPositions[wrapIndex].toFixed(3)}s` : "未观察到回绕"}）`);
        check(wrapPositions.every((p) => p >= LOOP_START - 0.01 && p <= LOOP_END + 0.01), "回绕前后位置始终落在循环区间内");
        check(wrapSamples.every((sample) => sample.fadeGain >= 0.999 && sample.sourceStarted && sample.loopEnabled), "回绕过程中保持播放、循环开启、淡入不重放");

        // 3) 跨页补时跨过循环末尾 / 超过 30 秒上限：按循环区间折回
        const bridgeCases = [
            { label: "补时跨过循环末尾", position: LOOP_END - 5, agoMs: 20000, min: 70.8, max: 74.8 },
            { label: "补时封顶 30 秒并折回循环区间", position: LOOP_START + 10, agoMs: 120000, min: 95.5, max: 98.8 },
        ];
        for (const item of bridgeCases) {
            await seedSession(item.position, item.agoMs);
            await navigate("index.html", `tutorialSeen=1&bridge=${Date.now()}`);
            await waitStarted();
            const bridged = await getState();
            check(bridged.position >= item.min && bridged.position <= item.max, `${item.label}：${item.position.toFixed(2)}s + ${Math.min(item.agoMs / 1000, 30)}s → ${bridged.position.toFixed(2)}s（期望 ${item.min}–${item.max}s）`);
            check(bridged.position >= LOOP_START && bridged.position <= LOOP_END && bridged.fadeGain >= 0.999, `${item.label}后仍在循环区间且不重放淡入`);
        }

        // 4) 静音状态下跨页：时间轴沿循环区间继续走，再调高音量从当前位置出声
        await seedSession(LOOP_START + 30, 0, 0);
        await navigate("multiplayer.html", `tutorialSeen=1&mutedloop=${Date.now()}`);
        await waitStarted();
        const mutedLoop = await getState();
        check(mutedLoop.volume === 0 && mutedLoop.position >= LOOP_START + 29.5 && mutedLoop.position <= LOOP_START + 34, `静音状态跨页仍沿循环区间续播（${mutedLoop.position.toFixed(2)}s，音量 0）`);
        const mutedRange = await centerOf("#bgm-volume");
        await clickPoint(mutedRange.left + mutedRange.width * 0.5, mutedRange.y);
        await sleep(450);
        const unmutedLoop = await getState();
        check(unmutedLoop.volume > 0 && unmutedLoop.sourceStarted && unmutedLoop.fadeGain >= 0.999, "静音跨页后在循环区间内调高音量可出声");
        check(unmutedLoop.position >= mutedLoop.position && unmutedLoop.position < mutedLoop.position + 2 && unmutedLoop.position >= LOOP_START, `调高音量后从循环区间当前位置继续（${mutedLoop.position.toFixed(2)}s → ${unmutedLoop.position.toFixed(2)}s）`);
    } finally {
        cdp?.close();
        proc.kill();
        server.close();
    }

    out("");
    if (failed > 0) {
        out(`FAILED: ${failed} 项未通过`);
        process.exit(1);
    }
    out("ALL PASSED");
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
