# 脱机便携游玩 · 存档落盘 · 自动更新：方案分析

> 目标场景：在一台「重启即还原」的 Windows 11 电脑上，和朋友脱机玩《千宁中国象棋》。
> 该机没有 Node / Python 等运行时；C 盘改动会被还原；D 盘可以长期放文件；往返靠 U 盘。

---

## 0. 结论先行

**目标形态：一个 `play.exe` + 两个目录，整包放在 `D:\QianningChess`，随时可整体拷到 U 盘。**

```
D:\QianningChess\
  play.exe      ← 唯一可执行文件（自带运行时、HTTP 服务、KV 转接、更新器）
  payload\      ← 网页载荷（466 KB：3 个 html + css + png + dist/*.js + kv-storage.js）
  saves\        ← 玩家存档（key→文件镜像，永不随更新删除）
  cache\        ← 下载中转、staging、日志
```

四条硬结论：

1. **不能"双击 index.html"**。两个入口都是 `<script type="module" src="./dist/xx.js">`，`file://` 下模块脚本会被 CORS 拦死，`fetch` 也一样。所以必须有本地 HTTP 服务 —— 这就是为什么要一个 exe。
2. **不要去"接管存档"，而是把 localStorage 接到磁盘上**。游戏读写 localStorage 的代码一行不改，用一层垫片把 `getItem/setItem` 转到本地服务的 key→文件存储（§4）。这样 exe 完全不解析存档格式，游戏怎么改版都不用动 exe；origin 依赖也彻底消失（端口可以随便选）。
3. **更新必须在"没人玩"的联网窗口里自己跑完**。玩家在的时候没网、有网的时候人不在，所以只能靠一个常驻后台进程 + 开机自启（每次启动时幂等补写，扛住还原）。
4. **技术栈已落定：.NET 10 + Kestrel 最小 API，自包含单文件（约 50 MB）**，目标机不需要任何运行时。AOT 能压到 8–20 MB，但这台机器的沙箱禁用了 `reg.exe`，链接器探测不到 Windows SDK（`advapi32.lib` 找不到），先不折腾；空间够用，稳定优先。

体积基准（已实测）：`dist/*.js` 348 KB，加 html/css/png 共 **466 KB**；zip 后约 150 KB。**小到这个程度，更新不需要增量补丁，整包覆盖即可。**

---

## 1. 先做 10 分钟实验：确认「还原边界」

整套设计的地基就一句话：**哪些路径能活过重启**。别猜，测。

| 探针 | 做法 | 期望 | 若不成立的影响 |
|---|---|---|---|
| D 盘持久性 | 在 `D:\QianningChess\probe\` 建一个 txt 和一个子目录，重启后看 | 还在 | 只能在 U 盘存数据（见 §6） |
| D 盘可执行 | 把任意 exe 拷到 `D:\QianningChess\` 双击 | 能跑 | 要改成"从 U 盘跑、数据写 D 盘"的混合形态 |
| 注册表 | 写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\QianningProbe`，重启看 | 大概率被清 | 自启改走"启动文件夹 + 每次运行补写" |
| 启动文件夹 | `shell:startup` 放快捷方式，重启看 | 大概率被清 | 同上；但仍值得写，因为"重启前一直有效" |
| 计划任务 | `schtasks /create /tn QNProbe /sc minute /mo 30 /tr "cmd /c echo x"`，重启看 | 大概率被清 | 同上 |
| 时钟 | 看系统时间是否准 | 可能偏差很大 | HTTPS 校验会失败，诊断里要专门提示 |

结论直接决定 §5 的自启策略强度。**这一步别省，很多"还原"方案对 D 盘的处理千差万别。**

---

## 2. 运行时选型

| 方案 | 产物 | 目标机依赖 | 体积 | 判断 |
|---|---|---|---|---|
| **.NET 10 NativeAOT 单文件** | `play.exe` | 无（自带运行时） | 6–10 MB | ✅ **首选**。本机 SDK 现成，`System.Net`/`ZipFile`/`SHA256`/`HttpClient` 全内置，零第三方包 |
| .NET 10 self-contained 单文件 | `play.exe` | 无 | 12–15 MB | 备选，编译更省事（不用 AOT 的裁剪约束） |
| **Rust** | `play.exe` | 无 | 3–4 MB | ✅ 备选。本机 rustc + MSVC 齐备；要 `ureq`/`zip`/`sha2`/`serde_json` 四个 crate |
| Go | `play.exe` | 无 | 7–9 MB | 经典选择，但本机没装工具链，不值得为它多装一套 |
| 便携 Chromium + 静态文件 | 150–250 MB | 无 | 巨大 | ❌ `file://` 的模块 CORS 过不去；profile 默认在 C 盘，还原后同样回到 localStorage |
| Electron / Tauri | 窗口 | WebView2（Win11 自带） | 80 MB / 4 MB | ❌ 构建重；userData 默认落 C 盘；为一个 466 KB 的页面不值得 |
| Node SEA | `play.exe` | 无 | ~100 MB | ❌ 体积、启动、杀软敏感度都不划算 |
| **PowerShell + 系统自带 curl/tar** | `.ps1` + 静态文件 | Win 自带 PS 5.1 | 0 | ⚠️ 兜底方案，见下 |

**关于"没有运行时"这件事**：Win11 一定自带 .NET Framework 4.8 和 PowerShell 5.1，也自带 `curl.exe` 和 `tar.exe`（bsdtar 能解 zip）。所以极端兜底可以是一个 200 行的 `serve.ps1`（`HttpListener` 或 `TcpListener` 手写极简 HTTP），靠 `-ExecutionPolicy Bypass` 启动。**但不要作为主方案**：启动 1–2 秒、被杀软启发式盯上的概率高、组策略可能禁脚本。留着当"exe 被拦了怎么办"的应急预案即可。

**本机实测补充**：非管理员身份下 `HttpListener` 绑定 `http://127.0.0.1:1919/` 在这台 Win11 上是通的（我实测过，未提权）。但 http.sys 的 URL ACL 在不同机器/策略下表现不一致，**代码里要写好回退**：绑定失败就自动改用 `TcpListener` 手写极简 HTTP（静态文件 + 几个 JSON 接口，120 行足够），别让玩家看到"拒绝访问"。

---

## 3. 目录布局与启动时序

```
D:\QianningChess\
  play.exe                  # 服务 + KV 转接 + 更新器，单文件
  config.json               # 端口、更新源、存档根、是否自启（可手改）
  payload\
    current.txt             # 内容是 "v2026.12.14.1"
    v2026.12.14.1\          # 版本目录，切版本只是改 current.txt
      index.html  ai.html  multiplayer.html  style.css  gameboard.png
      kv-storage.js         # 手写垫片（不参与 tsc）
      dist\*.js
    v2026.12.07.2\          # 上一版，留着回滚
  saves\
    kv\
      save.txt              # 就是 localStorage["save"] 的原始字符串
      save.txt.bak          # 上一次写入
      qianning.tutorials.v1.txt
      _index.json           # key → {bytes, updatedAt, seq}
  cache\
    dl\                     # 下载的 zip
    staging\                # 解压后的新版本，待切换
    update.log
```

**启动时序（约 200 ms 内完成）：**

1. 解析自身路径 → `root = exe 所在目录`（**先算，因为更新会改名 exe**）。
2. 探测 `root` 可写。不可写（U 盘写保护 / 只读挂载）→ 数据根降级：`root\data` → `%LOCALAPPDATA%\QianningChess`，并在界面顶部挂一条黄色提示"存档写在临时位置，重启会丢"。
3. 读 `payload\current.txt` → 拿到版本目录；缺失则用 exe 内置的兜底载荷（见下）。
4. 绑端口：先试 `config.json` 里的 1919，占用则递增到 1929，全占用则让系统分配（`port 0`）。
5. 起 HTTP 服务，只监听 `127.0.0.1`。
6. 单实例检查：`root\.lock` 里存 `pid:port`，活着就直接打开浏览器指向它然后自己退出。
7. 用 `msedge --app=http://127.0.0.1:<port>/ --window-size=1280,900` 打开（**Edge 一定存在，app 模式没有地址栏，观感就是原生应用**）；失败则退回 `start` 默认浏览器。
8. 后台线程做更新检查（不阻塞游玩），同时拉起常驻 watcher（§5）。

**exe 内置兜底载荷**：把当前 `payload` 一并 embed 进 exe（+150 KB 压缩后），目录被清空也能玩；有 `payload\current.txt` 时优先用磁盘版。这样"U 盘里只有一个 exe"也能直接开一局。

**服务端会改写 HTML（只插两行，不改别的）**：返回三个 html 时，在 `</head>` 前插入 ① 一行 KV 快照 ② 一个 `<script src="/kv-storage.js">`（经典脚本，天然早于 `type="module"` 的入口执行）。这是 §4 里"同步读"能成立的全部原因，也是 exe 唯一碰网页的地方。

**浏览器缓存是隐藏地雷**：更新完版本，浏览器仍可能用旧的 `dist/ai.js`。**服务端对所有响应发 `Cache-Control: no-store`**（本地回环 466 KB，无所谓性能），HTML 里也可以加 `?v=<版本>`。这一步不做，"更新了但界面没变"的鬼故事会反复出现。

---

## 4. 存档系统：给 localStorage 装个垫片（服务端只做 KV 转接）

**原则：服务端不认识存档。** 它只提供"key → 一段原始字符串"的持久化 + 原子写。游戏侧一行代码不改 —— `save.ts` 的 `storeSave/loadSave`、`tutorials.ts` 的解锁记录、`ai.ts` 重开时的 `removeItem("save")`，全部原样跑。换来三件事：

- **exe 与游戏版本彻底解耦**：更新到任何版本都不用动 exe，也不存在"exe 比存档格式旧"这种事 —— 这是自动更新安全的前提。
- **不再依赖 origin**：端口漂移、换浏览器、清站点数据、C 盘还原，全都无所谓。
- **存档可读可手改**：就是 `saves\kv\save.txt` 里的原始字符串，能直接看、能备份、能手拷到另一台机器。

代价说清楚：**槽位、自动存档环、断线续玩仍是游戏侧的事**（加 key 就行，比如 `save.auto.1`），不要指望 exe 替你实现。

### 4.1 现状（代码级）

- `save.ts`：`saves[]` 是内存里的悔棋栈；`storeSave()` / `loadSave()` 只读写 `localStorage["save"]`，**单槽**。
- 调用点很窄：`storeSave/loadSave` 仅在 `multiplayer.ts` 的「存档/读档」按钮和 `/store` `/load` 调试指令里；`ai.ts` 的人机局**根本没有持久化**，只有内存悔棋栈，重开就 `localStorage.removeItem("save")`。
- `tutorials.ts`：解锁记录在 `localStorage["qianning.tutorials.v1"]`，与存档同命。
- `Save.stringify()` 把无法序列化的函数写成 `"<STRINGIFIED FUNCTION>" + 函数源码`，`parse` 时 `new Function(code)` 还原 —— **存档 JSON 里带着可执行代码**。

### 4.2 唯一的真难点：localStorage 同步，HTTP 异步

`loadSave()` 是 `getItem` 之后立刻 `JSON.parse`，`readUnlocked()` 也是同步。垫片必须同步返回，所以**读路径不能现发请求**：

| 路径 | 机制 | 为什么可行 |
|---|---|---|
| 读 | exe 返回 html 时把全部 key 的快照**内联**进页面：`window.__QN_KV = {data:{"save":"…"}}`，垫片据此同步建内存镜像 | 快照随首字节到达，零请求、零竞态 |
| 写 | 内存立即生效（同步返回），同 key 合并，150 ms 防抖后 `PUT /api/kv/{key}` | 游戏只关心"写成功了"，不关心何时落盘 |
| 兜底读 | 快照里没有的 key（另一个标签页刚写过）用**同步 XHR** 取一次 | 极少触发；Chrome 仍支持同源同步 XHR |
| 关页 | `pagehide` 里补发：`sendBeacon` 或 `fetch(keepalive)`，两者都有 64 KB 上限；**关页时同步 XHR 会被 Chrome 禁用**，所以真正的兜底是"150 ms 内的常规写" | 存储只发生在点按钮时，最后一帧不会产生新存档 |

写盘的机械细节（与存档格式无关，可以照抄）：

| 关注点 | 做法 |
|---|---|
| 原子性 | 写 `save.txt.tmp` → `Flush(true)` 落盘 → `File.Move(tmp, target, overwrite: true)`；rename 是原子的，断电最多丢这一次，不会留半截文件 |
| 防损坏 | 覆盖前把旧内容复制成 `.bak`；读取失败自动退 `.bak` |
| 失败语义 | **写失败绝不抛错**：记日志 + 顶部横幅"存档没写进磁盘"，游戏照常能玩（`storeSave()` 没有 try/catch，抛错会直接打断按钮） |
| 命名 | key 里 `[^A-Za-z0-9._-]` 换成 `_`，超 64 字符补 sha1 前 8 位；实际只有 `save`、`qianning.tutorials.v1` 两个 |
| 并发 | 两个标签页同 key = 后写覆盖先写；单实例锁让第二个 `play.exe` 只打开已有窗口，够用 |

### 4.3 HTTP 接口（全是哑接口，不含任何游戏语义）

```
GET    /api/kv/ping           → {ok, schema:1}        # 垫片靠它判断"有没有本地服务"
GET    /api/kv                → [{key, bytes, updatedAt}]
GET    /api/kv/{key}          → 原始字符串（text/plain，不包装）
PUT    /api/kv/{key}          → 原子写入 + .bak
DELETE /api/kv/{key}
POST   /api/kv/flush          → 批量 {key: value}，关页兜底用
GET    /api/version           → 外壳/载荷版本、构建时间
GET    /api/diag              → 路径可写性、端口、时钟偏移、更新源连通性、日志尾巴
POST   /api/boot-ok           → 首帧成功上报（回滚判定）
POST   /api/open-folder       → 用资源管理器打开 saves\（可选，方便手拷存档）
```

**本地服务必须做的三道防护**（浏览器里任何一个网页都能 POST 到 localhost，不做就是给人留门）：

1. 只绑 `127.0.0.1`，不绑 `0.0.0.0`（这点 `server.py` 目前是 `0.0.0.0`，局域网可访问，脱机场景没必要）。
2. 校验 `Host` 头只接受 `127.0.0.1:<port>` / `localhost:<port>` —— 防 DNS rebinding。
3. 启动时生成随机 token，**跟着快照一起注入**，所有 `/api/*` 要求 `X-Qn-Token` 头；自定义头会触发预检，恶意站点的简单请求发不出来。外加非 GET 请求校验 `Origin` 同源。

### 4.4 前端改动：一个手写文件，游戏代码零改动

`kv-storage.js`（约 80 行，不参与 tsc，出现在模块脚本之前）：

```js
// exe 先注入 window.__QN_KV = {data:{…}, endpoint:"/api/kv", token:"…"}
(function () {
  var snap = window.__QN_KV;
  if (!snap || !window.fetch) return;          // 没有本地服务 → 什么都不做，用原生存储
  var mem = new Map(Object.entries(snap.data || {}));
  var dirty = new Map(), timer = 0;

  function flush() {
    if (!dirty.size) return;
    var body = JSON.stringify(Object.fromEntries(dirty));
    dirty.clear();
    try {
      fetch(snap.endpoint + "/flush", {
        method: "POST", body: body, keepalive: true,
        headers: { "Content-Type": "application/json", "X-Qn-Token": snap.token }
      });
    } catch (e) { /* 吞掉：写盘失败不影响游玩 */ }
  }

  var api = {
    getItem: function (k) { k = String(k); return mem.has(k) ? mem.get(k) : null; },
    setItem: function (k, v) {
      k = String(k); v = String(v);
      mem.set(k, v); dirty.set(k, v);
      clearTimeout(timer); timer = setTimeout(flush, 150);   // 合批 + 防抖
    },
    removeItem: function (k) {
      k = String(k); mem.delete(k); dirty.set(k, null);
      clearTimeout(timer); timer = setTimeout(flush, 150);
    },
    clear: function () { /* 逐个 DELETE，再清 mem */ },
    key: function (i) { return Array.from(mem.keys())[i] || null; },
    get length() { return mem.size; }
  };

  try { Object.defineProperty(window, "localStorage", { value: api, configurable: true }); }
  catch (e) { /* 退路：改 Storage.prototype 上的 getItem/setItem */ }
  addEventListener("pagehide", flush);
})();
```

三个要点：**读全走内存**、**同 key 合并防抖**、**`setItem` 永不抛错**。

参数怎么生效（这里有个坑）：`?storage=server` 只加在首页，点"人机对战"跳到 `ai.html` 就丢了。所以：

- **以服务端注入为准**：exe 服务哪个页面就注入哪个，不依赖 URL 延续。
- URL 参数只当人工开关：`?storage=off` 屏蔽，`?storage=server` 强制（给 `python server.py` 那种纯静态部署调试用）。
- 没被注入 `__QN_KV` 就**静默退回原生存储**（`/api/kv/ping` 只给诊断页和排障用），同一份 payload 在"纯静态"和"exe"两种部署下都能跑。
- exe 的启动参数顺手翻译成 URL 参数（`play.exe --storage=off` → `?storage=off`），保留"启动参数"的直觉。

`kv-storage.js` 放仓库根目录（手写、不进 `dist`），打包时复制进 payload；**exe 同时内置一份兜底**，payload 里缺了就用自己那份 —— 免得旧载荷静默退回原生存储而丢档。

### 4.5 版本兼容：`new Function` 是个长期债

服务端不解析存档，所以这层校验只能做在页面侧（例如读档前比对 key 里记的 `rulesetHash`）。存档里嵌函数源码，意味着：

- **跨版本读档可能直接跑错逻辑**。你们自己的注释已经踩过类似的坑（`restoreProvider` 那段"数组下标串位"）。建议存档头部加 `saveVersion` + `rulesetHash`（对 `dist/*.js` 的哈希），不匹配时**不自动载入**，只提供"强行读取（另存副本）"。
- **别人给的存档 = 能在你 origin 下执行任意 JS**。origin 上有存档 API，等于能删你所有存档。所以：不要做"存档分享"；真要做，就在 `sandbox="allow-scripts"` 的 iframe 里 parse（不透明 origin，配合 §4.3 的 Origin 校验拿不到 API 权限），再把 JSON 结果 `postMessage` 回来。
- 更省事的长期方向：存档只存 **（随机种子 + 操作序列）**。项目已有可复现的 MT19937，记录种子 + 每回合的（抽卡结果已定，走法/用卡）就够了，几十字节、可 diff、跨版本更容易修。代价是读档要重放，规则改动后旧档可能"重放不出同一局"。**建议：快照为主，操作日志并行记一份**，出问题时能靠日志定位。

---

## 5. 自动更新

### 5.1 时机模型：三层叠加，缺一不可

玩家在场时没网，有网时人不在 —— 单靠"启动时检查"永远等不到更新。三层叠加：

| 层 | 机制 | 覆盖的场景 | 可靠性 |
|---|---|---|---|
| L1 | 启动时检查一次 | 顺手有网 | 100% |
| L2 | **常驻 watcher**：`play.exe --watch` 子进程，每 5 分钟探一次网（`HEAD` 一个 1 KB 文件），有网就下载+校验+解到 `cache\staging\` | "玩完关掉后机器继续开着、后来联网了" | 高，但要保证 watcher 不随游戏窗口退出 |
| L3 | **自启补写**：每次运行 `play.exe` 时幂等写 `HKCU\...\Run` + `shell:startup` 快捷方式 +（尝试）计划任务 | "重启后才有网" | 中（还原会清，但每次运行都补回来） |

L2 是关键：游戏窗口关闭时别把 watcher 一起带走（子进程 `CREATE_NO_WINDOW` 独立生存），只留一个托盘图标或干脆不留界面、只写日志。

### 5.2 manifest

```json
{
  "schema": 1,
  "payload": {
    "version": "2026.12.14.1",
    "url": "https://<你的静态桶>/qn/payload-2026.12.14.1.zip",
    "sha256": "…",
    "bytes": 152334
  },
  "shell": { "version": "1.0.3", "url": "…/play-1.0.3.exe", "sha256": "…" },
  "minShell": "1.0.0",
  "publishedAt": "2026-12-14T12:00:00+08:00",
  "notes": "生之印平衡性调整；修复悔棋后选择器残留"
}
```

- 托管：任意静态对象存储都行（腾讯云 COS / 阿里 OSS 的静态桶，月成本几毛；VPS + nginx 也行）。GitHub Releases 在国内时通时不通，**只当第二镜像**。
- `config.json` 里放 `update.urls: [主, 备]`，逐个试；每个请求带 `If-None-Match`，没变化就 304 收工，省流量也省时间。
- **签名**（可选但推荐）：exe 内置 ed25519 公钥，manifest 附签名，zip 只认 sha256。否则更新源一旦被劫持，等于往朋友机器上推任意代码 —— 而这台机器上还有你的存档 API。

### 5.3 落地：版本目录 + 指针切换（不做原地覆盖）

```
下载 cache\dl\payload-2026.12.14.1.zip
 → 校验 sha256（不符就删掉重试一次）
 → 解压到 cache\staging\v2026.12.14.1\
 → 自检：index.html 存在？dist/ai.js 存在？文件数与 manifest 一致？
 → 移动到 payload\v2026.12.14.1\
 → 原子写 payload\current.txt
 → 保留 current + previous，其余删除
```

好处：切换是改一行文本，断电最多"没切过去"，绝不会"半个版本"；回滚就是写回旧版本名。**升级永不触碰 `saves\`。**

**自动回滚**：新版本首次启动时前端 `POST /api/boot-ok`；若某版本连续两次启动都没收到 boot-ok（或页面 5 秒内没发请求），自动把 `current.txt` 写回 `previous`，并在日志和界面上说明"已回滚到上一版"。

### 5.4 外壳（exe）自更新

Windows 不允许覆盖正在运行的 exe，但**允许给它改名**：

```
下载 play-1.0.3.exe → 校验 → 存 shell\play-1.0.3.exe
下次启动早期：把自己改名为 play.1.0.2.old.exe → 把新版改名成 play.exe
               → 记录 current shell 版本 → 继续正常启动
启动末尾：删掉残留的 *.old.exe（删不掉就下次再删）
```

注意：改名后 `argv[0]` 路径变了，所以 §3 第 1 步必须**先解析 root 再干别的**。

### 5.5 失败模式与对策

| 现象 | 根因 | 对策 |
|---|---|---|
| 更新了但页面还是旧的 | 浏览器缓存 | 全站 `no-store` + `?v=` |
| TLS 报证书错误 | 系统时钟偏差大 | 诊断页显示时钟偏移；提示"先把时间调对" |
| 下载到一半断 | 网络抖动 | `.part` 临时文件 + 断点丢弃重下（150 KB，重下比续传便宜） |
| 杀软报毒 / 文件被删 | 自更新 + 下载可执行 = 典型恶意行为特征 | 尽量别做 exe 自替换（载荷更新就够用）；能签名就签；提供 `--no-self-update` |
| exe 首次运行被 SmartScreen 拦 | 无签名 + MOTW | 说明"更多信息 → 仍要运行"；或用 zip 分发（解压后通常不带 MOTW） |
| 端口 1919 被占 | 别的程序 | 递增到 1929；origin 变了不影响文件存档（只影响 localStorage 镜像，可接受） |

---

## 6. U 盘的角色

U 盘只做**搬运**，不做存储主力（插拔不可靠、可能写保护、速度慢）。

- 包结构就一个目录 `QianningChess\`，根下放一个 `.qn-root` 标记文件（内容为 UUID），用来识别"这是我们的包"。
- **回写按钮**：`play.exe` 检测到插入了带 `.qn-root` 的可移动盘 → 菜单里出现「把当前版本写回 U 盘」。这就解决了"不想反复手工更新 U 盘里的版本"：D 盘副本被自动更新到最新后，下次插上 U 盘点一下即可同步（也可以让它自动同步，但要给开关，避免误写）。
- **U 盘直跑**：允许，但存档写到 `%LOCALAPPDATA%`（会被还原），界面明确提示。想带存档走，就用 D 盘那套。
- 分发用 zip 而不是散文件，能减少"漏拷 dist 目录"这类事故。

---

## 7. 风险清单（按代价排序）

1. **还原边界没实测** → 整套设计可能建在沙子上。先做 §1。
2. **存档含可执行代码 + 本地 API**：外来存档 = 任意 JS 执行，而新 API 能读写你所有 key。别做"存档分享"；跨版本读档要拦。
3. **浏览器缓存**：更新后仍旧代码，最容易被误判成"更新功能坏了"。
4. **杀软/smartScreen**：自更新型 exe 的高频翻车点，优先做"载荷自更新 + 外壳手动换"。
5. **人机模式根本没有"存/读"按钮**：垫片能让"点了存储就活过重启"，但人机局本来就不调 `storeSave`，仍是零持久化。要自动续玩得改游戏侧，别指望 exe。
6. **服务活着但磁盘不可写**（U 盘只读、权限异常）：垫片写失败必须显眼（横幅 + 日志），否则玩家以为存上了。这是垫片方案最需要盯着的一种假成功。
6. **端口漂移**：影响 localStorage 镜像，不影响主存档；但如果哪天想在两个页面间共享状态，就得回到固定端口。
7. **时钟偏差**：会让 HTTPS 更新静默失败，诊断页必须能看到。

---

## 8. 分阶段实施

| 阶段 | 内容 | 交付判据 |
|---|---|---|
| **P0**（半天）✅ 已完成 | 单文件 exe：静态服务 + 固定端口 + 单实例 + Edge app 模式 + 只读根降级 + 内置兜底载荷 | 把 `play.exe` 和 `payload\` 拷到 U 盘，插到无网机器双击能开局 |
| **P1**（2 小时）✅ 已完成 | KV 服务（原子写 + `.bak`）+ 快照注入 + `kv-storage.js` 垫片 | 拔电重启后进多人模式点"读档"仍能恢复；清浏览器站点数据不影响；把 `save.txt` 拷到另一台机器能读 |
| **P2**（1 天） | manifest + 下载校验 + 版本目录切换 + boot-ok 回滚 + watcher 常驻 + 自启补写 + 诊断页 | 关掉游戏、隔 10 分钟联网，回来打开已是最新版；断网时启动不报错 |
| **P3**（可选） | ed25519 签名、U 盘回写按钮、日志面板、存档槽 UI | — |

**P1 的验收要专门测这四件事**：写入中途断电（留 `.tmp` 不留半截）、`.bak` 回退、浏览器清站点数据后仍能读档、更新版本后旧档仍可读（或明确拒绝并提示）。

---

## 9. 需要你拍板的选择

1. **外壳语言**：.NET NativeAOT（我这边能直接出包，6–10 MB）还是 Rust（3–4 MB，代码更"轻"）？
2. **更新源托管**：有现成的对象存储/域名吗？没有的话最省事的是开一个 COS 静态桶。
3. **要不要做 exe 自替换**：不做的话外壳更新要手动拷一次（一年可能一两次），做的话杀软风险上升。
4. **（加分项，非必需）** 启动 Edge 时加 `--user-data-dir=D:\QianningChess\cache\browser`，把浏览器 profile 也放在 D 盘：几乎零成本，附带好处是浏览器缓存/站点数据也活过重启。存档不依赖它，但能让更新后的缓存问题更少。

> 400 MB 的额度其实用不上。真正值得花的只有"保证渲染环境"，而 Win11 必带 Edge，`--app` 模式已经免费拿到原生窗口观感；内嵌 Chromium 只会换来 150–250 MB 的体积和更慢的启动。额度留着当安全阀就行。
（另：系统还原是否会连带 D 盘、是否禁 D 盘执行 exe —— 这两个只能你现场测。）

---

## 10. 实施记录（2026-12-14，P0 + P1 已落地）

### 实际结构

| 文件 | 作用 |
|---|---|
| `shell/play.csproj` | .NET 10 Web SDK，`SelfContained` + `PublishSingleFile` + 压缩，产物只有一个 `play.exe` |
| `shell/Program.cs` | 启动编排（端口探测、单实例、payload 解析、浏览器启动）、路由、静态文件、KV 接口、HTML 注入 |
| `shell/KvStore.cs` | key→文件存储：tmp → fsync → 备份 `.bak` → 原子改名 |
| `shell/Support.cs` | `config.ini` 解析 + JSON 转义（不引 `System.Text.Json`，服务端从不解析 JSON） |
| `shell/kv-shim.js` | 嵌入 exe，以 `/kv-shim.js` 提供；接管 `localStorage` |
| `shell/build.cmd` | tsc → 打时间戳 → publish → 组装 → zip，产物在 `build\QianningChess\` |
| `tools/kv-shim-selftest.mjs` | 垫片自测，18 条断言，不需要浏览器 |

### 已验证（有证据，不是"应该能跑"）

- `play.exe` 50.3 MB，单文件；`payload` 92 个文件、466 KB；整包 49 MB，zip 50 MB。
- `GET /` 返回的 html 里注入了 `window.__QN_KV` 与 `/kv-shim.js`，位置在 `</head>` 前。
- 静态资源全部 200：3 个 html、css、png、84 个 `dist/*.js`、`/kv-shim.js`。
- KV 写入后 `saves\kv\save.txt` 内容与请求原文逐字一致（含中文）；二次覆盖生成 `.bak`。
- 无 token 写入 → 403；`--path-as-is /../config.ini` → 404。
- 断进程重启后，冷启动快照里直接带着上次写的 key（`"data":{"probe":"probe-…"}`）。
- **真实浏览器端到端**：无头 Edge 打开页面 → `setItem` → 150 ms 后 `PUT` → 磁盘出现 `probe.txt`，值一致；同页 `getItem` 同步读回。
- 真页面无头截图：`ai.html` 棋盘、棋子、属性面板、教程入口全部正常，说明模块脚本在垫片接管后照常运行。
- 既有自测全绿：`test:pages`（人机 + 多人冒烟）、`test:shim`（18 条）。

### 期间抓到的三个真 bug

1. **快照 key 缺引号**：`qianning.tutorials.v1` 未加引号 → 整段 JSON 变成非法语法 → 整个内联脚本被丢弃 → 垫片拿不到快照 → **静默退回原生存储**。最坏的失败方式，已修。
2. **`copy` 多源**：`copy a b c dir\` 在 cmd 里不成立（会当成单个目标路径），改成 `for` 逐个拷。
3. **`echo <版本>>file`**：版本号以数字结尾，`6>` 被解析成重定向文件句柄 6，文件写空。改成 `> file echo ...`。

### 还没做的

- P2 更新器（manifest / 下载校验 / 版本目录切换 / boot-ok 回滚 / 常驻 watcher）。
- 游戏侧：人机局"自动续玩"、多槽位、读档前的版本检查（垫片只保证"活过重启"，不改变存档语义）。
- exe 瘦身：AOT（8–20 MB）待换一台允许 `reg.exe` 的环境再试；也可以考虑 `PublishTrimmed`。
- 控制台窗口：目前是 `Exe` 子系统，会留一个黑窗。想藏掉就改 `WinExe` + 日志只看 `cache\shell.log`。

### 现场仍需验证的两件事

1. 那台机器 D 盘是否真的活过还原（放个文件、放个 exe，重启再看）。
2. 首次运行是否被 SmartScreen/杀软拦（无签名新 exe 的常态，右键属性→解除锁定，或"更多信息→仍要运行"）。

---

## 11. 更新源：GitHub Pages（2026-12-14 落地并实测）

原先 P2 卡在"没有能放 `version.json` 的地址"。现成的 `Normal-pcer/Re_QianningChineseChess`
仓库本来就开着 Pages 并从 `main` 根目录发布，因此不新建仓库，直接在 repo 里加一个 `updates/` 目录。

**线上地址**
```
清单  https://normal-pcer.github.io/Re_QianningChineseChess/updates/version.json
载荷  https://normal-pcer.github.io/Re_QianningChineseChess/updates/payload-<版本>.zip
```

**仓库内布局**（`main` 分支）
```
updates/
  index.html                       # 一页说明，给人看的
  version.json                     # 清单：base + latest + 每个版本的 file/bytes/sha256
  payload-v2026.12.14.2235.zip     # 当前载荷，122 KB
  payload-v2026.12.14.2228.zip     # 上一版，换机器时整包取用
```

### 11.1 关键减法：更新只换载荷，不换 exe

| | 体积 | 更新方式 |
|---|---|---|
| 网页载荷（html/css/png/dist） | 466 KB → zip **122 KB** | 自动 |
| 外壳 `play.exe` | **50.3 MB** | 手动（一年一两次） |

exe 走网络更新有两个硬成本：体积大，以及 Windows 不允许覆盖运行中的 exe（要改名自替换，
杀软观感极差）。而载荷 122 KB 走 Pages 毫无压力 —— Pages 免费配额是 1 GB 站点 / 100 GB 月流量，
按 122 KB 算能更新八千次。**所以"自动更新"只承诺载荷，外壳保持手动。**这个取舍把杀软风险直接归零。

### 11.2 外壳侧新增（`shell/Updater.cs`，约 460 行）

| 能力 | 做法 |
|---|---|
| 清单读取 | `GET version.json`，`JsonDocument` 手读几个字段；清单里多出未知字段不影响老外壳 |
| 版本比较 | 按 `.`/`-` 切段转数字逐段比，`v2026.12.14.2235 > v2026.12.14.2228` |
| 下载 | 先写 `cache\dl\xxx.zip.part`，**HTTP Range 断点续传** |
| 卡顿判定 | 45 秒没收到一个字节才算卡住（不是总时长），最多重试 5 次 |
| 校验 | 全量 SHA-256 + 字节数，两项任一不符就丢弃 |
| 格式校验 | 必须 `PK\x03\x04` 开头，挡住"tar 改名 .zip"这类假货 |
| 解压 | 逐条校验路径不越界、单文件/总量上限 200 MB；先解到 `<版本>.tmp` 再 `Directory.Move` |
| 切版本 | 写 `current.txt.tmp` → `File.Move(..., overwrite)`；运行中的服务不换载荷，**下次启动生效** |
| 健康确认 | 页面首帧由垫片 `POST /api/boot-ok`；外壳记 `cache\boot-ok.txt`（版本+时间） |
| 回退 | `cache\update.pending` 记 `上一版 / 新版 / 连续未确认次数`；**连续 2 次**启动都没上报就退回上一版 |
| 观测 | `GET /api/update` 返回 phase/current/latest/bytes/message；`POST /api/update/check` 手动触发 |
| 关页不阻塞 | 更新全在后台 `Task.Run`，开局不等网络；任何失败只写 `cache\shell.log` |

`--update-now` 是给"有网但没人玩"的时段用的：同步跑完就退出，不占端口、不弹窗。

### 11.3 实测数据（本机，经 HTTP 代理连 Pages）

- 清单拉取：**3–4 秒**。
- 载荷下载：122 KB，在 1–5 KB/s 的代理后**中断两次、续传两次、94 秒完成**，SHA-256 与清单一致。
- 解压 47 个文件，无 `.map` 混入（载荷只装运行时文件）。
- 切指针后 `payload\current.txt` = 新版本，`pending` 写入；页面 `boot-ok` 后 pending 清除。
- 回退演练：伪造 `pending(boots=1)` 并删掉 `boot-ok.txt` → 下次启动日志
  `连续 2 次未确认健康，已回退到 xxx`，指针真的退回去了，旧载荷照常服务（`GET /` 200）。
- 成品包自检：`/api/version` = `v2026.12.14.2235`，3 秒内 `uptodate`，`/` 与 `ai.html` 均 200。

### 11.4 三个必须知道的现实约束

1. **`github.io` 在国内经常不可达**，或者慢到 1–5 KB/s（本机实测就是走代理才通）。
   所以：`update=` 必须可配置、失败必须静默、`--update-now` 必须能手动重试。
   真到了那台机器上连不上，正确做法是换镜像（任意能放一个 zip 的静态空间），
   或者干脆用 U 盘把 `payload\` 拷过去 —— 载荷就是这个目录，拷过去就等于更新完了。
2. **代理不认环境变量就会"curl 能通、程序超时"**。`HttpClient` 默认只用系统代理（WinINET），
   不读 `HTTPS_PROXY`。外壳现在按 `config.ini 的 proxy=` > 环境变量 `HTTPS_PROXY/HTTP_PROXY` > 直连
   的顺序显式处理。
3. **`tar -a -cf x.zip` 在这台机器上产出的是 tar 归档**（首字节是文件名、无 PK 签名、按 10240 字节对齐）。
   扩展名骗过了眼睛，但资源管理器打不开、更新器解压报
   `End of Central Directory record could not be found`。现在打包统一走
   `play.exe --pack-zip`（`shell/Packer.cs`），顺带把 466 KB 压成 122 KB。

### 11.5 发一版新载荷的完整流程

```bash
npm run build:portable        # = shell\build.cmd：tsc → publish → 组装 → 打 zip → 生成 feed
# build\feed\updates\ 里出现新的 payload-<版本>.zip 与更新后的 version.json
git worktree add --detach /tmp/qn-feed origin/main
cp build/feed/updates/* /tmp/qn-feed/updates/
cd /tmp/qn-feed && git add -A updates && git commit -m "feat(updates): 载荷 <版本>" && git push origin HEAD:main
```

Pages 构建约 **60–90 秒**后生效（实测：push 后 25 秒仍是旧清单，85 秒后新清单 + 新包都 200）。

---

## 12. 兼容性：老 Win10、没有新版 Edge、用自己的浏览器

### 12.1 外壳本身能跑

`play.exe` 自包含 `.NET 10` 运行时，官方支持 **Windows 10 1607 / 1809 / 21H2 及以上 x64**。所以“没有新版 Edge 的老 Win10”不影响外壳启动；限制只来自浏览器。

### 12.2 浏览器是唯一门槛

| 项 | 要求 | 说明 |
|---|---|---|
| 模块脚本 | `type="module"` | IE11 / Edge Legacy(EdgeHTML) 不支持或语法过旧 |
| 现代语法 | Chromium **94+** / Firefox **93+** | 载荷用了 `??=`、`??`、`?.`，另有 `static {}`（`dist/actionCard.js`） |
| 推荐 | Chrome / 新版 Edge / 360极速 / QQ浏览器最新版 | 国产 Chromium 壳通常也能跑 |

老 Win10 的默认浏览器若是 IE11 或 Edge Legacy → 注入层与页面脚本跑不起来，**不能直接玩**。

### 12.3 用自己的浏览器（当前实现）

`OpenBrowser()` 已改为**普通浏览器窗口**打开，不再用 `--app` / `--user-data-dir`：

1. **不写 `browser=`** → 用系统默认浏览器普通窗口打开 `http://127.0.0.1:<端口>/`。
2. **写 `browser=<完整路径>`** → 用指定浏览器普通窗口打开（只传 URL 一个参数，Chromium/Firefox/国产壳都适用）；路径不存在时记日志并退回默认浏览器。
3. **写 `browser=none`** → exe 不开浏览器，自己用任意浏览器手动访问黑窗/`cache\shell.log` 里的地址。

存档、垫片、更新都在 exe 一侧，与浏览器无关；不再有 `cache\browser` 独立 profile。

### 12.4 老 Win10 注意事项

老 Win10 的系统默认浏览器可能是 IE11 / Edge Legacy → 普通窗口打开也会白屏。**老机器上务必写 `browser=你家现代浏览器的 exe 路径`（或 `browser=none` 手动开）。**

### 12.5 完全没有现代浏览器时

把便携 Chromium（如 Chrome for Testing / ungoogled chromium）放 U 盘 `browser\`，`config.ini` 指 `browser=D:/.../browser/chrome.exe`。约 150–250 MB，在 400 MB 额度内，且不依赖目标机安装。
