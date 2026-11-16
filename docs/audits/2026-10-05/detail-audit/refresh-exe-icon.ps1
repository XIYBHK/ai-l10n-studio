param(
    [Parameter(Mandatory)] [string] $ExecutablePath,
    [Parameter(Mandatory)] [string] $EvidenceDirectory
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $ExecutablePath).Path
$evidence = [IO.Path]::GetFullPath($EvidenceDirectory)
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PerFileIcon {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct Info {
        public IntPtr Icon; public int Index; public uint Attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string Type;
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr SHGetFileInfoW(string path, uint attributes, out Info info, uint size, uint flags);
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
    [DllImport("shell32.dll")] public static extern void SHChangeNotify(int evt, uint flags, IntPtr first, IntPtr second);
    public static void RefreshPath(string path) {
        IntPtr text = Marshal.StringToHGlobalUni(path);
        try { SHChangeNotify(0x2000, 0x1005, text, IntPtr.Zero); }
        finally { Marshal.FreeHGlobal(text); }
    }
    public static void RefreshImage(int index) {
        SHChangeNotify(0x8000, 0x1003, IntPtr.Zero, new IntPtr(index));
    }
}
'@
function Get-ShellIcon([string] $name, [switch] $Small) {
    $info = [PerFileIcon+Info]::new()
    $flags = if ($Small) { 0x101 } else { 0x100 }
    $result = [PerFileIcon]::SHGetFileInfoW($exe, 0, [ref] $info, [Runtime.InteropServices.Marshal]::SizeOf($info), $flags)
    if ($result -eq [IntPtr]::Zero -or $info.Icon -eq [IntPtr]::Zero) { throw 'Shell icon extraction failed' }
    $bitmap = $null
    $icon = $null
    $file = Join-Path $evidence ($name + '.png')
    try {
        $icon = [Drawing.Icon]::FromHandle($info.Icon)
        $bitmap = $icon.ToBitmap()
        $bitmap.Save($file, [Drawing.Imaging.ImageFormat]::Png)
        return @{ index = $info.Index; width = $bitmap.Width; height = $bitmap.Height; hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash }
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        if ($icon) { $icon.Dispose() }
        [PerFileIcon]::DestroyIcon($info.Icon) | Out-Null
    }
}
$icon = [Drawing.Icon]::ExtractAssociatedIcon($exe)
$bitmap = $icon.ToBitmap()
try { $bitmap.Save((Join-Path $evidence 'embedded.png'), [Drawing.Imaging.ImageFormat]::Png) }
finally { $bitmap.Dispose(); $icon.Dispose() }
$directHash = (Get-FileHash -LiteralPath (Join-Path $evidence 'embedded.png') -Algorithm SHA256).Hash
$before = Get-ShellIcon 'shell-before'
$smallBefore = Get-ShellIcon 'shell-small-before' -Small
[PerFileIcon]::RefreshPath($exe)
$afterPath = Get-ShellIcon 'shell-after-path'
[PerFileIcon]::RefreshImage($afterPath.index)
$afterImage = Get-ShellIcon 'shell-after-image'
$smallAfter = Get-ShellIcon 'shell-small-after' -Small
$report = @{ executable = $exe; exeHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash; directHash = $directHash; before = $before; afterPath = $afterPath; afterImage = $afterImage; smallBefore = $smallBefore; smallAfter = $smallAfter; exactPngMatch = $afterImage.hash -eq $directHash; note = 'Different extraction APIs may rasterize the same icon differently. Check the actual image, not only its hash.' }
$report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $evidence 'icon-refresh.json') -Encoding utf8
$report | ConvertTo-Json -Depth 4
