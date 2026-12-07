import type { RemoteTrackPublication, Room } from 'livekit-client';
import type {
  NativeVoiceMediaSource,
  NativeVoiceMediaRequest,
  NativeVoiceMediaAdmission,
  NativeVoiceMediaLeaseRequest,
  NativeVoiceMediaAcknowledgement
} from '@voiceroom/shared/contracts/admission';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import { state } from '../core/room-runtime.store';
import { loadLiveKitClient } from '../media/livekit-runtime';
import { publishLocalCameraForRoom, publishLocalScreenTracksForRoom } from './livekit/local-publications';

export type OwnerMediaSource = NativeVoiceMediaSource;
type Seat = Omit<NativeVoiceMediaLeaseRequest, 'version' | 'mediaLeaseId'>;

export interface NativeOwnerMediaApi {
  admit(input: NativeVoiceMediaRequest): Promise<NativeVoiceMediaAdmission>;
  lease(
    action: 'activate' | 'renew' | 'retire',
    input: NativeVoiceMediaLeaseRequest
  ): Promise<NativeVoiceMediaAcknowledgement>;
}

export interface NativeOwnerMediaProjection {
  /** Installs source-filtered video and screen subscriptions before connecting. */
  bind(room: Room): () => void;
  sync(room: Room): void;
}

const allowedSources = new Set<string>(['camera', 'screen_share', 'screen_share_audio']);

function rejectVoice(
  publication: Pick<RemoteTrackPublication, 'isSubscribed' | 'isDesired' | 'setSubscribed'> & {
    source: string;
    kind: string;
  }
): void {
  if (
    !allowedSources.has(publication.source) ||
    (publication.source === 'screen_share_audio' ? publication.kind !== 'audio' : publication.kind !== 'video')
  ) {
    if (publication.isSubscribed || publication.isDesired) publication.setSubscribed(false);
  }
}

type Attempt = { operationId: string; sources: OwnerMediaSource[]; mediaLeaseId?: string };

export class NativeOwnerMedia {
  private socket: Room | undefined;
  private active = false;
  private projecting = false;
  private closed = false;
  private attempt: Attempt | undefined;
  private work: Promise<boolean> = Promise.resolve(true);
  private disconnect: Promise<void> = Promise.resolve();
  private retiringSocket: Room | undefined;
  private retirement: Promise<boolean> | undefined;
  private renewalTimer: ReturnType<typeof setTimeout> | undefined;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private detachProjection: (() => void) | undefined;

  constructor(
    private readonly parent: Seat,
    private readonly current: () => boolean,
    private readonly onFailure: () => void,
    private readonly api: NativeOwnerMediaApi,
    private readonly projection: NativeOwnerMediaProjection
  ) {}

  get room(): Room | undefined {
    return this.active && this.eligible() ? this.socket : undefined;
  }

  private eligible(): boolean {
    return (
      !this.closed &&
      !state.callId &&
      !state.livekitRoom &&
      this.current() &&
      state.roomId === this.parent.roomId &&
      state.peerId === this.parent.peerId &&
      state.sessionToken === this.parent.sessionToken
    );
  }

  ensure(sources: readonly OwnerMediaSource[]): Promise<boolean> {
    const requested = [...new Set(sources)];
    this.work = this.work
      .then(async () => {
        if (!this.eligible() || requested.some((source) => !allowedSources.has(source))) return false;
        const previous = this.attempt;
        if (
          previous &&
          this.active &&
          requested.length === previous.sources.length &&
          requested.every((source) => previous.sources.includes(source))
        )
          return true;
        if (previous) await this.endAttempt();
        if (!this.eligible()) return false;
        const mounted = await this.start(requested);
        if (!mounted) this.stopLocal();
        return mounted;
      })
      .catch(() => {
        this.stopLocal();
        return false;
      });
    return this.work;
  }

  idle(): Promise<boolean> {
    this.work = this.work.then(() => this.endAttempt()).catch(() => false);
    return this.work;
  }

  private stopLocal(): void {
    this.active = false;
    clearTimeout(this.renewalTimer);
    clearTimeout(this.expiryTimer);
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    try {
      this.detachProjection?.();
    } catch {
      // Receiver cleanup can race an SDK disconnect. Keep retiring the publishing lease.
    }
    this.detachProjection = undefined;
    socket.removeAllListeners();
    const local = socket.localParticipant.trackPublications;
    if (
      state.localCameraPublication &&
      local.get(state.localCameraPublication.trackSid) === state.localCameraPublication
    )
      state.localCameraPublication = null;
    for (const [id, publication] of state.localScreenPublications)
      if (local.get(publication.trackSid) === publication) state.localScreenPublications.delete(id);
    this.retiringSocket = socket;
    this.disconnect = socket.disconnect(false);
    void this.disconnect.catch(() => {});
  }

  retire(): Promise<boolean> {
    this.closed = true;
    this.stopLocal();
    this.retirement ??= this.work
      .then(() => this.endAttempt())
      .catch(() => false)
      .then((ok) => {
        if (!ok) this.retirement = undefined;
        return ok;
      });
    return this.retirement;
  }

  private fail(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopLocal();
    this.onFailure();
  }

  private async restoreLocal(socket: Room, sources: readonly OwnerMediaSource[]): Promise<void> {
    const camera = state.localCameraStream;
    if (camera && sources.includes('camera')) {
      const current = () => this.room === socket && state.localCameraStream === camera;
      const publication = await publishLocalCameraForRoom(socket, camera, current);
      if (current()) state.localCameraPublication = publication;
    }
    const screen = state.localScreenStream;
    if (
      screen &&
      sources.includes('screen_share') &&
      (!screen.getAudioTracks().length || sources.includes('screen_share_audio'))
    ) {
      const current = () => this.room === socket && state.localScreenStream === screen;
      const publications = await publishLocalScreenTracksForRoom(socket, screen, current);
      if (current()) state.localScreenPublications = publications;
    }
  }

  private async openSocket(token: string, url: string, identity: string, roomName: string): Promise<Room | undefined> {
    const { Room, RoomEvent } = await loadLiveKitClient();
    if (!this.eligible()) return;
    const socket = new Room({ adaptiveStream: false, dynacast: true, stopLocalTrackOnUnpublish: false });
    this.socket = socket;
    const lost = () => {
      if (this.socket === socket && this.eligible()) this.fail();
    };
    socket.on(RoomEvent.TrackSubscribed, (_track, publication) => rejectVoice(publication));
    socket.on(RoomEvent.Reconnecting, lost);
    socket.on(RoomEvent.SignalReconnecting, lost);
    socket.on(RoomEvent.Disconnected, lost);
    this.detachProjection = this.projection.bind(socket);
    await socket.connect(url, token, { autoSubscribe: false });
    if (this.socket !== socket || !this.eligible()) {
      await socket.disconnect(false);
      return;
    }
    if (socket.localParticipant.identity !== identity || socket.name !== roomName) throw Error('Wrong companion seat');
    this.projection.sync(socket);
    return socket;
  }

  sync(): void {
    const room = this.room;
    if (!room || this.projecting) return;
    this.projecting = true;
    try {
      this.projection.sync(room);
      for (const participant of room.remoteParticipants.values()) participant.trackPublications.forEach(rejectVoice);
    } finally {
      this.projecting = false;
    }
  }

  private async admit(attempt: Attempt): Promise<NativeVoiceMediaAdmission> {
    const grant = await this.api.admit({
      ...this.parent,
      version: 1,
      operationId: attempt.operationId,
      sources: attempt.sources
    });
    if (
      grant.ownerLeaseId !== this.parent.leaseId ||
      grant.identity !== nativeVoiceMediaIdentity(this.parent.peerId, grant.mediaLeaseId) ||
      grant.sources.length !== attempt.sources.length ||
      !attempt.sources.every((source) => grant.sources.includes(source))
    )
      throw Error('Wrong companion admission');
    attempt.mediaLeaseId = grant.mediaLeaseId;
    return grant;
  }

  private async receipt(action: 'activate' | 'renew' | 'retire', attempt: Attempt): Promise<number> {
    if (!attempt.mediaLeaseId) throw Error('Missing companion lease');
    const result = await this.api.lease(action, { ...this.parent, version: 1, mediaLeaseId: attempt.mediaLeaseId });
    if (
      result.ownerLeaseId !== this.parent.leaseId ||
      result.mediaLeaseId !== attempt.mediaLeaseId ||
      (action !== 'retire' && result.expiresAt <= Date.now())
    )
      throw Error('Unconfirmed companion lease');
    return result.expiresAt;
  }

  private async start(sources: OwnerMediaSource[]): Promise<boolean> {
    const attempt: Attempt = { operationId: crypto.randomUUID(), sources };
    this.attempt = attempt;
    const grant = await this.admit(attempt);
    if (!this.eligible() || grant.expiresAt <= Date.now()) return false;
    this.expiryTimer = setTimeout(() => this.fail(), grant.expiresAt - Date.now());
    const socket = await this.openSocket(grant.token, grant.url, grant.identity, grant.room);
    if (!socket || !this.eligible()) return false;
    const expiry = await this.receipt('activate', attempt);
    if (socket !== this.socket || !this.eligible()) return false;
    this.active = true;
    this.schedule(attempt, expiry);
    await this.restoreLocal(socket, sources);
    return this.room === socket;
  }

  private schedule(attempt: Attempt, expiry: number): void {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = setTimeout(() => this.fail(), expiry - Date.now());
    this.renewalTimer = setTimeout(() => {
      if (this.attempt !== attempt || !this.room) return;
      void this.receipt('renew', attempt)
        .then((next) => {
          if (this.attempt === attempt && this.room) this.schedule(attempt, next);
        })
        .catch(() => {
          if (this.attempt === attempt && this.room) this.fail();
        });
    }, 20_000);
  }

  private async endAttempt(): Promise<boolean> {
    this.stopLocal();
    const attempt = this.attempt;
    if (!attempt) return true;
    // Replay the original idempotent admission when its response was lost. A
    // fresh operation could reserve a second publishing identity.
    if (!attempt.mediaLeaseId) await this.admit(attempt);
    await this.receipt('retire', attempt);
    await this.disconnect.catch(() => this.retiringSocket?.disconnect(false));
    this.retiringSocket = undefined;
    if (this.attempt === attempt) this.attempt = undefined;
    return true;
  }
}
