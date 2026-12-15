using System.IO.Compression;

namespace Qianning;

/// <summary>
/// 打包器（play.exe --pack-zip &lt;源目录&gt; &lt;输出.zip&gt;）。
///
/// 为什么不直接调 tar：Windows 自带的 bsdtar 在这台机器上对 `-a -cf x.zip` 会静默产出
/// tar 归档（首字节是文件名、没有 PK 签名、按 10240 字节对齐），扩展名却是 .zip ——
/// 资源管理器打不开，更新器解压也会报 "End of Central Directory record could not be found"。
/// 自己写就彻底没有这个"看扩展名猜格式"的坑，且目标机不需要装任何压缩工具。
/// </summary>
internal static class Packer
{
    public static int Run(string sourceDir, string outZip)
    {
        try
        {
            var root = Path.GetFullPath(sourceDir);
            if (!Directory.Exists(root))
            {
                Console.Error.WriteLine("目录不存在：" + root);
                return 2;
            }

            var outFull = Path.GetFullPath(outZip);
            var parent = Path.GetDirectoryName(outFull);
            if (parent is not null) Directory.CreateDirectory(parent);
            if (File.Exists(outFull)) File.Delete(outFull);

            var count = 0;
            long raw = 0;

            using (var zip = ZipFile.Open(outFull, ZipArchiveMode.Create, System.Text.Encoding.UTF8))
            {
                foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
                {
                    var full = Path.GetFullPath(file);
                    if (string.Equals(full, outFull, StringComparison.OrdinalIgnoreCase)) continue;

                    var rel = Path.GetRelativePath(root, full).Replace('\\', '/');
                    var entry = zip.CreateEntry(rel, CompressionLevel.Optimal);
                    entry.LastWriteTime = File.GetLastWriteTime(full);

                    using var source = File.OpenRead(full);
                    using var target = entry.Open();
                    source.CopyTo(target);

                    count++;
                    raw += source.Length;
                }
            }

            Console.WriteLine($"已打包 {count} 个文件（{raw / 1024} KB）→ {outFull}（{new FileInfo(outFull).Length / 1024} KB）");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("打包失败：" + ex.GetType().Name + " " + ex.Message);
            return 3;
        }
    }
}
