using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

[assembly: AssemblyProduct("AI L10n Studio")]
[assembly: AssemblyTitle("AI L10n Studio Setup")]

internal sealed class Setup
{
    const string Product = "AI L10n Studio";
    const string Binary = "po-translator-gui.exe";
    const string Uninstall = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
    static readonly Assembly Self = Assembly.GetExecutingAssembly();
    readonly Dictionary<string,string> text = new Dictionary<string,string>();
    readonly Window window;
    readonly Button action, dismiss;
    readonly TextBox folder;
    readonly TextBlock hint, status;
    readonly ProgressBar progress;
    bool busy;
    string installed;

    readonly string engine;
    readonly string destination;
    readonly bool uninstallOnly;
    readonly bool existing;
    readonly MsiProduct msi;
    readonly string previous;
    readonly string operation;
    readonly Button remove, cancel, browse;
    readonly CheckBox purge;
    readonly FrameworkElement location, confirmation;
    bool removing, removed, migrationPending;
    static readonly Brush Accent = new SolidColorBrush(Color.FromRgb(17,110,96));
    static readonly Brush Danger = new SolidColorBrush(Color.FromRgb(179,55,51));
    static readonly Brush Neutral = new SolidColorBrush(Color.FromRgb(97,117,119));

    static string InstalledPath(out string version)
    {
        using (var app = Registry.CurrentUser.OpenSubKey(Uninstall + "\\" + Product))
        {
            version = app == null ? null : app.GetValue("DisplayVersion") as string;
            if (app == null || app.GetValue("DisplayName") as string != Product) return null;
            var path = (app.GetValue("InstallLocation") as string ?? "").Trim('"').TrimEnd('\\');
            if (!ValidPath(path, true) || !String.Equals((app.GetValue("UninstallString") as string ?? "").Trim('"'),
                Path.Combine(path,"uninstall.exe"), StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException(Product);
            return path;
        }
    }

    static int Run(string program, string arguments, bool admin = false)
    {
        using (var process = Process.Start(new ProcessStartInfo(program, arguments) {
            UseShellExecute = admin, Verb = admin ? "runas" : "", WorkingDirectory = Path.GetDirectoryName(program)
        }))
        {
            process.WaitForExit();
            return process.ExitCode;
        }
    }

    static bool EditorOpen(bool allSessions)
    {
        int session;
        using (var current = Process.GetCurrentProcess()) session = current.SessionId;
        var processes = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Binary));
        try { return processes.Any(p => !p.HasExited && (allSessions || p.SessionId == session)); }
        finally { foreach (var p in processes) p.Dispose(); }
    }

    // NSIS runs the uninstaller from a temporary copy so its installed file can be removed.
    int UninstallApp(bool deleteData)
    {
        var copy = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "remove.exe");
        var program = uninstallOnly ? engine : copy;
        if (!uninstallOnly) File.Copy(Path.Combine(destination, "uninstall.exe"), copy, true);
        try
        {
            return Run(program, "/S /STUDIOUI" + (deleteData ? " /STUDIOPURGE" : "") + " _?=" + destination);
        }
        finally { if (!uninstallOnly) File.Delete(copy); }
    }

    internal static string Locale(CultureInfo culture)
    {
        if (culture.TwoLetterISOLanguageName != "zh") return culture.TwoLetterISOLanguageName;
        return new[] { "zh-Hant", "zh-TW", "zh-HK", "zh-MO" }
            .Any(tag => culture.Name.StartsWith(tag, StringComparison.OrdinalIgnoreCase)) ? "zh-Hant" : "zh-Hans";
    }

    void LoadStrings()
    {
        var locale = Locale(CultureInfo.CurrentUICulture);
        using (var reader = new StreamReader(Self.GetManifestResourceStream("strings.tsv")))
        {
            var keys = reader.ReadLine().Split('\t');
            while (!reader.EndOfStream)
            {
                var row = reader.ReadLine().Split('\t');
                if (row[0] != "en" && row[0] != locale) continue;
                for (var i = 1; i < keys.Length; i++) text[keys[i]] = row[i];
                if (row[0] == locale) break;
            }
        }
    }

    Setup(string[] args)
    {
        uninstallOnly = args[0] == "uninstall";
        engine = args[1];
        bool conflict = false;
        try
        {
            var registered = InstalledPath(out previous);
            existing = registered != null;
            destination = registered ?? args[2];
            if (uninstallOnly && !String.Equals(registered, args[2], StringComparison.OrdinalIgnoreCase))
                conflict = true;
            msi = uninstallOnly ? null : MsiProduct.Find();
        }
        catch (Exception ex)
        {
            Trace.TraceWarning(ex.Message);
            conflict = true;
        }
        LoadStrings();
        using (var xaml = Self.GetManifestResourceStream("Setup.xaml"))
            window = (Window)XamlReader.Load(xaml);
        var logo = new BitmapImage();
        using (var stream = Self.GetManifestResourceStream("logo.png"))
        {
            logo.BeginInit();
            logo.CacheOption = BitmapCacheOption.OnLoad;
            logo.StreamSource = stream;
            logo.EndInit();
        }
        ((Image)window.FindName("Logo")).Source = logo;
        window.Icon = logo;
        var version = Self.GetName().Version.ToString(3);
        var label = existing && previous != null && previous != version && !uninstallOnly
            ? "v" + previous + "    →    v" + version : "v" + version;
        ((TextBlock)window.FindName("Version")).Text = label + "    ·    Windows x64";
        ((TextBlock)window.FindName("FolderLabel")).Text = text["location"];
        action = (Button)window.FindName("Action");
        dismiss = (Button)window.FindName("Dismiss");
        folder = (TextBox)window.FindName("Folder");
        hint = (TextBlock)window.FindName("Hint");
        status = (TextBlock)window.FindName("Status");
        progress = (ProgressBar)window.FindName("Progress");
        browse = (Button)window.FindName("Browse");
        remove = (Button)window.FindName("Remove");
        cancel = (Button)window.FindName("Cancel");
        purge = (CheckBox)window.FindName("Purge");
        confirmation = (FrameworkElement)window.FindName("Confirmation");
        location = (FrameworkElement)window.FindName("Location");
        folder.TextChanged += delegate { folder.ToolTip = folder.Text; };
        folder.Text = destination;
        folder.IsReadOnly = existing;
        if (existing) browse.Visibility = Visibility.Collapsed;
        AutomationProperties.SetName(folder, text["location"]);
        AutomationProperties.SetName(browse, text["browse"]);
        AutomationProperties.SetName(dismiss, text["close"]);
        browse.ToolTip = text["browse"];
        dismiss.ToolTip = text["close"];
        remove.Content = text["remove"];
        remove.Click += delegate { ConfirmRemoval(true); };
        cancel.Content = text["cancel"];
        cancel.Click += delegate { if (uninstallOnly) window.Close(); else ConfirmRemoval(false); };
        purge.Content = text["purge"];
        purge.Click += delegate { ShowRemovalHint(); };
        ((TextBlock)window.FindName("Question")).Text = text["confirm"];
        Version old;
        int order = Version.TryParse(previous, out old)
            ? new Version(old.Major, old.Minor, Math.Max(old.Build, 0)).CompareTo(new Version(version)) : 0;
        operation = msi != null ? "migrate" : !existing ? "install" :
            order == 0 ? "repair" : order > 0 ? "downgrade" : "upgrade";
        ConfirmRemoval(uninstallOnly);
        if (conflict || (msi != null && (msi.Version > Self.GetName().Version || order > 0)))
        {
            confirmation.Visibility = cancel.Visibility = location.Visibility = Visibility.Collapsed;
            status.Text = text["conflict"];
            ((FrameworkElement)window.FindName("Result")).Visibility = Visibility.Visible;
            ((FrameworkElement)window.FindName("Success")).Visibility = Visibility.Collapsed;
            hint.Text = "";
            action.Background = Accent;
            action.Content = text["close"];
            action.Click += delegate { window.Close(); };
        }
        else action.Click += Install;
        dismiss.Click += delegate { window.Close(); };
        window.Closing += delegate(object sender, System.ComponentModel.CancelEventArgs e) { e.Cancel = busy; };
        browse.Click += delegate {
            using (var dialog = new System.Windows.Forms.FolderBrowserDialog())
            {
                dialog.Description = text["browse"];
                if (dialog.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                {
                    var path = dialog.SelectedPath;
                    folder.Text = string.Equals(Path.GetFileName(path), Product, StringComparison.OrdinalIgnoreCase)
                        ? path : Path.Combine(path, Product);
                }
            }
        };
    }

    static bool ValidPath(string path, bool registered = false)
    {
        return path.Length >= 4 && path.Length <= (registered ? 255 : 220) && path[1] == ':' && path[2] == '\\' &&
            path.IndexOfAny(Path.GetInvalidPathChars()) < 0 && path.IndexOfAny(new[] {'*','?','/'}) < 0 &&
            path.IndexOf(':', 2) < 0 && !path.EndsWith(".") && !path.EndsWith("\\") &&
            String.Equals(Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase);
    }

    void ShowRemovalHint()
    {
        bool erase = purge.IsChecked == true;
        hint.Foreground = erase ? Danger : Neutral;
        hint.Text = text[erase ? "loss" : "keep"];
    }

    void ConfirmRemoval(bool confirm)
    {
        removing = confirm;
        purge.IsChecked = false;
        cancel.Visibility = confirm ? Visibility.Visible : Visibility.Collapsed;
        remove.Visibility = existing && !confirm && !migrationPending ? Visibility.Visible : Visibility.Collapsed;
        action.IsDefault = !confirm && operation != "downgrade" && operation != "migrate";
        action.Background = confirm || operation == "downgrade" ? Danger : Accent;
        action.Content = text[confirm ? "remove" : operation];
        if (confirm)
        {
            // Earlier installers do not support the explicit data-removal switch.
            purge.Visibility = uninstallOnly || Object.Equals(Registry.GetValue(
                @"HKEY_CURRENT_USER\" + Uninstall + "\\" + Product, "StudioMaintenance", null), 1)
                ? Visibility.Visible : Visibility.Collapsed;
            ShowRemovalHint();
            cancel.Focus();
        }
        else
        {
            hint.Foreground = operation == "downgrade" ? Danger : Neutral;
            hint.Text = text[operation == "downgrade" ? "older" : msi != null ? "migration" : existing ? "keep" : "scope"];
        }
        SetBusy(false);
    }

    void SetBusy(bool value)
    {
        busy = value;
        action.IsEnabled = dismiss.IsEnabled = !busy;
        progress.IsIndeterminate = busy;
        progress.Visibility = busy ? Visibility.Visible : Visibility.Collapsed;
        bool showStatus = busy || installed != null || removed;
        ((FrameworkElement)window.FindName("Result")).Visibility = showStatus ? Visibility.Visible : Visibility.Collapsed;
        ((FrameworkElement)window.FindName("Success")).Visibility = busy ? Visibility.Collapsed : Visibility.Visible;
        location.Visibility = !showStatus && !removing ? Visibility.Visible : Visibility.Collapsed;
        confirmation.Visibility = !showStatus && removing ? Visibility.Visible : Visibility.Collapsed;
        cancel.Visibility = confirmation.Visibility;
    }

    async void Install(object sender, RoutedEventArgs args)
    {
        if (busy) return;
        try
        {
            if (removed) { window.Close(); return; }
            if (installed != null)
            {
                Process.Start(new ProcessStartInfo(installed) {
                    UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(installed)
                });
                window.Close();
                return;
            }
            var path = folder.Text.Trim();
            folder.Text = path;
            hint.Foreground = Danger;
            if (!ValidPath(path, existing) || (msi != null && msi.Overlaps(path)) || (!existing && !migrationPending &&
                (File.Exists(path) || (Directory.Exists(path) && Directory.EnumerateFileSystemEntries(path).Any()))))
            { hint.Text = text["invalid"]; return; }
            bool legacyRemoval = removing && !uninstallOnly && purge.Visibility != Visibility.Visible;
            if (EditorOpen(legacyRemoval || (!removing && msi != null))) { hint.Text = text["running"]; return; }
            string currentVersion;
            var current = InstalledPath(out currentVersion);
            if (!String.Equals(current, existing || migrationPending ? path : null, StringComparison.OrdinalIgnoreCase) ||
                (!migrationPending && currentVersion != previous) ||
                (!removing && msi != null && !msi.Matches(MsiProduct.Find())))
            { hint.Text = text["conflict"]; return; }
            status.Text = text[removing ? "removing" : "progress"];
            bool deleteData = purge.IsChecked == true;
            hint.Text = "";
            SetBusy(true);
            if (!migrationPending)
            {
                int result = await Task.Run(() => removing ? UninstallApp(deleteData) :
                    Run(engine, "/S /STUDIOUI /D=" + path));
                if (result != 0 || (removing ? InstalledPath(out currentVersion) != null || File.Exists(Path.Combine(path, Binary))
                                          : !File.Exists(Path.Combine(path, Binary)) || InstalledPath(out currentVersion) != path))
                { hint.Text = result == 32 ? text["running"] : text["failed"] + " (" + result + ")"; return; }
            }
            if (removing)
            {
                removed = true;
                action.Background = Accent;
                status.Text = text["removed"];
                action.Content = text["done"];
            }
            else
            {
                if (msi != null)
                {
                    // Remove the old system-wide product only after the replacement is installed.
                    migrationPending = true;
                    folder.IsReadOnly = true;
                    browse.Visibility = remove.Visibility = Visibility.Collapsed;
                    if (!msi.Matches(MsiProduct.Find()) || !File.Exists(Path.Combine(path, Binary)))
                    { hint.Text = text["conflict"]; return; }
                    if (EditorOpen(true)) { hint.Text = text["running"]; return; }
                    int code = await Task.Run(() => Run(Path.Combine(Environment.SystemDirectory,"msiexec.exe"),
                        "/x " + msi.Code + " /qn /norestart", true));
                    if ((code != 0 && code != 3010) || MsiProduct.Find() != null)
                    { hint.Text = text["retry"] + " (" + code + ")"; return; }
                    migrationPending = false;
                    if (!File.Exists(Path.Combine(path, Binary)) || InstalledPath(out currentVersion) != path)
                    { hint.Text = text["conflict"]; return; }
                }
                installed = Path.Combine(path, Binary);
                action.Background = Accent;
                status.Text = text["complete"];
                action.Content = text["launch"];
            }
            Environment.ExitCode = 0;
        }
        catch (Exception ex)
        {
            Trace.TraceError(ex.Message);
            hint.Text = text[migrationPending ? "retry" : "failed"];
        }
        finally { SetBusy(false); }
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 3 || (args[0] != "install" && args[0] != "uninstall")) return 2;
        Environment.ExitCode = 1;
        new Setup(args).window.ShowDialog();
        return Environment.ExitCode;
    }
}
