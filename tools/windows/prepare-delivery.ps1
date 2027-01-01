$ErrorActionPreference = 'Stop'

$verified = Get-Content -LiteralPath (Join-Path $env:EVIDENCE_DIR 'verified-installer.json') -Raw |
    ConvertFrom-Json
$installers = @(Get-ChildItem -LiteralPath 'release' -File -Filter 'DROIDEX-Dev-*-x64-Setup.exe')
if ($installers.Count -ne 1 -or $installers[0].Name -cne $verified.installer -or
    $installers[0].Name -like '*TEST-ONLY*') {
    throw 'Expected the one delivery installer that passed the install checks.'
}
$installer = $installers[0]
$hash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ($hash -cne $verified.sha256 -or $verified.signature -ne 'NotSigned') {
    throw 'The delivery installer does not match the verified unsigned file.'
}

# NSIS stores the app as a 7z member. Inspect the actual installer, including
# its supporting files and the application archive, using the runner's 7-Zip.
$sevenZip = Join-Path $env:ProgramFiles '7-Zip/7z.exe'
$audit = Join-Path $env:RUNNER_TEMP 'droidex-delivery-audit'
$container = Join-Path $audit 'installer'
$application = Join-Path $audit 'application'
& $sevenZip x $installer.FullName "-o$container" -y -bso0 -bse0 -bsp0
if ($LASTEXITCODE -ne 0) { throw '7-Zip could not inspect the Windows installer.' }
$appArchives = @(
    (Join-Path $container 'app-64.7z'),
    (Join-Path $container '$PLUGINSDIR/app-64.7z')
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
if (@($appArchives).Count -ne 1) { throw 'Expected one embedded Windows x64 application archive.' }
$appArchive = @($appArchives)[0]
& $sevenZip x $appArchive "-o$application" -y -bso0 -bse0 -bsp0
if ($LASTEXITCODE -ne 0) { throw '7-Zip could not inspect the application archive.' }
node tools/windows/audit-payload.mjs $container $application $appArchive
if ($LASTEXITCODE -ne 0) { throw 'The installer did not pass the payload audit.' }

$sha = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $sha -notmatch '^[0-9a-f]{40}$') { throw 'Missing source commit.' }
"$hash  $($installer.Name)" | Set-Content -LiteralPath 'release/SHA256SUMS' -Encoding ascii
[ordered]@{
    repository = $env:GITHUB_REPOSITORY
    commit = $sha
    run = $env:GITHUB_RUN_ID
    attempt = $env:GITHUB_RUN_ATTEMPT
    runner = 'windows-2025'
    architecture = 'x64'
    version = $verified.version
    signature = $verified.signature
    bytes = $installer.Length
} | ConvertTo-Json | Set-Content -LiteralPath 'release/build.json' -Encoding utf8
"installer=release/$($installer.Name)" | Add-Content -LiteralPath $env:GITHUB_OUTPUT -Encoding utf8
"$($installer.Name) SHA-256: $hash" | Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Encoding utf8
