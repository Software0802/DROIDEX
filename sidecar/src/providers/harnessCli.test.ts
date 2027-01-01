import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESSES, HARNESS_CLI_PROVIDERS, type ServerEvent } from '@droidex/protocol';
import { buildInstallCommand } from '../CliInstaller.js';
import { HarnessCliInstaller, locateInstall } from './harnessCli.js';

// A fake CLI that runs `hold` connects here and waits until the test drops the connection.
async function cliGate(t: TestContext) {
  const server = createServer();
  t.after(() => server.close());
  const held = new Promise<Socket>((resolve) => server.once('connection', resolve));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') assert.fail('expected a TCP address');
  const connect = `require('net').connect(${address.port}, '127.0.0.1').resume()`;
  return { hold: `'${process.execPath}' -e "${connect}"`, held };
}

test('each harness installs through its documented installers', () => {
  const script = buildInstallCommand('claude', 'script');
  assert.equal(script.command, 'sh');
  // A failed download must stop before the installer runs.
  assert.match(
    script.args[1] ?? '',
    /curl -fsSL https:\/\/claude\.ai\/install\.sh[^&]*&&[^&]*bash/,
  );
  assert.deepEqual(buildInstallCommand('claude', 'brew').args, [
    'install',
    '--cask',
    'claude-code',
  ]);
  assert.deepEqual(buildInstallCommand('codex', 'npm').args, ['install', '-g', '@openai/codex']);
  // Codex's script is offered on Linux alone, and must not stop to ask anything.
  if (process.platform === 'linux') {
    assert.match(
      buildInstallCommand('codex', 'script').args[1] ?? '',
      /chatgpt\.com\/codex\/install\.sh -o "\$f" && CODEX_NON_INTERACTIVE=1 sh "\$f"/,
    );
  } else {
    assert.throws(() => buildInstallCommand('codex', 'script'), /no script installer/);
  }
  const devin = buildInstallCommand('devin', 'script');
  assert.equal(devin.command, 'sh');
  assert.match(
    devin.args[1] ?? '',
    /curl -fsSL https:\/\/cli\.devin\.ai\/install\.sh -o "\$f" && bash "\$f"/,
  );
  assert.deepEqual(buildInstallCommand('devin', 'brew'), {
    command: 'brew',
    args: ['install', '--cask', 'devin-cli'],
  });
  assert.throws(() => buildInstallCommand('devin', 'npm'), /no npm installer/);
  const opencode = buildInstallCommand('opencode', 'script');
  assert.equal(opencode.command, 'sh');
  assert.match(
    opencode.args[1] ?? '',
    /curl -fsSL https:\/\/opencode\.ai\/v2\/install -o "\$f" && bash "\$f"/,
  );
  assert.deepEqual(buildInstallCommand('opencode', 'npm').args, ['install', '-g', '@opencode/cli']);
  assert.deepEqual(buildInstallCommand('opencode', 'brew').args, [
    'install',
    'anomalyco/tap/opencode-v2',
  ]);
});

test('locateInstall picks the updater that owns the resolved binary', () => {
  const cask = locateInstall(
    'codex',
    '/opt/homebrew/bin/codex',
    '/opt/homebrew/Caskroom/codex/0.156.1/bin/codex',
  );
  assert.equal(cask.source, 'homebrew');
  assert.deepEqual(cask.update, {
    command: '/opt/homebrew/bin/brew',
    args: ['upgrade', '--cask', 'codex'],
  });

  const formula = locateInstall(
    'claude',
    '/usr/local/bin/claude',
    '/usr/local/Cellar/claude-code/2.1.0/bin/claude',
  );
  assert.deepEqual(formula.update, {
    command: '/usr/local/bin/brew',
    args: ['upgrade', 'claude-code'],
  });

  const npm = locateInstall(
    'claude',
    '/Users/me/.nvm/versions/node/v22.0.0/bin/claude',
    '/Users/me/.nvm/versions/node/v22.0.0/lib/node_modules/@anthropic-ai/claude-code/cli.js',
  );
  assert.equal(npm.source, 'npm');
  assert.deepEqual(npm.update?.args, ['install', '--global', '@anthropic-ai/claude-code@latest']);
  assert.ok(npm.update?.env?.PATH?.startsWith('/Users/me/.nvm/versions/node/v22.0.0/bin'));

  const native = locateInstall(
    'claude',
    '/Users/me/.local/bin/claude',
    '/Users/me/.local/share/claude/versions/2.1.280',
  );
  assert.equal(native.source, 'native');
  assert.deepEqual(native.update, { command: '/Users/me/.local/bin/claude', args: ['update'] });

  const opencodeNative = locateInstall(
    'opencode',
    '/Users/me/.opencode/bin/opencode',
    '/Users/me/.opencode/bin/opencode',
  );
  assert.equal(opencodeNative.source, 'native');
  assert.deepEqual(opencodeNative.update, {
    command: '/Users/me/.opencode/bin/opencode',
    args: ['upgrade'],
  });

  const bundled = locateInstall(
    'codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
  );
  assert.equal(bundled.source, 'chatgpt');
  assert.equal(bundled.update, null);
});

test('a Homebrew Devin update runs the owning brew cask updater', async (t) => {
  const prefix = await mkdtemp(join(tmpdir(), 'devin-brew-'));
  const bin = join(prefix, 'bin');
  const cask = join(prefix, 'Caskroom', 'devin-cli', '1.0.0', 'bin');
  const output = join(prefix, 'brew-args.json');
  const keys = ['DEVIN_PATH', 'CLAUDE_PATH', 'CODEX_PATH', 'OPENCODE_PATH'] as const;
  const previous = keys.map((key) => process.env[key]);
  t.after(async () => {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
    await rm(prefix, { recursive: true, force: true });
  });
  await mkdir(bin);
  await mkdir(cask, { recursive: true });
  await writeFile(join(cask, 'devin'), '#!/bin/sh\necho "devin 1.0.0"\n', { mode: 0o755 });
  await symlink(join(cask, 'devin'), join(bin, 'devin'));
  await writeFile(
    join(bin, 'brew'),
    `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));\n`,
    { mode: 0o755 },
  );
  for (const key of keys) process.env[key] = join(bin, 'devin');
  const installer = new HarnessCliInstaller(
    () => undefined,
    () => Promise.resolve(),
  );
  await installer.handle({ type: 'harness.cli.update', provider: 'devin' });
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), ['upgrade', '--cask', 'devin-cli']);
});

test('OpenCode status reads a bare dotted version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'opencode-version-'));
  const executable = join(dir, 'opencode');
  const previous = process.env.OPENCODE_PATH;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(executable, '#!/bin/sh\necho "1.18.30"\n', { mode: 0o755 });
  process.env.OPENCODE_PATH = executable;
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(),
  );

  await installer.handle({ type: 'harness.cli.check' });

  const report = events.find((event) => event.type === 'harness.cli.report');
  if (report?.type !== 'harness.cli.report') assert.fail('expected harness.cli.report');
  const opencode = report.clis.find((cli) => cli.provider === 'opencode');
  assert.equal(opencode?.installed, true);
  if (opencode?.installed !== true) return;
  assert.equal(opencode.path, executable);
  assert.equal(opencode.version, '1.18.30');
});

test('a second updater cannot start while the first reads its final version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'cli');
  const { hold, held } = await cliGate(t);
  await writeFile(
    cli,
    `#!/bin/sh
cd "$(dirname "$0")"
if [ "$1" != "--version" ]; then echo update >> runs; exit 0; fi
if [ -f runs ] && mkdir probe 2>/dev/null; then
  ${hold}
fi
echo 1.0.0
`,
    { mode: 0o755 },
  );
  for (const provider of HARNESS_CLI_PROVIDERS) {
    const key = HARNESSES[provider].cli.pathEnv;
    const previous = process.env[key];
    process.env[key] = cli;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => events.push(event),
    () => Promise.resolve(),
  );
  const update = (requestId: string) =>
    installer.handle({ type: 'harness.cli.update', provider: 'devin', requestId });
  const first = update('first');
  const connection = await held;
  try {
    await update('second');
  } finally {
    connection.destroy();
    await first;
  }
  assert.equal(await readFile(join(dir, 'runs'), 'utf8'), 'update\n');
  const completed = events.filter((event) => event.type === 'harness.cli.update.done');
  assert.deepEqual(
    completed.map((event) => event.requestId),
    ['first'],
  );
});

test('a check that outlasts a finished update does not bring back the old version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'cli');
  const { hold, held } = await cliGate(t);
  await writeFile(join(dir, 'version'), '1.0.0\n');
  // The first version query reads 1.0.0, then waits.
  await writeFile(
    cli,
    `#!/bin/sh
cd "$(dirname "$0")"
if [ "$1" != "--version" ]; then echo 1.1.0 > version; exit 0; fi
read version < version
if mkdir probe 2>/dev/null; then
  ${hold}
fi
echo "$version"
`,
    { mode: 0o755 },
  );
  for (const provider of HARNESS_CLI_PROVIDERS) {
    const key = HARNESSES[provider].cli.pathEnv;
    const previous = process.env[key];
    process.env[key] = cli;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => events.push(event),
    () => Promise.resolve(),
  );
  const check = installer.handle({ type: 'harness.cli.check' });
  const connection = await held;
  try {
    await installer.handle({ type: 'harness.cli.update', provider: 'devin' });
  } finally {
    connection.destroy();
    await check;
  }
  const report = events.findLast((event) => event.type === 'harness.cli.report');
  assert.deepEqual(
    report?.clis.map((entry) => entry.installed && entry.version),
    HARNESS_CLI_PROVIDERS.map(() => '1.1.0'),
  );
});
