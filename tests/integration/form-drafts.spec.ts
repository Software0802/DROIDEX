import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, LibrarySnapshot, ServerEvent } from '@droidex/protocol';

const EMPTY_LIBRARY_SNAPSHOT: LibrarySnapshot = {
  artifacts: [],
  artifactTags: [],
  artifactProjects: [],
  memories: [
    {
      id: 'mem-existing',
      scope: 'preference',
      kind: 'rule',
      status: 'active',
      text: 'Prefer small focused diffs.',
      topics: ['style'],
      personal: false,
      sourceKind: 'user',
      readCount: 0,
      createdAt: Date.UTC(2026, 3, 10, 10),
      updatedAt: Date.UTC(2026, 3, 10, 10),
    },
  ],
  personalReads: [],
  profile: {
    preferredName: '',
    howToAddress: '',
    timezone: '',
    roleTitle: '',
    workingStyle: '',
    libraryOnlyHarnesses: {},
    updatedAt: 0,
  },
  headerPreview: {
    text: '',
    charCount: 0,
    charLimit: 2000,
    approxTokens: 0,
    includedRuleCount: 0,
    truncatedRuleCount: 0,
    topicCounts: [],
  },
  memoryTidy: { enabled: false, pendingCount: 0, threshold: 20 },
  counts: {
    activeFiles: 0,
    archivedFiles: 0,
    activeChanges: 0,
    archivedChanges: 0,
    activeMemories: 1,
    retiredMemories: 0,
  },
};

interface BridgeOptions {
  failNextMcpAdd?: boolean;
  themeMode?: 'light' | 'dark';
}

async function setupBridge(page: Page, options: BridgeOptions = {}) {
  let failNextMcpAdd = options.failNextMcpAdd ?? false;
  let socket: WebSocketRoute | undefined;
  let seq = 0;

  await page.addInitScript((mode) => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    if (mode) {
      window.localStorage.setItem('droid-theme', JSON.stringify({ mode }));
    }
  }, options.themeMode);

  const emit = (event: ServerEvent) => {
    seq += 1;
    socket?.send(
      JSON.stringify({
        type: 'events.batch',
        generation: 'form-drafts-test',
        firstSeq: seq,
        lastSeq: seq,
        events: [{ seq, event }],
      }),
    );
  };

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (route) => {
      socket = route;
      route.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
          return;
        }
        if (command.type === 'mcp.list' && 'requestId' in command) {
          emit({
            type: 'mcp.catalog',
            requestId: command.requestId,
            servers: [],
            tools: [],
            summary: { total: 0, connected: 0, connecting: 0, failed: 0, disabled: 0 },
            groups: [{ owner: 'droidex', state: 'ready' }],
          });
          return;
        }
        if (command.type === 'mcp.add' && 'requestId' in command) {
          if (failNextMcpAdd) {
            failNextMcpAdd = false;
            emit({
              type: 'mcp.error',
              requestId: command.requestId,
              message: 'Could not reach MCP server.',
            });
            return;
          }
          emit({
            type: 'mcp.catalog',
            requestId: command.requestId,
            servers: [],
            tools: [],
            summary: { total: 0, connected: 0, connecting: 0, failed: 0, disabled: 0 },
            groups: [{ owner: 'droidex', state: 'ready' }],
          });
          return;
        }
        if (command.type === 'projects.list') {
          emit({ type: 'projects.snapshot', projects: [] });
          return;
        }
        if (command.type === 'project.create' && 'requestId' in command) {
          emit({
            type: 'project.result',
            requestId: command.requestId,
            ok: true,
            project: {
              id: 'proj-created',
              name: command.name,
              goal: command.goal,
              cwd: command.cwd,
              folder: '/projects/proj-created',
              lead: command.lead,
              tasks: [],
              waiting: [],
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          });
          return;
        }
        if (command.type === 'library.snapshot' && 'requestId' in command) {
          emit({
            type: 'library.snapshot',
            requestId: command.requestId,
            snapshot: EMPTY_LIBRARY_SNAPSHOT,
          });
          return;
        }
        if (command.type === 'library.memory.create' && 'requestId' in command) {
          emit({
            type: 'library.snapshot',
            requestId: command.requestId,
            snapshot: {
              ...EMPTY_LIBRARY_SNAPSHOT,
              counts: { ...EMPTY_LIBRARY_SNAPSHOT.counts, activeMemories: 2 },
            },
          });
        }
      });
    },
  );

  await page.goto('/');
  return {
    setFailNextMcpAdd: (next: boolean) => {
      failNextMcpAdd = next;
    },
  };
}

async function openSettingsPage(page: Page, section: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings' }).fill(section);
}

test('NewProjectDialog ignores dirty backdrop clicks, keeps draft on Escape, and clears on Cancel or submit', async ({
  page,
}) => {
  await setupBridge(page);
  const trigger = page.locator('[data-new-project]');
  await trigger.click();

  const dialog = page.getByRole('dialog', { name: 'New project' });
  await expect(dialog).toBeVisible();

  // Clean backdrop click closes immediately.
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);

  // Fill fields: backdrop click is now ignored.
  await trigger.click();
  await dialog.getByLabel('Name').fill('Release 2.4');
  await dialog.getByLabel('Goal').fill('Ship draft preservation cleanly.');
  await page.mouse.click(10, 10);
  await expect(dialog).toBeVisible();

  // Escape backs out while keeping the draft.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('Release 2.4');
  await expect(dialog.getByLabel('Goal')).toHaveValue('Ship draft preservation cleanly.');

  // Explicit Cancel discards the draft.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('');
  await expect(dialog.getByLabel('Goal')).toHaveValue('');

  // Successful submit clears the draft.
  await dialog.getByLabel('Name').fill('Release 2.5');
  await dialog.getByLabel('Goal').fill('Verify submit clears draft.');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('');
});

test('AddMcpServerDialog keeps draft across Escape and failed add, clears on Cancel or success', async ({
  page,
}) => {
  const bridge = await setupBridge(page, { failNextMcpAdd: true });
  await openSettingsPage(page, 'MCP servers');
  const addButton = page
    .locator('#app-root')
    .getByRole('button', { name: 'Add server', exact: true });
  await expect(addButton).toBeEnabled();

  // Clean backdrop click closes.
  await addButton.click();
  const dialog = page.getByRole('dialog', { name: 'Add MCP server' });
  await expect(dialog).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);

  // Dirty backdrop click is ignored; Escape preserves draft.
  await addButton.click();
  await dialog.getByLabel('Name').fill('sentry');
  await dialog.getByLabel('URL').fill('https://mcp.example.com/mcp');
  await page.mouse.click(10, 10);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('sentry');
  await expect(dialog.getByLabel('URL')).toHaveValue('https://mcp.example.com/mcp');

  // Failed submit keeps the dialog open and preserves draft across Escape.
  await dialog.getByRole('button', { name: 'Add server' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Could not reach MCP server.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('sentry');

  // Successful submit clears the draft.
  bridge.setFailNextMcpAdd(false);
  await dialog.getByRole('button', { name: 'Add server' }).click();
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('');

  // Explicit Cancel discards the draft.
  await dialog.getByLabel('Name').fill('linear');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('');
});

test('MemoryEditorDialog keeps separate drafts per entry across Escape and clears on Cancel or save', async ({
  page,
}) => {
  await setupBridge(page);
  await openSettingsPage(page, 'Personalisation');
  const addButton = page.getByRole('button', { name: 'Add memory' });
  await expect(addButton).toBeVisible();

  // Clean backdrop click closes.
  await addButton.click();
  const dialog = page.getByRole('dialog', { name: 'Add memory' });
  await expect(dialog).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);

  // Dirty backdrop click ignored; Escape preserves draft.
  await addButton.click();
  const editor = dialog.getByRole('textbox', { name: 'Memory statement' });
  await editor.fill('Always check light and dark themes.');
  await page.mouse.click(10, 10);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByRole('textbox', { name: 'Memory statement' })).toContainText(
    'Always check light and dark themes.',
  );

  // Explicit Cancel discards draft.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByRole('textbox', { name: 'Memory statement' })).not.toContainText(
    'Always check light and dark themes.',
  );

  // Save clears draft.
  await dialog.getByRole('textbox', { name: 'Memory statement' }).fill('Run targeted tests.');
  await dialog.getByRole('button', { name: 'Save memory' }).click();
  await expect(dialog).toHaveCount(0);
  await addButton.click();
  await expect(dialog.getByRole('textbox', { name: 'Memory statement' })).not.toContainText(
    'Run targeted tests.',
  );
});

test('ThemeEditor ignores dirty backdrop clicks, keeps draft on Escape, and clears on Cancel or save', async ({
  page,
}) => {
  await setupBridge(page);
  await openSettingsPage(page, 'Appearance');
  const newTheme = page.getByRole('button', { name: 'New theme' });
  await expect(newTheme).toBeVisible();

  // Clean backdrop click closes.
  await newTheme.click();
  const dialog = page.getByRole('dialog', { name: 'New theme' });
  await expect(dialog).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);

  // Dirty backdrop click ignored; Escape preserves draft.
  await newTheme.click();
  await dialog.getByLabel('Theme name').fill('Draft Copper');
  await page.mouse.click(10, 10);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await newTheme.click();
  await expect(dialog.getByLabel('Theme name')).toHaveValue('Draft Copper');

  // Explicit Cancel discards draft.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await newTheme.click();
  await expect(dialog.getByLabel('Theme name')).toHaveValue('');

  // Successful save clears draft.
  await dialog.getByLabel('Theme name').fill('Saved Copper');
  await dialog.getByRole('button', { name: 'Save theme' }).click();
  await expect(dialog).toHaveCount(0);
  await newTheme.click();
  await expect(dialog.getByLabel('Theme name')).toHaveValue('');
});
