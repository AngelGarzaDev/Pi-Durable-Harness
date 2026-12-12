global using System.IO;
using Microsoft.Win32;
using System.Diagnostics;
using System.Text.RegularExpressions;

namespace FrameWarp;

internal static class Locations
{
    public const string Game = "Cyberpunk2077.exe";
    public const string Runtime = "nvngx_latewarp.dll";

    public static string? Bin(string path)
    {
        if (string.IsNullOrWhiteSpace(path)) return null;
        path = path.Trim().Trim('"');
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") || path.Contains("..")) return null;
        if (File.Exists(path)) path = Path.GetDirectoryName(path)!;
        foreach (var dir in new[] { path, Path.Combine(path, "bin", "x64") })
        {
            var exe = Path.Combine(dir, Game);
            if (!File.Exists(exe)) continue;
            if (FileVersionInfo.GetVersionInfo(exe).ProductName == "Cyberpunk 2077")
                return Path.GetFullPath(dir);
        }
        return null;
    }

    static string? Key(string key, string name)
    {
        try { return Registry.GetValue(key, name, null) as string; }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException) { return null; }
    }

    internal static IEnumerable<string> Libraries(string root)
    {
        yield return root;
        var file = Path.Combine(root, "steamapps", "libraryfolders.vdf");
        if (!File.Exists(file)) yield break;
        foreach (Match match in Regex.Matches(File.ReadAllText(file), "\"path\"\\s+\"([^\"]+)\""))
        {
            var path = match.Groups[1].Value.Replace(@"\\", @"\");
            if (Path.IsPathFullyQualified(path) && !path.StartsWith(@"\\")) yield return path;
        }
    }

    static IEnumerable<string> Common()
    {
        var root = Key(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam");
        return Libraries(root).Distinct(StringComparer.OrdinalIgnoreCase)
            .Select(l => Path.Combine(l, "steamapps", "common"));
    }

    public static string? DetectGame()
    {
        const string uninstall = @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\";
        var paths = new[] {
            Key(uninstall + "Steam App 1091500", "InstallLocation"),
            Key(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\GOG.com\Games\1423049311", "path"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Epic Games", "Cyberpunk2077"),
            @"C:\GOG Games\Cyberpunk 2077"
        };
        return paths.Concat(Common().Select(p => Path.Combine(p,"Cyberpunk 2077")))
            .Select(p => Bin(p ?? "")).FirstOrDefault(p => p != null);
    }

    public static string? DetectRuntime() => Common()
        .Select(p => Path.Combine(p, @"THE FINALS\Engine\Plugins\Runtime\Nvidia\StreamlineCore\Binaries\ThirdParty\Win64", Runtime))
        .FirstOrDefault(File.Exists);
}
