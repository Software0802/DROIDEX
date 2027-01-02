import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { _electron as electron, expect, test } from '@playwright/test';
import { passWelcome, settle } from '../linux/app.mjs';
import { prepareWalkCodex } from './walk-codex.mjs';

const windows = process.platform === 'win32';
// The app takes its shortcuts from the computer its screens read as.
const shortcut = (page) =>
  page.evaluate(() => (navigator.userAgent.includes('Windows') ? 'Control+,' : 'Meta+,'));
const agents = {
  host: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome Electron',
  client: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome Electron',
};

async function listen(server) {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

// The network between the two computers: it can drop, and it can hold what is sent.
function network(target) {
  const sockets = new Set();
  let down = false;
  let held = null;
  const server = net.createServer((from) => {
    if (down) return void from.destroy();
    const to = net.connect(target, '127.0.0.1');
    for (const [source, sink] of [
      [from, to],
      [to, from],
    ]) {
      sockets.add(source);
      source.on('data', (chunk) => {
        if (held && source === from) held.push(() => sink.write(chunk));
        else sink.write(chunk);
      });
      source.on('error', () => sink.destroy());
      source.on('close', () => {
        sockets.delete(source);
        sink.destroy();
      });
    }
  });
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    server,
    drop() {
      down = true;
      held = null;
      cut();
    },
    restore() {
      down = false;
    },
    hold() {
      held = [];
    },
    release() {
      for (const send of held ?? []) send();
      held = null;
    },
    close() {
      cut();
      server.close();
    },
  };
}

test('a paired Mac answers a Windows chat only while Windows allows it', async () => {
  test.setTimeout(420_000);
  const testInfo = test.info();
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'droidex-approvals-')));
  const repo = join(scratch, 'synthetic-project');
  const home = join(scratch, 'codex-home');
  const profiles = { host: join(scratch, 'host'), client: join(scratch, 'client') };
  const hostPort = await freePort();
  const link = network(hostPort);
  const routePort = await listen(link.server);
  let codex = resolve('tools/linux/fake-codex.mjs');
  if (windows) codex = prepareWalkCodex(home, repo);
  else for (const folder of [home, repo]) mkdirSync(folder, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true });
  git('init', '-b', 'main');
  git('config', 'user.name', 'DROIDEX walkthrough');
  git('config', 'user.email', 'walkthrough@example.invalid');
  git('commit', '--allow-empty', '-m', 'First commit');

  const asked = () => {
    const log = join(home, 'walk-codex.jsonl');
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const answersTo = (what) => asked().filter(({ tool }) => tool === what).map(({ result }) => result);

  const apps = {};
  const launch = async (role) => {
    const app = await electron.launch({
      args: [
        '-r',
        resolve('tools/windows/walk-remote.cjs'),
        resolve('electron/main.cjs'),
        '--use-mock-keychain',
      ],
      env: {
        ...process.env,
        // Only the walkthrough's own folders: no real sign-ins or agent settings.
        ...(windows ? {} : { HOME: home }),
        CODEX_PATH: codex,
        DROIDEX_USER_DATA_DIR: profiles[role],
        DROIDEX_WINDOWS_CODEX_HOME: home,
        DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
        DROIDEX_COMPUTER_REMOTE_PORT: String(hostPort),
        DROIDEX_WALK_ROUTE_PORT: String(routePort),
        DROIDEX_WALK_USER_AGENT: agents[role],
        BRIDGE_PORT: '0',
      },
    });
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = (...args) =>
        args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
          ? Promise.resolve({ response: 1, checkboxChecked: false })
          : show(...args);
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    await (await app.browserWindow(page)).evaluate((window) => window.setContentSize(1120, 640));
    apps[role] = app;
    return page;
  };
  const open = async (role, workspaces) => {
    const page = await launch(role);
    await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
    await passWelcome(page);
    await page.evaluate((folders) => {
      localStorage.setItem('droid-workspaces', JSON.stringify(folders));
      for (const card of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
        localStorage.setItem(`droid-sidebar-card-seen:${card}`, '1');
    }, workspaces);
    await page.reload();
    return page;
  };

  const remote = (page, method, ...args) =>
    page.evaluate(([name, values]) => window.droidex[name](...values), [method, args]);
  const settings = async (page) => {
    await page.keyboard.press(await shortcut(page));
    await page.getByRole('button', { name: 'Remote', exact: true }).click();
  };
  const leave = async (page) => {
    const search = page.getByRole('textbox', { name: 'Search settings' });
    // A page opened inside Settings takes the first Escape to go back.
    await expect(async () => {
      if (await search.count()) await page.keyboard.press('Escape');
      await expect(search).toHaveCount(0, { timeout: 2_000 });
    }).toPass();
  };
  // Each approved screen, in both looks. Setting the look on the page itself keeps
  // a card in place, where a trip through Settings would not.
  const picture = async (page, name) => {
    const before = await page.locator('html').getAttribute('data-theme');
    for (const look of ['light', 'dark']) {
      await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), look);
      await settle(page);
      await page.screenshot({
        path: testInfo.outputPath(`${name}-${look}.png`),
        animations: 'disabled',
      });
    }
    await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), before);
  };

  try {
    let host = await open('host', [repo]);
    const client = await open('client', []);
    const request = client.getByRole('region', { name: 'Remote request' });
    const question = client.getByRole('form', { name: 'Remote question' });
    const prompt = async (text) => {
      await host.getByRole('textbox', { name: 'Prompt' }).click();
      await host.keyboard.type(text);
      await host.getByRole('button', { name: 'Send prompt', exact: true }).click();
    };
    const ask = async (what) => {
      await prompt(`Remote walkthrough: ${what}`);
      await expect.poll(() => asked().some(({ text }) => text?.includes(what))).toBe(true);
    };
    const hostApproval = (what) =>
      host.getByRole('group').filter({ hasText: what }).last();

    let device;
    let session;
    await test.step('pair the two computers and share one chat', async () => {
      await remote(host, 'setComputerRemoteEnabled', { enabled: true });
      await host.getByRole('button', { name: 'New chat in synthetic-project' }).click();
      await prompt('Shared approvals chat');
      await expect(host.getByText('Fake Codex received your message.')).toBeVisible({ timeout: 30_000 });
      session = await host.locator('[data-app-session-id]').first().getAttribute('data-app-session-id');
      expect(session).toBeTruthy();
      await remote(host, 'setRemoteSessionShared', session, true);
      const { invite } = await remote(host, 'createComputerRemoteInvite');
      await remote(client, 'pairComputerRemoteInvite', invite, 'Walkthrough Mac');
      await expect
        .poll(async () => (await remote(host, 'getComputerRemoteState')).pending.length)
        .toBe(1);
      const [pending] = (await remote(host, 'getComputerRemoteState')).pending;
      await remote(host, 'decideComputerRemotePairing', pending.id, true);
      await expect
        .poll(async () => (await remote(client, 'getComputerRemoteState')).pairedHosts[0]?.status)
        .toBe('connected');
      [{ id: device }] = (await remote(host, 'getComputerRemoteState')).devices;
      await client.getByText('Shared approvals chat').first().click();
    });

    const accessPage = async () => {
      await settings(host);
      await host.getByRole('button', { name: 'Workspace access for Walkthrough Mac' }).click();
    };
    const toggleAccess = async (state) => {
      await accessPage();
      await host.getByRole('switch', { name: 'Approve requests' }).click();
      await expect(host.getByRole('status').getByText(state)).toBeVisible();
    };

    await test.step('without access the Mac can see a request but not decide it', async () => {
      await ask('read the release notes');
      await expect(request.getByText('Approval access required')).toBeVisible();
      await expect(request.getByRole('button', { name: 'Approve once' })).toHaveCount(0);
      await picture(client, 'm07-unauthorized');
      await hostApproval('read the release notes').getByRole('button', { name: /^Deny\b/ }).click();
      await expect.poll(() => answersTo('read the release notes').length).toBe(1);
    });

    await test.step('Windows allows this Mac for one workspace', async () => {
      await settings(host);
      await expect(host.getByRole('button', { name: 'Workspace access for Walkthrough Mac' })).toBeVisible();
      await leave(host);
      await settings(host);
      await picture(host, 'w1-remote-devices');
      await leave(host);
      await accessPage();
      await picture(host, 'w2-not-allowed');
      await leave(host);
      await toggleAccess('Allowed for this run');
      await leave(host);
      await accessPage();
      await picture(host, 'w3-allowed');
      await leave(host);
    });

    await test.step('approve once, settled once even if the reply is late or repeated', async () => {
      await ask('check the build output');
      await expect(request.getByRole('button', { name: 'Approve once' })).toBeVisible();
      await picture(client, 'm01-pending');
      link.hold();
      await request.getByRole('button', { name: 'Approve once' }).click();
      await expect(request.getByText('Submitting decision…')).toBeVisible();
      await picture(client, 'm02-submitting');
      link.release();
      await expect(request.getByText('Approved once')).toBeVisible();
      await picture(client, 'm03-approved');
      await expect.poll(() => answersTo('check the build output')).toEqual([{ decision: 'accept' }]);
    });

    await test.step('deny', async () => {
      await ask('remove nothing and stop');
      await request.getByRole('button', { name: 'Deny', exact: true }).click();
      await expect(request.getByText('Denied', { exact: true })).toBeVisible();
      await picture(client, 'm04-denied');
      expect(answersTo('remove nothing and stop')).toEqual([{ decision: 'decline' }]);
    });

    await test.step('a short disconnect keeps the access, and Windows answering first wins', async () => {
      await ask('survive a short disconnect');
      await expect(request.getByRole('button', { name: 'Approve once' })).toBeVisible();
      link.drop();
      await expect(client.getByText(/offline|Reconnecting|asleep/i).first()).toBeVisible({ timeout: 40_000 });
      link.restore();
      await expect(request.getByRole('button', { name: 'Approve once' })).toBeEnabled({ timeout: 60_000 });
      await hostApproval('survive a short disconnect').getByRole('button', { name: /^Deny\b/ }).click();
      await expect(request.getByText(/^Handled on /)).toBeVisible();
      await picture(client, 'm05-handled-elsewhere');
      expect(answersTo('survive a short disconnect')).toEqual([{ decision: 'decline' }]);
    });

    await test.step('answer a question, and keep an unsent answer when Windows answers first', async () => {
      await ask('ask a question');
      await expect(question.getByText('Which output should the walkthrough keep?')).toBeVisible();
      await picture(client, 'm10-question');
      await question.getByText('Summary').click();
      await question.getByRole('button', { name: 'Send answer' }).click();
      await expect(question.getByText(/^Answer sent to /)).toBeVisible();
      await picture(client, 'm11-answer-sent');
      await expect.poll(() => answersTo('ask a question').length).toBe(1);
      expect(JSON.stringify(answersTo('ask a question')[0])).toContain('Summary');

      await ask('ask a question again');
      await question.getByText('Full log').click();
      await host.getByText('A short note').click();
      await host.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(question.getByLabel('Your unsent answer')).toHaveValue('Full log');
      await picture(client, 'm12-question-closed');
      await expect.poll(() => answersTo('ask a question again').length).toBe(1);
    });

    await test.step('a high-impact request is confirmed on Windows only', async () => {
      await ask('push the walkthrough to main');
      await expect(client.getByTestId('remote-host-approval-notice')).toBeVisible();
      await expect(request.getByRole('button', { name: 'Approve once' })).toHaveCount(0);
      await picture(client, 'm09-high-impact');
      await hostApproval('push the walkthrough to main').getByRole('button', { name: /^Deny\b/ }).click();
      await expect(client.getByTestId('remote-host-approval-notice')).toHaveCount(0);
    });

    await test.step('revoking access stops a decision already on its way', async () => {
      await ask('wait while access is revoked');
      await expect(request.getByRole('button', { name: 'Approve once' })).toBeVisible();
      link.hold();
      await request.getByRole('button', { name: 'Approve once' }).click();
      await toggleAccess('Approval access revoked');
      await leave(host);
      await accessPage();
      await picture(host, 'w4-revoked');
      await leave(host);
      link.release();
      await expect(request.getByText('Approval access required')).toBeVisible();
      expect(answersTo('wait while access is revoked')).toEqual([]);
      await hostApproval('wait while access is revoked').getByRole('button', { name: /^Deny\b/ }).click();
    });

    await test.step('after Windows restarts it must allow the Mac again', async () => {
      await toggleAccess('Allowed for this run');
      await leave(host);
      await ask('be answered before the restart');
      await request.getByRole('button', { name: 'Approve once' }).click();
      await expect(request.getByText('Approved once')).toBeVisible();
      await apps.host.close();
      host = await launch('host');
      await expect
        .poll(
          async () => (await remote(client, 'getComputerRemoteState')).pairedHosts[0]?.status,
          { timeout: 90_000 },
        )
        .toBe('connected');
      await host.getByText('Shared approvals chat').first().click();
      // From here the Mac's timers can be run forward, to reach the request's expiry.
      await client.clock.install({ time: Date.now() });
      await ask('wait after the restart');
      await expect(request.getByText('Turn on approval access again')).toBeVisible();
      await picture(client, 'm08-restarted');
      await accessPage();
      await expect(host.getByRole('status').getByText('Approval access is off')).toBeVisible();
      await host.getByRole('switch', { name: 'Approve requests' }).click();
      await leave(host);
      await expect(request.getByRole('button', { name: 'Approve once' })).toBeVisible();
    });

    await test.step('an expired request closes on the Mac', async () => {
      await client.clock.fastForward('11:00');
      await expect(request.getByText('Request expired')).toBeVisible();
      await picture(client, 'm06-expired');
    });

    await test.step('revocation holds even when it cannot be saved', async () => {
      const pid = await apps.host.evaluate(() => process.pid);
      const block = join(profiles.host, `remote-pairing.bin.${pid}.tmp`);
      mkdirSync(block);
      await expect(remote(host, 'revokeComputerRemoteDevice', device)).rejects.toThrow();
      rmSync(block, { recursive: true });
      await expect
        .poll(async () => (await remote(client, 'getComputerRemoteState')).pairedHosts[0]?.status)
        .toBe('revoked');
      expect(answersTo('wait after the restart')).toEqual([]);
    });
  } finally {
    for (const app of Object.values(apps)) await app.close().catch(() => {});
    link.close();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
});
