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

// Lock and power messages go to every window of the app, as Windows broadcasts
// them: a hidden Chromium window is the one that listens.
const MESSAGES = {
  lock: { broadcast: true, message: WM_WTSSESSION_CHANGE, wParam: 7, lParam: 'session' },
  unlock: { broadcast: true, message: WM_WTSSESSION_CHANGE, wParam: 8, lParam: 'session' },
  suspend: { broadcast: true, message: WM_POWERBROADCAST, wParam: 4, lParam: 0 },
  resume: { broadcast: true, message: WM_POWERBROADCAST, wParam: 0x12, lParam: 0 },
  askToSignOut: { message: WM_QUERYENDSESSION, wParam: 0, lParam: ENDSESSION_LOGOFF },
  signOutCancelled: { message: WM_ENDSESSION, wParam: 0, lParam: ENDSESSION_LOGOFF },
  signOut: { message: WM_ENDSESSION, wParam: 1, lParam: ENDSESSION_LOGOFF },
};

async function sendWindowsMessage(name, window) {
  const { broadcast, message, wParam, lParam } = MESSAGES[name];
  const args = `${String(message)}, [IntPtr]${String(wParam)}, $l`;
  await powershell(`
Add-Type -Namespace Check -Name User32 -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
[DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
[DllImport("user32.dll")]
public static extern bool SendNotifyMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")]
public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
'@
$l = [IntPtr]${lParam === 'session' ? '(Get-Process -Id $PID).SessionId' : `[long]${String(lParam)}`}
${
  broadcast
    ? `
$window = [Check.User32]::FindWindowEx([IntPtr]::Zero, [IntPtr]::Zero, [NullString]::Value, [NullString]::Value)
$sent = 0
while ($window -ne [IntPtr]::Zero) {
  $owner = 0
  [void][Check.User32]::GetWindowThreadProcessId($window, [ref]$owner)
  if ($owner -eq ${String(process.pid)} -and [Check.User32]::SendNotifyMessage($window, ${args})) { $sent++ }
  $window = [Check.User32]::FindWindowEx([IntPtr]::Zero, $window, [NullString]::Value, [NullString]::Value)
}
if ($sent -eq 0) { throw 'The app has no window to tell.' }`
    : `
$result = [IntPtr]::Zero
$window = [IntPtr]${String(window.getNativeWindowHandle().readBigInt64LE())}
if ([Check.User32]::SendMessageTimeout($window, ${args}, 0, 10000, [ref]$result) -eq [IntPtr]::Zero) {
  throw 'Windows could not deliver the message.'
}`
}`);
}

// Takes a picture of the screen once a native menu or dialog of the app shows
// this text, then clicks it with the mouse as a person would.
async function clickOnScreen(pid, text, picture) {
  await powershell(`
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type -Namespace Check -Name Mouse -MemberDefinition @'
[DllImport("user32.dll")]
public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")]
public static extern void mouse_event(uint flags, uint x, uint y, uint data, IntPtr extra);
'@
$element = [Windows.Automation.AutomationElement]
$ours = New-Object Windows.Automation.PropertyCondition($element::ProcessIdProperty, ${String(pid)})
$named = New-Object Windows.Automation.PropertyCondition($element::NameProperty, '${text}')
$found = $null
$deadline = (Get-Date).AddSeconds(15)
while (-not $found -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 300
  foreach ($window in $element::RootElement.FindAll('Children', $ours)) {
    if (-not $found) { $found = $window.FindFirst('Subtree', $named) }
  }
}
$bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
$image = New-Object Drawing.Bitmap($bounds.Width, $bounds.Height)
[Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
$image.Save('${picture}')
if (-not $found) { throw 'Nothing on the screen says "${text}".' }
$at = $found.Current.BoundingRectangle
[void][Check.Mouse]::SetCursorPos($at.X + $at.Width / 2, $at.Y + $at.Height / 2)
[Check.Mouse]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
[Check.Mouse]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)`);
}

module.exports = { clickOnScreen, powershell, sendWindowsMessage };
