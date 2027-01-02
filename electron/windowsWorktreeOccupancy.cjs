const { execFile } = require('node:child_process');
const { realpath } = require('node:fs/promises');
const { isAbsolute } = require('node:path');
const { promisify } = require('node:util');
const { powershellCommand } = require('./windowsPowerShell.cjs');

const execFileAsync = promisify(execFile);

// A Windows process keeps its working directory open. Query directory and
// file handles together, including handles held by an external terminal.
const OCCUPANCY_PROBE = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class WorktreeUse {
  private const uint ReadAttributes = 0x80;
  private const uint ShareReadWriteDelete = 7;
  private const uint OpenExisting = 3;
  private const uint OpenDirectoryOrReparsePoint = 0x02200000;
  private const int FileProcessIdsUsingFileInformation = 47;
  private const int BufferSize = 65536;

  [StructLayout(LayoutKind.Sequential)]
  private struct IoStatusBlock {
    public IntPtr Status;
    public UIntPtr Information;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFile(string path, uint access, uint share,
    IntPtr security, uint disposition, uint flags, IntPtr template);

  [DllImport("ntdll.dll")]
  private static extern int NtQueryInformationFile(SafeFileHandle file, out IoStatusBlock status,
    IntPtr result, int length, int informationClass);

  public static long Find(string root) {
    int probePid;
    using (Process self = Process.GetCurrentProcess()) probePid = self.Id;
    IntPtr buffer = Marshal.AllocHGlobal(BufferSize);
    try { return FindIn(root, buffer, probePid); }
    finally { Marshal.FreeHGlobal(buffer); }
  }

  private static long FindIn(string path, IntPtr buffer, int probePid) {
    var attributes = File.GetAttributes(path);
    using (var file = CreateFile(path, ReadAttributes, ShareReadWriteDelete, IntPtr.Zero,
        OpenExisting, OpenDirectoryOrReparsePoint, IntPtr.Zero)) {
      if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      IoStatusBlock io;
      int status = NtQueryInformationFile(file, out io, buffer, BufferSize,
        FileProcessIdsUsingFileInformation);
      if (status != 0) throw new IOException("Could not query Windows file use (0x" + status.ToString("X8") + ").");
      int count = Marshal.ReadInt32(buffer);
      if (count < 0 || count >= BufferSize / IntPtr.Size)
        throw new IOException("Invalid Windows file-use count.");
      for (int index = 0; index < count; index++) {
        long pid = Marshal.ReadIntPtr(buffer, (index + 1) * IntPtr.Size).ToInt64();
        if (pid > 0 && pid != probePid) return pid;
      }
    }
    if ((attributes & FileAttributes.Directory) != 0 &&
        (attributes & FileAttributes.ReparsePoint) == 0) {
      foreach (string child in Directory.EnumerateFileSystemEntries(path)) {
        long pid = FindIn(child, buffer, probePid);
        if (pid != 0) return pid;
      }
    }
    return 0;
  }
}
'@
`;

/**
 * The first occupying process, or null for an idle tree. Failure leaves use unknown.
 * @param {string} root
 * @returns {Promise<number | null>}
 */
async function windowsWorktreeOccupant(root) {
  try {
    return await probeWorktreeOccupant(root);
  } catch {
    throw new Error('Could not confirm whether the worktree is in use. The worktree was kept.');
  }
}

async function probeWorktreeOccupant(root) {
  if (!isAbsolute(root)) throw new Error('Windows worktree paths must be absolute.');
  const path = Buffer.from(await realpath(root), 'utf16le').toString('base64');
  const { file, args } = powershellCommand(
    `${OCCUPANCY_PROBE}\n[WorktreeUse]::Find([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${path}')))`,
  );
  let stdout;
  const started = performance.now();
  try {
    ({ stdout } = await execFileAsync(file, args, { timeout: 4_000, windowsHide: true }));
    console.info(
      `[windows-command] worktree-occupancy durationMs=${Math.round(performance.now() - started)} code=0 signal=null killed=false`,
    );
  } catch (error) {
    console.warn(
      `[windows-command] worktree-occupancy durationMs=${Math.round(performance.now() - started)} code=${error.code ?? 'null'} signal=${error.signal ?? 'null'} killed=${error.killed ?? false}`,
    );
    throw error;
  }
  const result = stdout.trim();
  if (!/^\d+$/.test(result)) throw new Error('Windows returned invalid worktree occupancy.');
  const pid = Number(result);
  if (!Number.isSafeInteger(pid)) throw new Error('Windows returned an invalid occupant PID.');
  return pid === 0 ? null : pid;
}

module.exports = { windowsWorktreeOccupant };
