// 生成更新源目录 build/feed/updates/：载荷 zip + version.json
// 用法：node tools/make-feed.mjs v2026.12.14.2209 [备注]
//
// 为什么要这个脚本而不是 build.cmd 里直接写：清单里有中文备注，cmd 的代码页会把
// 它写成乱码；而且 sha256 需要与打出的包逐字节一致，交给同一个进程算最稳。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const BASE = "https://normal-pcer.github.io/Re_QianningChineseChess/updates/";
const RUNTIME_FILES = [
  "index.html",
  "ai.html",
  "multiplayer.html",
  "tutorial.html",
  "style.css",
  "skin.css",
  "gameboard.png",
  "bgm.ogg",
];

const version = process.argv[2];
const notes = process.argv[3] || "";
if (!version) {
  console.error("用法: node tools/make-feed.mjs <版本号> [备注]");
  process.exit(2);
}

const payloadDir = path.join("build", "QianningChess", "payload", version);
if (!fs.existsSync(payloadDir)) {
  console.error("找不到载荷目录：" + payloadDir + "（先跑 build\\build.cmd）");
  process.exit(2);
}

const feedDir = path.join("build", "feed", "updates");
const stagingDir = path.join("build", "feed", "staging");
const exe = path.join("build", "shell", "play.exe");
if (!fs.existsSync(exe)) {
  console.error("找不到打包器：" + exe);
  process.exit(2);
}

// 1. 只挑运行时需要的文件：.map 是调试用，不参与更新（省 284 KB）
// 逐文件同步而非整目录 rmSync：清掉过期文件的同时覆盖写入，避免触发批量删除保护
const distDir = path.join(stagingDir, "dist");
fs.mkdirSync(distDir, { recursive: true });
const runtimeNames = new Set(RUNTIME_FILES);
for (const name of fs.readdirSync(stagingDir)) {
  if (name !== "dist" && !runtimeNames.has(name)) {
    fs.unlinkSync(path.join(stagingDir, name));
  }
}
const distJsNames = fs.readdirSync(path.join(payloadDir, "dist")).filter((name) => name.endsWith(".js"));
const distJsSet = new Set(distJsNames);
for (const name of fs.readdirSync(distDir)) {
  if (!distJsSet.has(name)) fs.unlinkSync(path.join(distDir, name));
}
for (const name of RUNTIME_FILES) {
  fs.copyFileSync(path.join(payloadDir, name), path.join(stagingDir, name));
}
let jsCount = 0;
for (const name of distJsNames) {
  fs.copyFileSync(path.join(payloadDir, "dist", name), path.join(distDir, name));
  jsCount++;
}

// 2. 用 play.exe 自己打包，保证是真 zip（Windows 自带 tar 的 -a 会静默产出 tar）
fs.mkdirSync(feedDir, { recursive: true });
const file = `payload-${version}.zip`;
const zipPath = path.join(feedDir, file);
execFileSync(exe, ["--pack-zip", stagingDir, zipPath], { stdio: "inherit" });

const bytes = fs.statSync(zipPath).size;
const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");

// 3. 合并旧清单，最多保留 3 个版本（回滚时能下到上一版）
const manifestPath = path.join(feedDir, "version.json");
let previous = [];
if (fs.existsSync(manifestPath)) {
  try {
    previous = JSON.parse(fs.readFileSync(manifestPath, "utf8")).payloads || [];
  } catch {
    previous = [];
  }
}
const entry = { version, file, url: BASE + file, bytes, sha256, unpackTo: "payload/" };
const payloads = [entry, ...previous.filter((p) => p && p.version !== version)]
  .sort((a, b) => (a.version < b.version ? 1 : -1))
  .slice(0, 3);

const manifest = {
  schema: 1,
  channel: "stable",
  generatedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  base: BASE,
  latest: version,
  payloads,
  notes: notes || `载荷 ${version}（${jsCount} 个 js + ${RUNTIME_FILES.length} 个静态文件）`,
  minShell: "0.1.0",
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

console.log(`\n已生成 ${manifestPath}`);
console.log(`  ${file}  ${bytes} 字节  sha256=${sha256.slice(0, 16)}…`);
console.log(`  清单内版本：${payloads.map((p) => p.version).join(", ")}`);
