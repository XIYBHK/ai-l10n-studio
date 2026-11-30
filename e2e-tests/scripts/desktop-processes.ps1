param(
  [Parameter(Mandatory = $true)][string]$Directory,
  [Parameter(Mandatory = $true)][string]$Owner,
  [ValidateSet('probe', 'stop', 'port')][string]$Action,
  [int]$Port
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
$run = (Resolve-Path -LiteralPath $Directory).ProviderPath
if ((Split-Path -Path $run -Parent) -ine $root -or (Split-Path -Path $run -Leaf) -notlike 'run-*' -or
    ([IO.File]::ReadAllText((Join-Path $run '.e2e-owner')) -cne $Owner)) {
  throw 'Refusing to inspect processes for an unowned desktop fixture'
}
$binary = Join-Path $run 'po-translator-gui.exe'
$profile = Join-Path $run 'webview'
$owned = @(Get-CimInstance Win32_Process -Filter "Name = 'po-translator-gui.exe' OR Name = 'msedgewebview2.exe'" | Where-Object {
  $_.ExecutablePath -ieq $binary -or ($_.Name -ieq 'msedgewebview2.exe' -and $_.CommandLine -and
    $_.CommandLine.IndexOf($profile, [StringComparison]::OrdinalIgnoreCase) -ge 0)
})
if ($Action -eq 'stop') {
  foreach ($process in $owned | Sort-Object @{Expression = { $_.ExecutablePath -ine $binary }}) {
    Stop-Process -Id $process.ProcessId -ErrorAction SilentlyContinue
  }
}
if ($Action -eq 'port') {
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port)
  if ($listeners.Count -eq 0 -or @($listeners | Where-Object {
    $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -notin $owned.ProcessId
  }).Count -gt 0) {
    throw 'CDP listener is not confined to the owned loopback WebView2'
  }
}
ConvertTo-Json -InputObject @($owned | Select-Object -ExpandProperty ProcessId) -Compress
