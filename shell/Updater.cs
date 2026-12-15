using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Qianning;

/// <summary>
/// 载荷更新器：只换 payload，不动 exe。
///
/// 三条铁律（写代码时别违反）：
///   1. 永不碰 saves\ —— 存档和载荷是两个世界，更新失败也不能影响存档。
///   2. 永不阻断开局 —— 检查在后台跑，网络失败只写日志，界面照常。
///   3. 新版本先落到独立目录，指针切换是原子的；启动不健康就回退。
///
/// 应用后不立即生效：运行中的 Kestrel 已经解析好 _payload，中途换会让同一局
/// 页面混用两版 JS。所以只切指针，下次启动才用新版本。
/// </summary>
internal sealed class Updater
{
    private const long MaxUncompressed = 200L * 1024 * 1024;

    private readonly string _root;
    private readonly string _payloadDir;
    private readonly string _cacheDir;
    private readonly string _pendingPath;
    private readonly string _bootOkPath;
    private readonly Config _cfg;
    private readonly SemaphoreSlim _busy = new(1, 1);
    private readonly HttpClient _http;

    /// <summary>
    /// 代理优先级：config.ini 的 proxy= > 环境变量 HTTPS_PROXY/HTTP_PROXY > 直连。
    /// 为什么不交给 HttpClient 默认行为：它只认系统代理（WinINET），而命令行/绿色软件
    /// 常见的 HTTPS_PROXY 它一概不理，结果就是"curl 能通、程序超时"。
    /// </summary>
    private static HttpClient BuildClient(Config cfg)
    {
        var handler = new SocketsHttpHandler
        {
            ConnectTimeout = TimeSpan.FromSeconds(15),
            AutomaticDecompression = DecompressionMethods.All,
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
        };

        var proxy = cfg.ProxyUrl;
        if (proxy.Length == 0)
        {
            foreach (var name in new[] { "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy" })
            {
                var value = Environment.GetEnvironmentVariable(name);
                if (!string.IsNullOrWhiteSpace(value)) { proxy = value.Trim(); break; }
            }
        }

        if (proxy.Length > 0 && Uri.TryCreate(proxy, UriKind.Absolute, out var uri)
                             && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
        {
            handler.UseProxy = true;
            handler.Proxy = new WebProxy(uri);
            Program.Log("[更新] 使用代理 " + uri);
        }
        else
        {
            handler.UseProxy = false;
        }

            // 慢线上"总时长"没有意义，只用单次读的卡顿超时（见 TransferAsync）兜底
            return new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }

    public Updater(string root, string cacheDir, Config cfg)
    {
        _root = root;
        _payloadDir = Path.Combine(root, "payload");
        _cacheDir = cacheDir;
        _pendingPath = Path.Combine(cacheDir, "update.pending");
        _bootOkPath = Path.Combine(cacheDir, "boot-ok.txt");
        _cfg = cfg;
        _http = BuildClient(cfg);
    }

    // ------------------------------------------------------------------ 状态

    public string Phase { get; private set; } = "idle";
    public string Message { get; private set; } = "";
    public string Current { get; private set; } = "";
    public string Latest { get; private set; } = "";
    public long Bytes { get; private set; }
    public long Total { get; private set; }
    public string CheckedAt { get; private set; } = "";

    public string StatusJson()
    {
        var sb = new StringBuilder(256);
        sb.Append("{\"phase\":\"").Append(Json.Escape(Phase))
          .Append("\",\"current\":\"").Append(Json.Escape(Current))
          .Append("\",\"latest\":\"").Append(Json.Escape(Latest))
          .Append("\",\"bytes\":").Append(Bytes)
          .Append(",\"total\":").Append(Total)
          .Append(",\"checkedAt\":\"").Append(Json.Escape(CheckedAt))
          .Append("\",\"base\":\"").Append(Json.Escape(_cfg.UpdateBase))
          .Append("\",\"enabled\":").Append(_cfg.UpdateEnabled ? "true" : "false")
          .Append(",\"message\":\"").Append(Json.Escape(Message)).Append("\"}");
        return sb.ToString();
    }

    private void Set(string phase, string message)
    {
        Phase = phase;
        Message = message;
        Program.Log("[更新] " + phase + " :: " + message);
    }

    // ------------------------------------------------------------------ 版本工具

    internal static string ReadCurrent(string root)
    {
        try
        {
            var file = Path.Combine(root, "payload", "current.txt");
            return File.Exists(file) ? File.ReadAllText(file, Encoding.UTF8).Trim() : "";
        }
        catch
        {
            return "";
        }
    }

    internal static int CompareVersions(string a, string b)
    {
        static long[] Parts(string s) => s.TrimStart('v', 'V')
            .Split(['.', '-', '_'], StringSplitOptions.RemoveEmptyEntries)
            .Select(p => long.TryParse(p, out var n) ? n : 0)
            .ToArray();

        var x = Parts(a);
        var y = Parts(b);
        for (var i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            var l = i < x.Length ? x[i] : 0;
            var r = i < y.Length ? y[i] : 0;
            if (l != r) return l < r ? -1 : 1;
        }
        return 0;
    }

    private static bool SafeName(string name) =>
        name.Length > 0 && name.Length <= 40 &&
        name.All(c => char.IsAsciiLetterOrDigit(c) || c == '.' || c == '-' || c == '_');

    // ------------------------------------------------------------------ 健康与回退

    /// <summary>
    /// 启动时调用。上次切换的版本若连续两次启动都没等到页面上报 boot-ok，
    /// 认定它坏了（JS 语法错、文件缺失），回退指针。返回 true 表示发生了回退。
    ///
    /// 为什么是"连续两次"：第一次启动可能只是玩家还没开页面就关掉了 ——
    /// 不该因为关得快就把好版本判死。
    /// </summary>
    internal static bool Recover(string root, string cacheDir, Action<string> log)
    {
        var pendingPath = Path.Combine(cacheDir, "update.pending");
        var bootOkPath = Path.Combine(cacheDir, "boot-ok.txt");
        try
        {
            if (!File.Exists(pendingPath)) return false;

            var lines = File.ReadAllLines(pendingPath, Encoding.UTF8);
            if (lines.Length < 3) { File.Delete(pendingPath); return false; }

            var prev = lines[0].Trim();
            var next = lines[1].Trim();
            if (!int.TryParse(lines[2].Trim(), out var boots)) boots = 0;

            var current = ReadCurrent(root);
            if (!string.Equals(current, next, StringComparison.Ordinal))
            {
                // 指针已经被人改过（手动切版本），这份 pending 过期了
                File.Delete(pendingPath);
                return false;
            }

            var bootOk = File.Exists(bootOkPath) ? File.ReadAllText(bootOkPath, Encoding.UTF8).Trim() : "";
            if (bootOk.StartsWith(next + "|", StringComparison.Ordinal))
            {
                log($"[更新] {next} 启动健康，清除回退标记");
                File.Delete(pendingPath);
                return false;
            }

            boots++;
            if (boots < 2)
            {
                File.WriteAllText(pendingPath, prev + "\n" + next + "\n" + boots, Utf8.NoBom);
                log($"[更新] {next} 首次启动未见上报（第 {boots} 次），暂不回退");
                return false;
            }

            if (!SafeName(prev) || prev.Length == 0)
            {
                log($"[更新] {next} 未确认健康，但没有可回退的上一版，保持现状");
                File.Delete(pendingPath);
                return false;
            }

            var pointer = Path.Combine(root, "payload", "current.txt");
            var tmp = pointer + ".tmp";
            File.WriteAllText(tmp, prev, Utf8.NoBom);
            File.Move(tmp, pointer, true);
            File.Delete(pendingPath);
            try { File.Delete(bootOkPath); } catch { }
            log($"[更新] {next} 连续 {boots} 次未确认健康，已回退到 {prev}");
            return true;
        }
        catch (Exception ex)
        {
            log("[更新] 回退检查出错：" + ex.Message);
            return false;
        }
    }

    /// <summary>页面上报首帧成功时调用，证明新载荷真的跑起来了。</summary>
    internal void MarkHealthy()
    {
        try
        {
            var version = Path.GetFileName(ResolveCurrentDir() ?? "");
            if (version.Length == 0) version = Current;
            File.WriteAllText(_bootOkPath, version + "|" + DateTime.Now.ToString("O"), Utf8.NoBom);
            if (File.Exists(_pendingPath)) File.Delete(_pendingPath);
        }
        catch (Exception ex)
        {
            Program.Log("[更新] 记录健康状态失败：" + ex.Message);
        }
    }

    private string? ResolveCurrentDir()
    {
        var v = ReadCurrent(_root);
        return v.Length > 0 ? Path.Combine(_payloadDir, v) : null;
    }

    // ------------------------------------------------------------------ 主流程

    public async Task<bool> CheckAsync(bool force, CancellationToken ct = default)
    {
        if (!_cfg.UpdateEnabled && !force)
        {
            Set("disabled", "config.ini 里 update=off");
            return false;
        }

        if (!await _busy.WaitAsync(0, ct))
        {
            Set("busy", "已有一次检查在进行");
            return false;
        }

        try
        {
            Current = ReadCurrent(_root);
            Set("checking", "读取清单 " + _cfg.UpdateBase + "version.json");

            string json;
            try
            {
                json = await FetchTextAsync(_cfg.UpdateBase + "version.json", ct);
            }
            catch (Exception ex)
            {
                Set("offline", "拿不到清单（" + ex.GetType().Name + "：" + ex.Message + "）");
                return false;
            }

            string latest;
            List<(string Version, string Url, long Bytes, string Sha)> entries = [];
            try
            {
                (latest, entries) = ParseManifest(json, _cfg.UpdateBase);
            }
            catch (Exception ex)
            {
                Set("bad-manifest", "清单格式不对：" + ex.Message);
                return false;
            }

            Latest = latest;
            CheckedAt = DateTime.Now.ToString("O");

            if (latest.Length == 0 || CompareVersions(latest, Current) <= 0)
            {
                Set("uptodate", $"{Current} 已是最新");
                return false;
            }

            var entry = entries.FirstOrDefault(e => string.Equals(e.Version, latest, StringComparison.Ordinal));
            if (entry.Url.Length == 0)
            {
                Set("bad-manifest", "清单里找不到 " + latest + " 的载荷地址");
                return false;
            }
            if (!SafeName(latest) || !SafeName(Path.GetFileNameWithoutExtension(latest)))
            {
                Set("bad-manifest", "版本号含非法字符：" + latest);
                return false;
            }

            Set("downloading", $"{Current} → {latest}");
            Directory.CreateDirectory(Path.Combine(_cacheDir, "dl"));
            var zip = Path.Combine(_cacheDir, "dl", Path.GetFileName(new Uri(entry.Url).AbsolutePath));
            Total = entry.Bytes;
            Bytes = 0;

            var sha = "";
            await DownloadAsync(entry.Url, zip, ct);
            Set("verifying", "校验 SHA-256");
            sha = HashFile(zip);
            if (entry.Sha.Length > 0 && !string.Equals(sha, entry.Sha, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(zip); } catch { }
                Set("checksum", $"校验不符（期望 {entry.Sha[..Math.Min(12, entry.Sha.Length)]}…，实际 {sha[..12]}…）");
                return false;
            }
            if (entry.Bytes > 0 && new FileInfo(zip).Length != entry.Bytes)
            {
                try { File.Delete(zip); } catch { }
                Set("checksum", "体积不符，已丢弃");
                return false;
            }

            if (!LooksLikeZip(zip))
            {
                Set("bad-payload", "下载到的不是 zip 包（镜像可能给错了文件）");
                return false;
            }

            Set("applying", "解压到 payload\\" + latest);
            var target = Path.Combine(_payloadDir, latest);
            var staging = target + ".tmp";
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
            Directory.CreateDirectory(_payloadDir);

            int count;
            try
            {
                count = Extract(zip, staging);
            }
            catch (Exception ex)
            {
                try { if (Directory.Exists(staging)) Directory.Delete(staging, true); } catch { }
                Set("bad-payload", "解压失败（" + ex.Message + "）");
                return false;
            }
            if (!File.Exists(Path.Combine(staging, "index.html")))
            {
                Directory.Delete(staging, true);
                Set("bad-payload", "包里没有 index.html");
                return false;
            }

            if (Directory.Exists(target)) Directory.Delete(target, true);
            Directory.Move(staging, target);

            var previous = Current;
            var pointer = Path.Combine(_payloadDir, "current.txt");
            var tmp = pointer + ".tmp";
            File.WriteAllText(tmp, latest, Utf8.NoBom);
            File.Move(tmp, pointer, true);
            File.WriteAllText(_pendingPath, previous + "\n" + latest + "\n0", Utf8.NoBom);
            try { File.Delete(_bootOkPath); } catch { }

            Current = latest;
            Set("applied", $"{latest} 就位（{count} 个文件），下次启动生效");
            Program.Log($"[更新] 保留上一版 {previous} 供回退，存档目录未触碰");
            return true;
        }
        catch (Exception ex)
        {
            Set("failed", ex.GetType().Name + "：" + ex.Message);
            return false;
        }
        finally
        {
            _busy.Release();
        }
    }

    // ------------------------------------------------------------------ 网络

    private async Task<string> FetchTextAsync(string url, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var resp = await _http.GetAsync(url, HttpCompletionOption.ResponseContentRead, timeout.Token);
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadAsStringAsync(timeout.Token);
    }

    /// <summary>
    /// 断点续传 + 卡顿重试。
    ///
    /// 为什么不用 HttpClient.Timeout 兜底：它是"总时长"，慢线（实测 500 B/s）会在
    /// 下载到一半时被整次砍掉，而真正该判死的是"45 秒没有一个字节"。所以改看
    /// 单次读的超时，并把已下字节用 Range 续上 —— 卡一次只退一小步，不用从头来。
    /// </summary>
    private async Task DownloadAsync(string url, string dest, CancellationToken ct)
    {
        var part = dest + ".part";
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await TransferAsync(url, part, ct);
                break;
            }
            catch (Exception ex) when (attempt < 5 && !ct.IsCancellationRequested && Retryable(ex))
            {
                var have = 0L;
                try { if (File.Exists(part)) have = new FileInfo(part).Length; } catch { }
                Set("downloading", $"{Latest} 中断（{ex.GetType().Name}），从 {have / 1024} KB 续传，第 {attempt + 1} 次");
                await Task.Delay(TimeSpan.FromSeconds(2 * attempt), ct);
            }
        }

        if (File.Exists(dest)) File.Delete(dest);
        File.Move(part, dest);
    }

    private static bool Retryable(Exception ex) =>
        ex is HttpRequestException or IOException or OperationCanceledException or System.Net.Sockets.SocketException;

    private async Task TransferAsync(string url, string part, CancellationToken ct)
    {
        long have = 0;
        try { if (File.Exists(part)) have = new FileInfo(part).Length; } catch { }

        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        if (have > 0) request.Headers.Range = new RangeHeaderValue(have, null);

        using var stall = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stall.CancelAfter(TimeSpan.FromSeconds(45));

        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, stall.Token);
        if (have > 0 && response.StatusCode != HttpStatusCode.PartialContent)
        {
            // 服务端不支持 Range：这份半成品没用了，从头来
            try { File.Delete(part); } catch { }
            have = 0;
        }
        response.EnsureSuccessStatusCode();

        await using var input = await response.Content.ReadAsStreamAsync(stall.Token);
        await using var output = new FileStream(part, have > 0 ? FileMode.Append : FileMode.Create,
            FileAccess.Write, FileShare.None, 81920, useAsync: true);

        Bytes = have;
        var buffer = new byte[81920];
        while (true)
        {
            stall.CancelAfter(TimeSpan.FromSeconds(45));   // 每收到数据就重置，只惩罚真卡住
            var read = await input.ReadAsync(buffer, stall.Token);
            if (read == 0) break;
            await output.WriteAsync(buffer.AsMemory(0, read), stall.Token);
            Bytes += read;
        }
        await output.FlushAsync(ct);
    }

    private static string HashFile(string path)
    {
        using var sha = SHA256.Create();
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(sha.ComputeHash(stream)).ToLowerInvariant();
    }

    /// <summary>zip 必须自带 PK 签名。tar 改名成 .zip 这类假货在这里就被挡住。</summary>
    private static bool LooksLikeZip(string path)
    {
        try
        {
            using var stream = File.OpenRead(path);
            Span<byte> head = stackalloc byte[4];
            if (stream.Read(head) < 4) return false;
            return head[0] == (byte)'P' && head[1] == (byte)'K' && head[2] == 3 && head[3] == 4;
        }
        catch
        {
            return false;
        }
    }

    // ------------------------------------------------------------------ 清单与解压

    /// <summary>
    /// 手写解析而不是 JsonSerializer：字段就这么几个，省掉反射和源生成器，
    /// 也让清单里多出任何未知字段都不影响老版本外壳。
    /// </summary>
    private static (string Latest, List<(string, string, long, string)> Entries) ParseManifest(string json, string baseUrl)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        var latest = root.TryGetProperty("latest", out var l) && l.ValueKind == JsonValueKind.String
            ? l.GetString() ?? ""
            : "";

        if (root.TryGetProperty("base", out var b) && b.ValueKind == JsonValueKind.String)
        {
            var declared = b.GetString() ?? "";
            if (declared.Length > 0) baseUrl = declared;
        }
        if (!baseUrl.EndsWith('/')) baseUrl += "/";

        var list = new List<(string, string, long, string)>();
        if (root.TryGetProperty("payloads", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var version = item.TryGetProperty("version", out var v) ? v.GetString() ?? "" : "";
                var url = item.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "";
                var file = item.TryGetProperty("file", out var f) ? f.GetString() ?? "" : "";
                if (url.Length == 0 && file.Length > 0) url = baseUrl + file;
                var bytes = item.TryGetProperty("bytes", out var n) && n.TryGetInt64(out var nn) ? nn : 0;
                var sha = item.TryGetProperty("sha256", out var s) ? s.GetString() ?? "" : "";
                list.Add((version, url, bytes, sha));
            }
        }

        return (latest, list);
    }

    private static int Extract(string zipPath, string targetDir)
    {
        Directory.CreateDirectory(targetDir);
        var count = 0;
        long total = 0;
        var rootFull = Path.GetFullPath(targetDir);

        using var archive = ZipFile.OpenRead(zipPath);
        foreach (var entry in archive.Entries)
        {
            if (entry.FullName.EndsWith('/') || entry.FullName.EndsWith('\\')) continue;

            var full = Path.GetFullPath(Path.Combine(rootFull, entry.FullName));
            if (!full.StartsWith(rootFull + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("载荷包含越界路径：" + entry.FullName);
            if (entry.Length > MaxUncompressed) throw new InvalidDataException("单个文件过大：" + entry.FullName);

            total += entry.Length;
            if (total > MaxUncompressed) throw new InvalidDataException("解压总量超过上限");

            var dir = Path.GetDirectoryName(full);
            if (dir is not null) Directory.CreateDirectory(dir);
            entry.ExtractToFile(full, true);
            count++;
        }
        return count;
    }
}
