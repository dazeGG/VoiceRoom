// A message on its way is shown as it will look once sent: the server's copy
// takes its place without the chat moving, and is never shown beside it.
import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/portrait-phone-query';
import { fireEvent, render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { nextTick } from 'vue';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  PostRoomMessageBody,
  SendDirectMessageBody,
  type Attachment,
  type DirectHistoryMessage,
  type ReplyPreview,
  type RoomMessage
} from '@voiceroom/shared/contracts/messages';
import type { AttachmentDraft } from '@voiceroom/shared/contracts/media';
import DmView from '@/features/home/components/lobby/DmView.vue';
import RoomChatPanel from '@/features/room/components/RoomChatPanel.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { LOBBY_KEY } from '@/features/home/model/lobby-context';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import { clearAttachmentComposeStores } from '@/shared/chat/attachment-compose-stores';
import { stubFetch, type Reply } from '../fixtures/fetch.ts';
import { FakeWebSocket, installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { authUser } from '../fixtures/users.ts';
import { defined, instanceOf, parse } from '../helpers/assert.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';

const self = authUser({ id: 'me', login: 'me', displayName: 'Я' });
const ada = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });

let pinia: Pinia;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  installFakeWebSocket();
  stubMatchMedia();
  clearAttachmentComposeStores();
  localStorage.clear();
});

type Kind = 'image' | 'file';
interface Sample {
  id: string;
  kind: Kind;
  width: number | null;
  height: number | null;
  name: string | null;
}

const photo = (id: string, width: number | null = 800, height: number | null = 600): Sample => ({
  id,
  kind: 'image',
  width,
  height,
  name: null
});
const archive: Sample = { id: 'zip', kind: 'file', width: null, height: null, name: 'archive.zip' };

/** The upload as the server describes it to its owner: no address and no local preview. */
function draftOf(sample: Sample, context: 'dm' | 'room'): AttachmentDraft {
  return {
    ...sample,
    context,
    state: 'ready',
    mimeType: sample.kind === 'image' ? 'image/webp' : 'application/zip',
    bytes: 2048,
    failureCode: null,
    createdAt: 1,
    updatedAt: 1
  };
}

/** The same files as the sent message carries them. */
function sentFiles(samples: Sample[], context: 'dm' | 'room'): Attachment[] {
  return samples.map((sample, order) => ({
    id: sample.id,
    context,
    order,
    mimeType: sample.kind === 'image' ? 'image/webp' : 'application/zip',
    bytes: 2048,
    width: sample.width,
    height: sample.height,
    state: 'ready',
    url: `/api/media/attachments/${sample.id}/${sample.kind === 'image' ? 'preview' : 'file'}`,
    kind: sample.kind,
    name: sample.name
  }));
}

/** Drafts left in the composer by an earlier visit, so there is no file and no blob. */
function restore(key: string, samples: Sample[], context: 'dm' | 'room'): Record<string, Reply> {
  localStorage.setItem(`voice-room:attachment-drafts:${key}`, JSON.stringify(samples.map(({ id }) => id)));
  return Object.fromEntries(
    samples.map((sample) => [
      `GET /api/media/attachments/${sample.id}`,
      { body: { ok: true, attachment: draftOf(sample, context) } }
    ])
  );
}

/** Keeps every post to `path` waiting until the test lets it through. */
function holdPosts(path: string): () => Promise<void> {
  const answer = globalThis.fetch.bind(globalThis);
  const waiting: Array<() => void> = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (init?.method === 'POST' && url === path) await new Promise<void>((resolve) => waiting.push(resolve));
    return answer(input, init);
  });
  return async () => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    defined(waiting.shift(), 'a waiting post')();
  };
}

/** The pictures and files under `root`, as they take their place in the chat. */
function filesShown(root: Element) {
  return {
    photos: [...root.querySelectorAll('.attachment-mosaic__tile')].map((tile) => {
      const image = defined(tile.querySelector('img'), 'the picture');
      return {
        id: tile.getAttribute('data-attachment-id'),
        src: image.getAttribute('src'),
        width: image.getAttribute('width'),
        height: image.getAttribute('height'),
        shape: instanceOf(tile, HTMLElement, 'the tile').style.getPropertyValue('--attachment-aspect')
      };
    }),
    files: [...root.querySelectorAll('.message-bubble__file')].map((file) => file.textContent),
    downloads: [...root.querySelectorAll('.message-bubble__file a')].map((link) => link.getAttribute('href'))
  };
}

const posted = (calls: ReturnType<typeof stubFetch>['calls'], path: string): unknown[] =>
  calls.filter(({ method, url }) => method === 'POST' && url === path).map(({ body }) => body);
const outgoing = () => screen.queryByRole('list', { name: 'Неотправленные сообщения' });
const pendingList = () => screen.findByRole('list', { name: 'Неотправленные сообщения' });
const sentRow = (id: string) => document.querySelector(`[data-message-id="${id}"]`);
const allPhotos = () => document.querySelectorAll('.attachment-mosaic__tile').length;

// --- direct chats ---------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function earlier(from: 'me' | 'ada', at = Date.now()): DirectHistoryMessage {
  return {
    kind: 'dm',
    id: 'earlier',
    createdAt: at,
    content: { type: 'text', text: 'раньше' },
    cursor: 'c1',
    readCursor: 'c1',
    author: { userId: from },
    recipientId: from === 'me' ? 'ada' : 'me'
  };
}

function directMessage(body: string, attachments: Attachment[] = [], id = 'sent', reply?: ReplyPreview) {
  return {
    ...(reply && { replyTo: { messageId: reply.messageId }, replyPreview: reply }),
    id,
    senderId: 'me',
    recipientId: 'ada',
    body,
    createdAt: Date.now(),
    editedAt: null,
    readAt: null,
    invite: null,
    attachments
  };
}

async function openDm(
  samples: Sample[],
  options: {
    portrait?: boolean;
    from?: 'me' | 'ada';
    at?: number;
    send?: Reply;
    body?: string;
    reply?: ReplyPreview | undefined;
  } = {}
) {
  const { calls } = stubFetch({
    ...restore('account:me:dm:ada', samples, 'dm'),
    'GET /api/dm/ada/history?mode=latest&limit=50': {
      body: {
        ok: true,
        contractVersion: 1,
        mode: 'latest',
        messages: [earlier(options.from ?? 'me', options.at)],
        pageInfo: { hasMoreBefore: false, hasMoreAfter: false },
        contact: {
          peer: ada,
          isFriend: true,
          canMessage: true,
          messageReason: 'allowed',
          canCall: false
        }
      }
    },
    '/api/dm/conversations': { body: { ok: true, conversations: [] } },
    'POST /api/dm/ada': options.send ?? {
      body: { ok: true, message: directMessage(options.body ?? '', sentFiles(samples, 'dm'), 'sent', options.reply) }
    }
  });
  const release = holdPosts('/api/dm/ada');
  useSessionStore(pinia).setUser(self);
  const lobby = useLobbyStore(pinia);
  const stop = lobby.init(self.id);
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.receive({ type: 'ready', payload: { userId: self.id } });
  await lobby.openDm(ada.id);
  render(DmView, {
    props: { self, portrait: Boolean(options.portrait) },
    global: { plugins: [pinia], provide: { [LOBBY_KEY]: lobby } }
  });
  if (samples.length) await ready();
  return { calls, release, socket, lobby, stop };
}

const send = () => userEvent.click(screen.getByRole('button', { name: 'Отправить' }));

// The restored drafts are asked about before they can be sent.
const ready = () =>
  vi.waitFor(() => expect(screen.getByRole('button', { name: 'Отправить' }).hasAttribute('disabled')).toBe(false));

test.each([
  { portrait: false, caption: 'смотри' },
  { portrait: false, caption: '' },
  { portrait: true, caption: 'смотри' },
  { portrait: true, caption: '' }
])(
  'a direct message with files is drawn as sent while on its way (portrait: $portrait, caption: «$caption»)',
  async ({ portrait, caption }) => {
    const samples = [photo('one'), photo('two', 600, 900), photo('three', null, null), archive];
    const { calls, release, stop } = await openDm(samples, { portrait, body: caption });
    try {
      if (caption) await userEvent.type(screen.getByRole('textbox'), caption);
      await send();

      const list = await pendingList();
      const pending = filesShown(list);
      expect(pending.photos.map(({ id }) => id)).toEqual(['one', 'two', 'three']);
      expect(pending.photos[1]).toEqual({
        id: 'two',
        src: '/api/media/attachments/two/preview',
        width: '600',
        height: '900',
        shape: '600/900'
      });
      expect(pending.downloads).toEqual(['/api/media/attachments/zip/file']);
      expect(within(list).queryByText(/Вложений/)).toBeNull();
      // Nothing opens a picture of a message that does not exist yet.
      expect(list.querySelector('.attachment-mosaic')?.hasAttribute('inert')).toBe(true);
      expect(within(list).getByRole('img', { name: 'Отправляется' })).toBeTruthy();
      // It goes on in the own run above, as the sent copy will.
      expect(list.classList.contains('outgoing-messages--continues')).toBe(true);

      await release();
      await vi.waitFor(() => expect(outgoing()).toBeNull());
      const row = defined(sentRow('sent'), 'the sent message');
      expect(filesShown(row)).toEqual(pending);
      const body = defined(posted(calls, '/api/dm/ada')[0], 'the request body');
      expect(Object.keys(parse(SendDirectMessageBody, body)).sort()).toEqual([
        'attachmentIds',
        'idempotencyKey',
        'text'
      ]);
      expect(parse(SendDirectMessageBody, body).attachmentIds).toEqual(['one', 'two', 'three', 'zip']);
    } finally {
      stop();
    }
  }
);

test('a message after the other person starts its own run', async () => {
  const { stop } = await openDm([photo('one')], { from: 'ada' });
  try {
    await send();
    expect((await pendingList()).classList.contains('outgoing-messages--continues')).toBe(false);
  } finally {
    stop();
  }
});

test('a failed message keeps its pictures, goes out again as the same message and can be dropped', async () => {
  let fail = true;
  const samples = [photo('one'), photo('two')];
  const { calls, release, stop } = await openDm(samples, {
    send: () =>
      fail
        ? { status: 500, body: { ok: false, error: 'Сервер недоступен' } }
        : { body: { ok: true, message: directMessage('', sentFiles(samples, 'dm')) } }
  });
  try {
    await send();
    await release();
    const failed = await screen.findByRole('alert');
    expect(filesShown(defined(outgoing(), 'the list')).photos.map(({ id }) => id)).toEqual(['one', 'two']);

    fail = false;
    await userEvent.click(within(failed).getByRole('button', { name: 'Повторить' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(filesShown(defined(outgoing(), 'the list')).photos.map(({ id }) => id)).toEqual(['one', 'two']);
    await release();
    await vi.waitFor(() => expect(sentRow('sent')).not.toBeNull());
    const keys = posted(calls, '/api/dm/ada').map((body) => parse(SendDirectMessageBody, body).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  } finally {
    stop();
  }
});

test('a failed message with pictures can be dropped', async () => {
  const { release, stop } = await openDm([photo('one')], {
    send: { status: 500, body: { ok: false, error: 'Сервер недоступен' } }
  });
  try {
    await send();
    await release();
    await userEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Удалить' }));
    expect(outgoing()).toBeNull();
    expect(allPhotos()).toBe(0);
  } finally {
    stop();
  }
});

test('a direct message whose live copy comes before the answer is shown once', async () => {
  const samples = [photo('one'), photo('two')];
  const { release, socket, lobby, stop } = await openDm(samples);
  try {
    await send();
    await pendingList();

    socket.receive({ type: 'dm.message', payload: { message: directMessage('', sentFiles(samples, 'dm')) } });
    await vi.waitFor(() => expect(sentRow('sent')).not.toBeNull());
    expect(outgoing()).toBeNull();
    expect(allPhotos()).toBe(2);

    await release();
    await vi.waitFor(() => expect(lobby.outboxFor('ada').items).toEqual([]));
    expect(allPhotos()).toBe(2);
  } finally {
    stop();
  }
});

test('a voice message on its way is counted, not drawn', async () => {
  const { release, lobby, stop } = await openDm([]);
  try {
    lobby.outboxFor('ada').enqueue({ text: '', attachmentIds: ['voice'], replyTo: undefined });
    expect(within(await pendingList()).getByText('Вложений: 1')).toBeTruthy();
    await release();
  } finally {
    stop();
  }
});

// --- room chats -----------------------------------------------------------------

function receiveInRoom(message: RoomMessage): void {
  const socket = FakeWebSocket.latest();
  if (socket.readyState !== FakeWebSocket.OPEN) {
    socket.open();
    socket.receive({ type: 'ready', payload: { userId: '' } });
  }
  socket.receive({ type: 'room.chat.message', payload: { roomId: 'room', message } });
}

function roomMessage(text: string, attachments: Attachment[] = [], extra: Partial<RoomMessage> = {}): RoomMessage {
  return {
    authorUserId: null,
    avatarAccent: null,
    avatarColorKey: 'blue',
    avatarUrl: null,
    createdAt: Date.now(),
    editedAt: null,
    id: 'sent',
    name: 'Я',
    peerId: 'me',
    roomId: 'room',
    text,
    attachments,
    ...extra
  };
}

async function openRoom(
  samples: Sample[],
  caption: string,
  options: { from?: 'me' | 'ada'; at?: number; send?: Reply; reply?: ReplyPreview | undefined } = {}
) {
  const writer = options.from ?? 'me';
  const reply = options.reply;
  const { calls } = stubFetch({
    ...restore('room:room', samples, 'room'),
    'GET /api/rooms/room/chat': {
      body: {
        ok: true,
        roomId: 'room',
        messages: [
          roomMessage('раньше', [], {
            id: 'earlier',
            peerId: writer,
            name: writer === 'me' ? 'Я' : 'Ада',
            createdAt: options.at ?? Date.now()
          })
        ]
      }
    },
    'POST /api/rooms/room/read': { body: { ok: true } },
    'POST /api/rooms/room/chat': options.send ?? {
      body: {
        ok: true,
        message: roomMessage(
          caption,
          sentFiles(samples, 'room'),
          reply ? { replyTo: { messageId: reply.messageId }, replyPreview: reply } : {}
        )
      }
    }
  });
  const release = holdPosts('/api/rooms/room/chat');
  render(RoomChatPanel, {
    props: { roomId: 'room', peerId: 'me', sessionToken: 'token', resolveDisplayName: () => 'Я', onToast: vi.fn() },
    global: { plugins: [pinia] }
  });
  await screen.findByText('раньше');
  // Without drafts the button waits for text.
  if (samples.length) await ready();
  return { calls, release };
}

test.each([
  { portrait: false, caption: 'смотри' },
  { portrait: false, caption: '' },
  { portrait: true, caption: 'смотри' }
])(
  'a room message with files is drawn as sent while on its way (portrait: $portrait, caption: «$caption»)',
  async ({ portrait, caption }) => {
    stubMatchMedia(portrait ? [PORTRAIT_PHONE_QUERY] : []);
    const samples = [photo('one'), archive];
    const { calls, release } = await openRoom(samples, caption);
    if (caption) await userEvent.type(screen.getByRole('textbox'), caption);
    await send();

    const list = await pendingList();
    const pending = filesShown(list);
    expect(pending.photos.map(({ src }) => src)).toEqual(['/api/media/attachments/one/preview']);
    expect(within(list).queryByText(/Вложений/)).toBeNull();
    // Said to a screen reader without a line that the sent copy would not have.
    const status = within(list).getByRole('status');
    expect(status.textContent?.trim()).toBe('Отправляется…');
    expect(status.classList.contains('outgoing-messages__status')).toBe(false);
    expect(list.classList.contains('outgoing-messages--continues')).toBe(true);

    await release();
    await vi.waitFor(() => expect(outgoing()).toBeNull());
    expect(filesShown(defined(sentRow('sent'), 'the sent message'))).toEqual(pending);
    const sent = posted(calls, '/api/rooms/room/chat')[0];
    expect(Object.keys(parse(PostRoomMessageBody, sent)).sort()).toEqual([
      'attachmentIds',
      ...(caption ? ['content'] : []),
      'idempotencyKey',
      'name',
      'peerId',
      'sessionToken',
      'text'
    ]);
  }
);

test('a room message with files whose live copy comes before the answer is shown once', async () => {
  const samples = [photo('one')];
  const { release } = await openRoom(samples, '');
  await send();
  await pendingList();

  receiveInRoom(roomMessage('', sentFiles(samples, 'room')));
  await vi.waitFor(() => expect(sentRow('sent')).not.toBeNull());
  expect(outgoing()).toBeNull();
  expect(allPhotos()).toBe(1);
  await release();
});

// --- where a message on its way stands -------------------------------------------

/** What stands in a message's bubble, top to bottom. */
function partsOf(root: Element) {
  const body = defined(root.querySelector('.message-bubble__body'), 'the body of a message');
  return [...body.children].map((child) => {
    const name = defined(child.classList[0], 'the class of a part');
    // The clocks of the two sides differ, so only the time's place is compared.
    if (name === 'phone-message__meta') return { name, text: '' };
    return { name: name.endsWith('__content') ? 'content' : name, text: child.textContent?.trim() };
  });
}

/** The face, name and time over a run, or nothing where `root` starts no run. */
function headerOf(root: Element | null) {
  const meta = root?.querySelector('.dm-group__meta, .room-chat-group__meta');
  if (!root || !meta) return null;
  return {
    author: meta.querySelector('[data-vr-part="message-author"]')?.textContent?.trim(),
    time: Boolean(meta.querySelector('time')),
    face: Boolean(root.querySelector('[data-vr-part="message-avatar"]'))
  };
}

async function replyToEarlier(): Promise<void> {
  await fireEvent.contextMenu(defined(sentRow('earlier'), 'the earlier message'));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Ответить' }));
  await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

const quote = (from: 'me' | 'ada'): ReplyPreview => ({
  messageId: 'earlier',
  deleted: false,
  author: { id: from, name: from === 'me' ? 'Я' : 'Ада' },
  text: 'раньше'
});

const PLACES = [
  { portrait: false, from: 'me' as const, reply: false },
  { portrait: false, from: 'ada' as const, reply: false },
  { portrait: false, from: 'me' as const, reply: true },
  { portrait: false, from: 'ada' as const, reply: true },
  { portrait: true, from: 'me' as const, reply: false },
  { portrait: true, from: 'ada' as const, reply: true }
];

/** Compares the pending row with what takes its place; `from` is who wrote the message above. */
async function expectSamePlace(
  release: () => Promise<void>,
  { portrait, from }: { portrait: boolean; from: 'me' | 'ada' }
): Promise<void> {
  const list = await pendingList();
  const item = within(list).getByRole('listitem');
  const parts = partsOf(item);
  const header = headerOf(item.querySelector('.dm-group, .room-chat-group'));
  const continues = list.classList.contains('outgoing-messages--continues');
  expect(continues).toBe(from === 'me');

  await release();
  await vi.waitFor(() => expect(outgoing()).toBeNull());
  const row = defined(sentRow('sent'), 'the sent message');
  expect(partsOf(row)).toEqual(parts);
  const run = defined(row.closest('.dm-group, .room-chat-group'), 'the run of the sent message');
  if (from === 'ada') expect(run.contains(sentRow('earlier'))).toBe(false);
  // A phone names nobody over one's own messages; a desktop does over a run that starts here.
  expect(header).toEqual(from === 'me' || portrait ? null : headerOf(run));
  if (!portrait) expect(headerOf(run)).toEqual({ author: 'Я', time: true, face: true });
}

test.each(PLACES)(
  'a direct text takes the place of the sent one (portrait: $portrait, after: $from, reply: $reply)',
  async ({ portrait, from, reply }) => {
    const { release, stop } = await openDm([], {
      portrait,
      from,
      body: 'привет',
      reply: reply ? quote(from) : undefined
    });
    try {
      if (reply) await replyToEarlier();
      await userEvent.type(screen.getByRole('textbox'), 'привет');
      await send();
      const list = await pendingList();
      expect(list.querySelector('.reply-preview')?.hasAttribute('inert') ?? false).toBe(reply);
      await expectSamePlace(release, { portrait, from });
    } finally {
      stop();
    }
  }
);

test.each(PLACES)(
  'a room text takes the place of the sent one (portrait: $portrait, after: $from, reply: $reply)',
  async ({ portrait, from, reply }) => {
    stubMatchMedia(portrait ? [PORTRAIT_PHONE_QUERY] : []);
    const { release } = await openRoom([], 'привет', { from, reply: reply ? quote(from) : undefined });
    if (reply) await replyToEarlier();
    await userEvent.type(screen.getByRole('textbox'), 'привет');
    await send();
    const list = await pendingList();
    expect(list.querySelector('.reply-preview')?.hasAttribute('inert') ?? false).toBe(reply);
    expect(within(list).getByRole('status').textContent?.trim()).toBe('Отправляется…');
    expect(within(list).queryByRole('img', { name: 'Отправляется' })).toBeNull();
    await expectSamePlace(release, { portrait, from });
  }
);

test.each([
  { chat: 'direct', open: async () => (await openDm([], { at: Date.now() - DAY_MS, body: 'привет' })).stop },
  {
    chat: 'room',
    open: async () => {
      await openRoom([], 'привет', { at: Date.now() - DAY_MS });
      return () => {};
    }
  }
])('the first $chat message of a day comes with the day line and the header', async ({ open }) => {
  const stop = await open();
  try {
    await userEvent.type(screen.getByRole('textbox'), 'привет');
    await send();
    const list = await pendingList();
    expect(list.querySelector('[data-vr-part="chat-day"]')?.textContent?.trim()).toBe('Сегодня');
    expect(headerOf(list)).toEqual({ author: 'Я', time: true, face: true });
    expect(list.classList.contains('outgoing-messages--continues')).toBe(false);
  } finally {
    stop();
  }
});

test('only the first of two messages on their way has the run header', async () => {
  const { stop } = await openDm([], { from: 'ada' });
  try {
    await userEvent.type(screen.getByRole('textbox'), 'раз');
    await send();
    await userEvent.type(screen.getByRole('textbox'), 'два');
    await send();
    const items = within(await pendingList()).getAllByRole('listitem');
    expect(items.map((item) => Boolean(headerOf(item)))).toEqual([true, false]);
  } finally {
    stop();
  }
});

// --- the live copy of a text before the answer ------------------------------------

const pendingCount = () => {
  const list = outgoing();
  return list ? within(list).getAllByRole('listitem').length : 0;
};
const sentTexts = () =>
  [...document.querySelectorAll('[data-message-id] .dm-group__content, [data-message-id] .room-chat-group__content')]
    .map((content) => content.textContent?.trim())
    .filter((text) => text !== 'раньше');

test('two same direct texts in a row are each shown once when live copies come first', async () => {
  let answered = 0;
  const { calls, release, socket, stop } = await openDm([], {
    send: () => ({ body: { ok: true, message: directMessage('ок', [], `copy-${++answered}`) } })
  });
  try {
    for (let sent = 0; sent < 2; sent += 1) {
      await userEvent.type(screen.getByRole('textbox'), 'ок');
      await send();
    }
    expect(pendingCount()).toBe(2);

    socket.receive({ type: 'dm.message', payload: { message: directMessage('ок', [], 'copy-1') } });
    await vi.waitFor(() => expect(sentTexts()).toEqual(['ок']));
    // The second has not reached the server: the copy of the first is not its own.
    expect(pendingCount()).toBe(1);

    await release();
    await vi.waitFor(() => expect(posted(calls, '/api/dm/ada')).toHaveLength(1));
    // Nor is it once the first is answered and the second goes out.
    await nextTick();
    expect(pendingCount()).toBe(1);

    socket.receive({ type: 'dm.message', payload: { message: directMessage('ок', [], 'copy-2') } });
    await vi.waitFor(() => expect(sentTexts()).toEqual(['ок', 'ок']));
    expect(pendingCount()).toBe(0);
    await release();
  } finally {
    stop();
  }
});

test('an older message with the same words does not hide one on its way', async () => {
  const { stop } = await openDm([]);
  try {
    await userEvent.type(screen.getByRole('textbox'), 'раньше');
    await send();
    expect(pendingCount()).toBe(1);
  } finally {
    stop();
  }
});

test('a reply stays on its way when the same words arrive without its quote', async () => {
  const { socket, stop } = await openDm([]);
  try {
    await replyToEarlier();
    await userEvent.type(screen.getByRole('textbox'), 'ок');
    await send();
    socket.receive({ type: 'dm.message', payload: { message: directMessage('ок', [], 'elsewhere') } });
    await vi.waitFor(() => expect(sentTexts()).toEqual(['ок']));
    expect(pendingCount()).toBe(1);
  } finally {
    stop();
  }
});

test('a failed text is not hidden by a message with the same words', async () => {
  const { release, socket, stop } = await openDm([], {
    send: { status: 500, body: { ok: false, error: 'Сервер недоступен' } }
  });
  try {
    await userEvent.type(screen.getByRole('textbox'), 'ок');
    await send();
    await release();
    await screen.findByRole('alert');
    socket.receive({ type: 'dm.message', payload: { message: directMessage('ок', [], 'elsewhere') } });
    await vi.waitFor(() => expect(sentTexts()).toEqual(['ок']));
    expect(pendingCount()).toBe(1);
  } finally {
    stop();
  }
});

test('two same room texts in a row are each shown once when live copies come first', async () => {
  let answered = 0;
  const { calls, release } = await openRoom([], 'ок', {
    send: () => ({ body: { ok: true, message: roomMessage('ок', [], { id: `copy-${++answered}` }) } })
  });
  for (let sent = 0; sent < 2; sent += 1) {
    await userEvent.type(screen.getByRole('textbox'), 'ок');
    await send();
  }

  receiveInRoom(roomMessage('ок', [], { id: 'copy-1' }));
  await vi.waitFor(() => expect(sentTexts()).toEqual(['ок']));
  expect(pendingCount()).toBe(1);
  await release();
  await vi.waitFor(() => expect(posted(calls, '/api/rooms/room/chat')).toHaveLength(1));
  await nextTick();
  expect(pendingCount()).toBe(1);

  receiveInRoom(roomMessage('ок', [], { id: 'copy-2' }));
  await vi.waitFor(() => expect(sentTexts()).toEqual(['ок', 'ок']));
  expect(pendingCount()).toBe(0);
  await release();
});
