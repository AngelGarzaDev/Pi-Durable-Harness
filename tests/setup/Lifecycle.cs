using FrameWarp;

internal static class Lifecycle
{
    static void Require(bool condition, string reason)
    {
        if (!condition) throw new Exception(reason);
        Console.WriteLine("PASS " + reason);
    }

    public static async Task Run()
    {
        var game = Locations.DetectGame() ?? throw new Exception("This test needs an installed Cyberpunk 2077.");
        string source = Environment.GetEnvironmentVariable("FRAMEWARP_TEST_RUNTIME") ?? Path.Combine(game, Locations.Runtime);
        Packages.Verify(source, Packages.RuntimeHash);
        string root = Directory.CreateTempSubdirectory("FrameWarpLife-").FullName;
        var bin = Path.Combine(root, "Some library", "Cyberpunk 2077", "bin", "x64");
        string FileAt(string name) => Path.Combine(bin,name);
        // Only the isolated copy is under test. Never operate on the detected game.
        bool running = false;
        Setup Plan() => new Setup(bin, () => running);
        var progress = new Reporter(s => Console.WriteLine(s.Text));
        var reuse = new Reporter(s => {
            if (s.Step == 0 || s.Code != null) throw new Exception("Unexpected runtime acquisition or Steam sign-in");
        });
        var current = Packages.Baseline;
        var old = new Release("v0.5.2","37437486f7da1be261f12a0e78ea23dcdd82c236d696beed1cf187f8dbc5be20");
        try
        {
            Require(Locations.Bin(root) == null, "reject non-game folder");
            Directory.CreateDirectory(bin);
            File.Copy(Path.Combine(game,Locations.Game),FileAt(Locations.Game));
            var gameHash = Packages.Hash(FileAt(Locations.Game));
            Require(Locations.Bin(Path.GetFullPath(Path.Combine(bin, "..", ".."))) == bin, "root folder detection");
            Require(Locations.Bin(FileAt(Locations.Game)) == bin, "EXE detection");
            var settings = FileAt("framewarp-ahead.txt");
            var distance = FileAt("framewarp-gun.txt");
            var runtime = FileAt(Locations.Runtime);
            var ini = FileAt("ReShade.ini");
            File.WriteAllText(settings,"0.53");
            const string config = "[GENERAL]\n[FrameWarp]\nMovement=0\nFrameGen=3\nFrameGenMult=2\nFrameGenTiming=1\nBaseFpsCap=0\nBaseFpsLimit=59.94\nInputDelay=5\nHideCounters=1\nBigCounter=1\n";
            File.WriteAllText(ini,config);
            var shade = FileAt("dxgi.dll");
            File.WriteAllText(shade,"existing mod");
            try { Plan().Check(current); throw new Exception("missed conflict"); }
            catch (IOException) { Require(File.ReadAllText(shade) == "existing mod","preserve other graphics mods"); }
            File.Delete(shade);
            try { await Plan().Install(current, ini,progress,default); throw new Exception("missed corrupt DLL"); }
            catch (InvalidDataException) { Require(!File.Exists(FileAt(Locations.Runtime)),"reject bad local runtime"); }

            await Plan().Install(old,source,progress,default);
            var installed = Plan();
            Require(installed.Managed && installed.HasRuntime && installed.HasShade && installed.HasDxc && installed.Current(old),"fresh install with local runtime");
            running = true;
            try { await installed.Install(current,null,reuse,default); throw new Exception("allowed update during play"); }
            catch (IOException e) when (e.Message.Contains("Close Cyberpunk")) { Require(Plan().Current(old),"block updates during play"); }
            running = false;
            var stamp = File.GetLastWriteTimeUtc(runtime);
            using (File.Open(runtime, FileMode.Open, FileAccess.Read, FileShare.Read))
                await installed.Install(current,null,reuse,default);
            Require(Plan().Current(current) && File.ReadAllText(settings)=="0.53" && File.ReadAllText(ini)==config && !File.Exists(distance) &&
                File.GetLastWriteTimeUtc(runtime) == stamp, $"managed {old.Tag} to {current.Tag} without Steam or overwriting the runtime");
            var stale = Plan();
            File.AppendAllText(FileAt(Setup.Manifest), " ");
            try { await stale.Install(current,null,progress,default); throw new Exception("accepted stale snapshot"); }
            catch (IOException) { Require(Plan().Current(current),"reject changed installation during verification"); }
            File.Delete(FileAt(Setup.AddonName));
            await Plan().Install(current,null,reuse,default);
            Require(Plan().Current(current),"repair missing add-on");
            await Plan().Install(current,null,reuse,default);
            Require(Plan().Current(current),"repeat install");
            var locked = Plan();
            using (File.Open(FileAt(Setup.AddonName), FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                try { locked.Remove(); throw new Exception("failed to detect lock"); }
                catch (IOException)
                {
                    var restored = Plan();
                    Require(restored.HasDxc && restored.HasRuntime && restored.HasShade && restored.Current(current) && restored.Managed,
                        "rollback when uninstall hits a locked file");
                }
            }
            Plan().Remove();
            Require(Directory.GetFiles(bin).Length==3 && File.ReadAllText(settings)=="0.53" && File.ReadAllText(ini)==config
                && Packages.Hash(FileAt(Locations.Game))==gameHash,"clean uninstall preserving settings and game");
            File.Copy(source,runtime);
            File.WriteAllText(distance,"0");
            await Packages.Addon(bin,old,default);
            var manual = Plan();
            Require(!manual.Managed && manual.HasRuntime && manual.Current(old),"manual installation detected");
            string[] independent = ["renodx-cp2077.addon64", "renodx-dlss5.addon64", "00-FrameWarp-NGX-Compat.addon64"];
            foreach (var name in independent) File.WriteAllText(FileAt(name), name);
            await manual.Install(current,null,reuse,default);
            Require(Plan().Current(current) && File.ReadAllText(distance) == "0" && Plan().HasRuntime,
                "manual update without Steam preserves explicit viewmodel opt-out");
            File.WriteAllText(FileAt("dxil.dll"),"changed");
            File.WriteAllText(FileAt("other.addon64"),"another mod");
            var kept = Plan().Remove();
            Require(independent.All(name => File.ReadAllText(FileAt(name)) == name) && File.ReadAllText(ini) == config,
                "manual update and uninstall preserve RenoDX, optional startup helper and counter settings");
            Require(kept.Contains("dxil.dll") && kept.Contains("dxgi.dll") && kept.Contains("dxcompiler.dll") && File.Exists(shade) && File.ReadAllText(FileAt("dxil.dll"))=="changed"
                && File.Exists(FileAt(Locations.Runtime)),"preserve modified, shared and pre-existing files");
            File.Delete(FileAt("dxil.dll")); // Clear the simulated conflict before testing unknown builds.
            var marker = FileAt(Setup.Manifest);
            File.WriteAllText(FileAt(Setup.AddonName),"unknown future release");
            File.WriteAllText(marker,System.Text.Json.JsonSerializer.Serialize(new Dictionary<string,string> {
                [Setup.AddonName] = Packages.Hash(FileAt(Setup.AddonName))
            }));
            try { Plan().Check(current); throw new Exception("accepted unknown downgrade"); }
            catch (IOException e) when (e.Message.Contains(Setup.AddonName)) {
                Require(File.ReadAllText(FileAt(Setup.AddonName)) == "unknown future release","bundled fallback refuses unknown build");
            }
            File.WriteAllText(marker,"{\"framewarp-ahead.txt\":\"" + Packages.Hash(settings) + "\"}");
            try { Plan().Remove(); throw new Exception("accepted invalid ownership record"); }
            catch (InvalidDataException) { Require(File.Exists(settings),"reject unexpected manifest paths"); }
        }
        finally { Packages.Clean(root); }
    }
}
