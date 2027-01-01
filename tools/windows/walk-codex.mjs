import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appContainerProfileCommand } from '../../electron/windowsCodexSandbox.cjs';
import { windowsSystemFile } from '../../electron/windowsPowerShell.cjs';

export function prepareWalkCodex(home, workspace) {
  mkdirSync(join(home, 'tmp'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  copyFileSync(process.execPath, join(home, 'node.exe'));
  const cliPackage = join(home, 'node_modules', '@openai', 'codex');
  mkdirSync(join(cliPackage, 'bin'), { recursive: true });
  writeFileSync(join(cliPackage, 'package.json'), JSON.stringify({ type: 'module' }));
  copyFileSync(resolve('tools/linux/fake-codex.mjs'), join(cliPackage, 'bin', 'codex.js'));
  const shim = join(home, 'Codex.CMD');
  writeFileSync(
    shim,
    '@echo off\r\n"%~dp0node.exe" "%~dp0node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
  );

  const appContainer = appContainerProfileCommand();
  const sid = execFileSync(appContainer.file, appContainer.args, {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  if (!/^S-1-15-2-(?:\d+-)*\d+$/.test(sid)) throw new Error('Expected a test AppContainer SID.');
  for (const directory of [home, workspace]) {
    execFileSync(windowsSystemFile('icacls.exe'), [directory, '/grant', `*${sid}:(OI)(CI)M`], {
      windowsHide: true,
    });
    execFileSync(windowsSystemFile('icacls.exe'), [directory, '/setintegritylevel', '(OI)(CI)L'], {
      windowsHide: true,
    });
  }
  return shim;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [home, workspace] = process.argv.slice(2);
  if (!home || !workspace) throw new Error('Expected the synthetic Codex home and workspace.');
  console.log(prepareWalkCodex(home, workspace));
}
