param(
  [Parameter(Mandatory = $true)][string]$Directory,
  [Parameter(Mandatory = $true)][string]$Owner,
  [ValidateSet('probe', 'stop', 'port', 'policy-start', 'policy-stop')][string]$Action,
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
if ($Action -in 'policy-start', 'policy-stop') {
  if ($env:TAURI_DESKTOP_HOSTED_POLICIES -ne '1' -or $env:GITHUB_ACTIONS -ne 'true' -or
      $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $Port -lt 1024 -or $Port -gt 65535) {
    throw 'WebView2 policy is restricted to isolated GitHub-hosted runs'
  }
  $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    'false'
    exit 0
  }
  # Elevated WebView2 ignores browser arguments from the process environment.
  $exeName = Split-Path -Path $binary -Leaf
  $policyRoot = 'SOFTWARE\Policies\Microsoft\Edge\WebView2'
  $registry = [Microsoft.Win32.Registry]::LocalMachine
  $policies = [ordered]@{
    AdditionalBrowserArguments = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1 --disable-background-networking --no-proxy-server"
    UserDataFolder = $profile
  }
  function Remove-OwnedPolicy([string]$Name) {
    $key = $registry.OpenSubKey("$policyRoot\$Name", $true)
    if ($null -eq $key) { throw "Expected temporary WebView2 policy key: $Name" }
    try {
      if ($key.GetValue($exeName) -cne $policies[$Name]) {
        throw "WebView2 policy changed unexpectedly: $Name"
      }
      $key.DeleteValue($exeName)
    } finally {
      $key.Dispose()
    }
  }
  if ($Action -eq 'policy-start') {
    $installed = @()
    try {
      foreach ($name in $policies.Keys) {
        $key = $registry.CreateSubKey("$policyRoot\$name")
        try {
          if ($key.GetValueNames() -contains $exeName) {
            throw "WebView2 already has a $name policy for $exeName"
          }
          $key.SetValue($exeName, $policies[$name], [Microsoft.Win32.RegistryValueKind]::String)
          $installed += $name
        } finally {
          $key.Dispose()
        }
      }
    } catch {
      foreach ($name in $installed) { Remove-OwnedPolicy $name }
      throw
    }
  } else {
    foreach ($name in $policies.Keys) { Remove-OwnedPolicy $name }
  }
  'true'
  exit 0
}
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
