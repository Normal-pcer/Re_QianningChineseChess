using System.Security.Cryptography;
using System.Text;

namespace Qianning;

/// <summary>
/// 极简键值存储：一个 key 一个文本文件，内容原样保存（不做任何解析/包装）。
/// 写入顺序 tmp → 备份 .bak → 原子改名，断电最多丢这一次。
/// </summary>
internal sealed class KvStore
{
    private const int MaxNameLength = 64;
    private readonly string _dir;
    private readonly Dictionary<string, string> _mem = new(StringComparer.Ordinal);
    private readonly object _gate = new();

    public KvStore(string dir)
    {
        _dir = dir;
        Load();
    }

    public IReadOnlyList<string> Keys()
    {
        lock (_gate) return _mem.Keys.ToArray();
    }

    public string? Get(string key)
    {
        lock (_gate) return _mem.TryGetValue(key, out var value) ? value : null;
    }

    public long SizeOf(string key)
    {
        try
        {
            var file = PathFor(key);
            return File.Exists(file) ? new FileInfo(file).Length : 0;
        }
        catch
        {
            return 0;
        }
    }

    public bool Set(string key, string value)
    {
        lock (_gate)
        {
            var target = PathFor(key);
            var tmp = target + ".tmp";
            try
            {
                Directory.CreateDirectory(_dir);

                var bytes = Encoding.UTF8.GetBytes(value);
                using (var stream = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush(true);          // 落盘，不只落页缓存
                }

                if (File.Exists(target)) File.Copy(target, target + ".bak", true);
                File.Move(tmp, target, true);
                _mem[key] = value;
                return true;
            }
            catch (Exception ex)
            {
                Program.Log($"Set({key}) 失败：{ex.GetType().Name} {ex.Message}");
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                return false;
            }
        }
    }

    public bool Remove(string key)
    {
        lock (_gate)
        {
            try
            {
                var target = PathFor(key);
                if (File.Exists(target)) File.Delete(target);
                _mem.Remove(key);
                return true;
            }
            catch (Exception ex)
            {
                Program.Log($"Remove({key}) 失败：{ex.Message}");
                return false;
            }
        }
    }

    /// <summary>页面首屏用的快照：全部 key 内联到 HTML，垫片据此同步建立内存镜像。</summary>
    public string Snapshot(string token, string shellVersion)
    {
        var sb = new StringBuilder(1024);
        sb.Append("{\"shell\":\"").Append(Json.Escape(shellVersion))
          .Append("\",\"endpoint\":\"/api/kv\",\"token\":\"").Append(Json.Escape(token))
          .Append("\",\"data\":{");

        lock (_gate)
        {
            var first = true;
            foreach (var pair in _mem)
            {
                if (!first) sb.Append(',');
                first = false;
                // key 必须带引号：qianning.tutorials.v1 这种带点的 key 不加引号会让整段 JSON 变成非法语法，
                // 结果是整个内联脚本被丢弃、垫片拿不到快照，静默退回原生存储。
                sb.Append('"').Append(Json.Escape(pair.Key)).Append("\":\"")
                  .Append(Json.Escape(pair.Value)).Append('"');
            }
        }

        sb.Append("}}");
        return sb.ToString();
    }

    private void Load()
    {
        lock (_gate)
        {
            _mem.Clear();
            if (!Directory.Exists(_dir)) return;

            foreach (var file in Directory.EnumerateFiles(_dir, "*.tmp"))
            {
                try { File.Delete(file); } catch { }
            }

            foreach (var file in Directory.EnumerateFiles(_dir, "*.txt"))
            {
                try
                {
                    var name = Path.GetFileNameWithoutExtension(file);
                    if (name.Length == 0 || name[0] == '_') continue;
                    _mem[name] = File.ReadAllText(file, Encoding.UTF8);
                }
                catch (Exception ex)
                {
                    Program.Log("读取 " + file + " 失败：" + ex.Message);
                }
            }
        }
    }

    /// <summary>
    /// key → 文件名。只保留 [A-Za-z0-9._-]，其余替换为下划线。
    /// 本项目实际的 key（save / qianning.tutorials.v1）都是原样可逆的；真出现大量特殊字符的 key
    /// 会因替换而撞名，所以超长时补哈希，长远看应该在页面侧就用规整的 key。
    /// </summary>
    private string PathFor(string key)
    {
        var sb = new StringBuilder(key.Length);
        foreach (var ch in key)
        {
            sb.Append(char.IsAsciiLetterOrDigit(ch) || ch == '.' || ch == '-' || ch == '_' ? ch : '_');
        }

        if (sb.Length > MaxNameLength)
        {
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..8];
            sb.Length = MaxNameLength;
            sb.Append('-').Append(hash);
        }

        return Path.Combine(_dir, sb + ".txt");
    }
}
