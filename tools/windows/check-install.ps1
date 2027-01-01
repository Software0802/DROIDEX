param([Parameter(Mandatory)][string] $Installer)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $env:EVIDENCE_DIR -Force | Out-Null
$evidence = Join-Path $env:EVIDENCE_DIR 'install.txt'
$product = 'DROIDEX Dev'

function Write-Evidence($Message) {
    $Message | Tee-Object -FilePath $evidence -Append
}

function Invoke-Installer($Path) {
    $process = Start-Process -FilePath $Path -ArgumentList '/S' -PassThru
    if (-not $process.WaitForExit(120000)) { throw 'Installer timed out.' }
    if ($process.ExitCode -ne 0) { throw "Installer exited with $($process.ExitCode)." }
}

function Find-Shortcut($Folder) {
    $links = @(Get-ChildItem -LiteralPath $Folder -Recurse -Filter "$product.lnk" -File)
    if ($links.Count -ne 1) { throw "Expected one $product shortcut in $Folder." }
    $shell = New-Object -ComObject WScript.Shell
    $shell.CreateShortcut($links[0].FullName).TargetPath
}

function Assert-InstalledFile($Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Missing installed file: $Path" }
}

$app = $null
try {
    Write-Evidence "Source: $(git rev-parse HEAD)"
    Write-Evidence "Windows: $([Environment]::OSVersion.Version)"
    $signature = (Get-AuthenticodeSignature -FilePath $Installer).Status
    if ($signature -ne 'NotSigned') { throw "Unexpected installer signature status: $signature" }
    Write-Evidence "Installer $([IO.Path]::GetFileName($Installer)): $signature, SHA256 $((Get-FileHash -LiteralPath $Installer).Hash)"

    Invoke-Installer $Installer
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $programs = [Environment]::GetFolderPath('Programs')
    $exe = Find-Shortcut $programs
    if ((Find-Shortcut $desktop) -ne $exe) { throw 'The shortcuts target different executables.' }
    if (-not $exe.StartsWith($env:LOCALAPPDATA + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The app is not installed in the current user folder.'
    }
    Assert-InstalledFile $exe
    $registered = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
        Where-Object DisplayName -eq $product)
    if ($registered.Count -ne 1) { throw 'Expected one current-user uninstall entry.' }
    Write-Evidence 'Installed per user and found the Start menu, desktop and uninstall entries.'

    $resources = Join-Path (Split-Path $exe) 'resources'
    $modules = Join-Path $resources 'app.asar.unpacked/node_modules'
    Assert-InstalledFile (Join-Path $modules 'node-pty/prebuilds/win32-x64/conpty.node')
    Assert-InstalledFile (Join-Path $modules 'node-pty/build/Release/conpty/OpenConsole.exe')
    Assert-InstalledFile (Join-Path $modules '@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node')
    Assert-InstalledFile (Join-Path $resources 'sidecar/dist/sidecar.mjs')
    foreach ($path in @('app-update.yml', 'agent-desktop', 'simulator-engine')) {
        if (Test-Path (Join-Path $resources $path)) { throw "Unexpected resource: $path" }
    }
    $runtime = Join-Path $resources 'sidecar/canvas-runtime'
    $env:DROIDEX_CI_CANVAS_RUNTIME = $runtime
    node --input-type=module -e "import { verifyCanvasRuntime } from './tools/verifyCanvasRuntime.mjs'; verifyCanvasRuntime(process.env.DROIDEX_CI_CANVAS_RUNTIME, 'x64', 'win32');"
    if ($LASTEXITCODE -ne 0) { throw 'Installed Canvas runtime verification failed.' }
    $esbuild = Join-Path $runtime 'node_modules/@esbuild/win32-x64/esbuild.exe'
    $version = & $esbuild --version
    if ($LASTEXITCODE -ne 0 -or -not $version) { throw 'Installed esbuild did not run.' }
    Write-Evidence "Installed sidecar, Canvas runtime (esbuild $version), Canvas binding and ConPTY files verified."

    $env:HOME = Join-Path $env:RUNNER_TEMP 'droidex-install-home'
    $env:USERPROFILE = $env:HOME
    $env:DROIDEX_USER_DATA_DIR = Join-Path $env:HOME 'profile'
    New-Item -ItemType Directory -Path $env:HOME | Out-Null
    $stdout = Join-Path $env:EVIDENCE_DIR 'app.stdout.log'
    $stderr = Join-Path $env:EVIDENCE_DIR 'app.stderr.log'
    $app = Start-Process -FilePath $exe -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        if ($app.HasExited) { throw "Installed app exited with $($app.ExitCode) before startup." }
        $app.Refresh()
        $window = $app.MainWindowHandle -ne 0
        $sidecar = Select-String -Path $stdout -Pattern '^SIDECAR_READY \d+$' -Quiet
        if ($window -and $sidecar) { break }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $window -or -not $sidecar) { throw "Startup timed out (window=$window, sidecar=$sidecar)." }
    Write-Evidence 'Opened the installed app window and the sidecar reported ready.'
    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(60000) -or $app.ExitCode -ne 0) {
        throw 'The installed app did not close cleanly.'
    }
    Write-Evidence 'Closed the installed app.'

    foreach ($switch in @('--remote-debugging-port=4140', '--remote-debugging-pipe')) {
        $app = Start-Process -FilePath $exe -ArgumentList $switch -PassThru
        if (-not $app.WaitForExit(15000) -or $app.ExitCode -ne 1) {
            throw "The delivery app did not reject $switch."
        }
        Write-Evidence "Rejected $switch."
    }
} catch {
    Write-Evidence "FAILED: $($_.Exception.Message)"
    throw
} finally {
    if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
}
