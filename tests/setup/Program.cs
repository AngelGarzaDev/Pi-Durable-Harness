using FrameWarp;

if (args.Contains("--qr"))
{
    var folder = Directory.CreateTempSubdirectory("FrameWarpQR-").FullName;
    using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(90));
    var seen = false;
    try
    {
        await Packages.Steam(folder, new Reporter(stage => {
            if (stage.Code is not { } grid) return;
            int size = grid.GetLength(0);
            Console.WriteLine($"Received {size} x {size} QR");
            foreach (var (x,y) in new[] { (4,4), (size-11,4), (4,size-11) })
                for(int j=0;j<7;j++) for(int i=0;i<7;i++)
                    if (grid[y+j,x+i] != (Math.Max(Math.Abs(i-3), Math.Abs(j-3)) != 2))
                        throw new Exception("Invalid QR finder pattern");
            seen = true;
            stop.Cancel();
        }), stop.Token);
    }
    catch (OperationCanceledException) when (seen) { Console.WriteLine("PASS Steam QR and cancellation"); }
    finally { Packages.Clean(folder); }
    if (!seen) throw new Exception("No QR");
    return;
}

if (args.Contains("--lifecycle"))
{
    await Lifecycle.Run();
    return;
}
Console.WriteLine(Locations.DetectGame());
Console.WriteLine(await Packages.Latest(default));
var dir = Directory.CreateTempSubdirectory("FrameWarpChecks-").FullName;
try {
    await Packages.Shade(dir, default);
    Console.WriteLine("PASS ReShade");
    await Packages.Compiler(dir, default);
    Console.WriteLine("PASS DXC");
    await Packages.Addon(dir, Packages.Baseline, default);
    Console.WriteLine("PASS FrameWarp");
} finally { Directory.Delete(dir,true); }

class Reporter(Action<Stage> action) : IProgress<Stage>
{
    public void Report(Stage value) => action(value);
}
