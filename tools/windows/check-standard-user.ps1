# Runs on the disposable Windows Actions VM. The test account owns a separate source copy and profile.
$ErrorActionPreference = 'Stop'
$homeRoot = Join-Path $env:RUNNER_TEMP 'DROIDEX 标准用户'
$source = Join-Path $homeRoot '应用源码'
New-Item -ItemType Directory -Force -Path $source | Out-Null
$name = 'droidex_' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$password = ConvertTo-SecureString (([guid]::NewGuid().ToString('N')) + 'aA0!') -AsPlainText -Force
$account = New-LocalUser -Name $name -Password $password -Description 'Temporary Windows development fixture'
$users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
if (-not (Get-LocalGroupMember -SID $users | Where-Object SID -eq $account.SID)) {
  Add-LocalGroupMember -SID $users -Member $account
}
$credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
$sid = $account.SID.Value
icacls.exe $homeRoot /grant "*${sid}:(OI)(CI)M" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not authorize the synthetic standard account.' }

robocopy.exe $env:GITHUB_WORKSPACE $source /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP `
  /XD .git node_modules dist windows-evidence (Join-Path $env:GITHUB_WORKSPACE 'sidecar\regression')
if ($LASTEXITCODE -ge 8) { throw "Could not copy source for the standard account ($LASTEXITCODE)." }

$nodePath = Split-Path (Get-Command node.exe).Source
$gitPath = Split-Path (Get-Command git.exe).Source
$hostSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$protectedRoot = Join-Path $env:RUNNER_TEMP 'DROIDEX host credential probe'
New-Item -ItemType Directory -Force -Path $protectedRoot | Out-Null
icacls.exe $protectedRoot /inheritance:r /grant:r "*${hostSid}:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not protect the synthetic host credential.' }
$canary = Join-Path $protectedRoot 'host-secret.txt'
[IO.File]::WriteAllText($canary, [guid]::NewGuid().ToString())

$run = {
  $ErrorActionPreference = 'Stop'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'The source check must run without administrator rights.'
  }
  $env:Path = @($config.nodePath, $config.gitPath, "$env:SystemRoot\System32", $env:SystemRoot) -join ';'
  $env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
  $env:HOME = $env:USERPROFILE
  $env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
  $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
  $env:TEMP = Join-Path $env:LOCALAPPDATA 'droidex-test-temp'
  $env:TMP = $env:TEMP
  New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
  $env:npm_config_cache = Join-Path $env:LOCALAPPDATA 'droidex-test-npm'
  $env:DROIDEX_USER_DATA_DIR = Join-Path $env:LOCALAPPDATA 'droidex-test-profile'
  $env:DROIDEX_DISABLE_USAGE_ANALYTICS = '1'
  $env:GIT_TERMINAL_PROMPT = '0'
  $env:GIT_CONFIG_NOSYSTEM = '1'
  $env:ELECTRON_START_URL = 'http://127.0.0.1:4163'
  try {
    $null = [IO.File]::ReadAllText($config.canary)
    throw 'The standard Windows account could read the host canary.'
  } catch [UnauthorizedAccessException] {
    Write-Output 'Windows denied the standard account access to the host canary.'
  }
  Set-Location $config.source
  npm.cmd ci
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  npm.cmd ci --prefix sidecar
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $npm = Join-Path $config.nodePath 'node_modules\npm\bin\npm-cli.js'
  node.exe tools/windows/check-source-start.mjs $npm $config.appLog
  exit $LASTEXITCODE
}

$transcript = Join-Path $homeRoot 'ordinary-user.log'
$appLog = Join-Path $homeRoot 'electron.log'
$settings = @{
  nodePath = $nodePath
  gitPath = $gitPath
  source = $source
  canary = $canary
  transcript = $transcript
  appLog = $appLog
} | ConvertTo-Json -Compress
$settingsBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($settings))
$bootstrap = '$config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(''' + $settingsBase64 + ''')) | ConvertFrom-Json'
$script = Join-Path $homeRoot 'ordinary-user.ps1'
$body = @(
  $bootstrap
  'Start-Transcript -Path $config.transcript | Out-Null'
  'try {'
  $run.ToString()
  '} catch { Write-Output $_.Exception.Message; exit 1 } finally { Stop-Transcript | Out-Null }'
) -join "`r`n"
[IO.File]::WriteAllText($script, $body, [Text.UTF8Encoding]::new($true))
$started = Get-Date
$child = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -ArgumentList '-NoProfile', '-NonInteractive', '-File', ('"' + $script + '"') `
  -Credential $credential -LoadUserProfile -WorkingDirectory $source -Wait -PassThru
foreach ($log in @($transcript, $appLog)) {
  if (Test-Path $log) { Get-Content $log }
}
if ($child.ExitCode -ne 0) {
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000; StartTime = $started } -ErrorAction SilentlyContinue |
    ForEach-Object {
      $eventData = $_.Properties.Value
      if ($eventData[0] -match '^(node|cmd|esbuild|electron)\.exe$') {
        Write-Output "Windows application fault for $($eventData[0]) in $($eventData[3]), code $($eventData[6])."
      }
    }
  throw "The ordinary-user source check exited with code $($child.ExitCode)."
}
exit 0
