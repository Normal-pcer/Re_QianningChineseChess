using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Qianning;

/// <summary>
/// 便携启动器：只做三件事 —— 提供 HTTP 服务（让 type="module" 的页面能跑）、
/// 把 localStorage 的读写转成 saves\kv 下的文件、把页面里的相对路径指到 payload。
///
/// 刻意不解析存档内容：存档格式是页面的事，这样游戏改版不必重新编译本程序。
/// </summary>
internal static class Program
{
    private const string ShellVersion = "0.1.0";

    private static string _root = "";
    private static string _payload = "";
    private static string _kvDir = "";
    private static string _cacheDir = "";
    private static string _logPath = "";
    private static string _token = "";
    private static string _shimJs = "";
    private static KvStore _kv = null!;
    private static Updater _updater = null!;
    private static Config _cfg = new();
    private static int _port;

    private static async Task<int> Main(string[] args)
    {
        var updateNow = false;
        try { Console.OutputEncoding = Encoding.UTF8; } catch { }

        // 打包模式必须最先分流：它不需要配置、端口和存档目录
        if (args.Length >= 3 && args[0] == "--pack-zip") return Packer.Run(args[1], args[2]);

        _root = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        _cfg = Config.Load(Path.Combine(_root, "config.ini"));
        _port = _cfg.Port;

        foreach (var arg in args)
        {
            if (arg.StartsWith("--port=", StringComparison.Ordinal) && int.TryParse(arg[7..], out var p) && p > 0) _port = p;
            else if (arg == "--no-browser") _cfg.OpenBrowser = false;
            else if (arg == "--no-update") _cfg.UpdateEnabled = false;
            else if (arg == "--update-now") updateNow = true;
        }

        _cacheDir = Path.Combine(_root, "cache");
        _kvDir = Path.Combine(_root, "saves", "kv");
        _logPath = Path.Combine(_cacheDir, "shell.log");

        try
        {
            Directory.CreateDirectory(_cacheDir);
            Directory.CreateDirectory(_kvDir);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("无法创建数据目录：" + ex.Message);
            return 2;
        }

        _token = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        _shimJs = ReadResource("kv-shim.js");
        _payload = ResolvePayload();

        // 上一版若连续两次启动都没等到页面上报，说明新载荷坏了 —— 先把指针退回去再解析
        if (Updater.Recover(_root, _cacheDir, Log)) _payload = ResolvePayload();

        _updater = new Updater(_root, _cacheDir, _cfg);

        // 无人在场时的更新入口：跑完就退出，不占端口、不弹窗
        if (updateNow)
        {
            var changed = await _updater.CheckAsync(force: true);
            Console.WriteLine(_updater.Phase + ": " + _updater.Message);
            return changed || _updater.Phase == "uptodate" ? 0 : 1;
        }

        var existing = await ProbeExistingAsync();
        if (existing > 0)
        {
            Log($"已有实例在 :{existing} 运行，直接打开窗口");
            OpenBrowser(existing);
            return 0;
        }

        _kv = new KvStore(_kvDir);
        Log($"启动 shell {ShellVersion}  root={_root}");
        Log($"payload={( _payload.Length > 0 ? _payload : "<缺失>")}  kv={_kvDir}  键={_kv.Keys().Count}");

        var port = PickPort(_port);
        if (port == 0)
        {
            Log("找不到可用端口");
            return 3;
        }
        _port = port;

        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Listen(IPAddress.Loopback, _port);
        });

        var app = builder.Build();
        app.Run(Handle);

        try
        {
            await app.StartAsync();
        }
        catch (Exception ex)
        {
            Log("启动服务失败：" + ex.Message);
            return 4;
        }

        WriteInstance();
        Log($"服务就绪 http://127.0.0.1:{_port}/");

        if (_cfg.OpenBrowser) OpenBrowser(_port);

        // 后台检查，失败只记日志：网络是奢侈品，不能因为它耽误开局
        if (_cfg.UpdateEnabled) _ = Task.Run(() => _updater.CheckAsync(false));

        AppDomain.CurrentDomain.ProcessExit += (_, _) => RemoveInstance();
        await app.WaitForShutdownAsync();
        RemoveInstance();
        return 0;
    }

    // ---------------------------------------------------------------- 请求分发

    private static Task Handle(HttpContext ctx)
    {
        var path = ctx.Request.Path.Value ?? "/";
        try
        {
            if (path.StartsWith("/api/", StringComparison.Ordinal))
                return HandleApi(ctx, path);

            if (!HttpMethods.IsGet(ctx.Request.Method) && !HttpMethods.IsHead(ctx.Request.Method))
            {
                return Text(ctx, "method not allowed", "text/plain; charset=utf-8", 405);
            }

            return ServeStatic(ctx, path, HttpMethods.IsHead(ctx.Request.Method));
        }
        catch (Exception ex)
        {
            Log($"处理 {path} 出错：{ex.GetType().Name} {ex.Message}");
            if (!ctx.Response.HasStarted) ctx.Response.StatusCode = 500;
            return Task.CompletedTask;
        }
    }

    private static async Task HandleApi(HttpContext ctx, string path)
    {
        if (!IsLoopback(ctx))
        {
            await Text(ctx, "{\"ok\":false}", "application/json; charset=utf-8", 403);
            return;
        }

        var method = ctx.Request.Method;

        if (path == "/api/kv/ping")
        {
            await Text(ctx, "{\"ok\":true,\"shell\":\"" + ShellVersion + "\",\"schema\":1}");
            return;
        }

        if (!string.Equals(ctx.Request.Headers["X-Qn-Token"], _token, StringComparison.Ordinal))
        {
            await Text(ctx, "{\"ok\":false,\"error\":\"token\"}", "application/json; charset=utf-8", 403);
            return;
        }

        if (!HttpMethods.IsGet(method) && !HttpMethods.IsHead(method))
        {
            var origin = ctx.Request.Headers.Origin.ToString();
            if (origin.Length > 0 && !origin.Contains("127.0.0.1:" + _port, StringComparison.Ordinal)
                                  && !origin.Contains("localhost:" + _port, StringComparison.Ordinal))
            {
                await Text(ctx, "{\"ok\":false,\"error\":\"origin\"}", "application/json; charset=utf-8", 403);
                return;
            }
        }

        switch (path)
        {
            case "/api/kv":
                if (HttpMethods.IsGet(method))
                {
                    var sb = new StringBuilder("[");
                    var first = true;
                    foreach (var key in _kv.Keys())
                    {
                        if (!first) sb.Append(',');
                        first = false;
                        sb.Append("{\"key\":\"").Append(Json.Escape(key))
                          .Append("\",\"bytes\":").Append(_kv.SizeOf(key)).Append('}');
                    }
                    sb.Append(']');
                    await Text(ctx, sb.ToString());
                }
                else await Text(ctx, "{\"ok\":false}", "application/json; charset=utf-8", 405);
                return;

            case "/api/version":
                await Text(ctx, "{\"shell\":\"" + ShellVersion + "\",\"payload\":\"" + Json.Escape(Path.GetFileName(_payload)) +
                                "\",\"root\":\"" + Json.Escape(_root) + "\"}");
                return;

            case "/api/boot-ok":
                _updater.MarkHealthy();
                await Text(ctx, "{\"ok\":true}");
                return;

            case "/api/update":
                await Text(ctx, _updater.StatusJson());
                return;

            case "/api/update/check":
                if (!HttpMethods.IsPost(method))
                {
                    await Text(ctx, "{\"ok\":false}", "application/json; charset=utf-8", 405);
                    return;
                }
                _ = Task.Run(() => _updater.CheckAsync(true));
                await Text(ctx, "{\"ok\":true,\"started\":true}");
                return;

            case "/api/open-folder":
                try { Process.Start(new ProcessStartInfo("explorer.exe", "\"" + _kvDir + "\"") { UseShellExecute = true }); } catch (Exception ex) { Log("打开目录失败：" + ex.Message); }
                await Text(ctx, "{\"ok\":true}");
                return;
        }

        if (path.StartsWith("/api/kv/", StringComparison.Ordinal))
        {
            var key = Uri.UnescapeDataString(path["/api/kv/".Length..]);
            if (key.Length == 0 || key.Length > 128)
            {
                await Text(ctx, "{\"ok\":false,\"error\":\"key\"}", "application/json; charset=utf-8", 400);
                return;
            }

            if (HttpMethods.IsGet(method))
            {
                var value = _kv.Get(key);
                if (value is null) await Text(ctx, "", "text/plain; charset=utf-8", 404);
                else await Text(ctx, value);
                return;
            }

            if (HttpMethods.IsPut(method) || HttpMethods.IsPost(method))
            {
                string body;
                using (var reader = new StreamReader(ctx.Request.Body, Encoding.UTF8))
                    body = await reader.ReadToEndAsync();

                if (body.Length > 4 * 1024 * 1024)
                {
                    await Text(ctx, "{\"ok\":false,\"error\":\"too-large\"}", "application/json; charset=utf-8", 413);
                    return;
                }

                var ok = _kv.Set(key, body);
                Log(ok ? $"写入 {key}（{body.Length} 字符）" : $"写入失败 {key}");
                await Text(ctx, ok ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"io\"}", "application/json; charset=utf-8", ok ? 200 : 507);
                return;
            }

            if (HttpMethods.IsDelete(method))
            {
                _kv.Remove(key);
                await Text(ctx, "{\"ok\":true}");
                return;
            }
        }

        await Text(ctx, "{\"ok\":false,\"error\":\"not-found\"}", "application/json; charset=utf-8", 404);
    }

    // ---------------------------------------------------------------- 静态文件

    private static async Task ServeStatic(HttpContext ctx, string path, bool head)
    {
        ctx.Response.Headers.CacheControl = "no-store";

        if (path == "/kv-shim.js")
        {
            var bytes = Encoding.UTF8.GetBytes(_shimJs);
            ctx.Response.ContentType = "application/javascript; charset=utf-8";
            ctx.Response.ContentLength = bytes.Length;
            if (!head) await ctx.Response.Body.WriteAsync(bytes);
            return;
        }

        if (_payload.Length == 0)
        {
            await Text(ctx, MissingPayloadPage(), "text/html; charset=utf-8", 503);
            return;
        }

        var rel = path.TrimStart('/');
        if (rel.Length == 0) rel = "index.html";

        string full;
        try
        {
            full = Path.GetFullPath(Path.Combine(_payload, rel.Replace('/', Path.DirectorySeparatorChar)));
        }
        catch
        {
            await Text(ctx, "bad path", "text/plain; charset=utf-8", 400);
            return;
        }

        var inside = full.StartsWith(_payload + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                     || string.Equals(full, _payload, StringComparison.OrdinalIgnoreCase);
        if (!inside)
        {
            await Text(ctx, "forbidden", "text/plain; charset=utf-8", 403);
            return;
        }

        if (!File.Exists(full))
        {
            await Text(ctx, "404 " + rel, "text/plain; charset=utf-8", 404);
            return;
        }

        var ext = Path.GetExtension(full).ToLowerInvariant();
        if (ext == ".html" || ext == ".htm")
        {
            var html = await File.ReadAllTextAsync(full, Encoding.UTF8);
            var bytes = Encoding.UTF8.GetBytes(Inject(html));
            ctx.Response.ContentType = "text/html; charset=utf-8";
            ctx.Response.ContentLength = bytes.Length;
            if (!head) await ctx.Response.Body.WriteAsync(bytes);
            return;
        }

        ctx.Response.ContentType = Mime(ext);
        ctx.Response.ContentLength = new FileInfo(full).Length;
        if (head) return;
        await ctx.Response.SendFileAsync(full);
    }

    /// <summary>
    /// 在 &lt;/head&gt; 前插入两行：KV 快照（同步可得）与垫片脚本。
    /// 垫片是经典脚本，天然早于 type="module" 的入口执行。
    /// </summary>
    private static string Inject(string html)
    {
        var snippet = "<script id=\"qn-kv\">window.__QN_KV=" + _kv.Snapshot(_token, ShellVersion) +
                      ";</script><script src=\"/kv-shim.js\"></script>";
        var index = html.IndexOf("</head>", StringComparison.OrdinalIgnoreCase);
        return index < 0 ? snippet + html : html.Insert(index, snippet);
    }

    private static string Mime(string ext) => ext switch
    {
        ".css" => "text/css; charset=utf-8",
        ".js" or ".mjs" => "application/javascript; charset=utf-8",
        ".json" or ".map" => "application/json; charset=utf-8",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".svg" => "image/svg+xml",
        ".ico" => "image/x-icon",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".txt" or ".md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };

    private static string MissingPayloadPage() =>
        "<!DOCTYPE html><meta charset=\"utf-8\"><title>缺少游戏文件</title>" +
        "<body style=\"font:15px/1.7 system-ui;padding:40px;max-width:640px\">" +
        "<h1 style=\"font-size:18px\">找不到 payload\\ 目录</h1>" +
        "<p>把 U 盘里的整个 <code>QianningChess</code> 目录（含 <code>play.exe</code> 和 <code>payload\\</code>）一起拷到硬盘上再运行。" +
        "只拷 exe 是不够的 —— 游戏页面在 payload 里。</p>" +
        "<p>路径：<code>" + WebUtility.HtmlEncode(_root) + "</code></p></body>";

    // ---------------------------------------------------------------- 启动辅助

    private static string ResolvePayload()
    {
        var dir = Path.Combine(_root, "payload");
        try
        {
            var current = Path.Combine(dir, "current.txt");
            if (File.Exists(current))
            {
                var version = File.ReadAllText(current, Encoding.UTF8).Trim();
                var versioned = Path.Combine(dir, version);
                if (version.Length > 0 && File.Exists(Path.Combine(versioned, "index.html"))) return versioned;
            }
            if (File.Exists(Path.Combine(dir, "index.html"))) return dir;
        }
        catch (Exception ex)
        {
            Log("解析 payload 失败：" + ex.Message);
        }
        return "";
    }

    private static int PickPort(int start)
    {
        for (var candidate = start; candidate < start + 20; candidate++)
        {
            try
            {
                var probe = new TcpListener(IPAddress.Loopback, candidate);
                probe.Start();
                probe.Stop();
                return candidate;
            }
            catch
            {
                // 被占用，试下一个
            }
        }
        return 0;
    }

    private static async Task<int> ProbeExistingAsync()
    {
        try
        {
            var file = Path.Combine(_root, ".instance");
            if (!File.Exists(file)) return 0;

            var parts = (await File.ReadAllTextAsync(file, Encoding.UTF8)).Trim().Split('|');
            if (parts.Length != 2) return 0;
            if (!int.TryParse(parts[0], out var pid) || !int.TryParse(parts[1], out var port)) return 0;

            try
            {
                var proc = Process.GetProcessById(pid);
                if (proc.HasExited) return 0;
            }
            catch
            {
                return 0;
            }

            using var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(600) };
            var response = await http.GetAsync($"http://127.0.0.1:{port}/api/kv/ping");
            return response.IsSuccessStatusCode ? port : 0;
        }
        catch
        {
            return 0;
        }
    }

    private static void WriteInstance()
    {
        try
        {
            File.WriteAllText(Path.Combine(_root, ".instance"),
                Environment.ProcessId + "|" + _port, Utf8.NoBom);
        }
        catch (Exception ex) { Log("写实例锁失败：" + ex.Message); }
    }

    private static void RemoveInstance()
    {
        try
        {
            var file = Path.Combine(_root, ".instance");
            if (!File.Exists(file)) return;
            var parts = File.ReadAllText(file, Encoding.UTF8).Trim().Split('|');
            if (parts.Length == 2 && parts[0] == Environment.ProcessId.ToString()) File.Delete(file);
        }
        catch { }
    }

    private static void OpenBrowser(int port)
    {
        var url = $"http://127.0.0.1:{port}/";
        var profile = Path.Combine(_cacheDir, "browser");
        var candidates = new List<string>();

        if (_cfg.BrowserPath.Length > 0) candidates.Add(_cfg.BrowserPath);
        var x86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var x64 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        candidates.Add(Path.Combine(x86, "Microsoft", "Edge", "Application", "msedge.exe"));
        candidates.Add(Path.Combine(x64, "Microsoft", "Edge", "Application", "msedge.exe"));
        candidates.Add(Path.Combine(x64, "Google", "Chrome", "Application", "chrome.exe"));
        candidates.Add(Path.Combine(x86, "Google", "Chrome", "Application", "chrome.exe"));

        foreach (var exe in candidates)
        {
            if (!File.Exists(exe)) continue;
            try
            {
                Directory.CreateDirectory(profile);
                var psi = new ProcessStartInfo(exe) { UseShellExecute = false };
                psi.ArgumentList.Add("--app=" + url);
                psi.ArgumentList.Add("--user-data-dir=" + profile);
                psi.ArgumentList.Add("--window-size=1240,900");
                psi.ArgumentList.Add("--no-first-run");
                psi.ArgumentList.Add("--no-default-browser-check");
                Process.Start(psi);
                Log("已启动 " + Path.GetFileName(exe) + "（app 模式，profile 在 cache\\browser）");
                return;
            }
            catch (Exception ex)
            {
                Log("启动 " + exe + " 失败：" + ex.Message);
            }
        }

        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            Log("已用默认浏览器打开 " + url);
        }
        catch (Exception ex)
        {
            Log("无法打开浏览器，请手动访问 " + url + " :: " + ex.Message);
        }
    }

    private static bool IsLoopback(HttpContext ctx)
    {
        var host = ctx.Request.Host.Host;
        if (!string.Equals(host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(host, "[::1]", StringComparison.OrdinalIgnoreCase))
            return false;

        var remote = ctx.Connection.RemoteIpAddress;
        return remote is null || IPAddress.IsLoopback(remote);
    }

    private static Task Text(HttpContext ctx, string body, string contentType = "application/json; charset=utf-8", int status = 200)
    {
        var bytes = Encoding.UTF8.GetBytes(body);
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = contentType;
        ctx.Response.Headers.CacheControl = "no-store";
        ctx.Response.ContentLength = bytes.Length;
        return ctx.Response.Body.WriteAsync(bytes).AsTask();
    }

    private static string ReadResource(string name)
    {
        try
        {
            using var stream = typeof(Program).Assembly.GetManifestResourceStream(name);
            if (stream is null) { Log("内置资源缺失：" + name); return ""; }
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return reader.ReadToEnd();
        }
        catch (Exception ex)
        {
            Log("读取资源失败：" + name + " :: " + ex.Message);
            return "";
        }
    }

    internal static void Log(string message)
    {
        try
        {
            var line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + message + Environment.NewLine;
            if (_logPath.Length > 0)
            {
                if (File.Exists(_logPath) && new FileInfo(_logPath).Length > 512 * 1024)
                    File.Move(_logPath, _logPath + ".1", true);
                File.AppendAllText(_logPath, line, Utf8.NoBom);
            }
            Console.Write(line);
        }
        catch
        {
            // 日志失败不能影响游玩
        }
    }
}
