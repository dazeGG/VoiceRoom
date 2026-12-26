// What a voice message needs from the direct thread around it: who the other
// person is, and which message comes after it.

import type { InjectionKey } from 'vue';
import type { Attachment } from '@voiceroom/shared/contracts/messages';

interface ThreadMessage {
  id: string;
  senderId: string;
  attachments?: Attachment[] | undefined;
}

export interface VoiceThread {
  peerId: string;
  /** Offers a message's player to the message before it; answers how to withdraw it. */
  register(messageId: string, play: () => void): () => void;
  /** A message played to its end: the one directly after it starts, if it is the same person's voice. */
  ended(messageId: string): void;
}

export const VOICE_THREAD: InjectionKey<VoiceThread> = Symbol('voice-thread');

export function createVoiceThread(peerId: string, messages: () => readonly ThreadMessage[]): VoiceThread {
  // A message can be on screen twice (a phone's menu shows a copy of it): the
  // one registered first is the one in the feed.
  const players = new Map<string, Set<() => void>>();

  return {
    peerId,
    register(messageId, play) {
      const own = players.get(messageId) ?? new Set();
      players.set(messageId, own.add(play));
      return () => {
        own.delete(play);
        if (!own.size) players.delete(messageId);
      };
    },
    ended(messageId) {
      const thread = messages();
      const index = thread.findIndex((message) => message.id === messageId);
      const current = thread[index];
      const next = thread[index + 1];
      if (!current || !next || next.senderId !== current.senderId) return;
      if (!next.attachments?.some((attachment) => attachment.voice)) return;
      players.get(next.id)?.values().next().value?.();
    }
  };
}
