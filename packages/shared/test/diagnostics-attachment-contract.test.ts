import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import {
  AttachmentDraft,
  DIAGNOSTICS_FILE_NAME_PATTERN,
  DIAGNOSTICS_MAX_BYTES,
  diagnosticsFileName,
  isRiskyFileName
} from '../src/contracts/media.ts';
import { Attachment, DirectMessageAnswer } from '../src/contracts/messages.ts';
import { SupportAttachment } from '../src/contracts/support.ts';
import { parseServerFrame } from '../src/realtime.ts';

test('the diagnostics file is named by its local date and minute', () => {
  const name = diagnosticsFileName(new Date(2026, 10, 27, 14, 2, 59));
  assert.equal(name, 'voiceroom-diagnostics-2026-11-27-1402.txt');
  assert.match(name, DIAGNOSTICS_FILE_NAME_PATTERN);
  assert.equal(DIAGNOSTICS_MAX_BYTES, 524_288);
});

test('the name pattern takes only the diagnostics file', () => {
  for (const name of ['voiceroom-diagnostics-2026-11-27-140259.txt', 'voiceroom-diagnostics-2026-01-02-0000.txt']) {
    assert.match(name, DIAGNOSTICS_FILE_NAME_PATTERN);
  }
  for (const name of [
    'diagnostics.txt',
    'voiceroom-diagnostics-2026-11-27-1402.txt.html',
    'voiceroom-diagnostics-2026-11-27.txt',
    '../voiceroom-diagnostics-2026-11-27-1402.txt',
    'voiceroom-diagnostics-2026-11-27-1402.TXT'
  ]) {
    assert.doesNotMatch(name, DIAGNOSTICS_FILE_NAME_PATTERN);
  }
});

const image = {
  id: 'a',
  context: 'dm',
  order: 0,
  mimeType: 'image/webp',
  bytes: 10,
  width: 1,
  height: 1,
  state: 'ready',
  url: '/api/media/attachments/a/preview'
};

test('an attachment from a 1.5.0 server, without kind and name, still matches', () => {
  assert.ok(Value.Check(Attachment, image));
  assert.ok(
    Value.Check(AttachmentDraft, {
      id: 'a',
      context: 'dm',
      state: 'ready',
      mimeType: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
      failureCode: null,
      createdAt: 1,
      updatedAt: 1
    })
  );
});

test('a diagnostics attachment carries its kind and name', () => {
  const file = {
    ...image,
    mimeType: 'text/plain',
    width: null,
    height: null,
    kind: 'diagnostics',
    name: 'voiceroom-diagnostics-2026-11-27-1402.txt'
  };
  assert.ok(Value.Check(Attachment, file));
  assert.equal(Value.Check(Attachment, { ...file, kind: 'video' }), false);
});

test('files validate in message answers, realtime events and the support inbox', () => {
  const file = {
    ...image,
    kind: 'file',
    name: 'Документ.pdf',
    mimeType: 'application/pdf',
    width: null,
    height: null,
    url: '/api/media/attachments/a/file'
  };
  const message = {
    id: 'm',
    senderId: 's',
    recipientId: 'r',
    body: '',
    createdAt: 1,
    editedAt: null,
    readAt: null,
    invite: null,
    attachments: [file, { ...image, kind: 'image', name: null }]
  };
  assert.ok(Value.Check(Attachment, file));
  assert.ok(Value.Check(SupportAttachment, file));
  assert.ok(Value.Check(DirectMessageAnswer, { ok: true, message }));
  assert.ok(parseServerFrame({ type: 'dm.message', payload: { message } }).ok);
});

test('the download warning uses the last extension, ignoring case', () => {
  for (const name of [
    'photo.jpg.EXE',
    'installer.MSIX',
    'shortcut.lnk',
    'tool.sh',
    'Disk.dmg',
    'boot.vhdx',
    'installer.exe. '
  ]) {
    assert.ok(isRiskyFileName(name), name);
  }
  for (const name of ['README', 'archive.zip', 'invoice.pdf', 'exe', 'example.exe.txt']) {
    assert.equal(isRiskyFileName(name), false, name);
  }
});
