using System.Diagnostics;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace FrameWarp;

internal record Release(string Tag, string Hash);
internal record Stage(int Step, string Text, bool[,]? Code = null);

internal static class Packages
{
    internal const string RuntimeHash = "4cd075c1602458f731480db39c8c84965fb15c36e77c5ecc3304a6c199a893d2";
    internal const string ShadeHash = "0cee63f9c9f13f3ac909c5b4903f4dbb4b719a7ab3b4f13b0deaf83c814b94f7";
    internal const string DxcHash = "518cca724267f5d89e1ab5610b70cdcb29311ed65bb9f20ce956f451e7245238";
    internal const string DxilHash = "5f85c590a2580c261c8969d1667b8ffeb9bd4bb4e983e067ec880ae4e7039b85";
    internal static readonly Release Baseline = new("v0.6.0", "b01a21ef6b5b3c5bb42eff6f1fc20a3a997dc2310ebe7a95d07f652a23d85c3c");
    const string Repo = "chasmlol/reflex2-framewarp-reshade";
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(4) };
    static Packages() => Http.DefaultRequestHeaders.UserAgent.ParseAdd("FrameWarp-Setup/" + Baseline.Tag[1..]);

    public static string Hash(string path)
    {
        using var f = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(f));
    }

    public static void Verify(string path, string hash)
    {
        if (Hash(path) != hash) throw new InvalidDataException($"Unexpected version or damaged {Path.GetFileName(path)}. Check for a newer installer before retrying.");
    }

    public static async Task<Release> Latest(CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(12));
        using var json = JsonDocument.Parse(await Http.GetByteArrayAsync($"https://api.github.com/repos/{Repo}/releases/latest", timeout.Token));
        var tag = json.RootElement.GetProperty("tag_name").GetString()!;
        if (!Regex.IsMatch(tag, @"^v[0-9]+\.[0-9]+\.[0-9]+\z") || !Version.TryParse(tag[1..], out var version))
            throw new InvalidDataException("Unrecognised FrameWarp release version.");
        if (version <= Version.Parse(Baseline.Tag[1..])) return Baseline;
        var asset = json.RootElement.GetProperty("assets").EnumerateArray()
            .SingleOrDefault(a => a.GetProperty("name").GetString() == "FrameWarp.addon64");
        if (asset.ValueKind != JsonValueKind.Object ||
            !asset.TryGetProperty("digest", out var digest) || digest.GetString() is not string d ||
            !Regex.IsMatch(d, @"^sha256:[0-9a-f]{64}\z"))
            throw new InvalidDataException("The latest release is missing a verifiable add-on. Check the GitHub release.");
        return new(tag, d[7..]);
    }

    static async Task Download(string url, string path, string hash, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        using var response = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        response.EnsureSuccessStatusCode();
        if (response.RequestMessage?.RequestUri?.Scheme != "https") throw new InvalidDataException("Insecure download redirect.");
        await using var source = await response.Content.ReadAsStreamAsync(timeout.Token);
        await using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
        {
            byte[] buffer = new byte[81920];
            int n;
            while ((n = await source.ReadAsync(buffer, timeout.Token)) > 0)
            {
                if (file.Position + n > 100_000_000) throw new InvalidDataException("Unexpected download size.");
                await file.WriteAsync(buffer.AsMemory(0,n), timeout.Token);
            }
        }
        Verify(path, hash);
    }

    static void Extract(ZipArchive zip, string entry, string path, string hash)
    {
        var item = zip.Entries.SingleOrDefault(i => i.FullName.Replace('\\','/') == entry)
            ?? throw new InvalidDataException("Package is missing " + entry);
        item.ExtractToFile(path);
        Verify(path, hash);
    }

    public static void Clean(string folder)
    {
        // The OS can hold a just-terminated executable open briefly.
        for (int attempt = 0; ; attempt++)
        {
            try { Directory.Delete(folder,true); return; }
            catch (Exception e) when (attempt < 8 && (e is IOException or UnauthorizedAccessException))
            { Thread.Sleep(100 * (attempt + 1)); }
        }
    }

    public static async Task Addon(string dir, Release release, CancellationToken ct)
    {
        const string name = "FrameWarp.addon64";
        var path = Path.Combine(dir, name);
        using var embedded = release == Baseline ? typeof(Packages).Assembly.GetManifestResourceStream(name) : null;
        if (embedded == null)
        {
            await Download($"https://github.com/{Repo}/releases/download/{release.Tag}/{name}", path, release.Hash, ct);
            return;
        }
        await using (var dest = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
            await embedded.CopyToAsync(dest, ct);
        Verify(path, release.Hash);
    }

    public static async Task Shade(string dir, CancellationToken ct)
    {
        var file = Path.Combine(dir, "ReShade.exe");
        await Download("https://reshade.me/downloads/ReShade_Setup_6.8.0_Addon.exe", file,
            "afe4c8f13048306307983b8b3d41d5bf00a86820440b0e57dea10950e1176445", ct);
        // This exact setup has an appended ZIP after its PE image. Never run the setup.
        const int offset = 153088;
        byte[] data = File.ReadAllBytes(file);
        using var archive = new MemoryStream(data, offset, data.Length - offset, false);
        using var zip = new ZipArchive(archive);
        Extract(zip, "ReShade64.dll", Path.Combine(dir, "dxgi.dll"), ShadeHash);
    }

    public static async Task Compiler(string dir, CancellationToken ct)
    {
        var file = Path.Combine(dir, "dxc.zip");
        await Download("https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip",
            file, "c3a3a2ae487b80907671eb2b141749a875fe316f50de228d1bf20eb96374f113", ct);
        using var zip = ZipFile.OpenRead(file);
        Extract(zip, "bin/x64/dxcompiler.dll", Path.Combine(dir, "dxcompiler.dll"), DxcHash);
        Extract(zip, "bin/x64/dxil.dll", Path.Combine(dir, "dxil.dll"), DxilHash);
    }

    // DepotDownloader 3.4 prints two blocks per dark module. Redirected output
    // uses the machine's OEM code page. Consume only square QR grids, never log stdout.
    internal sealed class QrReader
    {
        int row;
        bool[,]? grid;
        public bool[,]? Feed(string line)
        {
            if (line.Contains("Steam Mobile App", StringComparison.OrdinalIgnoreCase))
            {
                grid = new bool[0,0];
                row = 0;
                return null;
            }
            if (grid == null) return null;
            line = line.Replace("\u00e2\u0096\u0088", "#");
            int side = line.Length / 2;
            if (side is < 29 or > 185 || side % 4 != 1 || line.Length % 2 != 0 ||
                (row > 0 && side != grid.GetLength(0))) { grid = null; return null; }
            if (row == 0) grid = new bool[side,side];
            for (int col = 0; col < side; col++)
            {
                if (line[col*2] != line[col*2+1]) { grid = null; return null; }
                grid[row,col] = line[col*2] != ' ';
            }
            if (++row < side) return null;
            var result = grid;
            grid = null;
            if (!result[4,4] || result[5,5] || !result[7,7]) throw new InvalidDataException("Unable to read the Steam QR. Use a local NVIDIA file.");
            return result;
        }
    }

    public static async Task<string> Steam(string dir, IProgress<Stage> progress, CancellationToken ct)
    {
        var file = Path.Combine(dir, "depot.zip");
        var exe = Path.Combine(dir, "DepotDownloader.exe");
        await Download("https://github.com/SteamRE/DepotDownloader/releases/download/DepotDownloader_3.4.0/DepotDownloader-windows-x64.zip",
            file, "41c9e9f0df54b3ad02e67a11726756e5c73283bd7c2e1b04acfa5ae4c2ed3767", ct);
        using (var zip = ZipFile.OpenRead(file))
            Extract(zip, "DepotDownloader.exe", exe, "6281279efce8f1e20db9532a58e42382f81afb9e3827a8b965ffcb43fbe4531f");
        File.WriteAllText(Path.Combine(dir, "only.txt"), @"regex:(?i)(^|/)nvngx_latewarp\.dll$" + "\n");
        var start = new ProcessStartInfo(exe, "-app 2073850 -qr -filelist only.txt -dir data")
        {
            WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.Latin1,
            RedirectStandardError = true, RedirectStandardInput = true
        };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        using var proc = Process.Start(start) ?? throw new IOException("Could not start DepotDownloader.");
        try
        {
            proc.StandardInput.Close();
            var errors = proc.StandardError.BaseStream.CopyToAsync(Stream.Null);
            var reader = new QrReader();
            bool showing = false;
            while (await proc.StandardOutput.ReadLineAsync(timeout.Token) is string line)
            {
                if (reader.Feed(line) is { } qr)
                {
                    showing = true;
                    progress.Report(new(0, "Scan with Steam Guard and approve the DepotDownloader sign-in.", qr));
                }
                else if (showing && line.Contains("Logged on", StringComparison.OrdinalIgnoreCase))
                {
                    showing = false;
                    progress.Report(new(0, "Signed in. Fetching the NVIDIA file from Steam…"));
                }
            }
            await proc.WaitForExitAsync(timeout.Token);
            await errors;
            if (proc.ExitCode == 0 && Directory.Exists(Path.Combine(dir,"data")))
                foreach (var f in Directory.EnumerateFiles(Path.Combine(dir,"data"), Locations.Runtime, SearchOption.AllDirectories))
                    if (Hash(f) == RuntimeHash) return f;
            throw new IOException("Steam did not return the tested NVIDIA file. Add THE FINALS to your library, retry, or choose a verified local DLL.");
        }
        finally
        {
            if (!proc.HasExited) { proc.Kill(true); await proc.WaitForExitAsync(); }
        }
    }
}
