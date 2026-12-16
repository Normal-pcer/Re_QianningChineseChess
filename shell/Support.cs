using System.Text;

namespace Qianning;

/// <summary>纯文本配置（config.ini），人格化选择：让玩家能手改，不需要 JSON 解析器。</summary>
internal sealed class Config
{
    public int Port { get; private set; } = 1919;
    public bool OpenBrowser { get; set; } = true;
    public string BrowserPath { get; private set; } = "";

    /// <summary>载荷更新源根地址，必须带结尾斜杠。换镜像就改这一行。</summary>
    public string UpdateBase { get; private set; } = "https://normal-pcer.github.io/Re_QianningChineseChess/updates/";

    /// <summary>启动时是否后台检查更新。</summary>
    public bool UpdateEnabled { get; set; } = true;

    /// <summary>更新用的 HTTP 代理；空则读 HTTPS_PROXY/HTTP_PROXY，再没有就直连。</summary>
    public string ProxyUrl { get; private set; } = "";

    public static Config Load(string path)
    {
        var config = new Config();
        try
        {
            if (!File.Exists(path)) return config;

            foreach (var raw in File.ReadAllLines(path, Encoding.UTF8))
            {
                var line = raw.Trim();
                if (line.Length == 0 || line[0] == '#' || line[0] == ';') continue;

                var split = line.IndexOf('=');
                if (split <= 0) continue;

                var key = line[..split].Trim().ToLowerInvariant();
                var value = line[(split + 1)..].Trim();

                switch (key)
                {
                    case "port":
                        if (int.TryParse(value, out var port) && port > 0 && port < 65536) config.Port = port;
                        break;
                    case "browser":
                        if (value.Equals("none", StringComparison.OrdinalIgnoreCase)) config.OpenBrowser = false;
                        else if (value.Length > 0) config.BrowserPath = value.Trim('"');
                        break;
                    case "update":
                        if (value.Equals("off", StringComparison.OrdinalIgnoreCase)
                            || value.Equals("none", StringComparison.OrdinalIgnoreCase)
                            || value.Equals("false", StringComparison.OrdinalIgnoreCase))
                            config.UpdateEnabled = false;
                        else if (value.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                                 || value.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                            config.UpdateBase = value.EndsWith('/') ? value : value + "/";
                        break;
                    case "update_base":
                        if (value.Length > 0) config.UpdateBase = value.EndsWith('/') ? value : value + "/";
                        break;
                    case "proxy":
                        if (value.Length > 0) config.ProxyUrl = value;
                        break;
                }
            }
        }
        catch (Exception ex)
        {
            Program.Log("读取 config.ini 失败：" + ex.Message);
        }
        return config;
    }
}

internal static class Utf8
{
    /// <summary>
    /// 写小文件不带 BOM。current.txt / update.pending 是"给人和给别的工具看"的纯文本，
    /// BOM 只会让 cat、正则、第三方脚本意外；读的一侧 File.ReadAllText 会自动剥掉 BOM，
    /// 所以历史带 BOM 的文件也照常能读。
    /// </summary>
    public static readonly UTF8Encoding NoBom = new(encoderShouldEmitUTF8Identifier: false);
}

internal static class Json
{    /// <summary>
    /// 只做转义，不引 System.Text.Json —— 服务端从不解析 JSON，省掉反射也就保住了 AOT 友好。
    /// '&lt;' '&gt;' '&amp;' 一并转义，避免存档里的函数源码把 &lt;/script&gt; 提前闭合。
    /// </summary>
    public static string Escape(string text)
    {
        var sb = new StringBuilder(text.Length + 8);
        foreach (var ch in text)
        {
            switch (ch)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '<': sb.Append("\\u003c"); break;
                case '>': sb.Append("\\u003e"); break;
                case '&': sb.Append("\\u0026"); break;
                default:
                    if (ch < 0x20) sb.Append("\\u").Append(((int)ch).ToString("x4"));
                    else sb.Append(ch);
                    break;
            }
        }
        return sb.ToString();
    }
}
