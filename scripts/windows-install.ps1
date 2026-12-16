# Exercise the release installer on a disposable GitHub-hosted runner.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a clean GitHub-hosted runner' }
$root = 'apps/desktop/src-tauri/target'
$packages = @(Get-ChildItem "$root/release/bundle/nsis/*-setup.exe")
if ($packages.Count -ne 1) { throw 'Expected one installer' }
$setup = $packages[0].FullName
$dir = Join-Path $env:RUNNER_TEMP "HPPT-$([guid]::NewGuid())"
function Invoke-Package([string]$File, [string]$Options) {
    $p = Start-Process -FilePath $File -ArgumentList $Options -PassThru
    if (-not $p.WaitForExit(120000)) { throw "Timeout running $File" }
    if ($p.ExitCode -ne 0) { throw "$File exited with $($p.ExitCode)" }
}
Invoke-Package $setup "/S /D=$dir"
$app = Join-Path $dir 'hppt-desktop.exe'
$notice = Join-Path $dir 'HPPT-NOTICES.txt'
if ((Get-FileHash $notice).Hash -ne (Get-FileHash "$root/HPPT-NOTICES.txt").Hash) {
    throw 'Installed notices differ from package input'
}
& "$PSScriptRoot/windows-smoke.ps1" -Executable $app
Invoke-Package (Join-Path $dir 'uninstall.exe') "/S _?=$dir"
if (Test-Path $app) { throw 'Executable still present after uninstall' }
Get-FileHash $setup -Algorithm SHA256 | Format-List
