param(
    [Parameter(Mandatory)][string] $Installer,
    [Parameter(Mandatory)][string] $Previous
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $env:EVIDENCE_DIR -Force | Out-Null
$evidence = Join-Path $env:EVIDENCE_DIR 'install.txt'
$product = 'DROIDEX Dev'

function Write-Evidence($Message) {
    $Message | Tee-Object -FilePath $evidence -Append
}

function Invoke-Nsis($Path, $Arguments = '/S') {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -Wait -PassThru
    Write-Evidence "NSIS $([IO.Path]::GetFileName($Path)) exited with code $($process.ExitCode)."
    if ($process.ExitCode -ne 0) { throw "NSIS exited with $($process.ExitCode): $Path" }
}

function Find-Shortcut($Folder) {
    $links = @(Get-ChildItem -LiteralPath $Folder -Recurse -Filter "$product.lnk" -File)
    if ($links.Count -ne 1) { throw "Expected one $product shortcut in $Folder." }
    $shell = New-Object -ComObject WScript.Shell
    [pscustomobject]@{
        Link = $links[0].FullName
        Target = $shell.CreateShortcut($links[0].FullName).TargetPath
    }
}

function Get-UninstallEntries {
    $uninstall = 'Microsoft\Windows\CurrentVersion\Uninstall'
    foreach ($root in @('HKCU:\Software', 'HKLM:\Software', 'HKLM:\Software\WOW6432Node')) {
        $entries = @(Get-ItemProperty -Path "$root\$uninstall\*" -ErrorAction SilentlyContinue |
            Where-Object { ($_.DisplayName, $_.InstallLocation, $_.UninstallString -join ' ') -match 'DROIDEX' })
        foreach ($entry in $entries) {
            $location = $entry.InstallLocation
            if (-not $location) {
                $location = (Get-ItemProperty -LiteralPath "$root\$($entry.PSChildName)" `
                    -Name InstallLocation -ErrorAction SilentlyContinue).InstallLocation
            }
            [pscustomobject]@{
                Root = $root
                Key = "$root\$uninstall\$($entry.PSChildName)"
                DisplayName = $entry.DisplayName
                DisplayVersion = $entry.DisplayVersion
                InstallLocation = $location
                UninstallString = $entry.UninstallString
                QuietUninstallString = $entry.QuietUninstallString
            }
        }
    }
}

function Write-RegistrationEvidence($Entries) {
    foreach ($hive in @('HKCU', 'HKLM')) {
        $found = @($Entries | Where-Object Root -Like "${hive}:*")
        Write-Evidence "$hive DROIDEX entries: $($found.Count)"
        foreach ($entry in $found) {
            Write-Evidence "  $($entry.Key) | DisplayName=$($entry.DisplayName) | DisplayVersion=$($entry.DisplayVersion) | InstallLocation=$($entry.InstallLocation) | UninstallString=$($entry.UninstallString)"
        }
    }
}

function Read-Registration {
    $entries = @(Get-UninstallEntries)
    Write-RegistrationEvidence $entries | Out-Host
    $currentUser = @($entries | Where-Object Root -Like 'HKCU:*')
    if ($entries.Count -ne 1 -or $currentUser.Count -ne 1 -or $currentUser[0].DisplayName -ne $product) {
        throw "Expected one current-user uninstall entry named $product and no machine-wide entry."
    }
    $currentUser[0]
}

function Assert-InstalledFile($Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Missing installed file: $Path" }
}

$testHome = Join-Path $env:RUNNER_TEMP 'droidex-install-home'
$testProfile = Join-Path $testHome 'profile'

function Start-WithIsolatedProfile([scriptblock] $Launch) {
    # NSIS uses the runner's real known folders for registry and shortcut work.
    # ShellExecute starts shortcuts, so let just that launch inherit the app's test profile.
    $saved = @($env:HOME, $env:USERPROFILE, $env:DROIDEX_USER_DATA_DIR)
    try {
        $env:HOME = $testHome
        $env:USERPROFILE = $testHome
        $env:DROIDEX_USER_DATA_DIR = $testProfile
        & $Launch
    } finally {
        $env:HOME, $env:USERPROFILE, $env:DROIDEX_USER_DATA_DIR = $saved
    }
}

function Start-InstalledApp($Exe, $Logs) {
    $stdout = Join-Path $env:EVIDENCE_DIR "$Logs.stdout.log"
    $stderr = Join-Path $env:EVIDENCE_DIR "$Logs.stderr.log"
    Start-WithIsolatedProfile {
        Start-Process -FilePath $Exe -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    }
}

function Wait-ForApp($App, $Logs) {
    $stdout = Join-Path $env:EVIDENCE_DIR "$Logs.stdout.log"
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        if ($App.HasExited) { throw "Installed app exited with $($App.ExitCode) before startup." }
        $App.Refresh()
        $window = $App.MainWindowHandle -ne 0
        $sidecar = Select-String -Path $stdout -Pattern '^SIDECAR_READY \d+$' -Quiet
        if ($window -and $sidecar) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Startup timed out (window=$window, sidecar=$sidecar)."
}

function Close-App($App) {
    if (-not $App.CloseMainWindow() -or -not $App.WaitForExit(60000) -or $App.ExitCode -ne 0) {
        throw 'The installed app did not close cleanly.'
    }
}

function Wait-ForRemoval($InstalledFiles) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $first = $true
    do {
        $leftovers = @($InstalledFiles | Where-Object { Test-Path -LiteralPath $_ })
        $entries = @(Get-UninstallEntries)
        if ($first) {
            Write-Evidence "First post-exit check: $($leftovers.Count) installed files and $($entries.Count) registry entries remain. $($leftovers -join ', ')"
            $first = $false
        }
        if ($leftovers.Count -eq 0 -and $entries.Count -eq 0) {
            Write-Evidence "Removal confirmed $($timer.ElapsedMilliseconds) ms after NSIS returned."
            return
        }
        if ($timer.ElapsedMilliseconds -ge 10000) {
            throw "Uninstall still has $($leftovers.Count) installed files and $($entries.Count) registry entries after $($timer.ElapsedMilliseconds) ms. $($leftovers -join ', ')"
        }
        Start-Sleep -Milliseconds 250
    } while ($true)
}

$app = $null
try {
    Write-Evidence "Source: $(git rev-parse HEAD)"
    Write-Evidence "Windows: $([Environment]::OSVersion.Version)"
    $identity = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    $isAdmin = $identity.IsInRole('Administrator')
    Write-Evidence "Installer check has an administrative token: $isAdmin"
    if ($isAdmin) { throw 'The per-user install must be tested without an administrative token.' }
    $signature = (Get-AuthenticodeSignature -FilePath $Installer).Status
    if ($signature -ne 'NotSigned') { throw "Unexpected installer signature status: $signature" }
    $installerHash = (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Evidence "Installer $([IO.Path]::GetFileName($Installer)): $signature, SHA256 $installerHash"

    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $programs = [Environment]::GetFolderPath('Programs')
    $defaultProfile = Join-Path ([Environment]::GetFolderPath('ApplicationData')) $product
    if (Test-Path -LiteralPath $defaultProfile) { throw 'The runner profile is already in use.' }
    New-Item -ItemType Directory -Path $defaultProfile | Out-Null
    $sentinel = Join-Path $defaultProfile 'synthetic-profile-marker.txt'
    'kept' | Set-Content -LiteralPath $sentinel

    Invoke-Nsis $Previous
    $previousInstall = Read-Registration
    $exe = (Find-Shortcut $programs).Target
    if (-not $exe.StartsWith($env:LOCALAPPDATA + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The app is not installed in the current user folder.'
    }
    $resources = Join-Path (Split-Path $exe) 'resources'
    $asar = Join-Path $resources 'app.asar'
    $previousHash = (Get-FileHash -LiteralPath $asar).Hash

    New-Item -ItemType Directory -Path $testHome | Out-Null
    $app = Start-InstalledApp $exe 'previous'
    Wait-ForApp $app 'previous'
    Close-App $app
    $isolatedSentinel = Join-Path $testProfile 'synthetic-profile-marker.txt'
    'kept' | Set-Content -LiteralPath $isolatedSentinel
    Write-Evidence "Opened the preceding preview $($previousInstall.DisplayVersion)."

    Invoke-Nsis $Installer
    $registered = Read-Registration
    $startLink = Find-Shortcut $programs
    $desktopLink = Find-Shortcut $desktop
    if ($startLink.Target -ne $exe -or $desktopLink.Target -ne $exe) {
        throw 'The upgrade moved the program or changed the shortcut targets.'
    }
    if ($registered.DisplayVersion -eq $previousInstall.DisplayVersion -or
        (Get-FileHash -LiteralPath $asar).Hash -eq $previousHash) {
        throw 'Expected a single uninstall entry and application payload for the new version.'
    }
    foreach ($marker in @($sentinel, $isolatedSentinel)) {
        if ((Get-Content -LiteralPath $marker) -ne 'kept') { throw "Upgrade lost $marker." }
    }
    Write-Evidence "Upgraded in place to $($registered.DisplayVersion) and kept the profile."

    $modules = Join-Path $resources 'app.asar.unpacked/node_modules'
    Assert-InstalledFile (Join-Path $modules 'node-pty/prebuilds/win32-x64/conpty.node')
    Assert-InstalledFile (Join-Path $modules 'node-pty/build/Release/conpty/OpenConsole.exe')
    $canvas = Join-Path $modules '@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node'
    node -e "require(process.argv[1]);" $canvas
    if ($LASTEXITCODE -ne 0) { throw 'The installed Canvas native binding did not load.' }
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

    $app = Start-InstalledApp $exe 'app'
    Wait-ForApp $app 'app'
    Write-Evidence 'Opened the upgraded app window and the sidecar reported ready.'
    foreach ($shortcut in @($startLink.Link, $desktopLink.Link)) {
        $second = Start-WithIsolatedProfile { Start-Process -FilePath $shortcut -PassThru }
        if (-not $second.WaitForExit(15000) -or $second.ExitCode -ne 0) {
            throw "Shortcut did not reuse the same app instance: $shortcut"
        }
        $app.Refresh()
        if ($app.HasExited -or $app.MainWindowHandle -eq 0) { throw 'The original app window closed.' }
    }
    Write-Evidence 'Start menu and desktop shortcuts both reused the existing app instance.'
    Close-App $app

    foreach ($switch in @('--remote-debugging-port=4140', '--remote-debugging-pipe')) {
        $app = Start-WithIsolatedProfile { Start-Process -FilePath $exe -ArgumentList $switch -PassThru }
        if (-not $app.WaitForExit(15000) -or $app.ExitCode -ne 1) {
            throw "The delivery app did not reject $switch."
        }
        Write-Evidence "Rejected $switch."
    }

    $uninstaller = Join-Path (Split-Path $exe) "Uninstall $product.exe"
    if ($registered.QuietUninstallString -ne ('"{0}" /currentuser /S' -f $uninstaller)) {
        throw 'The registered silent uninstall command does not target the per-user installation.'
    }
    Invoke-Nsis $uninstaller '/currentuser /S'
    Wait-ForRemoval @($exe, $uninstaller, $startLink.Link, $desktopLink.Link)
    foreach ($marker in @($sentinel, $isolatedSentinel)) {
        if ((Get-Content -LiteralPath $marker) -ne 'kept') { throw "Uninstall lost $marker." }
    }
    Write-Evidence 'Uninstalled the app and shortcuts and kept the profile.'
    @{
        installer = [IO.Path]::GetFileName($Installer)
        version = $registered.DisplayVersion
        sha256 = $installerHash
        signature = [string]$signature
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:EVIDENCE_DIR 'verified-installer.json')
} catch {
    Write-Evidence "FAILED: $($_.Exception.Message)"
    Write-RegistrationEvidence @(Get-UninstallEntries)
    throw
} finally {
    if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
}
