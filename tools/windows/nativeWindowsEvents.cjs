// Gives a real Electron app on Windows the messages Windows itself sends, so a
// check sees what Electron makes of them without locking, suspending or signing
// out the machine it runs on.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { powershellCommand } = require('../../electron/windowsPowerShell.cjs');

const run = promisify(execFile);

async function powershell(script) {
  const { file, args } = powershellCommand(script);
  const { stdout } = await run(file, args, { timeout: 30_000, windowsHide: true });
  return stdout.trim();
}

const WM_QUERYENDSESSION = 0x11;
const WM_ENDSESSION = 0x16;
const WM_POWERBROADCAST = 0x218;
const WM_WTSSESSION_CHANGE = 0x2b1;
const ENDSESSION_LOGOFF = 0x80000000;

// What Windows sends, to the app's window or to Electron's own power monitor window.
const MESSAGES = {
  lock: { monitor: true, message: WM_WTSSESSION_CHANGE, wParam: 7, lParam: 'session' },
  unlock: { monitor: true, message: WM_WTSSESSION_CHANGE, wParam: 8, lParam: 'session' },
  suspend: { monitor: true, message: WM_POWERBROADCAST, wParam: 4, lParam: 0 },
  resume: { monitor: true, message: WM_POWERBROADCAST, wParam: 0x12, lParam: 0 },
  askToSignOut: { message: WM_QUERYENDSESSION, wParam: 0, lParam: ENDSESSION_LOGOFF },
  signOutCancelled: { message: WM_ENDSESSION, wParam: 0, lParam: ENDSESSION_LOGOFF },
  signOut: { message: WM_ENDSESSION, wParam: 1, lParam: ENDSESSION_LOGOFF },
};

async function sendWindowsMessage(name, window) {
  const { monitor, message, wParam, lParam } = MESSAGES[name];
  const handle = monitor ? 0n : window.getNativeWindowHandle().readBigInt64LE();
  await powershell(`
Add-Type -Namespace Check -Name User32 -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
[DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
[DllImport("user32.dll", SetLastError = true)]
public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
'@
$window = [IntPtr]${String(handle)}
while (${monitor ? '$true' : '$false'}) {
  $window = [Check.User32]::FindWindowEx([IntPtr]::Zero, $window, 'Electron_PowerMonitorHostWindow', [NullString]::Value)
  if ($window -eq [IntPtr]::Zero) { throw 'Electron has no power monitor window.' }
  $owner = 0
  [void][Check.User32]::GetWindowThreadProcessId($window, [ref]$owner)
  if ($owner -eq ${String(process.pid)}) { break }
}
$l = [IntPtr]${lParam === 'session' ? '(Get-Process -Id $PID).SessionId' : `[long]${String(lParam)}`}
$result = [IntPtr]::Zero
if ([Check.User32]::SendMessageTimeout($window, ${String(message)}, [IntPtr]${String(wParam)}, $l, 0, 10000, [ref]$result) -eq [IntPtr]::Zero) {
  throw "Windows could not deliver ${name}."
}`);
}

module.exports = { powershell, sendWindowsMessage };
