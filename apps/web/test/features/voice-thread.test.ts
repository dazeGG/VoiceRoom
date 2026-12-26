// Voice messages of a direct thread: what starts after what, the server mark and
// the realtime event that takes the sender's dot away.

import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h, nextTick, provide, ref } from 'vue';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import type { RealtimeEvent } from '@/api/realtime';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import { createVoiceThread, VOICE_THREAD } from '@/shared/chat/voice-thread';
import VoiceMessage from '@/shared/chat/VoiceMessage.vue';
import { stubFetch } from '../fixtures/fetch';
import { notificationPreferences } from '../fixtures/users';
import { heard, stubPlayback, voiceAttachment } from '../helpers/voice';

let emit: (event: RealtimeEvent) => void = () => {};
vi.mock('@/api/realtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppRealtime: () => ({
    subscribe: (onEvent: (event: RealtimeEvent) => void) => {
      emit = onEvent;
      return vi.fn();
    }
  })
}));

let played: HTMLMediaElement[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  ({ played } = stubPlayback());
});

interface Message {
  id: string;
  senderId: string;
  attachments?: Attachment[];
}

const voice = (id: string, senderId: string): Message => ({
  id,
  senderId,
  attachments: [voiceAttachment(`a-${id}`, { voiceListened: false })]
});

/** The messages of a thread as the feed shows them: a player for each voice one. */
function mountThread(messages: Message[]) {
  const shown = ref(messages);
  const Feed = defineComponent({
    setup() {
      provide(
        VOICE_THREAD,
        createVoiceThread('peer', () => shown.value)
      );
      return () =>
        shown.value.flatMap((message) =>
          (message.attachments ?? []).map((attachment) =>
            h(VoiceMessage, {
              key: attachment.id,
              attachment,
              own: message.senderId === 'me',
              messageId: message.id
            })
          )
        );
    }
  });
  return render(Feed);
}

const playingSources = () => played.map((audio) => audio.getAttribute('src'));
const source = (id: string) => `/api/media/attachments/a-${id}/file`;

async function playToEnd(index: number): Promise<void> {
  const audio = played[index];
  heard(audio);
  audio?.dispatchEvent(new Event('ended'));
  await nextTick();
}

test('the next voice message of the same person starts by itself and is marked', async () => {
  const api = stubFetch({
    'POST /api/dm/peer/voice/a-1/listened': { body: { ok: true } },
    'POST /api/dm/peer/voice/a-2/listened': { body: { ok: true } }
  });
  mountThread([voice('1', 'peer'), voice('2', 'peer')]);
  const [first] = screen.getAllByRole('button', { name: 'Слушать' });
  if (!first) throw new Error('no player');
  await userEvent.click(first);
  await playToEnd(0);
  expect(playingSources()).toEqual([source('1'), source('2')]);
  heard(played[1]);
  await vi.waitFor(() => expect(screen.queryAllByRole('img')).toHaveLength(0));
  expect(api.calls.map((call) => call.url)).toEqual([
    '/api/dm/peer/voice/a-1/listened',
    '/api/dm/peer/voice/a-2/listened'
  ]);
});

test.each([
  ['the other person', [voice('1', 'peer'), voice('2', 'me')]],
  ['a text message in between', [voice('1', 'peer'), { id: 't', senderId: 'peer' }, voice('2', 'peer')]],
  ['nothing after it', [voice('1', 'peer')]]
])('playback stops at %s', async (_, messages) => {
  stubFetch({});
  mountThread(messages);
  const [first] = screen.getAllByRole('button', { name: 'Слушать' });
  if (!first) throw new Error('no player');
  await userEvent.click(first);
  await playToEnd(0);
  expect(playingSources()).toEqual([source('1')]);
});

test('the realtime event takes the dot from your own message', async () => {
  stubFetch({
    '/api/friends': { body: { ok: true, friends: [], incomingRequestCount: 0 } },
    '/api/friends/requests': { body: { ok: true, incoming: [], outgoing: [] } },
    '/api/notifications/preferences': { body: { ok: true, preferences: notificationPreferences() } }
  });
  const stop = useLobbyStore().init('me');
  mountThread([voice('1', 'me')]);
  expect(screen.getByRole('img', { name: 'Собеседник ещё не прослушал' })).toBeTruthy();
  emit({ type: 'dm.voice.listened', payload: { peerId: 'peer', messageId: '1', attachmentId: 'a-1' } });
  await vi.waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  stop();
});
