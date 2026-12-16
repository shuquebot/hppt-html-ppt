# CI smoke test for the bundled app executable. Only stop processes started here.
param([string]$Executable = 'apps/desktop/src-tauri/target/debug/hppt-desktop.exe')
$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath $Executable).Path
$sample = Join-Path $env:RUNNER_TEMP '演示 01.html'
Copy-Item 'skill/hppt/assets/template.html' $sample
$first = Start-Process -FilePath $binary -PassThru
try {
    $deadline = (Get-Date).AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 500
        $first.Refresh()
        if ($first.HasExited) { throw "Player exited during startup ($($first.ExitCode))" }
    } until (($first.MainWindowTitle -eq 'HPPT') -or ((Get-Date) -gt $deadline))
    if ($first.MainWindowTitle -ne 'HPPT') { throw 'HPPT window was not created' }
    $second = Start-Process -FilePath $binary -ArgumentList ('"' + $sample + '"') -PassThru
    try {
        if (-not $second.WaitForExit(15000)) { throw 'Second launch created another persistent process' }
        if ($second.ExitCode -ne 0) { throw "Second launch exited with $($second.ExitCode)" }
        $first.Refresh()
        if ($first.HasExited -or -not $first.Responding) { throw 'Player stopped responding' }
    } finally {
        if (-not $second.HasExited) { $second.Kill() }
    }
} finally {
    if (-not $first.HasExited) { $first.Kill() }
    Remove-Item -LiteralPath $sample
}
