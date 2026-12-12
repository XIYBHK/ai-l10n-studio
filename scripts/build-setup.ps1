param([Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$source = Join-Path $root 'src-tauri\installer'
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$metadata = "$OutputFile.cs"
try {
    Set-Content -LiteralPath $metadata -Encoding utf8BOM -Value "[assembly: System.Reflection.AssemblyVersion(`"$version.0`")]"
    $compilerArgs = @(
        '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001', '/warnaserror',
        "/out:$OutputFile", "/win32icon:$root\src-tauri\icons\icon.ico", "/win32manifest:$source\setup.manifest",
        "/resource:$source\Setup.xaml,Setup.xaml",
        "/resource:$source\strings.tsv,strings.tsv", "/resource:$root\src-tauri\icons\128x128@2x.png,logo.png",
        "/reference:$fx\WPF\WindowsBase.dll", "/reference:$fx\WPF\PresentationCore.dll",
        "/reference:$fx\WPF\PresentationFramework.dll", "/reference:$fx\System.Xaml.dll", "/reference:$fx\System.Windows.Forms.dll",
        "$source\Setup.cs", "$source\MsiProduct.cs", $metadata
    )
    & (Join-Path $fx 'csc.exe') @compilerArgs
    if ($LASTEXITCODE) { throw "Windows setup compilation failed ($LASTEXITCODE)" }
} finally {
    if (Test-Path -LiteralPath $metadata) { Remove-Item -LiteralPath $metadata }
}
