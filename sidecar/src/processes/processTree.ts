import { execFile } from 'node:child_process';
import { asError } from '../errors.js';
import { listWindowsProcesses } from './windowsProcessQueries.js';

export interface ProcessRecord {
  pid: number;
  ppid: number;
  startedAt: number;
  command: string;
}

export type CommandRunner = (
  file: string,
  args: string[],
  signal?: AbortSignal,
  operation?: string,
) => Promise<string>;

export const WINDOWS_PROCESS_QUERY_TIMEOUT_MS = 10_000;

// `ps etime` is second-granular; tolerate its rounding, not a new process.
export function sameProcess(
  expected: Pick<ProcessRecord, 'startedAt'>,
  observed: Pick<ProcessRecord, 'startedAt'> | undefined,
): boolean {
  if (!observed) return false;
  return process.platform === 'win32'
    ? expected.startedAt === observed.startedAt
    : Math.abs(expected.startedAt - observed.startedAt) < 2000;
}

export function defaultCommandRunner(
  file: string,
  args: string[],
  signal?: AbortSignal,
  operation?: string,
): Promise<string> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        maxBuffer: 8 * 1024 * 1024,
        timeout: process.platform === 'win32' ? WINDOWS_PROCESS_QUERY_TIMEOUT_MS : 1000,
        killSignal: 'SIGKILL',
        windowsHide: true,
        signal,
      },
      (error, stdout) => {
        if (process.platform === 'win32' && error?.killed)
          reject(new Error('Windows process discovery timed out.'));
        else if (error) reject(asError(error));
        else resolve(stdout);
      },
    );
    if (process.platform === 'win32') {
      let pending = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        pending += chunk.toString();
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (/^DROIDEX_TIMING_(POWERSHELL_READY|CIM_START|CIM_END)$/.test(line)) {
            console.info(
              `[windows-command] ${operation ?? 'process-command'} ${line} elapsedMs=${String(Math.round(performance.now() - started))}`,
            );
          }
        }
      });
      child.once('close', (code, exitSignal) => {
        console.info(
          `[windows-command] ${operation ?? 'process-command'} durationMs=${String(Math.round(performance.now() - started))} code=${String(code)} signal=${exitSignal ?? 'null'} killed=${String(child.killed)}`,
        );
      });
    }
  });
}

// `lsof` can hang on a network mount that went away. It gives up on one by itself after 15 seconds.
const TOLERANT_TIMEOUT_MS = 30_000;

// `lsof` exits 1 both when nothing is listening and when it prints a warning
// alongside perfectly good output, so stdout is authoritative whenever it is
// non-empty. Exit 1 without diagnostics is the normal no-listeners result.
export function tolerantCommandRunner(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const options = {
      maxBuffer: 8 * 1024 * 1024,
      timeout: TOLERANT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    } as const;
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error?.killed) reject(asError(error));
      else if (stdout) resolve(stdout);
      else if (error?.code === 1 && !stderr.trim()) resolve('');
      else if (error) reject(asError(error));
      else resolve('');
    });
  });
}

// `ps` prints elapsed time as `[[dd-]hh:]mm:ss` (e.g. `05:12`, `21:12:36`,
// `2-03:04:05`). Returns null when `text` does not match that shape.
export function parseElapsedSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
  if (!match) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

// `ps -axo pid=,ppid=,etime=,command=`: pid, ppid, elapsed time (`etime`,
// portable to both macOS and Linux — `etimes` is Linux-only), then the rest
// of the line is the command with its arguments.
export function parsePsTable(stdout: string, now: number): ProcessRecord[] {
  const rows: ProcessRecord[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const elapsedSeconds = parseElapsedSeconds(match[3]);
    if (elapsedSeconds === null) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      startedAt: now - elapsedSeconds * 1000,
      command: match[4].trim(),
    });
  }
  return rows;
}

export function descendantsOf(
  table: readonly ProcessRecord[],
  roots: Iterable<number>,
): ProcessRecord[] {
  const byParent = new Map<number, ProcessRecord[]>();
  const windows = process.platform === 'win32';
  const byPid = windows ? new Map(table.map((row) => [row.pid, row])) : undefined;
  for (const row of table) {
    // Windows keeps an exited parent's PID in the child's record. Its original
    // parent had to exist when the child started.
    const parent = byPid?.get(row.ppid);
    if (windows && (!parent || parent.startedAt > row.startedAt)) continue;
    const siblings = byParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else byParent.set(row.ppid, [row]);
  }
  const out: ProcessRecord[] = [];
  const queue = Array.from(roots);
  const visited = windows ? new Set<number>() : undefined;
  while (queue.length > 0) {
    const parent = queue[queue.length - 1];
    queue.pop();
    for (const child of byParent.get(parent) ?? []) {
      if (visited?.has(child.pid)) continue;
      visited?.add(child.pid);
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

export async function listProcesses(
  run: CommandRunner,
  now: () => number,
  signal?: AbortSignal,
): Promise<ProcessRecord[]> {
  if (process.platform === 'win32') return listWindowsProcesses(run, signal);
  const stdout = await run('ps', ['-axo', 'pid=,ppid=,etime=,command='], signal);
  return parsePsTable(stdout, now());
}
