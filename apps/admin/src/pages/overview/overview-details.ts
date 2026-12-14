import type { LiveRoom, LiveRoomPeer } from '@voiceroom/shared/contracts/admin';
import { CALL_FEEDBACK_BAD_TAGS } from '@voiceroom/shared/contracts/feedback';
import { CALL_FEEDBACK_TAG_LABELS } from '@voiceroom/shared/feedback-labels';

const badTags: ReadonlySet<string> = new Set(CALL_FEEDBACK_BAD_TAGS);

export function badFeedbackTags<T extends { tag: string; count: number }>(tags: readonly T[]): T[] {
  return tags.filter(({ tag }) => badTags.has(tag)).sort((a, b) => b.count - a.count);
}

export function tagLabel(tag: string): string {
  const labels: Record<string, string> = CALL_FEEDBACK_TAG_LABELS;
  return labels[tag] ?? tag;
}

export const roomName = (room: Pick<LiveRoom, 'roomId' | 'name'>) => room.name || room.roomId;

/** How the voices in a room are now, in one phrase and the tone of its dot; grey while nothing was measured. */
export function connectionOf(peers: readonly Pick<LiveRoomPeer, 'network'>[]): {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  text: string;
} {
  const bad = peers.filter((peer) => peer.network === 'bad').length;
  const unstable = peers.filter((peer) => peer.network === 'unstable').length;
  if (bad > 0) return { tone: 'danger', text: `Плохая у ${bad}` };
  if (unstable > 0) return { tone: 'warning', text: `Нестабильная у ${unstable}` };
  if (peers.some((peer) => peer.network === 'good')) return { tone: 'success', text: 'Хорошая' };
  return { tone: 'neutral', text: 'Нет данных' };
}
