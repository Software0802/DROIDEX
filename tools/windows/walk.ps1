param([Parameter(Mandatory)][string] $Installer)

$ErrorActionPreference = 'Stop'
$env:EVIDENCE_DIR = Join-Path $env:EVIDENCE_DIR 'walk'
New-Item -ItemType Directory -Path $env:EVIDENCE_DIR -Force | Out-Null

$install = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru
if (-not $install.WaitForExit(120000) -or $install.ExitCode -ne 0) {
    throw 'The walkthrough installer failed.'
}
$programs = [Environment]::GetFolderPath('Programs')
$link = @(Get-ChildItem -LiteralPath $programs -Recurse -Filter 'DROIDEX Dev.lnk' -File)
if ($link.Count -ne 1) { throw 'Expected one Start menu shortcut.' }
$shell = New-Object -ComObject WScript.Shell
$exe = $shell.CreateShortcut($link[0].FullName).TargetPath

# Playwright uses the Chromium that ships in the test package, via loopback CDP.
$env:DROIDEX_WALK_PORT = '4141'
$env:DROIDEX_WINDOWS_CODEX_OFFLINE = '1'
$env:SHELL = ''
$failed = @()
foreach ($percent in @(125, 150)) {
    $env:DROIDEX_WALK_PERCENT = "$percent"
    $env:HOME = Join-Path $env:RUNNER_TEMP "droidex-walk-$percent"
    $env:USERPROFILE = $env:HOME
    $env:DROIDEX_USER_DATA_DIR = Join-Path $env:HOME '中文'
    $env:DROIDEX_WINDOWS_CODEX_HOME = Join-Path $env:HOME 'Codex'
    $env:DROIDEX_WALK_WORKSPACE = Join-Path $env:HOME 'Workspace'
    New-Item -ItemType Directory -Path $env:HOME | Out-Null
    $env:CODEX_PATH = node tools/windows/walk-codex.mjs $env:DROIDEX_WINDOWS_CODEX_HOME $env:DROIDEX_WALK_WORKSPACE
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $env:CODEX_PATH -PathType Leaf)) {
        throw 'Could not prepare the synthetic Codex launcher.'
    }
    $scale = if ($percent -eq 125) { '1.25' } else { '1.50' }
    $stdout = Join-Path $env:EVIDENCE_DIR "$percent-app.stdout.log"
    $stderr = Join-Path $env:EVIDENCE_DIR "$percent-app.stderr.log"
    $app = Start-Process -FilePath $exe -ArgumentList "--force-device-scale-factor=$scale", '--lang=zh-CN' `
        -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    try {
        & ./node_modules/.bin/playwright.cmd test --config tools/windows/installed.config.mjs installed.spec.mjs
        if ($LASTEXITCODE -ne 0) { $failed += "$percent% walkthrough" }
    } finally {
        $codexLog = Join-Path $env:DROIDEX_WINDOWS_CODEX_HOME 'walk-codex.jsonl'
        if (Test-Path -LiteralPath $codexLog) {
            Copy-Item -LiteralPath $codexLog -Destination (Join-Path $env:EVIDENCE_DIR "$percent-codex.log")
        }
        if (-not $app.HasExited) {
            $app.Refresh()
            if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(60000)) {
                Stop-Process -Id $app.Id -Force
                $failed += "$percent% close"
            }
        }
    }
}

# An isolated profile may not change what Windows starts, so this opens the
# disposable runner's own.
Remove-Item Env:DROIDEX_USER_DATA_DIR
$env:DROIDEX_WALK_EXE = $exe
Start-Process -FilePath $exe
try {
    & ./node_modules/.bin/playwright.cmd test --config tools/windows/installed.config.mjs login.spec.mjs
    if ($LASTEXITCODE -ne 0) { $failed += 'start at login' }
} finally {
    Get-Process 'DROIDEX Dev' -ErrorAction SilentlyContinue | Stop-Process -Force
}
if ($failed.Count -ne 0) { throw ($failed -join ', ') }
