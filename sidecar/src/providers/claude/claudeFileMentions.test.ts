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

const PICTURE = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
};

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

test('Claude quotes the attached files and gets each picture as an image block of its own', (t) => {
  const { dir, file } = fixture(t);
  const [plain, second] = [file('a.png'), file('b.csv')];
  writeFileSync(second, 'a,b');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/app.ts'), 'export {};');
  const sent = `Look\n\n@${plain} @${second} @src/app.ts\n\n@anas please review`;
  const { content } = claudeUserContent(sent, dir, undefined, [
    { paths: [plain, second, 'src/app.ts'], after: '\n\n@anas please review'.length },
  ]);
  assert.deepEqual(content, [
    PICTURE,
    { type: 'text', text: `Look\n\n@${plain} @"${second}" @src/app.ts\n\n@anas please review` },
  ]);

  for (const name of ['my "odd" pic.png', 'shot #1.png']) {
    const odd = file(name);
    const text = `Look\n\n@"${second}" @${odd}`;
    const prompt = `Look\n\n@${second} @${odd}`;
    assert.deepEqual(
      claudeUserContent(prompt, dir, undefined, [{ paths: [second, odd], after: 0 }]).content,
      [PICTURE, { type: 'text', text }],
    );
  }
});

test('one message reports each attached file that could not be sent, and only those', (t) => {
  const { dir, file } = fixture(t);
  const [sent, locked, large] = [file('a.png'), file('locked.csv'), file('large #1.png')];
  chmodSync(locked, 0o000);
  truncateSync(large, 50 * 1024 * 1024 + 1);
  const deleted = join(dir, 'gone', 'deleted.png');
  for (const folder of ['src', 'types']) mkdirSync(join(dir, folder));

  const { content, notices } = claudeUserContent(
    `Look\n\n@${sent} @${deleted} @${locked} @${large} @src/gone.ts`,
    dir,
    undefined,
    [{ paths: [sent, deleted, locked, large, 'src/gone.ts'], after: 0 }],
  );
  assert.deepEqual(content, [
    PICTURE,
    { type: 'text', text: `Look\n\n@${sent} @${deleted} @${locked} @${large} @src/gone.ts` },
  ]);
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
    content: [PICTURE, PICTURE, PICTURE, { type: 'text', text }],
    notices: [],
  });
  renameSync(join(dir, 'images'), join(dir, 'moved'));
  const missing = claudeUserContent('@images/a b.png', dir, undefined, [
    { paths: ['images/a b.png'], after: 0 },
  ]);
  assert.match(missing.notices.join(''), /Could not read "a b.png"/);
});

test('pictures go ahead of the words, with a simulator screenshot among them', (t) => {
  const { dir, file } = fixture(t);
  const [a, b] = [file('a.png'), file('shot #2.png')];
  const screen = { about: 'Home screen', data: 'c2NyZWVu', mimeType: 'image/jpeg' } as const;
  const { content, notices } = claudeUserContent(
    `Look @${a} @${b}`,
    dir,
    [screen],
    [{ paths: [a, b], after: 0 }],
  );
  assert.deepEqual(notices, []);
  assert.ok(Array.isArray(content));
  assert.deepEqual(content.slice(0, 2), [PICTURE, PICTURE]);
  assert.equal(content.length, 4);
  assert.equal(content[2]?.type === 'image' && content[2].source.type, 'base64');
  assert.match(content[3]?.type === 'text' ? content[3].text : '', /^Look @[\s\S]*Home screen/);
});

test('a Project lead gets the text files Claude Code would not open for it', (t) => {
  const { dir } = fixture(t);
  const write = (name: string, data: string | Buffer) => {
    writeFileSync(join(dir, name), data);
    return name;
  };
  const small = write('notes.txt', 'remember the milk');
  // The 256 KB cut falls inside a three-byte character.
  const long = write('long.log', `${'x'.repeat(256 * 1024 - 1)}\u20ac and on`);
  const binary = write('data.bin', Buffer.from([1, 0, 2]));
  const send = (path: string, leadTurn?: 'start' | 'steer') =>
    claudeUserContent(`@${path}`, dir, undefined, [{ paths: [path], after: 0 }], leadTurn);
  const text = (path: string, leadTurn: 'start' | 'steer') => {
    const [block] = send(path, leadTurn).content;
    return typeof block === 'object' && block.type === 'text' ? block.text : '';
  };

  assert.match(text(small, 'steer'), /^<system-reminder>[\s\S]*remember the milk/);
  assert.match(text(long, 'start'), /x\n\[Cut here, at line 1:/);
  assert.match(send(long, 'start').notices.join(), /only its first 256 KB/);
  // Claude Code opens these itself, and anyone but a lead can read the file.
  assert.equal(send(small, 'start').content, `@${small}`);
  assert.equal(send(long).content, `@${long}`);
  assert.match(send(binary, 'steer').notices.join(), /Only the path of "data.bin"/);
});

test('a picture Claude cannot be shown is reported', (t) => {
  const { dir } = fixture(t);
  writeFileSync(join(dir, 'broken.png'), 'not a picture');
  const { content, notices } = claudeUserContent('@broken.png', dir, undefined, [
    { paths: ['broken.png'], after: 0 },
  ]);
  assert.equal(content, '@broken.png');
  assert.match(notices.join(), /Only the path of "broken.png" was sent, not the picture/);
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
