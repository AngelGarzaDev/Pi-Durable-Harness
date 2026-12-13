using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace FrameWarp;

public partial class MainWindow : Window
{
    string? bin, local;
    Setup? plan;
    Release release = Packages.Baseline;
    CancellationTokenSource? job;
    bool offline, done, quit, checkedLocal;
    TextBlock[] rows => [Runtime, Shade, Dxc, Mod];

    public MainWindow()
    {
        InitializeComponent();
        MaxHeight = SystemParameters.WorkArea.Height;
        SizeChanged += (_,_) => Code.Width = Code.Height = Math.Clamp(ActualHeight - 390, 155, 282);
        Loaded += Start;
        Closing += (_,e) => {
            if (job == null) return;
            quit = e.Cancel = true;
            job.Cancel();
        };
    }

    async void Start(object sender, RoutedEventArgs e)
    {
        Browse.IsEnabled = Local.IsEnabled = false;
        Status.Text = "Checking GitHub releases and game files…";
        try
        {
            try { release = await Packages.Latest(default); }
            catch { offline = true; }
            var path = Environment.GetCommandLineArgs().Skip(1).FirstOrDefault();
            bin = path != null ? Locations.Bin(path) : Locations.DetectGame();
            Refresh();
        }
        catch (Exception err) { Error(err); }
        finally { Browse.IsEnabled = Local.IsEnabled = true; }
    }

    void Refresh()
    {
        done = false;
        Go.IsEnabled = false;
        Go.Content = "Install FrameWarp";
        Remove.Visibility = Store.Visibility = Visibility.Collapsed;
        Local.Visibility = Visibility.Collapsed;
        Bar.Value = 0;
        Status.Foreground = Foreground;
        Folder.Text = bin ?? "Select Cyberpunk2077.exe";
        Folder.ToolTip = bin;
        Addon.Text = "FrameWarp for ReShade  ·  " + release.Tag;
        Hint.Text = "Single-player only. Close Cyberpunk before installing.";
        foreach (var row in rows) row.Text = "—";
        plan = null;
        if (bin == null) { Status.Text = "Select Cyberpunk2077.exe to continue."; return; }
        try
        {
            plan = new Setup(bin);
            if (!plan.HasRuntime && !checkedLocal)
            {
                checkedLocal = true;
                local = Locations.DetectRuntime();
            }
            Local.Visibility = plan.HasRuntime ? Visibility.Collapsed : Visibility.Visible;
            Local.Content = local == null ? "Use a local NVIDIA file…" : "Use Steam instead";
            var steam = !plan.HasRuntime && local == null;
            Runtime.Text = plan.HasRuntime ? "Verified" : steam ? "Steam QR" : "Local file";
            Shade.Text = plan.HasShade ? "Verified" : "Download";
            Dxc.Text = plan.HasDxc ? "Verified" : "Download";
            Mod.Text = plan.Current(release) ? "Verified" : plan.HasAddon ? "Update" : "Download";
            if (steam)
            {
                Hint.Text = "Add the free game THE FINALS to your Steam library. Setup uses DepotDownloader to fetch only the NVIDIA DLL after you scan a QR code. No full game download.";
                Store.Visibility = Visibility.Visible;
            }
            else Hint.Text = plan.HasRuntime
                ? "NVIDIA runtime verified. No Steam sign-in or THE FINALS download needed. Your settings stay in place."
                : "Setup will verify your local NVIDIA file. Your ReShade presets and FrameWarp settings stay in place.";
            Remove.Visibility = plan.Managed ? Visibility.Visible : Visibility.Collapsed;
            plan.Check(release);
            Go.Content = plan.Current(release) ? "Verify & repair" : plan.HasAddon ? "Update FrameWarp" : "Install FrameWarp";
            Status.Text = offline ? $"Couldn’t check for updates. Using the pinned {release.Tag} release." :
                steam ? "Close Cyberpunk and have Steam Guard ready on your phone." : "Close Cyberpunk before continuing.";
            Go.IsEnabled = true;
        }
        catch (Exception err) { Error(err); }
    }

    void Choose(object sender, RoutedEventArgs e)
    {
        var pick = new OpenFileDialog { Title = "Select Cyberpunk2077.exe in bin\\x64", Filter = "Cyberpunk 2077|Cyberpunk2077.exe" };
        if (pick.ShowDialog(this) != true) return;
        try { bin = Locations.Bin(pick.FileName); Refresh(); }
        catch (Exception err) { Error(err); }
    }

    void PickRuntime(object sender, RoutedEventArgs e)
    {
        if (local != null) { local = null; Refresh(); return; }
        var pick = new OpenFileDialog { Title = "Select NVIDIA’s Frame Warp DLL from THE FINALS", Filter = "NVIDIA Latewarp|nvngx_latewarp.dll" };
        if (pick.ShowDialog(this) != true) return;
        try { Packages.Verify(pick.FileName, Packages.RuntimeHash); local = pick.FileName; Refresh(); }
        catch (Exception err) { Error(err); }
    }

    void OpenStore(object sender, RoutedEventArgs e)
    {
        try { Process.Start(new ProcessStartInfo("https://store.steampowered.com/app/2073850/") { UseShellExecute = true }); }
        catch (Exception err) { Error(err); }
    }

    void ShowStage(Stage stage)
    {
        if (job == null) return;
        Status.Text = stage.Text;
        Bar.Value = stage.Step + .35;
        for (var n=0; n<rows.Length; n++)
        {
            if (n < stage.Step) rows[n].Text = "Verified";
            if (n == stage.Step) rows[n].Text = "Working…";
        }
        Cancel.IsEnabled = stage.Step < 4;
        if (stage.Code is not { } grid) { HideCode(); return; }
        int side = grid.GetLength(0);
        var pixels = new byte[side*side];
        for (int y=0;y<side;y++)
            for (int x=0;x<side;x++) pixels[y*side+x] = grid[y,x] ? (byte)0 : (byte)255;
        Code.Source = BitmapSource.Create(side,side,96,96,PixelFormats.Gray8,null,pixels,side);
        Details.Visibility = Visibility.Collapsed;
        Steam.Visibility = Visibility.Visible;
        Scroll.ScrollToHome();
    }

    void HideCode()
    {
        Code.Source = null;
        Steam.Visibility = Visibility.Collapsed;
        Details.Visibility = Visibility.Visible;
    }

    async void Run(object sender, RoutedEventArgs e)
    {
        if (done) { Close(); return; }
        if (plan == null || job != null) return;
        using var cancel = new CancellationTokenSource();
        job = cancel;
        Go.IsEnabled = Remove.IsEnabled = Browse.IsEnabled = Local.IsEnabled = false;
        Cancel.IsEnabled = true;
        Cancel.Visibility = Visibility.Visible;
        Status.Foreground = Foreground;
        Status.Text = "Checking your game files…";
        var progress = new Progress<Stage>(ShowStage);
        try
        {
            await Task.Run(() => plan.Install(release,local,progress,cancel.Token));
            Refresh();
            if (plan == null || !plan.Current(release) || !plan.HasShade || !plan.HasRuntime || !plan.HasDxc)
                throw new IOException("Verification failed. Check the selected game folder.");
            Bar.Value = 5;
            Status.Text = "FrameWarp " + release.Tag + " is ready. Press F10 in game to toggle it.";
            Hint.Text = "Turn ON DLSS and DLSS Frame Generation in Cyberpunk’s graphics settings. The separate Frame generation checkbox in ReShade is optional.";
            done = true;
            Go.Content = "Finish";
        }
        catch (OperationCanceledException)
        {
            Refresh();
            Status.Text = cancel.IsCancellationRequested ? "Cancelled. No files were installed." : "The request timed out. Check your connection and retry.";
        }
        catch (Exception err) { Refresh(); Error(err); }
        finally
        {
            job = null;
            HideCode();
            Cancel.Visibility = Visibility.Collapsed;
            Browse.IsEnabled = Local.IsEnabled = Remove.IsEnabled = true;
            if (quit) Close();
        }
    }

    void Error(Exception err)
    {
        Status.Foreground = new SolidColorBrush(Color.FromRgb(255,158,127));
        Status.Text = err is UnauthorizedAccessException ? "Access denied. Check folder permissions and close apps using the files." : err.Message;
        Status.ToolTip = err.Message;
    }

    void Stop(object sender, RoutedEventArgs e) => job?.Cancel();

    void Uninstall(object sender, RoutedEventArgs e)
    {
        if (plan == null || MessageBox.Show(this, "Remove files installed by FrameWarp Setup here?\n\n" + bin +
            "\n\nPre-existing dependencies, modified files and settings will stay.", "Uninstall FrameWarp", MessageBoxButton.YesNo,
            MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
        try
        {
            var kept = plan.Remove();
            Refresh();
            Status.Text = kept.Length == 0 ? "Setup files removed. Your settings are intact." : "Kept changed or shared files: " + string.Join(", ",kept);
        }
        catch (Exception err) { Refresh(); Error(err); }
    }
}
