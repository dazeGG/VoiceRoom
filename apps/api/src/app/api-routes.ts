// Every HTTP and WebSocket route of the API, registered on one app with the
// shared context and the services each group needs.

import { roomAllowsSurface } from '../domains/rooms/room-surface.policy.ts';
import { registerWidgetRoomRoutes } from '../domains/rooms/widget.routes.ts';
import type { FastifyInstance } from 'fastify';
import { outdatedAndroidVersion } from '@voiceroom/shared/client-version';
import type { ApiContext } from './context.ts';
import type { RateLimits } from './rate-limits.ts';
import type { createServiceRegistry } from './service-registry.ts';
import type { readApiConfig } from './config.ts';
import type { FullRoomRealtimeRuntime } from './full-room-realtime.ts';
import type { createWsHandler } from '../realtime/ws-handler.ts';
import { registerCapabilityRoutes } from '../platform/capability-routes.ts';
import { registerClientPolicyRoutes } from '../platform/client-policy-routes.ts';
import { LOG_EVENTS } from '../lib/log-events.ts';
import { tokensMatch } from '../platform/crypto/tokens-match.ts';
import type { PresencePeer } from '../domains/rooms/room-views.ts';
import type { createSessionCookies } from '../domains/account/session-cookie.ts';
import { registerAccountRoutes } from '../domains/account/account.routes.ts';
import { registerAdmissionRoutes } from '../domains/admission/admission.routes.ts';
import { registerNativeVoiceRoutes } from '../domains/admission/native-voice.routes.ts';
import { registerAvatarRoutes } from '../domains/media/avatars.routes.ts';
import { registerMediaRoutes } from '../domains/media/media.routes.ts';
import { registerMembershipRoutes } from '../domains/membership/membership.routes.ts';
import { registerDirectMessageRoutes } from '../domains/messaging/direct-messages.routes.ts';
import { registerDmSearchRoutes } from '../domains/messaging/dm-search.routes.ts';
import { registerHistoryRoutes } from '../domains/messaging/history.routes.ts';
import { registerPinRoutes } from '../domains/messaging/pins.routes.ts';
import { registerReactionRoutes } from '../domains/messaging/reactions.routes.ts';
import { registerRoomChatRoutes } from '../domains/messaging/room-chat.routes.ts';
import { registerModerationRoutes } from '../domains/moderation/moderation.routes.ts';
import { registerNotificationRoutes } from '../domains/notifications/notifications.routes.ts';
import { registerNotificationSettingsRoutes } from '../domains/notifications/notification-settings.routes.ts';
import { registerDeviceTokenRoutes } from '../domains/notifications/device-tokens.routes.ts';
import { registerOpsRoutes } from '../domains/ops/ops.routes.ts';
import { registerPeerModerationRoutes } from '../domains/rooms/peer-moderation.routes.ts';
import { registerCallFeedbackRoutes } from '../domains/feedback/call-feedback.routes.ts';
import { registerReportRoutes } from '../domains/reports/reports.routes.ts';
import { registerMetricsConversionRoutes } from '../domains/admin/metrics-conversion.routes.ts';
import { registerMetricsDesktopRoutes } from '../domains/admin/metrics-desktop.routes.ts';
import { registerRInvitationRoutes } from '../domains/r-beta/r-invitation.routes.ts';
import { registerRStatisticsRoutes } from '../domains/r-beta/r-statistics.routes.ts';
import { registerMetricsReportRoutes } from '../domains/admin/metrics-report.routes.ts';
import { registerVoiceDiagnosticsRoutes } from '../domains/admin/voice-diagnostics.routes.ts';
import { registerSiteCollectionRoutes } from '../domains/admin/site-collection.routes.ts';
import { recordRoomCreator } from '../domains/admin/metrics-conversion.repository.ts';
import { recordRoomCreation } from '../domains/admin/metrics-room-creation.repository.ts';
import { kyselyOn } from '../platform/db/kysely.ts';
import { registerAdminRoutes } from '../domains/admin/admin.routes.ts';
import { registerSupportRoutes } from '../domains/support/support.routes.ts';
import { registerGuestAvatarRoutes } from '../domains/rooms/guest-avatar.routes.ts';
import { registerRoomRoutes } from '../domains/rooms/rooms.routes.ts';
import { registerRoomMediaRoutes, type RoomMediaRouteDeps } from '../domains/rooms/room-media.routes.ts';
import { createStaffActorResolver, registerStaffRoutes } from '../domains/staff/staff.routes.ts';
import { registerFriendsRoutes } from '../domains/social/friends.routes.ts';
import { registerPrivacyRoutes } from '../domains/social/privacy.routes.ts';
import { registerHatsRoutes } from '../domains/hats/hats.routes.ts';
import { registerRingRoutes } from '../domains/rings/rings.routes.ts';
import { registerCallRingRoutes } from '../domains/rings/call-rings.routes.ts';
import { registerCallWebSocket } from './call-ws.routes.ts';

type RoomRouteDeps = Parameters<typeof registerRoomRoutes>[2];
type OpsRouteDeps = Parameters<typeof registerOpsRoutes>[2];

export interface ApiRouteDeps {
  config: Pick<
    ReturnType<typeof readApiConfig>,
    | 'WIDGET_ENABLED'
    | 'MAX_ROOMS'
    | 'MAX_ROOM_PEERS'
    | 'ROOM_CREATE_POW_DIFFICULTY'
    | 'ROOM_CREATE_POW_TTL_MS'
    | 'CLIENT_LOG_INTAKE_ENABLED'
    | 'SITE_ORIGIN'
    | 'SITE_ANALYTICS'
    | 'ADMIN_ORIGIN'
    | 'SESSION_COOKIE_SECURE'
    | 'ANDROID_MIN_VERSION'
    | 'VOICE_CALLS_ENABLED'
  >;
  services: ReturnType<typeof createServiceRegistry>;
  domain: {
    admission: Parameters<typeof registerAdmissionRoutes>[2];
    nativeVoice: Parameters<typeof registerNativeVoiceRoutes>[2];
    rooms: RoomRouteDeps['rooms'];
    peerModeration: Parameters<typeof registerPeerModerationRoutes>[2]['moderation'];
    roomChat: Parameters<typeof registerRoomChatRoutes>[2];
    friends: Parameters<typeof registerFriendsRoutes>[2]['friends'];
    privacy: Parameters<typeof registerPrivacyRoutes>[2];
    hats: Parameters<typeof registerHatsRoutes>[2];
    rings: Parameters<typeof registerRingRoutes>[2];
    callRings: Parameters<typeof registerCallRingRoutes>[2];
    directMessages: Parameters<typeof registerDirectMessageRoutes>[2];
    deleteConversation: Parameters<typeof registerDirectMessageRoutes>[3];
    notificationSettings: Parameters<typeof registerNotificationSettingsRoutes>[2];
    deviceTokens: Parameters<typeof registerDeviceTokenRoutes>[2];
    avatars: Parameters<typeof registerAvatarRoutes>[2]['avatars'];
    account: Parameters<typeof registerAccountRoutes>[2]['account'];
    reports: Parameters<typeof registerReportRoutes>[2]['reports'];
    callFeedback: Parameters<typeof registerCallFeedbackRoutes>[2]['feedback'];
    admin: Parameters<typeof registerAdminRoutes>[2]['admin'];
    metricsReport: Parameters<typeof registerMetricsReportRoutes>[2]['metrics'];
    voiceDiagnostics: Parameters<typeof registerVoiceDiagnosticsRoutes>[2]['diagnostics'];
    desktopMetrics: Parameters<typeof registerMetricsReportRoutes>[2]['desktop'];
    siteAcquisition: Parameters<typeof registerMetricsReportRoutes>[2]['acquisition'];
    roomCreation: Parameters<typeof registerMetricsReportRoutes>[2]['roomCreation'];
    siteCollection: Parameters<typeof registerSiteCollectionRoutes>[2]['collect'];
    people: Parameters<typeof registerMetricsReportRoutes>[2]['people'];
    adminAccounts: Parameters<typeof registerAdminRoutes>[2]['accounts'];
    adminRooms: Parameters<typeof registerAdminRoutes>[2]['rooms'];
    adminWidgets: Parameters<typeof registerAdminRoutes>[2]['widgets'];
    staff: Parameters<typeof registerStaffRoutes>[2]['staff'];
    support: Parameters<typeof registerSupportRoutes>[2]['support'];
    desktopRelease: OpsRouteDeps['desktopRelease'];
    rInvitation: Parameters<typeof registerRInvitationRoutes>[2]['invitation'];
    rStatistics: Parameters<typeof registerRStatisticsRoutes>[2]['repository'];
    rMetrics: Parameters<typeof registerMetricsReportRoutes>[2]['r'];
  };
  limits: RateLimits;
  sessionCookies: ReturnType<typeof createSessionCookies>;
  sessionToken: Parameters<typeof registerAccountRoutes>[2]['sessionToken'];
  getRoom: RoomRouteDeps['getRoom'];
  findRoomBan: RoomRouteDeps['findRoomBan'];
  lobbyRoom: RoomRouteDeps['lobbyRoom'];
  roomMedia: RoomMediaRouteDeps;
  presenceRooms: Map<string, { peers: Map<string, PresencePeer> }>;
  roomRuntime: FullRoomRealtimeRuntime;
  wsHandler: ReturnType<typeof createWsHandler>;
  widgetWsHandler: ReturnType<typeof createWsHandler>;
  widgetCanAdmit(): Promise<boolean>;
  livekitEnabled: () => boolean;
  renderMetrics: OpsRouteDeps['renderMetrics'];
}

export function registerApiRoutes(app: FastifyInstance, ctx: ApiContext, deps: ApiRouteDeps): void {
  registerAdmissionRoutes(app, ctx, deps.domain.admission);
  registerNativeVoiceRoutes(app, ctx, deps.domain.nativeVoice);
  app.register(async (widget) => {
    widget.addHook('preHandler', async (_request, reply) => {
      if (!(await deps.widgetCanAdmit()))
        return reply.code(404).send({ ok: false, code: 'room_not_found', error: 'Room not found' });
    });
    registerWidgetRoomRoutes(widget, ctx, {
      rooms: deps.domain.rooms,
      regions: deps.roomMedia.regions,
      probeRegion: (region) => deps.roomMedia.probeRegion(region),
      getRoom: deps.getRoom,
      createLimiter: deps.limits.roomCreate,
      pow: deps.limits.pow,
      ipKeyOf: deps.services.ipKeyOf,
      maxRoomPeers: deps.config.MAX_ROOM_PEERS
    });
    registerAdmissionRoutes(widget, ctx, deps.domain.admission, 'widget');
    registerCallWebSocket(widget, 'widget', deps.widgetWsHandler, (socket) => {
      if (!deps.config.WIDGET_ENABLED) {
        socket.close(1008, 'Widget unavailable');
        return false;
      }
      return true;
    });
  });
  const metricsDatabase = () => {
    const pool = deps.services.getPool();
    return pool && kyselyOn(pool);
  };
  registerMetricsConversionRoutes(app, ctx, {
    database: metricsDatabase,
    addressKey: deps.services.ipKeyOf,
    roomExists: async (roomId) => roomAllowsSurface(await deps.getRoom(roomId), 'main')
  });
  registerMetricsDesktopRoutes(app, ctx, {
    database: metricsDatabase,
    addressKey: deps.services.ipKeyOf,
    sessionToken: deps.sessionToken,
    origin: deps.config.SITE_ORIGIN
  });
  registerRInvitationRoutes(app, ctx, { invitation: deps.domain.rInvitation });
  registerRStatisticsRoutes(app, ctx, {
    repository: deps.domain.rStatistics,
    addressKey: deps.services.ipKeyOf
  });
  registerRoomRoutes(app, ctx, {
    async recordCreator(roomId, person, at) {
      const db = metricsDatabase();
      if (db) await recordRoomCreator(db, roomId, person, at);
    },
    async recordCreation(at, button, creator, room) {
      const db = metricsDatabase();
      if (db) await recordRoomCreation(db, at, button, creator, room);
    },
    rooms: deps.domain.rooms,
    store: deps.services.getRoomStore,
    getRoom: async (roomId) => {
      const room = await deps.getRoom(roomId);
      return roomAllowsSurface(room, 'main') ? room : null;
    },
    findRoomBan: deps.findRoomBan,
    findAuthorizedPeer: (roomId, peerId, sessionToken) => {
      const peer = deps.presenceRooms.get(roomId)?.peers.get(peerId);
      return peer && tokensMatch(peer.sessionToken, sessionToken) ? peer : null;
    },
    lobbyRoom: deps.lobbyRoom,
    invalidateRecipientCache: (roomId) => deps.roomRuntime.invalidateRecipientCache(roomId),
    createLimiter: deps.limits.roomCreate,
    pow: deps.limits.pow,
    ipKeyOf: deps.services.ipKeyOf,
    maxRooms: deps.config.MAX_ROOMS,
    maxRoomPeers: deps.config.MAX_ROOM_PEERS,
    defaultMediaRegion: deps.roomMedia.defaultRegion
  });
  registerRoomMediaRoutes(app, ctx, deps.roomMedia);
  registerGuestAvatarRoutes(app, ctx, {
    findPeer: (roomId, peerId) => deps.presenceRooms.get(roomId)?.peers.get(peerId)
  });
  registerPeerModerationRoutes(app, ctx, { rooms: deps.domain.rooms, moderation: deps.domain.peerModeration });
  registerRoomChatRoutes(app, ctx, deps.domain.roomChat);
  registerFriendsRoutes(app, ctx, {
    friends: deps.domain.friends,
    requestLimiter: deps.limits.friendRequests,
    searchLimiter: deps.limits.friendSearch
  });
  registerPrivacyRoutes(app, ctx, deps.domain.privacy);
  registerHatsRoutes(app, ctx, deps.domain.hats);
  registerRingRoutes(app, ctx, deps.domain.rings);
  registerCallRingRoutes(app, ctx, deps.domain.callRings);
  registerDirectMessageRoutes(app, ctx, deps.domain.directMessages, deps.domain.deleteConversation);
  registerNotificationSettingsRoutes(app, ctx, deps.domain.notificationSettings);
  registerDeviceTokenRoutes(app, ctx, deps.domain.deviceTokens);
  registerAvatarRoutes(app, ctx, {
    avatars: deps.domain.avatars,
    rooms: deps.domain.rooms,
    uploadLimiter: deps.limits.avatarUploads
  });
  registerAccountRoutes(app, ctx, {
    account: deps.domain.account,
    nativeVoiceCapability: deps.domain.nativeVoice.accountCapability,
    limiter: deps.limits.auth,
    sessionCookie: deps.sessionCookies.issue,
    clearedSessionCookie: deps.sessionCookies.clear,
    sessionToken: deps.sessionToken,
    device: async (req) => ({
      userAgent: String(req.headers?.['user-agent'] || ''),
      // Only used for the local city/country lookup; the IP is not stored.
      locationLabel: await deps.services.getGeoLocator().locate(ctx.clientIp(req))
    })
  });
  registerOpsRoutes(app, ctx, {
    livekitEnabled: deps.livekitEnabled,
    renderMetrics: deps.renderMetrics,
    pow: deps.limits.pow,
    powDifficulty: deps.config.ROOM_CREATE_POW_DIFFICULTY,
    powTtlMs: deps.config.ROOM_CREATE_POW_TTL_MS,
    clientLogs: { enabled: deps.config.CLIENT_LOG_INTAKE_ENABLED, limiter: deps.limits.clientLogs },
    clientVitals: deps.limits.clientVitals,
    desktopRelease: deps.domain.desktopRelease
  });

  registerCapabilityRoutes(app);
  registerClientPolicyRoutes(app, { androidMinVersion: deps.config.ANDROID_MIN_VERSION });

  // Registered with or without a database: without one they answer 503 internal_error.
  const database = deps.services.routeServices();
  registerMembershipRoutes(app, ctx, {
    directory: database.memberships.directory,
    memberships: database.memberships.service,
    prepareLeave: ({ roomId, userId }) => deps.roomRuntime.disconnectAccountFromRoom({ roomId, userId }),
    onLeft: async ({ roomId, userId }) => {
      await deps.services.getRoomStore().removeRoomBookmarkForUser(userId, roomId);
      deps.roomRuntime.invalidateRecipientCache(roomId);
    }
  });

  registerHistoryRoutes(app, ctx, {
    rooms: deps.services.getHistoryServices().room,
    directs: deps.services.getHistoryServices().dm,
    canReadRoom: (roomId, userId) => deps.services.getRoomStore().canUserReadRoomChat(roomId, userId)
  });

  registerDmSearchRoutes(app, ctx, {
    searches: deps.services.getHistoryServices().dmSearch,
    limiter: deps.limits.dmSearch
  });

  registerReactionRoutes(app, ctx, { reactions: database.reactions.service });
  registerPinRoutes(app, ctx, {
    pins: database.pins.service,
    canRead: (roomId, userId) => deps.services.getRoomStore().canUserReadRoomChat(roomId, userId),
    canWrite: (roomId, userId) => deps.services.getRoomStore().canUserReactInRoom(roomId, userId)
  });
  registerNotificationRoutes(app, ctx, { notifications: database.notifications.service });
  registerModerationRoutes(app, ctx, {
    moderation: database.moderation.service,
    messages: database.moderation.messageService
  });

  // Admin endpoints answer the admin app's own session (domains/staff), never the main-site one.
  const staffUserId = createStaffActorResolver(ctx, deps.domain.staff, deps.config.SESSION_COOKIE_SECURE);
  registerStaffRoutes(app, ctx, {
    staff: deps.domain.staff,
    siteOrigin: deps.config.SITE_ORIGIN,
    adminOrigin: deps.config.ADMIN_ORIGIN,
    secureCookies: deps.config.SESSION_COOKIE_SECURE,
    openReports: async () => (await deps.services.getReportRepository()?.countOpen()) ?? 0
  });
  registerVoiceDiagnosticsRoutes(app, ctx, {
    diagnostics: deps.domain.voiceDiagnostics,
    limiter: deps.limits.voiceDiagnostics,
    staffUserId
  });
  registerReportRoutes(app, ctx, { reports: deps.domain.reports, limiter: deps.limits.reports, staffUserId });
  registerCallFeedbackRoutes(app, ctx, {
    feedback: deps.domain.callFeedback,
    ipKeyOf: deps.services.ipKeyOf,
    limiter: deps.limits.callFeedback,
    staffUserId
  });
  registerAdminRoutes(app, ctx, {
    admin: deps.domain.admin,
    accounts: deps.domain.adminAccounts,
    rooms: deps.domain.adminRooms,
    widgets: deps.domain.adminWidgets,
    resolvePeopleAccount: deps.domain.people.accountId,
    staffUserId
  });
  registerMetricsReportRoutes(app, ctx, {
    metrics: deps.domain.metricsReport,
    desktop: deps.domain.desktopMetrics,
    r: deps.domain.rMetrics,
    acquisition: deps.domain.siteAcquisition,
    roomCreation: deps.domain.roomCreation,
    people: deps.domain.people,
    staffUserId
  });
  registerSiteCollectionRoutes(app, ctx, {
    origin: deps.config.SITE_ANALYTICS.origin,
    collect: deps.domain.siteCollection,
    limiter: deps.limits.siteAnalytics
  });
  registerSupportRoutes(app, ctx, { support: deps.domain.support, staffUserId });
  registerMediaRoutes(app, ctx, {
    media: database.media.service,
    visibility: database.media.visibility
  });

  registerCallWebSocket(app, 'main', deps.wsHandler, (socket, request) => {
    // An outdated Android app is closed before getting `ready`.
    const version = outdatedAndroidVersion(request.headers['user-agent'], deps.config.ANDROID_MIN_VERSION);
    if (version === null) return true;
    request.log.info({ evt: LOG_EVENTS.HTTP_CLIENT_OUTDATED, transport: 'ws', version }, 'outdated app refused');
    socket.close(4426, 'Client outdated');
    return false;
  });
}
