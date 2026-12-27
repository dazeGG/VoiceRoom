// What every voice message of the page session shares: the playback speed, and
// which messages are known to have been listened to.

import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { markVoiceListened } from '@/api/dm';

export const VOICE_SPEEDS = [1, 1.5, 2] as const;

export const useVoiceStore = defineStore('voice', () => {
  const speed = ref<number>(VOICE_SPEEDS[0]);

  // By attachment, over whatever an older copy of the message says: the open
  // thread, a cached one and a page still on its way all read it from here.
  // The mark only ever goes from unheard to listened.
  const listened = reactive(new Set<string>());
  /** Marks the server did not take; the next play tries them again. */
  const unsent = new Set<string>();

  function nextSpeed(): void {
    const index = VOICE_SPEEDS.findIndex((value) => value === speed.value);
    speed.value = VOICE_SPEEDS[(index + 1) % VOICE_SPEEDS.length] ?? VOICE_SPEEDS[0];
  }

  function isUnheard(attachment: Attachment): boolean {
    return attachment.voiceListened === false && !listened.has(attachment.id);
  }

  /** The server says the person it was sent to has started it. */
  function noteListened(attachmentId: string): void {
    listened.add(attachmentId);
    unsent.delete(attachmentId);
  }

  /** An incoming message really started to play: mark it at once, then tell the server. */
  function listen(peerId: string, attachment: Attachment): void {
    const retry = unsent.delete(attachment.id);
    if (!retry && !isUnheard(attachment)) return;
    listened.add(attachment.id);
    void markVoiceListened(peerId, attachment.id).catch(() => unsent.add(attachment.id));
  }

  return { speed, nextSpeed, isUnheard, noteListened, listen };
});
