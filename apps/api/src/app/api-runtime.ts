// The API process's composition: configuration, stores and services, the
// realtime layer and the Fastify app. Everything lives inside one runtime, so
// each app a test builds starts from its own state and nothing is shared
// through module scope.

import { saveClocks, restoreClocks } from '../realtime/call-clocks.ts';
import { createWidgetRuntimeOwner, type WidgetRuntimeOwner } from '../domains/rooms/widget-runtime-owner.repository.ts';
import { roomAllowsAdmission, roomAllowsSurface } from '../domains/rooms/room-surface.policy.ts';
import type http from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import { startMaintenanceTimers } from '../platform/maintenance.ts';
import { createRingDeliveryRuntime } from '../domains/rings/ring-delivery.ts';
import { createCallRingService } from '../domains/rings/call-rings.service.ts';
import { createCallPushService } from '../domains/rings/call-push.service.ts';
import { createCallVoiceAdmission } from '../domains/admission/call-voice-admission.service.ts';
import { apiMaintenanceTasks } from './maintenance-tasks.ts';
import { createRealtimeHub } from './realtime-hub.ts';
import { createLiveKit, type LiveKit } from './livekit.ts';
import { createSessionResolver } from './session.ts';
import { createServiceRegistry, type StoreOverrides } from './service-registry.ts';
import { createRequestLog } from '../platform/http/request-log.ts';
import { liveKitConnectSources, securityHeaders } from '../platform/http/security-headers.ts';
import {
  readApiConfig,
  readLiveKitPublicProbes,
  readLiveKitSecondaryConfig,
  readNativeVoicePolicy,
  readNativeRawVideoEnabled,
  resolveCursorHmacKeys as resolveCursorHmacKeysFor
} from './config.ts';
import { registerApiRoutes } from './api-routes.ts';
import { createLogger, hashIp } from '../lib/logger.ts';
import { getClientIp } from '../lib/rate-limit.ts';
import { createRateLimits } from './rate-limits.ts';
import { createDomainServices } from './domain-services.ts';
import {
  httpTotals,
  observeMaintenance,
  recordCredentialRevokeCleanupFailure,
  renderPrometheus
} from '../lib/metrics.ts';
import { createHostProbe } from '../platform/host-probe.ts';
import { createSfuProbe } from '../platform/livekit-metrics.ts';
import { createFastifyApp } from '../platform/http/fastify-app.ts';
import { outdatedAndroidVersion } from '@voiceroom/shared/client-version';
import { asHttpServer, type ApiServer } from '../platform/http/http-server.ts';
import type { Timer } from '../platform/types.ts';
export type { ApiServer };

import { createAdmissionService } from '../domains/admission/admission.service.ts';
import { createPrivateCallVoice } from '../domains/admission/private-call-voice.service.ts';
import { createNativeVoiceService } from '../domains/admission/native-voice.service.ts';
import { buildServerEnvelope } from '../realtime/envelope.ts';
import { createActivityTracker } from '../domains/account/activity.service.ts';
import { createProductSampler } from '../domains/ops/product-snapshot.service.ts';
import { createSystemSampler } from '../domains/ops/system-snapshot.service.ts';
import { staffToken } from '../domains/staff/staff.routes.ts';
import { MAX_UPLOAD_BYTES } from '../domains/media/image-input.policy.ts';

// The process logger is pino until an app hands over its Fastify logger.
type Logger = FastifyBaseLogger;

export function createApiRuntime({
  env = process.env,
  callLiveKitAdmin
}: { env?: NodeJS.ProcessEnv; callLiveKitAdmin?: Pick<LiveKit, 'removeCallParticipant'> } = {}) {
  const config = readApiConfig(env);
  let callRings: ReturnType<typeof createCallRingService> | undefined;

  const services = createServiceRegistry(config, {
    roomRuntime: () => hub.runtime(),
    getRoom: (roomId) => hub.getRoom(roomId),
    findRoomBan: (roomId, userId, ip) => hub.findRoomBan(roomId, userId, ip),
    sendToUser: (userId, envelope) => hub.registry.sendToUser(userId, envelope),
    attachMediaProjectionMany: (context, messages) => hub.projection.projectMediaMany(context, messages),
    detachAccountRoom: (roomId, userId) => hub.registry.detachAccountRoom(roomId, userId),
    disconnectModeratedAccount: (roomId, userId) => domain.peerEviction.finalizeAccount(roomId, userId, true),
    disconnectModeratedPeer: (room, peer, type, options) => domain.peerEviction.disconnect(room, peer, type, options),
    liveKitGatePrincipalForPeer: (roomId, peer) => hub.liveKitGatePrincipalForPeer(roomId, peer),
    getLiveKitConfig: () => liveKit.config(),
    resolveLiveKitTarget: (roomId) => liveKit.resolveTarget(roomId),
    roomMembershipPresenceSnapshot: (roomId) => hub.roomMembershipPresenceSnapshot(roomId),
    broadcastRoomLinkPreview: (input) => hub.linkPreviews.broadcastRoomLinkPreview(input),
    broadcastDirectLinkPreview: (input) => hub.linkPreviews.broadcastDirectLinkPreview(input)
  });

  const mediaAdmin = createLiveKit(
    config,
    env,
    () => getProcessLogger(),
    async (roomId) => {
      const room = await services.getRoomStore().getRoom(roomId);
      return room &&
        (roomAllowsSurface(room, 'widget') || (readLiveKitSecondaryConfig(env) && roomAllowsSurface(room, 'main')))
        ? { region: room.mediaRegion ?? 'spb', revision: room.mediaRevision ?? 0 }
        : null;
    }
  );
  const liveKit: LiveKit = {
    ...mediaAdmin,
    async removeParticipant(roomId, peerId, strict) {
      await Promise.all([
        nativeVoice.retireOwnerPeer(roomId, peerId),
        mediaAdmin.removeParticipant(roomId, peerId, strict)
      ]);
    },
    async setParticipantMuted(roomId, peerId, muted, surface) {
      const [result] = await Promise.all([
        mediaAdmin.setParticipantMuted(roomId, peerId, muted, surface),
        muted ? nativeVoice.retireOwnerPeer(roomId, peerId) : undefined
      ]);
      return result;
    }
  };
  const hub = createRealtimeHub({
    config,
    services,
    liveKit: { ...liveKit, ...callLiveKitAdmin },
    logger: () => getProcessLogger(),
    defaultMediaRegion: liveKit.defaultRegion,
    onVoiceRosterChange: () => nativeVoice.rosterChanged(),
    onCallVoiceChange: (roomId, userId, departed) => callRings?.rosterChanged(roomId, userId, departed),
    removeAvatar: (key, log) => domain.avatars.removeFile(key, log),
    hats: () => domain.hats
  });

  /** The accounts with an open realtime socket, once per socket. */
  function liveAccountIds(): string[] {
    return hub.registry.stats().accountIds;
  }

  function liveVoice() {
    return {
      guestConnections: hub.registry.stats().guests,
      voicePeers: hub.presence.peerCount(),
      voiceRooms: [...hub.presenceRooms.values()].filter((room) => room.peers.size > 0).length
    };
  }

  function liveNumbers() {
    return { ...liveVoice(), onlineAccounts: new Set(liveAccountIds()).size };
  }

  function resolveCursorHmacKeys(options: Parameters<typeof resolveCursorHmacKeysFor>[0]): string {
    return resolveCursorHmacKeysFor({ fallbackGateSecret: config.LIVEKIT_GATE_SECRET, ...options });
  }

  // Work that runs outside a request (timers, listeners, background dispatch)
  // still has to be searchable next to the requests it was triggered by, so it
  // logs through one process logger with the same base fields and redaction
  // instead of falling back to console.
  let processLogger: Logger | null = null;

  function getProcessLogger(): Logger {
    return (processLogger ||= createLogger({ name: 'api' }));
  }

  // createApp builds a fresh Fastify logger per app; background work adopts it
  // so a test harness and the real process agree on the destination.
  function setProcessLogger(logger: Logger | null): void {
    processLogger = logger || null;
  }

  let handingOff = false;
  let widgetOwner: WidgetRuntimeOwner | null = null;
  const widgetCanAdmit = async () =>
    config.WIDGET_ENABLED && widgetOwner !== null && (await widgetOwner.capture()) !== null;
  const limits = createRateLimits(config);
  const nativeVoicePolicy = () => readNativeVoicePolicy(env, config.MAX_ROOM_PEERS);
  const nativeVoiceOwnerEnabled = () => env.NATIVE_VOICE_OWNER_V2 === '1' && nativeVoicePolicy().stage === 'receive';
  const nativePrivateVoiceEnabled = () =>
    env.NATIVE_VOICE_PRIVATE_CALL_V1 === '1' && nativeVoicePolicy().stage === 'receive';
  const nativeVoice = createNativeVoiceService({
    policy: nativeVoicePolicy,
    repository: services.getNativeVoiceRepository,
    provider: services.getLiveKitCredentialProvider,
    rosterPeer: hub.presence.currentRosterPeer,
    mainRoom: async (roomId) => roomAllowsSurface(await services.getRoomStore().getRoom(roomId), 'main'),
    banned: hub.findRoomBan,
    roomName: liveKit.roomName,
    removeParticipant: liveKit.removeNativeVoiceParticipant,
    rawVideo: {
      enabled: () => readNativeRawVideoEnabled(env),
      compatible: hub.presence.rawVideoRoomCompatible,
      set: liveKit.setOwnerRawVideo
    },
    mixed: {
      enabled: () => env.NATIVE_VOICE_MIXED_V1 === '1',
      compatible: hub.presence.mixedRoomCompatible,
      authorized: hub.presence.mixedMediaAuthorized,
      grant: liveKit.grantMediaSources,
      provider: services.getLiveKitCredentialProvider
    },
    owner: {
      enabled: nativeVoiceOwnerEnabled,
      compatible: hub.presence.ownerRoomCompatible,
      participant: liveKit.ownerParticipant,
      grant: liveKit.grantOwnerMicrophone,
      retire: liveKit.retireVoiceOwner,
      publish: (roomId, mapping) =>
        hub.presence.publish(roomId, buildServerEnvelope('room.media_owners.updated', { roomId, ...mapping }))
    },
    publish: (roomId, mapping) =>
      hub.presence.publish(roomId, buildServerEnvelope('room.companions.updated', { roomId, ...mapping })),
    noteIssued: (roomId, peerId, generation, attempt) => {
      const peer = hub.presenceRooms.get(roomId)?.peers.get(peerId);
      if (peer?.transport?.id === generation) peer.nativeVoiceAttempt = attempt;
    },
    publishRevocation: (roomId, peerId, generation) => {
      const peer = hub.presenceRooms.get(roomId)?.peers.get(peerId);
      const socket = peer?.transport?.connection;
      if (socket && peer.nativeVoicePolicyUpdates && peer.transport?.id === generation) {
        hub.registry.sendToConnection(
          socket,
          buildServerEnvelope('room.native_voice.updated', { roomId, version: 1, stage: 'off', generation })
        );
      }
    },
    logger: getProcessLogger,
    recordFailure: recordCredentialRevokeCleanupFailure
  });
  const admissionService = createAdmissionService({
    mixedRoomCompatible: (roomId) =>
      nativeVoiceOwnerEnabled() && env.NATIVE_VOICE_MIXED_V1 === '1' && hub.presence.mixedRoomCompatible(roomId),
    ownerRoomCompatible: (roomId) => nativeVoiceOwnerEnabled() && hub.presence.ownerRoomCompatible(roomId),
    allowCanonical: nativeVoice.allowCanonical,
    maxRoomPeers: config.MAX_ROOM_PEERS,
    livekitConfig: liveKit.config,
    credentialProvider: services.getLiveKitCredentialProvider,
    credentialBoundary: services.getCredentialBoundary,
    store: services.getRoomStore,
    roomExists: async (roomId) => Boolean(await hub.getRoom(roomId)),
    roomAllowed: async (roomId, surface) => roomAllowsAdmission(await hub.getRoom(roomId), surface, widgetCanAdmit),
    findRoomBan: hub.findRoomBan,
    waitForRosterPeer: hub.presence.waitForRosterPeer,
    currentRosterPeer: hub.presence.currentRosterPeer,
    memberships: services.getMembershipServices,
    roomName: liveKit.roomName,
    recordRevokeFailure: recordCredentialRevokeCleanupFailure
  });
  const domain = createDomainServices({
    config,
    services,
    hub,
    liveKit,
    limits,
    logger: () => getProcessLogger(),
    admission: admissionService,
    invalidateCalls: (userId, peerId) => callRings?.invalidate(userId, peerId),
    refreshCallMisses: (recipientId, senderId) => callRings?.refreshMissed(recipientId, senderId),
    liveNumbers,
    liveAccountIds: () => [...new Set(liveAccountIds())]
  });
  const { sessionCookies } = domain;

  // The CSP admits the LiveKit gate the browser connects to.
  function baseHeaders() {
    return securityHeaders({
      connectSources: liveKitConnectSources(config.LIVEKIT_CSP_URL),
      production: config.PRODUCTION
    });
  }

  const logHttpRequest = createRequestLog({ clientIp: (req) => getClientIp(req, config.TRUST_PROXY), hashIp });

  function getSessionToken(req: IncomingMessage) {
    return sessionCookies.read(req);
  }
  const activity = createActivityTracker({
    repository: services.getActivityRepository,
    logger: () => getProcessLogger()
  });
  const sessions = createSessionResolver({
    readToken: getSessionToken,
    users: services.getUserStore,
    geo: services.getGeoLocator,
    clientIp: (req) => getClientIp(req, config.TRUST_PROXY),
    activity
  });
  const resolveSessionUser = sessions.resolve;
  const productSampler = createProductSampler({
    live: () => ({ ...liveVoice(), accountIds: liveAccountIds() }),
    snapshots: services.getProductSnapshotRepository,
    activity
  });
  const sfuProbe = createSfuProbe({ url: config.LIVEKIT_METRICS_URL });
  const secondarySfuProbe = config.LIVEKIT_SECONDARY_METRICS_URL
    ? createSfuProbe({ url: config.LIVEKIT_SECONDARY_METRICS_URL })
    : null;
  const systemSampler = createSystemSampler({
    host: createHostProbe(),
    http: httpTotals,
    live: () => ({
      ...liveVoice(),
      wsConnections: hub.registry.stats().sockets
    }),
    snapshots: services.getSystemSnapshotRepository,
    sfu: () => sfuProbe.read(),
    ...(secondarySfuProbe ? { secondarySfu: () => secondarySfuProbe.read() } : {}),
    media: () => hub.runtime()?.takeMediaMinute() ?? null
  });

  function startPruneTimer(server: ApiServer, logger: Logger = getProcessLogger()) {
    return startMaintenanceTimers(server, {
      keepaliveMs: config.KEEPALIVE_MS,
      intervalMs: config.ROOM_PRUNE_INTERVAL_MS,
      pruneSockets: () => hub.registry.pruneStale(),
      observe: observeMaintenance,
      logger,
      tasks: apiMaintenanceTasks({
        pruneRooms: () => hub.presence.prune(),
        sampleProduct: () => productSampler.sample(),
        sampleSystem: () => systemSampler.sample(),
        users: services.getUserStore,
        finalizeDueDeletions: () => hub.accountLifecycle.finalizeDueDeletions(),
        linkPreviews: services.getLinkPreviewService,
        rooms: services.getRoomStore,
        metricsHistory: services.getMetricsHistoryService,
        callFeedback: services.getCallFeedbackRepository,
        staffSessions: services.getStaffRepository,
        roomBans: () => services.getActiveBanService()?.repository ?? null,
        rStatistics: domain.rStatistics,
        retention: { intervalMs: config.RETENTION_PURGE_INTERVAL_MS, keepDeletedMs: config.RETENTION_KEEP_DELETED_MS }
      })
    });
  }

  function createApp({
    store = null,
    users = null,
    friends = null,
    notifications = null,
    pushes = null,
    push = null,
    avatars = null,
    liveKitCredentials = null,
    membershipServicesOverride = null,
    realtimeReconnectLeaseMs = config.REALTIME_RECONNECT_LEASE_MS,
    realtimeNow,
    realtimeSetTimeout = globalThis.setTimeout,
    realtimeClearTimeout = globalThis.clearTimeout,
    // A test that asserts a failure was observed rather than swallowed needs
    // somewhere to observe it: Fastify's own logger is silent by default.
    logger = null
  }: {
    store?: StoreOverrides['store'];
    users?: StoreOverrides['users'];
    friends?: StoreOverrides['friends'];
    notifications?: StoreOverrides['notifications'];
    pushes?: StoreOverrides['pushes'];
    push?: StoreOverrides['push'];
    avatars?: StoreOverrides['avatars'];
    liveKitCredentials?: StoreOverrides['liveKitCredentials'];
    membershipServicesOverride?: StoreOverrides['membershipServicesOverride'];
    realtimeReconnectLeaseMs?: number;
    realtimeNow?: () => number;
    realtimeSetTimeout?(this: void, callback: () => void, ms: number): Timer;
    realtimeClearTimeout?(this: void, timer: Timer): void;
    logger?: Logger | null;
  } = {}) {
    const { roomStoreChanged } = services.applyOverrides({
      store,
      users,
      friends,
      notifications,
      pushes,
      push,
      avatars,
      liveKitCredentials,
      membershipServicesOverride
    });
    if (roomStoreChanged) hub.resetPresence();

    const app = createFastifyApp({
      bodyLimit: config.BODY_LIMIT_BYTES,
      trustProxy: config.TRUST_PROXY,
      wsMaxPayloadBytes: config.WS_MAX_PAYLOAD_BYTES,
      securityHeaders: baseHeaders,
      logRequest: logHttpRequest,
      accountHttp: {
        maxUploadBytes: MAX_UPLOAD_BYTES,
        // The admin app's cookie authenticates too, so its writes are origin-checked the same way.
        hasSessionCookie: (req) => Boolean(getSessionToken(req) || staffToken(req, config.SESSION_COOKIE_SECURE)),
        outdatedClientVersion: (req) => outdatedAndroidVersion(req.headers['user-agent'], config.ANDROID_MIN_VERSION)
      }
    });
    const appLogger = logger || app.log;
    setProcessLogger(appLogger);

    const apiContext = {
      logger: appLogger,
      clientIp: (req: http.IncomingMessage) => getClientIp(req, config.TRUST_PROXY),
      resolveSession: resolveSessionUser,
      hashIp
    };

    const primaryCallMedia = { region: 'spb', revision: 0 } as const;
    const privateCall = createPrivateCallVoice({
      repo: services.getPrivateCallOwnerRepository,
      enabled: nativePrivateVoiceEnabled,
      current: (seat) => {
        const local = hub.presence.currentRosterPeer(seat.roomId, seat.peerId);
        const remote = hub.presence.currentRosterPeer(seat.roomId, seat.remotePeerId);
        return (
          local?.desktop === true &&
          local.accountUserId === seat.accountId &&
          local.authSessionHash === seat.sessionHash &&
          local.transportId === seat.transportId &&
          Boolean(remote?.accountUserId && remote.accountUserId !== seat.accountId)
        );
      },
      sign: async (input) => {
        const provider = services.getLiveKitCredentialProvider();
        if (!provider) throw new Error('Private call admission unavailable');
        return provider.privateCallBootstrap(input);
      },
      participant: (room, peer) => liveKit.ownerParticipant(room, peer, primaryCallMedia),
      grant: (room, peer) => liveKit.grantOwnerMicrophone(room, peer, primaryCallMedia, true),
      remove: (room, peer) => liveKit.retireVoiceOwner(room, peer, primaryCallMedia),
      media: {
        enabled: () => nativePrivateVoiceEnabled() && env.NATIVE_VOICE_MIXED_V1 === '1',
        repo: services.getPrivateCallMediaRepository,
        grant: (row, sid, sources) =>
          liveKit.grantMediaSources(row.room_id, row.peer_id, primaryCallMedia, row.owner_id, row.id, sid, sources, {
            callId: row.call_id,
            peerId: row.remote_peer_id,
            ownerId: row.remote_owner_id
          })
      }
    });
    const calls = createCallRingService({
      pool: services.getPool,
      enabled: config.VOICE_CALLS_ENABLED,
      clock: realtimeNow,
      graceMs: realtimeReconnectLeaseMs,
      limits: { count: config.RING_RATE_LIMIT, windowMs: config.RING_RATE_WINDOW_MS },
      dailyNewChatLimit: services.contactLimits.daily,
      invalidateTyping: hub.invalidateTyping,
      notify: hub.broadcastToUser,
      report: (err) => appLogger.warn({ err }, 'call reconciliation failed'),
      voice: {
        privateCall,
        seat: (roomId, peerId) => hub.runtime().callSeat(roomId, peerId),
        join: (connection, target, user, ip, requestId) =>
          hub
            .runtime()
            .joinCallVoice(
              connection,
              { ...target, ...(nativePrivateVoiceEnabled() && { nativePrivateVoice: true }) },
              user,
              ip,
              requestId
            ),
        revoke: (roomId, userId, peerId) => hub.runtime().revokeCallSeat(roomId, userId, peerId),
        fence: (roomId, userId, peerId) => hub.runtime().fenceCallSeat(roomId, userId, peerId),
        cleanup: hub.callSeatCleanup,
        token: createCallVoiceAdmission({
          currentPeer: hub.presence.currentRosterPeer,
          store: services.getRoomStore,
          provider: services.getLiveKitCredentialProvider,
          boundary: services.getCredentialBoundary,
          roomName: liveKit.roomName,
          logger: appLogger,
          recordRevokeFailure: recordCredentialRevokeCleanupFailure
        })
      }
    });
    callRings = calls;
    app.addHook('onReady', hub.deliveryRelay.start);
    app.addHook('onClose', hub.deliveryRelay.stop);
    app.addHook('onReady', () => domain.recordSiteCollectionStatus(domain.siteCollection !== null));
    if (domain.siteCollection) app.addHook('onClose', () => domain.recordSiteCollectionStatus(false));
    app.addHook('onReady', async () => nativeVoice.start());
    app.addHook('onClose', nativeVoice.stop);
    const ringDelivery = createRingDeliveryRuntime({
      rings: domain.rings,
      callMaintenance: calls.maintenance,
      callPush: createCallPushService({
        pool: services.getPool,
        clock: realtimeNow,
        preferences: (userId) => services.getNotificationPreferences().getPreferences(userId),
        displayName: async (userId) => {
          const user = await services.getUserStore().getUserById(userId);
          return user?.displayName || user?.login || '';
        },
        webPush: (userId, payload, context) => services.getPushService().sendToUser(userId, payload, context),
        nativePush: (userId, payload, context) => services.getNativePushService().sendToUser(userId, payload, context)
      }),
      enabled: () => services.getPool() !== null,
      onError: (error) => appLogger.warn({ err: error }, 'ring delivery failed')
    });
    app.addHook('onReady', async () => {
      await calls.recover();
      ringDelivery.start();
    });
    app.addHook('onClose', ringDelivery.stop);
    app.addHook('onClose', async () => hub.callSeatCleanup.stop());

    const { roomRuntime, wsHandler, widgetWsHandler, stopMidnightChecks } = hub.start({
      logger: appLogger,
      nativeVoice,
      joinCallVoice: calls.joinVoice,
      reconnectLeaseMs: realtimeReconnectLeaseMs,
      now: realtimeNow ?? (() => Date.now()),
      setTimeout: realtimeSetTimeout,
      clearTimeout: realtimeClearTimeout,
      resolveSession: resolveSessionUser,
      clientIp: (req) => getClientIp(req, config.TRUST_PROXY),
      widgetCanAdmit,
      widgetLocalAllowed: () => widgetOwner?.localEnabled() === true
    });
    if (stopMidnightChecks) app.addHook('preClose', async () => stopMidnightChecks());

    let widgetSweep: ReturnType<typeof setInterval> | undefined;
    let widgetSweepRun: Promise<void> | null = null;
    app.addHook('onReady', async () => {
      const pool = services.getPool();
      if (pool) {
        widgetOwner = createWidgetRuntimeOwner({
          pool,
          role: 'api',
          quiesce: () => hub.reconcileWidgetAdmission(true),
          lost: () => hub.invalidateWidgetConnections(),
          logger: appLogger
        });
        await widgetOwner.start();
      }
      widgetSweep = setInterval(() => {
        if (widgetSweepRun) return;
        widgetSweepRun = (widgetOwner?.tick() ?? Promise.resolve())
          .catch(() => {
            appLogger.error({ evt: 'widget.recovery_failed' }, 'widget peer reconciliation failed');
          })
          .finally(() => {
            widgetSweepRun = null;
          });
      }, 1000);
      widgetSweep.unref();
    });
    app.addHook('onClose', async () => {
      if (widgetSweep) clearInterval(widgetSweep);
      await widgetSweepRun;
      await widgetOwner?.stop(handingOff);
    });

    const renderMetrics = () =>
      renderPrometheus({
        activeWs: hub.registry.stats().sockets,
        activeGuestWs: hub.registry.stats().guests,
        presenceRooms: hub.presenceRooms.size,
        presencePeers: hub.presence.peerCount(),
        nativeVoiceSlots: nativeVoice.slotCount()
      });

    registerApiRoutes(app, apiContext, {
      config,
      services,
      domain: { ...domain, admission: admissionService, nativeVoice, callRings: calls },
      limits,
      sessionCookies,
      sessionToken: getSessionToken,
      getRoom: hub.getRoom,
      findRoomBan: hub.findRoomBan,
      lobbyRoom: hub.roomLifecycle.lobbyRoom,
      roomMedia: {
        regions: liveKit.regions,
        defaultRegion: liveKit.defaultRegion,
        switchLimit: limits.roomMediaSwitch,
        getRoom: hub.getRoom,
        findRoomBan: hub.findRoomBan,
        switchRoomMediaRegion: (input) => services.getRoomStore().switchRoomMediaRegion(input),
        announceRoomUpdate: (roomId, room) => {
          hub.presence.syncMediaAssignment(room);
          return hub.roomLifecycle.announceRoomUpdate(roomId, room);
        },
        probeRegion: liveKit.probeRegion,
        retireRoom: liveKit.retireRoom,
        probes: readLiveKitPublicProbes(env)
      },
      presenceRooms: hub.presenceRooms,
      roomRuntime,
      wsHandler,
      widgetWsHandler,
      widgetCanAdmit,
      livekitEnabled: () => liveKit.config().enabled,
      renderMetrics
    });

    return app;
  }

  function createServer(options: Parameters<typeof createApp>[0] = {}): ApiServer {
    const server = asHttpServer(createApp(options));
    server.once('close', () => hub.presence.clearOccupancyRetries());
    return server;
  }

  async function closeStores(logger: Pick<Logger, 'error'> = getProcessLogger()): Promise<void> {
    // The roster ends with the process: its open stays are written while the pool is still up.
    await hub.recordOpenSessions();
    await services.close(logger);
  }

  return {
    createApp,
    createServer,
    services,
    closeStores,
    pruneRooms: hub.presence.prune,
    defaultMediaRegion: liveKit.defaultRegion,
    resolveCursorHmacKeys,
    startPruneTimer,
    restoreCallClocks: () =>
      restoreClocks(config.MEDIA_STORAGE_DIR, hub.presence, (id) => services.getRoomStore().getRoom(id)),
    saveCallClocks: () => {
      saveClocks(config.MEDIA_STORAGE_DIR, hub.presenceRooms.values());
      handingOff = true;
    },
    sockets: () => hub.registry.allConnections(),
    config
  };
}

export type ApiRuntime = ReturnType<typeof createApiRuntime>;
