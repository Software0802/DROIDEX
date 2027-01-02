import { powershellCommand } from '../../../electron/windowsPowerShell.cjs';
import type { CommandRunner, ProcessRecord } from './processTree.js';

function runWindowsPowerShell(
  run: CommandRunner,
  script: string,
  signal?: AbortSignal,
  operation?: string,
): Promise<string> {
  const { file, args } = powershellCommand(
    `[Console]::Error.WriteLine('DROIDEX_TIMING_POWERSHELL_READY')\n${script}`,
  );
  return run(file, args, signal, operation);
}

const PROCESS_TABLE = `
[Console]::Error.WriteLine('DROIDEX_TIMING_CIM_START')
$rows = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine,Name | ForEach-Object {
  if ($_.CreationDate) {
    @{
      pid = $_.ProcessId
      ppid = $_.ParentProcessId
      startedAt = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()
      command = $(if ($_.CommandLine) { $_.CommandLine } else { $_.Name })
    }
  }
})
[Console]::Error.WriteLine('DROIDEX_TIMING_CIM_END')
ConvertTo-Json -InputObject $rows -Compress`;

function isProcessRecord(row: unknown): row is ProcessRecord {
  return (
    typeof row === 'object' &&
    row !== null &&
    'pid' in row &&
    typeof row.pid === 'number' &&
    row.pid > 0 &&
    Number.isSafeInteger(row.pid) &&
    'ppid' in row &&
    typeof row.ppid === 'number' &&
    row.ppid >= 0 &&
    Number.isSafeInteger(row.ppid) &&
    'startedAt' in row &&
    typeof row.startedAt === 'number' &&
    Number.isSafeInteger(row.startedAt) &&
    'command' in row &&
    typeof row.command === 'string'
  );
}

export async function listWindowsProcesses(
  run: CommandRunner,
  signal?: AbortSignal,
): Promise<ProcessRecord[]> {
  const rows: unknown = JSON.parse(
    await runWindowsPowerShell(run, PROCESS_TABLE, signal, signal ? 'close-scan' : 'process-table'),
  );
  if (!Array.isArray(rows)) throw new Error('Windows returned an invalid process table.');
  return rows.filter(isProcessRecord);
}

export async function stopWindowsProcess(
  run: CommandRunner,
  pid: number,
  startedAt: number,
): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(startedAt))
    throw new Error('Invalid Windows process identity.');
  // The handle pins this process across the identity check and Kill. Never
  // terminate a process by a PID that could have been reused since discovery.
  await runWindowsPowerShell(
    run,
    `
try { $child = [Diagnostics.Process]::GetProcessById(${String(pid)}) } catch [ArgumentException] { return }
try {
  $null = $child.Handle
  if (!$child.HasExited -and ([DateTimeOffset]$child.StartTime).ToUnixTimeMilliseconds() -eq ${String(startedAt)}) {
    $child.Kill()
  }
} finally { $child.Dispose() }`,
    undefined,
    'stop-process',
  );
}
