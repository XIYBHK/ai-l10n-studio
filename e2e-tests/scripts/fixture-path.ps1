Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class E2EFixturePath {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
    IntPtr security, uint creation, uint flags, IntPtr template);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path,
    uint size, uint flags);

  public static string Resolve(string path) {
    // Open the existing item for metadata, including directories.
    using (var file = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
      if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      var result = new StringBuilder(32768);
      uint length = GetFinalPathNameByHandleW(file, result, (uint)result.Capacity, 0);
      if (length == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
      if (length >= result.Capacity) throw new InvalidOperationException("Fixture path is too long");
      string resolved = result.ToString();
      if (resolved.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
        return @"\\" + resolved.Substring(8);
      return resolved.StartsWith(@"\\?\", StringComparison.Ordinal) ? resolved.Substring(4) : resolved;
    }
  }
}
'@

function Get-OwnedFixtureDirectory([string]$Directory, [string]$Root, [string]$Owner) {
  $item = Get-Item -LiteralPath $Directory
  if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Refusing to inspect processes for an unowned desktop fixture'
  }
  $basePath = [IO.Path]::TrimEndingDirectorySeparator([E2EFixturePath]::Resolve($Root))
  $runPath = [E2EFixturePath]::Resolve($item.FullName)
  $parent = [IO.Path]::GetDirectoryName($runPath)
  if (-not [string]::Equals($parent, $basePath, [StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($runPath) -notlike 'run-?*') {
    throw 'Refusing to inspect processes for an unowned desktop fixture'
  }
  $marker = Get-Item -LiteralPath (Join-Path $runPath '.e2e-owner') -ErrorAction SilentlyContinue
  if (-not $marker -or $marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      [IO.File]::ReadAllText($marker.FullName) -cne $Owner) {
    throw 'Refusing to inspect processes for an unowned desktop fixture'
  }
  $runPath
}
