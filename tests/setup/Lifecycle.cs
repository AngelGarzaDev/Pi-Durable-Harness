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
        var progress = new Reporter(s => Console.WriteLine(s.Text));
        var current = Packages.Baseline;
        var old = new Release("v0.5.0","36b2b6185ef507ee7b936e946b48331847af50059be0cea10d77948bc09fb4ac");
        try
        {
            Require(Locations.Bin(root) == null, "reject non-game folder");
            Directory.CreateDirectory(bin);
            File.Copy(Path.Combine(game,Locations.Game),FileAt(Locations.Game));
            var gameHash = Packages.Hash(FileAt(Locations.Game));
            Require(Locations.Bin(Path.GetFullPath(Path.Combine(bin, "..", ".."))) == bin, "root folder detection");
            Require(Locations.Bin(FileAt(Locations.Game)) == bin, "EXE detection");
            var settings = FileAt("framewarp-ahead.txt");
            var ini = FileAt("ReShade.ini");
            File.WriteAllText(settings,"0.53");
            File.WriteAllText(ini,"[GENERAL]");
            var shade = FileAt("dxgi.dll");
            File.WriteAllText(shade,"existing mod");
            try { new Setup(bin).Check(current); throw new Exception("missed conflict"); }
            catch (IOException) { Require(File.ReadAllText(shade) == "existing mod","preserve other graphics mods"); }
            File.Delete(shade);
            try { await new Setup(bin).Install(current, ini,progress,default); throw new Exception("missed corrupt DLL"); }
            catch (InvalidDataException) { Require(!File.Exists(FileAt(Locations.Runtime)),"reject bad local runtime"); }

            await new Setup(bin).Install(old,source,progress,default);
            var installed = new Setup(bin);
            Require(installed.Managed && installed.HasRuntime && installed.HasShade && installed.HasDxc && installed.Current(old),"fresh install with local runtime");
            await installed.Install(current,null,progress,default);
            Require(new Setup(bin).Current(current) && File.ReadAllText(settings)=="0.53",$"update {old.Tag} to {current.Tag}");
            var stale = new Setup(bin);
            File.AppendAllText(FileAt(Setup.Manifest), " ");
            try { await stale.Install(current,null,progress,default); throw new Exception("accepted stale snapshot"); }
            catch (IOException) { Require(new Setup(bin).Current(current),"reject changed installation during verification"); }
            File.Delete(FileAt(Setup.AddonName));
            await new Setup(bin).Install(current,null,progress,default);
            Require(new Setup(bin).Current(current),"repair missing add-on");
            await new Setup(bin).Install(current,null,progress,default);
            Require(new Setup(bin).Current(current),"repeat install");
            var locked = new Setup(bin);
            using (File.Open(FileAt(Setup.AddonName), FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                try { locked.Remove(); throw new Exception("failed to detect lock"); }
                catch (IOException)
                {
                    var restored = new Setup(bin);
                    Require(restored.HasDxc && restored.HasRuntime && restored.HasShade && restored.Current(current) && restored.Managed,
                        "rollback when uninstall hits a locked file");
                }
            }
            new Setup(bin).Remove();
            Require(Directory.GetFiles(bin).Length==3 && File.ReadAllText(settings)=="0.53" && File.ReadAllText(ini)=="[GENERAL]"
                && Packages.Hash(FileAt(Locations.Game))==gameHash,"clean uninstall preserving settings and game");
            File.Copy(source,FileAt(Locations.Runtime));
            await new Setup(bin).Install(current,null,progress,default);
            File.WriteAllText(FileAt("dxil.dll"),"changed");
            File.WriteAllText(FileAt("other.addon64"),"another mod");
            var kept = new Setup(bin).Remove();
            Require(kept.Contains("dxil.dll") && kept.Contains("dxgi.dll") && kept.Contains("dxcompiler.dll") && File.Exists(shade) && File.ReadAllText(FileAt("dxil.dll"))=="changed"
                && File.Exists(FileAt(Locations.Runtime)),"preserve modified, shared and pre-existing files");
            var marker = FileAt(Setup.Manifest);
            File.WriteAllText(marker,"{\"framewarp-ahead.txt\":\"" + Packages.Hash(settings) + "\"}");
            try { new Setup(bin).Remove(); throw new Exception("accepted invalid ownership record"); }
            catch (InvalidDataException) { Require(File.Exists(settings),"reject unexpected manifest paths"); }
        }
        finally { Packages.Clean(root); }
    }
}
