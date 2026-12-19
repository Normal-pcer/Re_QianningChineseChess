/**
 * 存储垫片自测（不需要浏览器、不需要服务端）。
 *
 * 用假的 window / document / fetch 加载 shell/kv-shim.js，验证四件最容易出事的语义：
 *   1. 首屏快照同步可读（读不能变成异步，否则 loadSave 拿不到值）
 *   2. setItem 立即对读可见，但请求是防抖的（不是每次都发）
 *   3. 防抖结束发出 PUT/DELETE，带 token 头、body 是原文
 *   4. 没有 __QN_KV 时完全不接管（纯静态部署靠这条）
 *
 * 用法：node tools/kv-shim-selftest.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "shell", "kv-shim.js"), "utf8");

let failed = 0;
function check(name, ok, extra = "") {
    const mark = ok ? "ok  " : "FAIL";
    process.stdout.write(`${mark}  ${name}${ok || extra === "" ? "" : "  ← " + extra}\n`);
    if (!ok) failed++;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function boot(snapshot) {
    const calls = [];
    const listeners = [];
    const win = {
        __QN_KV: snapshot,
        fetch(url, init) {
            calls.push({ url, init });
            return Promise.resolve({ ok: true, status: 200 });
        },
        addEventListener(type, fn) {
            listeners.push([type, fn]);
        },
    };
    const doc = {
        visibilityState: "visible",
        body: null,
        createElement: () => ({ style: {}, setAttribute() {}, textContent: "" }),
        addEventListener() {},
    };
    class FakeStorage {}
    const factory = new Function(
        "window", "document", "Storage", "Map", "Array", "Object",
        "setTimeout", "clearTimeout", "String", "encodeURIComponent", source);
    factory(win, doc, FakeStorage, Map, Array, Object, setTimeout, clearTimeout, String, encodeURIComponent);
    // boot-ok 是壳与页面之间的健康上报，不算 KV 请求；断言只看 /api/kv/*
    const kv = () => calls.filter((c) => c.url.indexOf("/api/kv/") === 0);
    return { win, calls, listeners, kv };
}

/* ------------------------------ 正常接管 ------------------------------ */

const env = boot({ endpoint: "/api/kv", token: "T0KEN", data: { save: '{"round":1}' } });
const ls = env.win.localStorage;

check("接管了 localStorage", typeof ls === "object" && ls !== null);
check("首屏快照同步可读", ls.getItem("save") === '{"round":1}', JSON.stringify(ls.getItem("save")));
check("未知 key 返回 null", ls.getItem("nope") === null);
check("length 正确", ls.length === 1, String(ls.length));

ls.setItem("save", '{"round":2}');
check("写入后立即可读", ls.getItem("save") === '{"round":2}');
check("防抖期间没有请求", env.kv().length === 0, String(env.kv().length));
check("首屏上报 boot-ok（更新器的健康信号）",
    env.calls.some((c) => c.url === "/api/boot-ok" && c.init.method === "POST"),
    env.calls.map((c) => c.url).join(","));

ls.setItem("save", '{"round":3}');
ls.setItem("qianning.tutorials.v1", '["lifeMark"]');
check("同 key 只保留最后一次", ls.getItem("save") === '{"round":3}');

await sleep(240);

const puts = env.kv().filter((c) => c.init.method === "PUT");
check("合批后只发 2 个 PUT", puts.length === 2, String(puts.length));
check("body 是原文", puts.some((c) => c.init.body === '{"round":3}'));
check("带 token 头", puts.every((c) => c.init.headers["X-Qn-Token"] === "T0KEN"));
check("带点的 key 不被编码坏", puts.some((c) => c.url === "/api/kv/qianning.tutorials.v1"),
    puts.map((c) => c.url).join(","));

env.calls.length = 0;
ls.removeItem("save");
check("删除后读为 null", ls.getItem("save") === null);
await sleep(240);
check("删除发 DELETE", env.kv().length === 1 && env.kv()[0].init.method === "DELETE");

/* ------------------------------ 写盘失败 ------------------------------ */

const bad = boot({ endpoint: "/api/kv", token: "T", data: {} });
bad.win.fetch = () => Promise.reject(new Error("offline"));
bad.win.localStorage.setItem("save", "x");
let threw = false;
try {
    await sleep(240);
} catch {
    threw = true;
}
check("服务不可用时不抛错", threw === false);
check("服务不可用后仍可读", bad.win.localStorage.getItem("save") === "x");

/* ------------------------------ 不接管 ------------------------------ */

const pure = boot(null);
check("没有快照时不定义 localStorage", pure.win.localStorage === undefined);
check("没有快照时不发请求", pure.calls.length === 0);

/* ------------------------------ 关页兜底 ------------------------------ */

check("注册了 pagehide", env.listeners.some((l) => l[0] === "pagehide"));

/* ------------------------------ 大存档（>64 KiB） ------------------------------
 * 浏览器对 keepalive 请求的正文有 64 KiB 上限，超过会直接拒发 fetch。
 * 开局 32 个棋子的存档约 51 KB，带状态效果时会到 85 KB+，所以普通写入绝不能带 keepalive。
 */
const bigBody = "x".repeat(70000);
const bigEnv = boot({ endpoint: "/api/kv", token: "T", data: {} });
bigEnv.win.localStorage.setItem("save", bigBody);
await sleep(240);
const bigPut = bigEnv.kv().find((c) => c.init.method === "PUT");
check("7 万字符存档照常发出 PUT", bigPut !== undefined, String(bigEnv.kv().length));
check(
    "普通写入大存档不带 keepalive",
    bigPut !== undefined && bigPut.init.keepalive !== true,
    JSON.stringify(bigPut?.init.keepalive)
);

bigEnv.kv().length = 0;
const chineseBody = "存".repeat(22000); // 22000 字符，UTF-8 为 66000 字节，超过 64 KiB
bigEnv.win.localStorage.setItem("save-cn", chineseBody);
await sleep(240);
const cnPut = bigEnv.kv().find((c) => c.init.method === "PUT");
check(
    "keepalive 上限按 UTF-8 字节判断（2.2 万汉字不带 keepalive）",
    cnPut !== undefined && cnPut.init.keepalive !== true,
    JSON.stringify(cnPut?.init.keepalive)
);

// 关页兜底：小存档带 keepalive 争取发完，大存档必须退回普通请求（否则必然被拒）。
const pagehide = bigEnv.listeners.find((l) => l[0] === "pagehide")[1];
bigEnv.kv().length = 0;
bigEnv.win.localStorage.setItem("save-small", "tiny");
pagehide();
const smallUnload = bigEnv.kv().find((c) => c.url === "/api/kv/save-small");
check(
    "关页兜底的小存档使用 keepalive",
    smallUnload !== undefined && smallUnload.init.keepalive === true,
    JSON.stringify(smallUnload?.init.keepalive)
);

bigEnv.kv().length = 0;
bigEnv.win.localStorage.setItem("save-big-unload", bigBody);
pagehide();
const bigUnload = bigEnv.kv().find((c) => c.url === "/api/kv/save-big-unload");
check(
    "关页兜底的大存档回退为非 keepalive",
    bigUnload !== undefined && bigUnload.init.keepalive !== true,
    JSON.stringify(bigUnload?.init.keepalive)
);

process.stdout.write(failed === 0 ? "\n全部通过\n" : `\n${failed} 项失败\n`);
process.exit(failed === 0 ? 0 : 1);
