import type { createNativeVoiceMediaRepository } from './native-voice-media.repository.ts';
import type { createPrivateCallMediaRepository } from './private-call-media.repository.ts';
import { normalizeRoomId } from '@voiceroom/shared/validation';
import type { RoomServiceClient } from 'livekit-server-sdk';
import { isNativeVoiceParticipantAbsent } from './livekit-admin.ts';
import type { MediaRegion, RoomMediaAssignment } from './livekit-config.ts';
import { getLiveKitRoomName } from './livekit-token-binding.mts';
import { leaseMediaIdentity, nativeVoiceMedia, type NativeVoiceRepository } from './native-voice.repository.ts';
import {
  type createNativeVoiceWatchdog,
  MAX_NATIVE_VOICE_RETRY_MS,
  MAX_NATIVE_VOICE_WATCHES,
  nativeVoiceRetryDelay
} from './native-voice-watchdog.service.ts';

const DATABASE_LOOKUP_MS = 1_000;
const RECONCILE_MS = 1_000;
type DiscoveryRoom = { name: string; after: string };
type Discovery = {
  region: MediaRegion;
  client: Pick<RoomServiceClient, 'listRooms' | 'listParticipants'>;
  timer?: ReturnType<typeof setTimeout>;
  retryMs: number;
};

export function createNativeVoiceRecovery({
  admin,
  secondaryAdmin,
  repository,
  mediaRepository,
  privateMediaRepository,
  roomPrefix,
  watchdog,
  report
}: {
  admin: Discovery['client'];
  secondaryAdmin?: Discovery['client'];
  repository: NativeVoiceRepository | null;
  mediaRepository?: Pick<ReturnType<typeof createNativeVoiceMediaRepository>, 'recover'> | null;
  privateMediaRepository?: Pick<ReturnType<typeof createPrivateCallMediaRepository>, 'recover'> | null;
  roomPrefix: string;
  watchdog: ReturnType<typeof createNativeVoiceWatchdog>;
  report: (error: unknown) => void;
}) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let discoveries: Discovery[] = [];
  let stopped = true;
  let settling = false;
  let startedAt: Date;

  async function recoverWindows(room: string, identities: string[], media: RoomMediaAssignment) {
    if (!repository) return [];
    const timeout = AbortSignal.timeout(DATABASE_LOOKUP_MS);
    const deadline = new Promise<never>((_, reject) =>
      timeout.addEventListener('abort', () => reject(new Error('Native voice recovery database lookup timed out')), {
        once: true
      })
    );
    const children = identities.filter((identity) => identity.includes('#media.'));
    const voice = identities.filter((identity) => !identity.includes('#media.'));
    const windows = Promise.all([
      voice.length ? repository.recover(room, voice, timeout, media) : [],
      children.length && mediaRepository ? mediaRepository.recover(room, children, media) : [],
      children.length && privateMediaRepository && media.region === 'spb' && media.revision === 0
        ? privateMediaRepository.recover(room, children)
        : []
    ]).then(([owners, mediaChildren, privateChildren]) => [...owners, ...mediaChildren, ...privateChildren]);
    return Promise.race([windows, deadline]);
  }

  async function discover(node: Discovery, remaining?: DiscoveryRoom[]): Promise<void> {
    const retryRooms: DiscoveryRoom[] = [];
    try {
      const rooms = remaining ?? (await node.client.listRooms()).map(({ name }) => ({ name, after: '' }));
      let databaseAvailable = Boolean(repository);
      for (const candidate of rooms) {
        const { name } = candidate;
        if (!discoveries.includes(node)) return;
        if (!name.startsWith(roomPrefix)) continue;
        const [room, suffix] = name.slice(roomPrefix.length).split('~');
        const revision = suffix === undefined ? 0 : Number(suffix);
        if (!room || normalizeRoomId(room) !== room || !Number.isSafeInteger(revision) || revision < 0) continue;
        if (getLiveKitRoomName(room, roomPrefix, revision) !== name) continue;
        const media = { region: node.region, revision };
        let identities: string[];
        try {
          identities = (await node.client.listParticipants(name))
            .map(({ identity }) => identity)
            .filter(
              (identity) =>
                identity > candidate.after &&
                (identity.includes('#voice.') || identity.includes('#owner.') || identity.includes('#media.'))
            )
            .sort();
        } catch (error) {
          if (isNativeVoiceParticipantAbsent(error)) continue;
          report(error);
          retryRooms.push(candidate);
          continue;
        }
        if (identities.length === 0) continue;
        let verified = new Map<string, Awaited<ReturnType<typeof recoverWindows>>[number]>();
        if (databaseAvailable) {
          try {
            verified = new Map(
              (await recoverWindows(room, identities, media)).map((window) => [window.identity, window])
            );
          } catch (error) {
            // Do not wait for PostgreSQL again in this sweep.
            report(error);
            databaseAvailable = false;
          }
        }
        if (!discoveries.includes(node)) return;
        let after = candidate.after;
        for (const identity of identities) {
          const window = verified.get(identity);
          const participant = { room, identity, media };
          const tracked = watchdog.recover(participant, window && { ...window, ...participant }, async () => {
            const [current] = await recoverWindows(room, [identity], media);
            return current ?? null;
          });
          if (!tracked) {
            retryRooms.push({ name, after });
            break;
          }
          after = identity;
        }
      }
      if (retryRooms.length === 0) return;
    } catch (error) {
      report(error);
    }
    if (!discoveries.includes(node)) return;
    node.timer = setTimeout(
      () => void discover(node, retryRooms.length ? retryRooms : undefined),
      nativeVoiceRetryDelay(node.retryMs)
    );
    node.timer.unref();
    node.retryMs = Math.min(node.retryMs * 2, MAX_NATIVE_VOICE_RETRY_MS);
  }

  async function retire(): Promise<void> {
    if (!repository || settling || stopped) return;
    settling = true;
    try {
      for (const settlement of watchdog.settlements()) {
        await repository.finishCleanup(settlement.id, settlement.absent);
        settlement.acknowledge();
      }
      const rows = await repository.retired(MAX_NATIVE_VOICE_WATCHES, watchdog.retirements(), startedAt);
      if (stopped) return;
      for (const row of rows) {
        const { id, room_id: room, retired_at: retiredAt } = row;
        watchdog.retire(
          { room, identity: leaseMediaIdentity(row), media: nativeVoiceMedia(row) },
          id,
          retiredAt.getTime()
        );
      }
    } catch {
      // The durable handoff resumes on the next database sweep.
    } finally {
      settling = false;
    }
  }

  return {
    start() {
      if (timer) return;
      stopped = false;
      startedAt = new Date();
      discoveries = [{ region: 'spb', client: admin, retryMs: RECONCILE_MS }];
      if (secondaryAdmin) discoveries.push({ region: 'moscow', client: secondaryAdmin, retryMs: RECONCILE_MS });
      for (const node of discoveries) void discover(node);
      void retire();
      timer = setInterval(() => void retire(), RECONCILE_MS);
      timer.unref();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const node of discoveries) clearTimeout(node.timer);
      discoveries = [];
      timer = undefined;
    }
  };
}
