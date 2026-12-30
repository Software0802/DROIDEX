import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { claudeUserContent } from './claudeFileMentions.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'droidex mentions '));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = (name: string) => {
    writeFileSync(join(dir, name), PNG);
    return join(dir, name);
  };
  return { dir, file };
}

test('Claude quotes only the attached files, with one image block for each unquotable picture', (t) => {
  const { dir, file } = fixture(t);
  const [plain, second] = [file('a.png'), file('b.csv')];
  mkdirSync(join(dir, 'src'));
  file('src/app.ts');
  const sent = `Look\n\n@${plain} @${second} @src/app.ts\n\n@anas please review`;
  const { content } = claudeUserContent(sent, dir, undefined, [
    { paths: [plain, second, 'src/app.ts'], after: '\n\n@anas please review'.length },
  ]);
  assert.equal(content, `Look\n\n@"${plain}" @"${second}" @src/app.ts\n\n@anas please review`);

  for (const name of ['my "odd" pic.png', 'shot #1.png']) {
    const odd = file(name);
    const text = `Look\n\n@"${second}" @${odd}`;
    const prompt = `Look\n\n@${second} @${odd}`;
    assert.deepEqual(
      claudeUserContent(prompt, dir, undefined, [{ paths: [second, odd], after: 0 }]).content,
      [
        { type: 'text', text },
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
        },
      ],
    );
  }
});

test('one message reports each attached file that could not be sent, and only those', (t) => {
  const { dir, file } = fixture(t);
  const [sent, locked, large] = [file('a.png'), file('locked.csv'), file('large #1.png')];
  chmodSync(locked, 0o000);
  truncateSync(large, 10 * 1024 * 1024 + 1);
  const deleted = join(dir, 'gone', 'deleted.png');
  for (const folder of ['src', 'types']) mkdirSync(join(dir, folder));

  const { content, notices } = claudeUserContent(
    `Look\n\n@${sent} @${deleted} @${locked} @${large} @src/gone.ts`,
    dir,
    undefined,
    [{ paths: [sent, deleted, locked, large, 'src/gone.ts'], after: 0 }],
  );
  assert.equal(content, `Look\n\n@"${sent}" @${deleted} @${locked} @${large} @src/gone.ts`);
  assert.deepEqual(
    notices.map((notice) => /"([^"]+)"/.exec(notice)?.[1]),
    // Root reads a file whatever its mode.
    ['deleted.png', ...(process.getuid?.() === 0 ? [] : ['locked.csv']), 'large #1.png', 'gone.ts'],
  );

  const prose = [
    '@/tmp/a.csv please review',
    '@anas please fix app.ts',
    '@anas please review src/app.ts',
    '@john.smith',
    '@types/node',
    '@/no-such-alias/utils.ts has a bug',
    '@/components is broken',
    `@${sent}#L10`,
  ];
  assert.deepEqual(claudeUserContent(prose.join('\n\n'), dir).notices, []);
});

test('a moved folder and a space before @ do not change which files the user attached', (t) => {
  const { dir, file } = fixture(t);
  mkdirSync(join(dir, 'images'));
  const paths = ['images/icon @2x.png', 'images/plain.png', 'images/a b.png'];
  for (const path of paths) file(path);
  const text = `@/tmp/a.csv please review\n\n@${paths.join(' @')}`;
  assert.deepEqual(claudeUserContent(text, dir, undefined, [{ paths, after: 0 }]), {
    content:
      '@/tmp/a.csv please review\n\n@"images/icon @2x.png" @images/plain.png @"images/a b.png"',
    notices: [],
  });
  renameSync(join(dir, 'images'), join(dir, 'moved'));
  const missing = claudeUserContent('@images/a b.png', dir, undefined, [
    { paths: ['images/a b.png'], after: 0 },
  ]);
  assert.match(missing.notices.join(''), /Could not read "a b.png"/);
});

test('a mention alone cannot attach local bytes, even when a different path was staged', (t) => {
  const { dir, file } = fixture(t);
  file('shot#1.png');
  const text = '@shot#1.png';
  for (const paths of [undefined, [], ['other.png']])
    assert.deepEqual(claudeUserContent(text, dir, undefined, paths && [{ paths, after: 0 }]), {
      content: text,
      notices: [],
    });
});
