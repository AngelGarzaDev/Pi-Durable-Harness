using System.Diagnostics;
using System.Text.Json;
using static FrameWarp.Packages;

namespace FrameWarp;

internal sealed class Setup
{
    public const string Manifest = "FrameWarp.setup.json";
    public const string AddonName = "FrameWarp.addon64";
    static readonly string[] Files = [Locations.Runtime, "dxgi.dll", "dxcompiler.dll", "dxil.dll", AddonName];
    static readonly string[] Legacy = [
        Baseline.Hash,
        // The HDR, counter and frame-generation previews distributed before 0.6.0.
        "072a6bd148b71cb220da0c08a454e3afe620aef075b1756a2bfd8c4e12c7aa81",
        "10ea59146ef88c42abfee920d5a6a94b18bc4ff77ed0bcc131a7338bb198582c",
        "a4c32fba4689493eba00a05f21991706fd28a89dea16fda1d627083b42ac0464",
        "6771965b42615c08b82adf6c0e3a4fe0ba69056a870ac824b836fe04605f4914",
        "94cbba64692fe4cdb9ca31805a28b3677177497bc62b92b136a00228324f8077",
        "c3c8352cffeccc1862e11470c114983f702367e4ed7c12255da93241c94a5126",
        // Published releases, newest first.
        "37437486f7da1be261f12a0e78ea23dcdd82c236d696beed1cf187f8dbc5be20",
        "167c118580db7e58cc8e1730b0cf93987ab804b747335df49adb464bcde479ff",
        "36b2b6185ef507ee7b936e946b48331847af50059be0cea10d77948bc09fb4ac",
        "2f4b8520db61d3c199b4bfad6bcffd631873bb2ac591cc5ce5a0856407d47495",
        "deb16523449e2054a727e6cf4d1414b4af2acb34518ef037219f147e34ab090c",
        "784565bb9bc85f75002f65b9fc02d9facaec548b2d4e5f6eddee1efc6a18e28a",
        "d27a0f5bc2f16b2016fe54ef8c4da1c785f203504086d7c46d97819348bbbc02"
    ];
    readonly string bin;
    readonly Func<bool> gameRunning;
    readonly Dictionary<string,string> owned;
    readonly Dictionary<string,string?> before;
    public bool Managed => before[Manifest] != null;
    public bool HasAddon => before[AddonName] != null;
    public bool HasRuntime => before[Locations.Runtime] == RuntimeHash;
    public bool HasShade => before["dxgi.dll"] == ShadeHash;
    public bool HasDxc => before["dxcompiler.dll"] == DxcHash && before["dxil.dll"] == DxilHash;
    public bool Current(Release release) => before[AddonName] == release.Hash;
    string PathOf(string name) => Path.Combine(bin, name);

    string? Existing(string name)
    {
        var p = PathOf(name);
        if (Directory.Exists(p)) throw new IOException($"A directory is blocking {name}.");
        if (!File.Exists(p)) return null;
        if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0)
            throw new IOException($"Setup cannot change a linked file ({name}). Use your mod manager.");
        return Hash(p);
    }

    public Setup(string folder) : this(folder, IsGameRunning) { }

    internal Setup(string folder, Func<bool> gameRunning)
    {
        this.gameRunning = gameRunning;
        bin = Locations.Bin(folder) ?? throw new IOException("Choose the folder containing Cyberpunk2077.exe or the game folder.");
        before = Files.Append(Manifest).ToDictionary(n => n, Existing);
        owned = Managed ? JsonSerializer.Deserialize<Dictionary<string,string>>(File.ReadAllText(PathOf(Manifest)))
            ?? throw new InvalidDataException("Invalid setup record.") : new();
        if (owned.Keys.Except(Files).Any() || owned.Values.Any(h => h == null || h.Length != 64 || !h.All(Uri.IsHexDigit)))
            throw new InvalidDataException("Unexpected file or checksum in setup record.");
    }

    public void Check(Release release)
    {
        foreach (var (name,expected) in Expected(release))
        {
            if (before[name] is not string actual || actual == expected) continue;
            // A bundled fallback can replace known previous releases, never an
            // unrecognised (possibly newer) build, even if setup installed it.
            if (name == AddonName && (Legacy.Contains(actual) ||
                (release != Baseline && owned.GetValueOrDefault(name) == actual))) continue;
            var hint = name switch {
                "dxgi.dll" => "Setup supports ReShade 6.8.0 with full add-on support. Check your existing ReShade or other graphics mod first.",
                Locations.Runtime => "The tested NVIDIA runtime is 310.7.0. Check for a newer installer.",
                _ => "Back it up and move it aside if you want setup to install its version."
            };
            throw new IOException($"Keeping the existing {name}. {hint}");
        }
    }

    static Dictionary<string,string> Expected(Release release) => new() {
        [Locations.Runtime] = RuntimeHash, ["dxgi.dll"] = ShadeHash,
        ["dxcompiler.dll"] = DxcHash, ["dxil.dll"] = DxilHash, [AddonName] = release.Hash
    };

    static bool IsGameRunning()
    {
        var games = Process.GetProcessesByName("Cyberpunk2077");
        try { return games.Any(process => !process.HasExited); }
        finally { foreach (var process in games) process.Dispose(); }
    }

    void CheckGame()
    {
        if (Locations.Bin(bin) != bin) throw new IOException("The selected game folder changed. Select it again.");
        if (gameRunning()) throw new IOException("Close Cyberpunk 2077 and retry.");
    }

    public async Task Install(Release release, string? local, IProgress<Stage> progress, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        CheckGame();
        Check(release);
        CheckSnapshot();
        var dir = Directory.CreateTempSubdirectory("FrameWarp-").FullName;
        try
        {
            if (!HasRuntime)
            {
                progress.Report(new(0, local == null ? "Downloading DepotDownloader for Steam sign-in…" : "Verifying the local NVIDIA runtime…"));
                local ??= await Steam(dir, progress, ct);
                var copy = Path.Combine(dir, Locations.Runtime);
                File.Copy(local, copy);
                Verify(copy, RuntimeHash);
            }
            ct.ThrowIfCancellationRequested();
            progress.Report(new(1, HasShade ? "ReShade verified." : "Fetching ReShade with full add-on support…"));
            if (!HasShade) await Shade(dir, ct);
            progress.Report(new(2, HasDxc ? "Compiler verified." : "Fetching Microsoft’s DirectX Shader Compiler…"));
            if (!HasDxc) await Compiler(dir, ct);
            progress.Report(new(3, "Verifying FrameWarp " + release.Tag + "…"));
            if (!Current(release)) await Addon(dir, release, ct);
            var next = new Dictionary<string,string>(owned);
            var changes = new Dictionary<string,string?>();
            foreach (var (name,hash) in Expected(release))
            {
                if (before[name] != hash)
                {
                    changes[name] = hash;
                    next[name] = hash;
                }
                else if (next.ContainsKey(name) && next[name] != hash) next.Remove(name);
            }
            if (changes.Count == 0)
            {
                CheckSnapshot();
                return;
            }
            File.WriteAllText(Path.Combine(dir, Manifest), JsonSerializer.Serialize(next));
            changes[Manifest] = Hash(Path.Combine(dir, Manifest));
            progress.Report(new(4, "Applying verified files…"));
            Commit(changes, dir, ct);
        }
        finally { Clean(dir); }
    }

    public string[] Remove()
    {
        if (!Managed) throw new IOException("This installation is not managed by setup.");
        var changes = new Dictionary<string,string?>();
        var kept = new List<string>();
        bool shared = (HasAddon && before[AddonName] != owned.GetValueOrDefault(AddonName)) ||
            Directory.EnumerateFiles(bin, "*.addon*")
            .Any(f => !Path.GetFileName(f).Equals(AddonName,StringComparison.OrdinalIgnoreCase));
        foreach (var (name,hash) in owned)
        {
            if (before[name] == null) continue;
            if (before[name] != hash || (shared && name != AddonName)) kept.Add(name);
            else changes[name] = null;
        }
        changes[Manifest] = null;
        Commit(changes, null, default);
        return kept.ToArray();
    }

    void CheckSnapshot()
    {
        foreach (var (name,hash) in before)
            if (Existing(name) != hash) throw new IOException($"{name} changed during setup. Please retry.");
    }

    // Stage on the same volume, recheck after download and roll back in reverse
    // order. Only the fixed allowlist above can become a game file.
    void Commit(Dictionary<string,string?> changes, string? dir, CancellationToken ct)
    {
        CheckGame();
        string txn = PathOf(".framewarp-" + Guid.NewGuid().ToString("N"));
        var undo = new Stack<Action>();
        Directory.CreateDirectory(txn);
        bool keep = false;
        try
        {
            foreach (var (name,hash) in changes)
            {
                if (hash == null) continue;
                var temp = Path.Combine(txn,name);
                File.Copy(Path.Combine(dir!,name), temp);
                Verify(temp, hash);
            }
            ct.ThrowIfCancellationRequested();
            CheckSnapshot();
            foreach (var (name,hash) in changes)
            {
                var dest = PathOf(name);
                var backup = Path.Combine(txn,name + ".old");
                if (before[name] != null)
                {
                    File.Move(dest,backup);
                    undo.Push(() => File.Move(backup,dest));
                }
                if (hash != null)
                {
                    File.Move(Path.Combine(txn,name),dest);
                    undo.Push(() => File.Delete(dest));
                    Verify(dest,hash);
                }
            }
        }
        catch
        {
            while (undo.TryPop(out var restore))
                try { restore(); } catch { keep = true; }
            if (keep) throw new IOException("Restore incomplete. Recover backups in " + txn);
            throw;
        }
        finally { if (!keep) Directory.Delete(txn,true); }
    }
}
