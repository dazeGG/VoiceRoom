import http from 'node:http';
import { createWidgetRuntimeOwner, type WidgetRuntimeOwner } from '../rooms/widget-runtime-owner.repository.ts';
import net from 'node:net';
import { URL } from 'node:url';
import { RoomServiceClient } from 'livekit-server-sdk';
import type pg from 'pg';
import { createDbPool } from '../../platform/db/pool.ts';
import { readDatabaseConfig } from '../../lib/config.ts';
import { createGateCredentialSigner, type GateClaims } from './gate-credential-signer.ts';
import {
  createCredentialBoundaryService,
  type CredentialBoundaryService,
  type GateRoomStore
} from './credential-boundary.service.ts';
import { kyselyOn } from '../../platform/db/kysely.ts';
import { createGateCredentialRepository } from './gate-credential.repository.ts';
import { createNativeVoiceMediaRepository } from './native-voice-media.repository.ts';
import { createPrivateCallOwnerRepository } from './private-call-owner.repository.ts';
import { createPrivateCallMediaRepository } from './private-call-media.repository.ts';
import { callGateAllows } from './call-gate.repository.ts';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { createLogger } from '../../lib/logger.ts';
import { DEFAULT_ROOM_PREFIX, getLiveKitRoomName, verifyAccessTokenBinding } from './livekit-token-binding.mts';
import { readLiveKitGateConfig } from '../../app/config.ts';
import { createPersonalLogger } from '../../platform/personal-logger.ts';
import { createNativeVoiceRepository } from './native-voice.repository.ts';
import { createNativeVoiceRecovery } from './native-voice-recovery.service.ts';
import {
  isUuid,
  nativeVoiceIdentity,
  nativeVoiceMediaIdentity,
  nativeVoiceOwnerIdentity
} from '@voiceroom/shared/validation';
import { NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS, removeNativeVoiceParticipant } from './livekit-admin.ts';
import { liveKitHttpUrl, type RoomMediaAssignment } from './livekit-config.ts';
import {
  destroySocket,
  forwardUpgrade,
  isSocketWritable,
  UPGRADE_TIMEOUT_MS,
  endSocket,
  type GateSocket
} from './livekit-upgrade-tunnel.service.ts';
import { createNativeVoiceWatchdog, type CompanionWindow } from './native-voice-watchdog.service.ts';

const DEFAULT_GATE_PATH = '/rtc';
const VALIDATE_TIMEOUT_MS = 5_000;
const MEDIA_ASSIGNMENT_POLL_MS = 2_000;

type GateLogger = { warn(...args: unknown[]): void; error(...args: unknown[]): void };
type GateMediaAssignment = RoomMediaAssignment & { roomId: string };
type GateDecision =
  | {
      ok: true;
      claims: GateClaims;
      strippedPath: string;
      widget?: boolean;
      call?: boolean;
      generation?: string;
      companion?: CompanionWindow;
      media?: GateMediaAssignment;
    }
  | { ok: false; code: string; strippedPath: string };

// The probe goes on as a GET without a body: a body length passed along would
// make the upstream read the next request on the connection as that body.
const VALIDATE_DROPPED_HEADERS = new Set([
  'x-vr-gate-credential',
  'connection',
  'content-length',
  'expect',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

function normalizeGatePath(value: string): string {
  const path = (value || DEFAULT_GATE_PATH).trim();
  return path.startsWith('/') ? path : `/${path}`;
}

function cleanUpstreamUrl(value: string): URL {
  const parsed = new URL(value || 'ws://127.0.0.1:7880');
  if (parsed.protocol !== 'ws:')
    throw new Error('LIVEKIT_INTERNAL_URL must be ws:// because the auth gate uses a raw TCP upstream');
  return parsed;
}

function extractCredential(requestUrl?: string): { credential: string; strippedPath: string } {
  const parsed = new URL(requestUrl || '/', 'ws://gate.local');
  const credential = parsed.searchParams.get('vr_gate_credential') || '';
  parsed.searchParams.delete('vr_gate_credential');
  return { credential, strippedPath: `${parsed.pathname}${parsed.search}` };
}

function deny(socket: GateSocket, code = 403, reason = 'Forbidden'): void {
  if (!isSocketWritable(socket)) {
    destroySocket(socket);
    return;
  }
  const response = `HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
  try {
    if (typeof socket.end === 'function') endSocket(socket, response);
    else {
      socket.write(response);
      destroySocket(socket);
    }
  } catch {
    destroySocket(socket);
  }
}

// The path that goes upstream, or null when the request target is not a URL.
function upstreamPath(requestUrl: string | undefined): string | null {
  return URL.parse(requestUrl || '/', 'ws://gate.local')?.pathname ?? null;
}

// LiveKit gets the normalised path, so that is the one to check. An encoded
// slash survives normalisation and LiveKit would decode it into a separator.
function isSignalPath(requestUrl: string | undefined, gatePath: string): boolean {
  const pathname = upstreamPath(requestUrl);
  if (!pathname || !requestUrl?.startsWith(gatePath) || /%(?:2f|5c)/i.test(pathname)) return false;
  return pathname === gatePath || pathname.startsWith(gatePath.endsWith('/') ? gatePath : `${gatePath}/`);
}

// livekit-client calls `<signal path>/validate` (v0 or v1) with the same query
// after a failed connect to learn why. Answering 404 made it conclude the
// server lacks v1 signaling, retry on the v0 path and report the wrong error.
function isValidatePath(requestUrl: string | undefined, gatePath: string): boolean {
  const pathname = upstreamPath(requestUrl);
  return pathname === `${gatePath}/validate` || pathname === `${gatePath}/v1/validate`;
}

function buildUpstreamUpgradeRequest({
  request,
  strippedPath,
  upstream
}: {
  request: http.IncomingMessage;
  strippedPath: string;
  upstream: URL;
}): string {
  const headers: Record<string, string | string[] | undefined> = { ...request.headers };
  delete headers['vr_gate_credential'];
  delete headers['x-vr-gate-credential'];
  headers.host = upstream.host;
  const lines = [`GET ${strippedPath || DEFAULT_GATE_PATH} HTTP/1.1`];
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) lines.push(`${key}: ${item}`);
    } else if (value !== undefined) {
      lines.push(`${key}: ${value}`);
    }
  }
  lines.push('\r\n');
  return lines.join('\r\n');
}

function createLiveKitAuthGateService({
  apiKey,
  apiSecret,
  boundary,
  gatePath = DEFAULT_GATE_PATH,
  logger = createLogger({ name: 'api' }),
  pool,
  roomPrefix = DEFAULT_ROOM_PREFIX,
  roomStore,
  lookupRoomMedia,
  secret,
  secondaryUpstreamUrl,
  secondaryApiKey,
  secondaryApiSecret,
  superviseWidgets = true,
  upgradeTimeoutMs = UPGRADE_TIMEOUT_MS,
  upstreamUrl = process.env.LIVEKIT_INTERNAL_URL || process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880'
}: {
  apiKey?: string;
  apiSecret?: string;
  boundary?: Pick<CredentialBoundaryService, 'authorizeCredential' | 'assertReady'>;
  gatePath?: string;
  logger?: GateLogger;
  pool?: pg.Pool | null;
  roomPrefix?: string;
  roomStore?: GateRoomStore | undefined;
  lookupRoomMedia?: (roomId: string) => Promise<RoomMediaAssignment | null>;
  secret?: unknown;
  secondaryUpstreamUrl?: string | undefined;
  secondaryApiKey?: string | undefined;
  secondaryApiSecret?: string | undefined;
  superviseWidgets?: boolean;
  upgradeTimeoutMs?: number;
  upstreamUrl?: string;
} = {}) {
  const path = normalizeGatePath(gatePath);
  const upstream = cleanUpstreamUrl(upstreamUrl);
  const secondaryUpstream = secondaryUpstreamUrl ? cleanUpstreamUrl(secondaryUpstreamUrl) : null;
  const db = pool ? kyselyOn(pool) : null;
  if (secondaryUpstream && !db && !lookupRoomMedia) {
    throw new Error('The secondary LiveKit gate needs an authoritative room media lookup');
  }
  if (secondaryUpstream?.origin === upstream.origin) {
    throw new Error('The secondary LiveKit upstream must differ from the primary upstream');
  }

  async function mediaForRoom(roomId: string, requireAssignment = false): Promise<GateMediaAssignment | undefined> {
    if (!secondaryUpstream && !requireAssignment && !db) return undefined;
    const assignment = lookupRoomMedia
      ? await lookupRoomMedia(roomId)
      : await db
          ?.selectFrom('rooms')
          .select(['media_region as region', 'media_revision as revision'])
          .where('id', '=', roomId)
          .where('kind', 'in', secondaryUpstream || requireAssignment ? ['main', 'widget'] : ['widget'])
          .where('deleted_at', 'is', null)
          .executeTakeFirst();
    if (!assignment) return undefined;
    const { region, revision } = assignment;
    if ((region !== 'spb' && region !== 'moscow') || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('Invalid room media assignment');
    }
    return { roomId, region, revision };
  }

  function upstreamFor(media?: GateMediaAssignment): URL {
    if (media?.region === 'moscow') {
      if (!secondaryUpstream) throw new Error('The secondary LiveKit upstream is unavailable');
      return secondaryUpstream;
    }
    return upstream;
  }
  // Tests that hand in their own boundary pass an empty room store.
  const store = roomStore || (pool ? createGateCredentialRepository({ db: kyselyOn(pool) }) : null);
  if (!store) throw new Error('The LiveKit auth gate needs a room store or a pool');
  const credentialBoundary =
    boundary ||
    createCredentialBoundaryService({
      roomStore: store,
      signer: createGateCredentialSigner({ secret })
    });
  const mixedMedia = db ? createNativeVoiceMediaRepository(db) : null;
  const privateCalls = pool ? createPrivateCallOwnerRepository(kyselyOn(pool)) : null;
  const privateMedia = db ? createPrivateCallMediaRepository(db) : null;
  const nativeVoice = pool ? createNativeVoiceRepository(kyselyOn(pool)) : null;
  const primaryMedia: RoomMediaAssignment = { region: 'spb', revision: 0 };
  const createAdmin = (url: URL | null, key?: string, secret?: string) =>
    url && key && secret
      ? new RoomServiceClient(liveKitHttpUrl(url.origin), key, secret, {
          requestTimeout: NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS,
          failover: false
        })
      : null;
  const admin = createAdmin(upstream, apiKey, apiSecret);
  const secondaryAdmin = createAdmin(secondaryUpstream, secondaryApiKey, secondaryApiSecret);
  const adminFor = (media: RoomMediaAssignment) => (media.region === 'moscow' ? secondaryAdmin : admin);
  const watchdog = admin
    ? createNativeVoiceWatchdog({
        remove: async (room, identity, media) => {
          const client = adminFor(media);
          if (!client) throw new Error('The admitted LiveKit node is unavailable');
          await removeNativeVoiceParticipant(client, getLiveKitRoomName(room, roomPrefix, media.revision), identity);
        },
        report: (err, { room: roomId, identity }, final) =>
          logger.error(
            {
              evt: final ? LOG_EVENTS.NATIVE_VOICE_GATE_CLEANUP_EXHAUSTED : LOG_EVENTS.NATIVE_VOICE_GATE_CLEANUP_FAILED,
              roomId,
              identity,
              err
            },
            'native voice gate cleanup failed'
          )
      })
    : null;
  const recovery =
    admin && watchdog
      ? createNativeVoiceRecovery({
          admin,
          ...(secondaryAdmin && { secondaryAdmin }),
          repository: nativeVoice,
          mediaRepository: mixedMedia,
          privateMediaRepository: privateMedia,
          roomPrefix,
          watchdog,
          report: (err) =>
            logger.error(
              { evt: LOG_EVENTS.NATIVE_VOICE_GATE_DISCOVERY_FAILED, err },
              'native voice gate discovery failed'
            )
        })
      : null;

  type Pending = {
    kind: 'unknown' | 'main' | 'widget' | 'companion';
    cancelled: boolean;
    client: GateSocket;
    upstream?: net.Socket;
  };
  const pending = new Set<Pending>();
  const mediaSockets = new Map<Pending, GateMediaAssignment>();
  function cancel(token: Pending): void {
    token.cancelled = true;
    destroySocket(token.client);
    destroySocket(token.upstream);
    pending.delete(token);
    mediaSockets.delete(token);
  }
  function cutWidgets(): void {
    for (const token of pending) if (token.kind === 'widget') cancel(token);
  }
  async function quiesce(): Promise<boolean> {
    cutWidgets();
    return ![...pending].some((token) => token.kind === 'unknown');
  }
  const owner: WidgetRuntimeOwner | null =
    pool && superviseWidgets
      ? createWidgetRuntimeOwner({
          pool,
          role: 'gate',
          quiesce,
          lost: cutWidgets,
          logger
        })
      : null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let mediaTimer: ReturnType<typeof setInterval> | undefined;
  let mediaSweep: Promise<void> | null = null;
  let sweep: Promise<void> | null = null;
  let started = false;
  function sweepOwner(owner: WidgetRuntimeOwner): Promise<void> {
    if (sweep) return sweep;
    // The API applies migrations after this process can start, so the first
    // attempts may fail. A tick retries until this gate owns the widgets.
    sweep = owner
      .tick()
      .catch(() => cutWidgets())
      .finally(() => {
        sweep = null;
      });
    return sweep;
  }

  function sweepMediaAssignments(): void {
    if (!db || mediaSweep || mediaSockets.size === 0) return;
    const sockets = [...mediaSockets];
    const roomIds = [...new Set(sockets.map(([, assignment]) => assignment.roomId))];
    mediaSweep = db
      .selectFrom('rooms')
      .select(['id', 'media_region', 'media_revision'])
      .where('id', 'in', roomIds)
      .where('kind', 'in', ['main', 'widget'])
      .where('deleted_at', 'is', null)
      .execute()
      .then((rows) => {
        const current = new Map(rows.map((row) => [row.id, row]));
        for (const [token, assignment] of sockets) {
          const row = current.get(assignment.roomId);
          if (row?.media_region !== assignment.region || row.media_revision !== assignment.revision) cancel(token);
        }
      })
      .catch((err: unknown) => logger.warn({ err }, 'LiveKit gate could not refresh media assignments'))
      .finally(() => {
        mediaSweep = null;
      });
  }

  async function start(): Promise<void> {
    if (started) return;
    started = true;
    watchdog?.start();
    recovery?.start();
    if (secondaryUpstream && db) {
      mediaTimer = setInterval(sweepMediaAssignments, MEDIA_ASSIGNMENT_POLL_MS);
      mediaTimer.unref();
    }
    if (!owner) return;
    timer = setInterval(() => void sweepOwner(owner), 250);
    timer.unref();
    await sweepOwner(owner);
  }
  async function stop(): Promise<void> {
    if (timer) clearInterval(timer);
    if (mediaTimer) clearInterval(mediaTimer);
    for (const token of mediaSockets.keys()) cancel(token);
    recovery?.stop();
    watchdog?.stop();
    await sweep;
    await mediaSweep;
    for (const token of pending) cancel(token);
    await owner?.stop();
  }

  // With `headers` the LiveKit JWT that rides along must belong to the same
  // admission as the gate credential (see livekit-token-binding.js). The
  // upgrade handler always passes them; credential-only callers are proofs that
  // exercise the boundary service in isolation.
  async function authorize(requestUrl?: string, headers?: http.IncomingHttpHeaders): Promise<GateDecision> {
    const { credential, strippedPath } = extractCredential(requestUrl);
    const result = await credentialBoundary.authorizeCredential(credential);
    if (!result.ok) return { ok: false, code: result.code, strippedPath };
    const media = result.claims.privateCall
      ? undefined
      : await mediaForRoom(result.claims.room, result.claims.owner === true || !!result.claims.mediaOwner);
    if (
      headers !== undefined ||
      result.claims.companion ||
      result.claims.owner ||
      result.claims.mediaOwner ||
      result.claims.privateCall
    ) {
      const binding = verifyAccessTokenBinding({
        claims: result.claims,
        requestUrl,
        headers: headers ?? {},
        roomPrefix,
        roomRevision: media?.revision ?? 0
      });
      if (!binding.ok) return { ok: false, code: binding.code, strippedPath };
    }
    if (result.claims.companion || result.claims.owner || result.claims.mediaOwner) {
      const { cid, room, peer } = result.claims;
      const assignment = media ?? primaryMedia;
      const ownerLease = result.claims.owner;
      const mixedLease = result.claims.mediaOwner;
      const privateMixed = result.claims.privateCall && mixedLease;
      if (
        mixedLease &&
        !(privateMixed
          ? await privateMedia?.allowsForward(result.claims)
          : media && (await mixedMedia?.allowsForward(result.claims, media)))
      )
        return { ok: false, code: 'media_unavailable', strippedPath };
      if (ownerLease && !media) return { ok: false, code: 'owner_unavailable', strippedPath };
      const window =
        watchdog && adminFor(assignment) && isUuid(cid)
          ? await (mixedLease
              ? privateMixed
                ? privateMedia?.window(result.claims)
                : mixedMedia?.window(result.claims, assignment)
              : ownerLease
                ? nativeVoice?.ownerWindow(result.claims, assignment)
                : nativeVoice?.window(result.claims, assignment))
          : null;
      if (window) {
        const companion = {
          room,
          identity: mixedLease
            ? nativeVoiceMediaIdentity(peer, cid)
            : ownerLease
              ? nativeVoiceOwnerIdentity(peer, cid)
              : nativeVoiceIdentity(peer, cid),
          media: assignment,
          ...window
        };
        if (watchdog?.allows(companion)) {
          return { ok: true, claims: result.claims, strippedPath, companion, ...(media && { media }) };
        }
      }
      return {
        ok: false,
        code: mixedLease ? 'media_unavailable' : ownerLease ? 'owner_unavailable' : 'companion_unavailable',
        strippedPath
      };
    }
    if (pool) {
      const room = await pool.query<{ kind: string }>('SELECT kind FROM rooms WHERE id=$1 AND deleted_at IS NULL', [
        result.claims.room
      ]);
      if (!room.rows[0]) return { ok: false, code: 'room_not_found', strippedPath };
      if (room.rows[0].kind === 'call' || result.claims.call) {
        if (
          room.rows[0].kind !== 'call' ||
          !result.claims.call ||
          result.claims.pType !== 'account' ||
          !(await callGateAllows(kyselyOn(pool), result.claims)) ||
          (result.claims.privateCall && !(await privateCalls?.allowsForward(result.claims)))
        )
          return { ok: false, code: 'room_not_found', strippedPath };
        return { ok: true, claims: result.claims, strippedPath, call: true };
      }
      if (room.rows[0].kind === 'widget') {
        const generation = await owner?.capture();
        if (generation === null || generation === undefined)
          return { ok: false, code: 'widget_unavailable', strippedPath };
        return { ok: true, claims: result.claims, strippedPath, widget: true, generation, ...(media && { media }) };
      }
    }
    if (result.claims.call) return { ok: false, code: 'room_not_found', strippedPath };
    return { ok: true, claims: result.claims, strippedPath, ...(media && { media }) };
  }

  async function refreshCompanion(credential: string, media: RoomMediaAssignment) {
    const authorization = await credentialBoundary.authorizeCredential(credential);
    if (!authorization.ok || !nativeVoice) return null;
    if (authorization.claims.mediaOwner && authorization.claims.privateCall)
      return (await privateMedia?.window(authorization.claims)) ?? null;
    if (authorization.claims.mediaOwner) return (await mixedMedia?.window(authorization.claims, media)) ?? null;
    return authorization.claims.owner
      ? nativeVoice.ownerWindow(authorization.claims, media)
      : nativeVoice.window(authorization.claims, media);
  }

  function createServer(): http.Server {
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/metrics' && watchdog) {
        const { watches, exhausted } = watchdog.metrics();
        res
          .writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' })
          .end(
            [
              '# TYPE voice_room_livekit_gate_native_voice_watches gauge',
              `voice_room_livekit_gate_native_voice_watches ${watches}`,
              '# TYPE voice_room_livekit_gate_native_voice_cleanup_exhausted_total counter',
              `voice_room_livekit_gate_native_voice_cleanup_exhausted_total ${exhausted}`,
              ''
            ].join('\n')
          );
        return;
      }
      if (req.url === '/readyz') {
        credentialBoundary
          .assertReady()
          .then(() => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          })
          .catch(() => {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false }));
          });
        return;
      }
      if (req.method === 'GET' && isValidatePath(req.url, path)) {
        proxyValidate(req, res);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (request: http.IncomingMessage, socket: GateSocket, head: Buffer) => {
      // Client cancellations are normal during navigation/reconnect. Without an
      // error listener, a late write can terminate the whole gate process.
      socket.on('error', () => {});
      if (!isSignalPath(request.url, path)) {
        deny(socket, 404, 'Not Found');
        return;
      }
      const token: Pending = { kind: 'unknown', cancelled: false, client: socket };
      pending.add(token);
      const authTimeout = setTimeout(() => cancel(token), VALIDATE_TIMEOUT_MS);
      authTimeout.unref();
      socket.once('close', () => {
        clearTimeout(authTimeout);
        cancel(token);
      });
      // An IncomingMessage always carries its headers.
      authorize(request.url, request.headers)
        .then((decision) => {
          clearTimeout(authTimeout);
          if (token.cancelled) return;
          if (!decision.ok) {
            logger.warn({ evt: LOG_EVENTS.LIVEKIT_GATE_DENIED, code: decision.code }, 'LiveKit gate denied an upgrade');
            pending.delete(token);
            deny(socket, 403, 'Forbidden');
            return;
          }
          token.kind = decision.companion ? 'companion' : decision.widget ? 'widget' : 'main';
          if (token.kind === 'main') pending.delete(token);
          if (!isSocketWritable(socket) || token.cancelled) return;
          const selectedUpstream = upstreamFor(decision.media);
          const upstreamSocket = net.connect({
            noDelay: true,
            host: selectedUpstream.hostname,
            port: Number(selectedUpstream.port || 80)
          });
          token.upstream = upstreamSocket;
          // From here on forwardUpgrade owns how both sockets end.
          let forwarded = false;
          const closeUpstream = () => destroySocket(upstreamSocket);
          socket.once('close', closeUpstream);
          socket.once('end', closeUpstream);
          upstreamSocket.once('connect', () => {
            void (async () => {
              if (!isSocketWritable(socket) || token.cancelled) {
                closeUpstream();
                return;
              }
              try {
                // DNS and the TCP handshake can outlive a credential. Main-room
                // upgrades need the final boundary read even on a single SFU.
                if (!decision.widget && !decision.call) {
                  const fresh = await authorize(request.url, request.headers);
                  if (
                    !fresh.ok ||
                    fresh.widget ||
                    fresh.call ||
                    fresh.media?.revision !== decision.media?.revision ||
                    fresh.media?.region !== decision.media?.region ||
                    token.cancelled
                  ) {
                    cancel(token);
                    return;
                  }
                  if (decision.companion) {
                    const companion = fresh.companion;
                    if (!companion || companion.identity !== decision.companion.identity) {
                      cancel(token);
                      return;
                    }
                    // This is the last asynchronous boundary before forwarding.
                    // The single winner can only join read-only. A later upgrade,
                    // including a reconnect with an SDK refresh, needs a new lease.
                    if (
                      (fresh.claims.owner || fresh.claims.mediaOwner) &&
                      (!(fresh.claims.mediaOwner
                        ? fresh.claims.privateCall
                          ? await privateMedia?.consumeForward(fresh.claims)
                          : await mixedMedia?.consumeForward(fresh.claims, companion.media)
                        : await nativeVoice?.consumeOwnerForward(fresh.claims, companion.media)) ||
                        token.cancelled ||
                        !isSocketWritable(socket))
                    ) {
                      cancel(token);
                      return;
                    }
                    const { credential } = extractCredential(request.url);
                    const untrack = watchdog?.track(
                      companion,
                      () => refreshCompanion(credential, companion.media),
                      () => cancel(token)
                    );
                    if (!untrack) {
                      cancel(token);
                      return;
                    }
                    socket.once('close', untrack);
                  }
                }
                if (decision.widget) {
                  if (
                    !owner ||
                    decision.generation === undefined ||
                    !(await owner.allows(decision.generation)) ||
                    token.cancelled
                  ) {
                    cancel(token);
                    return;
                  }
                  const fresh = await authorize(request.url, request.headers);
                  if (
                    !fresh.ok ||
                    !fresh.widget ||
                    fresh.generation !== decision.generation ||
                    fresh.media?.region !== decision.media?.region ||
                    fresh.media?.revision !== decision.media?.revision ||
                    !(await owner.allows(decision.generation)) ||
                    !owner.localEnabled() ||
                    token.cancelled
                  ) {
                    cancel(token);
                    return;
                  }
                }
                if (decision.call) {
                  const fresh = await authorize(request.url, request.headers);
                  if (
                    !fresh.ok ||
                    !fresh.call ||
                    token.cancelled ||
                    (fresh.claims.privateCall &&
                      (!(await privateCalls?.consumeForward(fresh.claims)) ||
                        token.cancelled ||
                        !isSocketWritable(socket) ||
                        !isSocketWritable(upstreamSocket)))
                  ) {
                    cancel(token);
                    return;
                  }
                }
                if (decision.media) mediaSockets.set(token, decision.media);
                forwarded = true;
                forwardUpgrade({
                  client: socket,
                  upstream: upstreamSocket,
                  request: buildUpstreamUpgradeRequest({
                    request,
                    strippedPath: decision.strippedPath,
                    upstream: selectedUpstream
                  }),
                  early: head,
                  timeoutMs: upgradeTimeoutMs,
                  onFailure: (error) =>
                    logger.error(
                      { evt: LOG_EVENTS.LIVEKIT_GATE_UPSTREAM_FAILED, err: error },
                      'LiveKit gate upstream connection failed'
                    )
                });
              } catch (error) {
                logger.error(
                  { evt: LOG_EVENTS.LIVEKIT_GATE_UPSTREAM_FAILED, err: error },
                  'LiveKit gate upstream connection failed'
                );
                destroySocket(socket);
                closeUpstream();
              }
            })().catch(() => cancel(token));
          });
          upstreamSocket.once('error', (error) => {
            if (forwarded) return;
            logger.error(
              { evt: LOG_EVENTS.LIVEKIT_GATE_UPSTREAM_FAILED, err: error },
              'LiveKit gate upstream connection failed'
            );
            deny(socket, 503, 'Service Unavailable');
            closeUpstream();
          });
          upstreamSocket.once('close', () => {
            if (!forwarded) destroySocket(socket);
          });
        })
        .catch((error: unknown) => {
          clearTimeout(authTimeout);
          pending.delete(token);
          logger.error(
            { evt: LOG_EVENTS.LIVEKIT_GATE_AUTHORIZATION_FAILED, err: error },
            'LiveKit gate authorization failed'
          );
          deny(socket, 503, 'Service Unavailable');
        });
    });
    server.once('listening', () => void start().catch(() => cutWidgets()));
    server.once('close', () => void stop());
    return server;
  }

  // The validate probe gets the same admission check as the upgrade itself, so
  // a revoked or mismatched admission hears 403 (LiveKit's "not allowed")
  // instead of whatever LiveKit would say about the bare JWT.
  // The probe is a cross-origin fetch from the web origin to the LiveKit
  // domain without cookies (the admission rides in the URL), so the browser
  // only lets the client read the answer with an allow-origin header.
  function proxyValidate(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.setHeader('access-control-allow-origin', '*');
    authorize(req.url, req.headers)
      .then((decision) => {
        if (!decision.ok) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('LiveKit admission is no longer valid');
          return;
        }
        const selectedUpstream = upstreamFor(decision.media);
        const headers: http.OutgoingHttpHeaders = {
          ...Object.fromEntries(Object.entries(req.headers).filter(([name]) => !VALIDATE_DROPPED_HEADERS.has(name))),
          host: selectedUpstream.host
        };
        const upstreamRequest = http.request(
          {
            agent: false,
            headers,
            host: selectedUpstream.hostname,
            method: 'GET',
            path: decision.strippedPath,
            port: Number(selectedUpstream.port || 80),
            timeout: VALIDATE_TIMEOUT_MS
          },
          (upstreamResponse) => {
            res.writeHead(upstreamResponse.statusCode || 502, {
              'content-type': upstreamResponse.headers['content-type'] || 'text/plain; charset=utf-8'
            });
            upstreamResponse.pipe(res);
          }
        );
        upstreamRequest.on('timeout', () => upstreamRequest.destroy(new Error('validate timed out')));
        upstreamRequest.on('error', (error) => {
          logger.error({ evt: LOG_EVENTS.LIVEKIT_GATE_UPSTREAM_FAILED, err: error }, 'LiveKit gate validate failed');
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        upstreamRequest.end();
      })
      .catch((error: unknown) => {
        logger.error(
          { evt: LOG_EVENTS.LIVEKIT_GATE_AUTHORIZATION_FAILED, err: error },
          'LiveKit gate authorization failed'
        );
        res.writeHead(503);
        res.end();
      });
  }

  return {
    authorize,
    start,
    stop,
    createServer,
    path,
    upstream
  };
}

// SIGTERM: stop listening, cut every client connection (proxied signal
// sockets included; the proxy drops their upstream side with them), close the
// pool and exit. LiveKit clients resume through the next gate on their own, so
// there is nothing to wait for, and a deploy waits for this process to exit.
function installGateShutdown(
  server: http.Server,
  options: {
    logger: Pick<ReturnType<typeof createLogger>, 'info' | 'error'>;
    closePool: () => Promise<void>;
    exit?: (code: number) => void;
    timeoutMs?: number;
    signals?: { once(signal: NodeJS.Signals, listener: () => void): unknown };
  }
): (signal: string) => Promise<void> {
  const {
    logger,
    closePool,
    exit = (code: number) => process.exit(code),
    timeoutMs = 3000,
    signals = process
  } = options;
  const connections = new Set<net.Socket>();
  server.on('connection', (socket: net.Socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  let shuttingDown = false;

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    const started = Date.now();
    logger.info({ evt: LOG_EVENTS.SHUTDOWN_STARTED, service: 'livekit-auth-gate', signal }, 'shutting down');
    const timeout = setTimeout(() => {
      logger.error({ evt: LOG_EVENTS.SHUTDOWN_TIMEOUT, service: 'livekit-auth-gate', timeoutMs }, 'shutdown timed out');
      exit(1);
    }, timeoutMs);
    timeout.unref?.();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    const cut = connections.size;
    for (const socket of connections) destroySocket(socket);
    try {
      await closed;
      await closePool();
      clearTimeout(timeout);
      logger.info(
        {
          evt: LOG_EVENTS.SHUTDOWN_COMPLETED,
          service: 'livekit-auth-gate',
          connections: cut,
          ms: Date.now() - started
        },
        'shut down'
      );
      exit(0);
    } catch (error) {
      clearTimeout(timeout);
      logger.error({ evt: LOG_EVENTS.SHUTDOWN_FAILED, service: 'livekit-auth-gate', err: error }, 'shutdown failed');
      exit(1);
    }
  }

  signals.once('SIGTERM', () => void shutdown('SIGTERM'));
  signals.once('SIGINT', () => void shutdown('SIGINT'));
  return shutdown;
}

export { DEFAULT_GATE_PATH, createLiveKitAuthGateService, extractCredential, installGateShutdown };

// Phase 4 moves this entry out of the domain: it reads process.env and opens
// a pool here, which only src/app should do.
if (import.meta.main) {
  const env = process.env;
  const { host, port, ...config } = readLiveKitGateConfig(env);
  const name = 'livekit-auth-gate';
  const logger = config.superviseWidgets ? createLogger({ env, name }) : createPersonalLogger({ env, name });
  try {
    const pool = createDbPool({ databaseUrl: readDatabaseConfig(env).url, logger });
    const service = createLiveKitAuthGateService({ pool, logger, ...config });
    const server = service.createServer();
    installGateShutdown(server, { logger, closePool: () => pool.end() });
    server.listen(port, host, () => {
      logger.info(
        { evt: LOG_EVENTS.LISTENING, service: 'livekit-auth-gate', host, port, path: service.path },
        'LiveKit auth gate listening'
      );
    });
  } catch (error) {
    logger.fatal(
      { evt: LOG_EVENTS.BOOTSTRAP_FAILED, service: 'livekit-auth-gate', err: error },
      'LiveKit auth gate failed to start'
    );
    // The logger is silent unless LOG_LEVEL is set, and a process that refuses
    // to start must still tell the operator why.
    const detail = config.superviseWidgets && error instanceof Error ? `: ${error.message}` : '';
    process.stderr.write(`LiveKit auth gate failed to start${detail}\n`);
    process.exitCode = 1;
  }
}
