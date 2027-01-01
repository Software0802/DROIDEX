import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { addPicked, chatDraft, keepSentFiles, readDraft } from './draft';

const require = createRequire(path.join(process.cwd(), 'package.json'));

test('a picture and a file picked from disk can be sent from a Bot chat', async (t) => {
  const attachments = require(path.resolve('electron/attachments.cjs'));
  const localImages = require(path.resolve('electron/localImages.cjs'));
  const folder = await mkdtemp(path.join(tmpdir(), 'bot-pick-'));
  const store: string = attachments.attachmentStoreDirectory(folder);
  const picture = path.join(folder, 'picture.png');
  const document = path.join(folder, 'notes.pdf');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  await writeFile(picture, bytes);
  await writeFile(document, 'pdf');

  const before = { window: globalThis.window, FileReader: globalThis.FileReader };
  Object.assign(globalThis, {
    window: {
      droidex: {
        readLocalImage: (url: string) =>
          localImages.readLocalImage(localImages.localImageRequestPath(url)),
        saveImage: (dataUrl: string) => attachments.save(store, dataUrl, 'test'),
        commitAttachments: (paths: string[]) => attachments.commitAttachments(store, paths, 'test'),
      },
    },
    FileReader: class {
      result = '';
      onload: () => void = () => undefined;
      readAsDataURL(blob: Blob) {
        void blob.arrayBuffer().then((data) => {
          this.result = `data:${blob.type};base64,${Buffer.from(data).toString('base64')}`;
          this.onload();
        });
      }
    },
  });
  t.after(async () => {
    Object.assign(globalThis, before);
    await rm(folder, { recursive: true, force: true });
  });

  const id = chatDraft('bot');
  await addPicked(id, { paths: [picture, document], files: [] }, 'original');
  const { files } = readDraft(id);

  assert.equal(await keepSentFiles(files), true);
  assert.equal(files.length, 2);
  assert.ok(files[0].startsWith(store), 'the picture is sent from the attachment store');
  assert.deepEqual(await readFile(files[0]), bytes);
  assert.equal(files[1], document);
});
