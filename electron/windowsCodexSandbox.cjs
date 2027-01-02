const { execFileSync } = require('node:child_process');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { isAbsolute, join, relative, sep } = require('node:path');
const { powershellCommand } = require('./windowsPowerShell.cjs');

// A native AppContainer owns the agent and every process it starts. The job
// closes with the trusted launcher, including if Electron is stopped abruptly.
const LAUNCHER = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public static class DroidexCodex {
  private const string Profile = "DROIDEX.Codex";
  private static readonly IntPtr SecurityCapabilities = new IntPtr(0x20009);
  private static readonly IntPtr HandleList = new IntPtr(0x20002);

  [StructLayout(LayoutKind.Sequential)]
  private struct Startup {
    public int Size;
    public IntPtr Reserved, Desktop, Title;
    public int X, Y, XSize, YSize, Columns, Rows, Fill, Flags;
    public short Show, ReservedSize;
    public IntPtr ReservedBytes, Input, Output, Error, Attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct ProcessInfo {
    public IntPtr Process, Thread;
    public int Pid, Tid;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Capabilities {
    public IntPtr AppContainerSid, Sids;
    public int Count, Reserved;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct SidAndAttributes {
    public IntPtr Sid;
    public int Attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct JobLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
  private static extern int CreateAppContainerProfile(string name, string display, string description,
    IntPtr capabilities, uint count, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
  private static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("advapi32.dll")]
  private static extern IntPtr FreeSid(IntPtr sid);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags,
    ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, IntPtr name,
    IntPtr value, IntPtr size, IntPtr previous, IntPtr sizeReturned);
  [DllImport("kernel32.dll")]
  private static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")]
  private static extern bool TerminateProcess(IntPtr process, int code);
  [DllImport("kernel32.dll")]
  private static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")]
  private static extern IntPtr GetStdHandle(int index);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target,
    out IntPtr copy, int access, bool inherit, int options);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CreateProcess(string app, StringBuilder command,
    IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, int flags,
    IntPtr environment, string directory, ref Startup startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")]
  private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")]
  private static extern uint SetErrorMode(uint mode);

  private static void Check(bool success, string operation) {
    if (success) return;
    var failure = new Win32Exception(Marshal.GetLastWin32Error());
    throw new InvalidOperationException(operation + " (" + failure.NativeErrorCode + "): " + failure.Message);
  }

  private static IntPtr OpenProfile() {
    IntPtr sid;
    int result = CreateAppContainerProfile(Profile, "DROIDEX Codex", "DROIDEX Codex isolation",
      IntPtr.Zero, 0, out sid);
    if (result == unchecked((int)0x800700B7))
      result = DeriveAppContainerSidFromAppContainerName(Profile, out sid);
    if (result != 0) Marshal.ThrowExceptionForHR(result);
    return sid;
  }

  public static string ProfileSid() {
    IntPtr sid = OpenProfile();
    try { return new SecurityIdentifier(sid).Value; }
    finally { FreeSid(sid); }
  }

  public static int Main(string[] args) {
    try {
      var encoded = Environment.GetEnvironmentVariable("DROIDEX_CODEX_CHILD_ENV");
      var env = Encoding.Unicode.GetString(Convert.FromBase64String(encoded));
      return Run(args[0], args[1], args[2], env, args[3] == "online",
        Environment.GetEnvironmentVariable("DROIDEX_CODEX_LAUNCH_DIAGNOSTICS") == "1");
    } catch (Exception error) {
      Console.Error.WriteLine(error.GetBaseException().Message);
      return 1;
    }
  }

  private static IntPtr Argument<T>(T value) where T : struct {
    IntPtr buffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(T)));
    Marshal.StructureToPtr(value, buffer, false);
    return buffer;
  }

  private static void Attribute(IntPtr list, IntPtr kind, IntPtr value, int size) {
    Check(UpdateProcThreadAttribute(list, 0, kind, value, new IntPtr(size), IntPtr.Zero,
      IntPtr.Zero), "Could not set a Codex sandbox attribute");
  }

  private static IntPtr CopyStandardHandle(int number) {
    IntPtr copy;
    IntPtr self = GetCurrentProcess();
    Check(DuplicateHandle(self, GetStdHandle(number), self, out copy, 0, true, 2),
      "Could not connect a Codex standard stream");
    return copy;
  }

  public static int Run(string app, string command, string cwd, string environment, bool internet, bool inspect) {
    if (inspect) Console.Error.WriteLine("Opening the AppContainer profile.");
    IntPtr profile = OpenProfile();
    IntPtr attributes = IntPtr.Zero, sids = IntPtr.Zero, internetSid = IntPtr.Zero;
    IntPtr capability = IntPtr.Zero, handles = IntPtr.Zero, env = IntPtr.Zero;
    IntPtr job = IntPtr.Zero;
    Startup startup = new Startup();
    ProcessInfo child = new ProcessInfo();
    bool initialized = false;
    bool assigned = false;
    try {
      job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
      Check(job != IntPtr.Zero, "Could not create the Codex job");
      var limits = new JobLimits { Flags = 0x2000 };
      Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits))),
        "Could not limit the Codex job");

      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
      attributes = Marshal.AllocHGlobal(size);
      Check(InitializeProcThreadAttributeList(attributes, 2, 0, ref size),
        "Could not initialize the Codex sandbox");
      initialized = true;

      if (internet) {
        var sid = new SecurityIdentifier("S-1-15-3-1");
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        internetSid = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, internetSid, bytes.Length);
        sids = Argument(new SidAndAttributes { Sid = internetSid, Attributes = 4 });
      }
      capability = Argument(new Capabilities { AppContainerSid = profile, Sids = sids, Count = internet ? 1 : 0 });
      Attribute(attributes, SecurityCapabilities, capability, Marshal.SizeOf(typeof(Capabilities)));

      startup.Size = Marshal.SizeOf(typeof(Startup));
      startup.Flags = 0x100;
      startup.Input = CopyStandardHandle(-10);
      startup.Output = CopyStandardHandle(-11);
      startup.Error = CopyStandardHandle(-12);
      startup.Attributes = attributes;
      handles = Marshal.AllocHGlobal(IntPtr.Size * 3);
      Marshal.WriteIntPtr(handles, 0, startup.Input);
      Marshal.WriteIntPtr(handles, IntPtr.Size, startup.Output);
      Marshal.WriteIntPtr(handles, IntPtr.Size * 2, startup.Error);
      Attribute(attributes, HandleList, handles, IntPtr.Size * 3);
      env = Marshal.StringToHGlobalUni(environment);
      // The launcher is noninteractive. A loader failure must exit, not show a dialog.
      SetErrorMode(0x8003);
      if (inspect) Console.Error.WriteLine("Creating the isolated process suspended.");
      Check(CreateProcess(app, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true,
        0x08080404, env, cwd, ref startup, out child), "Could not create the Codex AppContainer process");
      assigned = AssignProcessToJobObject(job, child.Process);
      Check(assigned, "Could not attach the suspended Codex process to its job");
      if (inspect) Console.Error.WriteLine("Resuming the isolated process in its job.");
      Check(ResumeThread(child.Thread) != uint.MaxValue, "Could not resume the Codex process");
      Check(WaitForSingleObject(child.Process, uint.MaxValue) == 0, "Could not wait for Codex");
      int code;
      Check(GetExitCodeProcess(child.Process, out code), "Could not get the Codex exit code");
      return code;
    } finally {
      if (!assigned && child.Process != IntPtr.Zero) TerminateProcess(child.Process, 1);
      foreach (var handle in new[] { job, child.Process, child.Thread, startup.Input, startup.Output, startup.Error })
        if (handle != IntPtr.Zero) CloseHandle(handle);
      if (initialized) DeleteProcThreadAttributeList(attributes);
      foreach (var buffer in new[] { env, attributes, capability, sids, internetSid, handles })
        Marshal.FreeHGlobal(buffer);
      FreeSid(profile);
    }
  }
}
`;

const SYSTEM_ENV = new Set([
  'COMSPEC',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PATH',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'WINDIR',
]);
const HOST_PROFILE_ENV = new Set([
  'APPDATA',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'PUBLIC',
  'TEMP',
  'TMP',
  'USERDOMAIN',
  'USERNAME',
  'USERPROFILE',
  'DROIDEX_CODEX_LAUNCH_DIAGNOSTICS',
]);

/** @type {string | undefined} */
let compiledLauncher;

function appContainerProfileCommand() {
  return powershellCommand(
    `Add-Type -TypeDefinition @'\n${LAUNCHER}\n'@\n[DroidexCodex]::ProfileSid()`,
  );
}

/** @param {string} hostProfile */
function prepareLauncher(hostProfile) {
  if (compiledLauncher) return compiledLauncher;
  const directory = mkdtempSync(join(hostProfile, 'codex-launcher-'));
  const command = join(directory, 'launcher.exe');
  const compile = powershellCommand(`
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
$folder = [IO.Path]::GetDirectoryName($env:DROIDEX_CODEX_NATIVE_OUTPUT)
$acl = [IO.Directory]::GetAccessControl($folder)
$acl.SetAccessRuleProtection($true, $false)
$caller = [Security.Principal.WindowsIdentity]::GetCurrent().User
$grant = [Security.AccessControl.FileSystemAccessRule]::new($caller, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
$acl.SetAccessRule($grant)
[IO.Directory]::SetAccessControl($folder, $acl)
Add-Type -OutputAssembly $env:DROIDEX_CODEX_NATIVE_OUTPUT -OutputType ConsoleApplication -TypeDefinition @'
${LAUNCHER}
'@`);
  try {
    execFileSync(compile.file, compile.args, {
      env: { ...process.env, DROIDEX_CODEX_NATIVE_OUTPUT: command },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    rmSync(directory, { force: true, recursive: true });
    if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string') {
      throw new Error(`Could not compile the Windows Codex launcher. ${error.stderr.trim()}`);
    }
    throw error;
  }
  compiledLauncher = command;
  process.once('exit', () => {
    try {
      rmSync(directory, { force: true, recursive: true });
    } catch {
      // Windows may still hold the executable open while a child exits.
    }
  });
  return command;
}

/** @param {string} value */
function quoteArgument(value) {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/g, '$&$&')}"`;
}

/**
 * @param {string} root
 * @param {string} candidate
 */
function containsPath(root, candidate) {
  const inside = relative(root, candidate);
  return !isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`);
}

/**
 * @param {{ command: string, args: string[] }} invocation
 * @param {string} [cwd]
 * @param {string} [codexHome] A home of its own inside the configured one, where the AppContainer has access.
 */
function sandboxedCodexCommand(invocation, cwd, codexHome) {
  const configuredHome = process.env.DROIDEX_WINDOWS_CODEX_HOME;
  if (!configuredHome || !isAbsolute(configuredHome))
    throw new Error(
      'Configure a dedicated Windows Codex home and grant the DROIDEX.Codex AppContainer access.',
    );
  const home = realpathSync.native(configuredHome);
  const configuredProfile = process.env.DROIDEX_USER_DATA_DIR;
  if (!configuredProfile || !isAbsolute(configuredProfile)) {
    throw new Error('Windows Codex requires a separate DROIDEX profile.');
  }
  const hostProfile = realpathSync.native(configuredProfile);
  if (containsPath(home, hostProfile) || containsPath(hostProfile, home)) {
    throw new Error('The Windows Codex home must be separate from the DROIDEX profile.');
  }
  const ownHome = codexHome === undefined ? home : realpathSync.native(codexHome);
  if (!containsPath(home, ownHome)) {
    throw new Error('A Windows Codex session can only use a home inside the configured one.');
  }
  const directory = cwd === undefined ? home : realpathSync.native(cwd);
  if (containsPath(directory, hostProfile) || containsPath(hostProfile, directory)) {
    throw new Error('The Windows Codex workspace must be separate from the DROIDEX profile.');
  }
  const app = invocation.command;
  if (!isAbsolute(app)) throw new Error('Windows Codex launchers must use an absolute path.');
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData || !isAbsolute(localAppData)) {
    throw new Error(
      'Windows Codex requires the Windows Local AppData path for AppContainer setup.',
    );
  }
  const command = [app, ...invocation.args].map(quoteArgument).join(' ');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => value !== undefined && SYSTEM_ENV.has(key.toUpperCase()),
    ),
  );
  const temp = join(home, 'tmp');
  // Windows uses this path to initialize and redirect the AppContainer's Local AppData.
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: ownHome,
    LOCALAPPDATA: localAppData,
    TEMP: temp,
    TMP: temp,
  });
  const environment =
    Object.entries(env)
      .sort(([left], [right]) => left.toUpperCase().localeCompare(right.toUpperCase()))
      .map(([key, value]) => `${key}=${value}`)
      .join('\0') + '\0';
  return {
    command: prepareLauncher(hostProfile),
    args: [
      app,
      command,
      directory,
      process.env.DROIDEX_WINDOWS_CODEX_OFFLINE === '1' ? 'offline' : 'online',
    ],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key, value]) => {
          const name = key.toUpperCase();
          return value !== undefined && (SYSTEM_ENV.has(name) || HOST_PROFILE_ENV.has(name));
        }),
      ),
      DROIDEX_CODEX_CHILD_ENV: Buffer.from(environment, 'utf16le').toString('base64'),
    },
  };
}

module.exports = { appContainerProfileCommand, sandboxedCodexCommand };
