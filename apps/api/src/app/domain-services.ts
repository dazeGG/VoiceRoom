// The API's application services, wired to the stores (the service
// registry), the realtime hub and LiveKit: rooms, peer moderation, room chat,
// accounts, friends, direct messages, notification settings, avatars and the
// desktop release feed.

import { roomAllowsSurface } from '../domains/rooms/room-surface.policy.ts';
import type { FastifyBaseLogger } from 'fastify';
import { buildServerEnvelope } from '../realtime/envelope.ts';
import { mentionUserIdsFromContent } from '@voiceroom/shared/mentions';
import { LOG_EVENTS } from '../lib/log-events.ts';
import type { AdminReportsEvent, LiveNumbers } from '@voiceroom/shared/contracts/admin';
import packageJson from '../../package.json' with { type: 'json' };
import { createAccountService } from '../domains/account/account.service.ts';
import { createAdminService } from '../domains/admin/admin.service.ts';
import { createAdminAccountsService } from '../domains/admin/admin-accounts.service.ts';
import { callSince, createAdminRoomsService, isAdminPresenceRoom } from '../domains/admin/admin-rooms.service.ts';
import { createVoiceDiagnosticsService } from '../domains/admin/voice-diagnostics.service.ts';
import { createAdminWidgetsService } from '../domains/admin/admin-widgets.service.ts';
import { createReportGate } from '../domains/admin/metrics-report-gate.service.ts';
import { createMetricsReportService } from '../domains/admin/metrics-report.service.ts';
import { createMetricsDesktopService } from '../domains/admin/metrics-desktop.service.ts';
import { createMetricsRService } from '../domains/admin/metrics-r.service.ts';
import { createSiteAcquisitionService } from '../domains/admin/site-acquisition.service.ts';
import { createRoomCreationReport } from '../domains/admin/metrics-room-creation.service.ts';
import { recordCollectionTransition } from '../domains/admin/site-acquisition.repository.ts';
import { createSiteCollection } from '../domains/admin/site-collection.service.ts';
import { createPeopleService } from '../domains/admin/people.service.ts';
import { createSessionCookies } from '../domains/account/session-cookie.ts';
import type { AdmissionService } from '../domains/admission/admission.service.ts';
import { createAvatarsService } from '../domains/media/avatars.service.ts';
import { createContentRepository } from '../domains/messaging/content.repository.ts';
import { createDirectMessagesService } from '../domains/messaging/direct-messages.service.ts';
import { createDmConversationDeleteService } from '../domains/messaging/dm-conversation-delete.service.ts';
import { createReplyRepository } from '../domains/messaging/reply.repository.ts';
import { createRoomChatService } from '../domains/messaging/room-chat.service.ts';
import { createNotificationSettingsService } from '../domains/notifications/notification-settings.service.ts';
import { createDeviceTokenService } from '../domains/notifications/device-token.service.ts';
import { createDesktopReleaseService } from '../domains/ops/desktop-release.service.ts';
import { createRReleaseService } from '../domains/ops/r-release.service.ts';
import { createRInvitationRepository } from '../domains/r-beta/r-invitation.repository.ts';
import { createRInvitationService } from '../domains/r-beta/r-invitation.service.ts';
import { createRStatisticsRepository } from '../domains/r-beta/r-statistics.repository.ts';
import { createCallFeedbackService } from '../domains/feedback/call-feedback.service.ts';
import { createReportService } from '../domains/reports/report.service.ts';
import { createStaffService } from '../domains/staff/staff.service.ts';
import { createStaffAlertsService } from '../domains/support/staff-alerts.service.ts';
import { createSupportService, recordSupportThread } from '../domains/support/support.service.ts';
import {
  authorizeOfficialAlert,
  authorizeOfficialReply,
  hasLiveDirectMessage
} from '../domains/messaging/dm-thread.repository.ts';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { createPeerEviction } from '../domains/rooms/peer-eviction.ts';
import { createPeerModerationService } from '../domains/rooms/peer-moderation.service.ts';
import { publicPeer } from '../domains/rooms/room-views.ts';
import { createRoomsService } from '../domains/rooms/rooms.service.ts';
import { createFriendsService } from '../domains/social/friends.service.ts';
import { authorizeMessage, authorizeMessageEdit } from '../domains/social/contact.service.ts';
import { recordPairMessage } from '../domains/social/dm-pair-state.repository.ts';
import { createPrivacyService } from '../domains/social/privacy.service.ts';
import { forceHatSeason, forceMidnightWindow } from '../domains/hats/hats.policy.ts';
import { createHatsService } from '../domains/hats/hats.service.ts';
import { kyselyOn } from '../platform/db/kysely.ts';
import { transaction } from '../platform/db/pool.ts';
import { createRingService } from '../domains/rings/ring.service.ts';
import type { readApiConfig } from './config.ts';
import type { LiveKit } from './livekit.ts';
import type { RateLimits } from './rate-limits.ts';
import type { RealtimeHub } from './realtime-hub.ts';
import { databaseUnavailable, type createServiceRegistry } from './service-registry.ts';
import { sessionAvatarColorKey, sessionChatPeerId, sessionDisplayName } from './session.ts';

export interface DomainServiceDeps {
  config: ReturnType<typeof readApiConfig>;
  services: ReturnType<typeof createServiceRegistry>;
  hub: RealtimeHub;
  liveKit: LiveKit;
  limits: RateLimits;
  logger: () => FastifyBaseLogger;
  admission: Pick<AdmissionService, 'revokeForServerMute'>;
  invalidateCalls?(userId: string, peerId?: string): void;
  refreshCallMisses?(this: void, recipientId: string, senderId: string): void;
  /** What the realtime layer holds right now: the admin panel shows it. */
  liveNumbers: () => LiveNumbers;
  /** The accounts with a socket open right now. */
  liveAccountIds: () => string[];
}

export function createDomainServices(deps: DomainServiceDeps) {
  const { config, services, hub, liveKit, limits } = deps;

  async function refreshPinsAfterMessageMutation(
    roomId: string,
    action: 'message-deleted' | 'message-edited',
    messageId: string
  ): Promise<void> {
    const service = services.getPinServices()?.service;
    if (!service?.refresh) return;
    try {
      await service.refresh({ roomId, action, messageId });
    } catch (error) {
      // The message mutation is already committed. Preserve its success while
      // retaining evidence; clients will reconcile the derived pin list on load.
      deps
        .logger()
        .error(
          { evt: LOG_EVENTS.MESSAGE_PIN_REFRESH_FAILED, roomId, messageId, err: error },
          'failed to refresh room pins after a message mutation'
        );
    }
  }

  const roomsService = createRoomsService({
    store: services.getRoomStore,
    getRoom: hub.getRoom,
    limits: {
      maxRooms: config.MAX_ROOMS,
      maxOwnedStaticRoomsPerUser: config.MAX_STATIC_ROOMS_PER_USER,
      maxTempRoomsPerIp: config.MAX_TEMP_ROOMS_PER_IP,
      maxKeyedRoomsPerIp: config.MAX_KEYED_ROOMS_PER_IP
    },
    announceRoomUpdate: (roomId, room) => hub.roomLifecycle.announceRoomUpdate(roomId, room),
    finishRoomDeletion: (roomId, options) => hub.roomLifecycle.finishRoomDeletion(roomId, options)
  });
  const peerEviction = createPeerEviction({
    store: services.getRoomStore,
    runtime: () => hub.runtime(),
    notifyPeer: (peer, event) => hub.presence.sendToPeer(peer, event),
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    detachVoiceConnections: (roomId, peerId, transportId) => hub.registry.detachVoicePeer(roomId, peerId, transportId),
    closePeer: (roomId, peerId, transportId, reason) => hub.presence.closePeer(roomId, peerId, transportId, reason),
    removeParticipant: (roomId, peerId) => liveKit.removeParticipant(roomId, peerId)
  });
  const peerModeration = createPeerModerationService({
    store: services.getRoomStore,
    eviction: peerEviction,
    detachAccountRoom: (roomId, userId) => hub.registry.detachAccountRoom(roomId, userId),
    gatePrincipalForPeer: (roomId, peer) => hub.liveKitGatePrincipalForPeer(roomId, peer),
    livekitConfig: () => liveKit.config(),
    revokeForServerMute: (input) => deps.admission.revokeForServerMute(input),
    setParticipantMuted: liveKit.setParticipantMuted,
    announcePeerUpdated: (room, peer) =>
      hub.presence.publish(
        room.id,
        buildServerEnvelope('room.peer.updated', { roomId: room.id, peer: publicPeer(peer, room.id) })
      ),
    maxBans: config.MAX_ROOM_BANS,
    logger: () => deps.logger()
  });
  const content = createContentRepository();
  const roomChat = createRoomChatService({
    messages: services.getMessageService,
    readService: () => services.getHistoryServices().read,
    getRoom: hub.getRoom,
    findRoomBan: hub.findRoomBan,
    prepareContent: content.prepareWrite,
    mentionUserIds: mentionUserIdsFromContent,
    limiter: limits.roomChat,
    findUser: (userId) => services.getUserStore().getUserById(userId),
    media: services.getMediaServices,
    replies: () => createReplyRepository({ client: services.getPool() }),
    notifications: services.getNotificationServices,
    delivery: services.getMessageDeliveryServices,
    projectMedia: hub.projection.projectMedia,
    projectReply: hub.projection.projectReply,
    identity: { chatPeerId: sessionChatPeerId, avatarColorKey: sessionAvatarColorKey, displayName: sessionDisplayName },
    directEmit: config.MESSAGE_DIRECT_EMIT_ENABLED,
    broadcastChatMessage: (roomId, message) => hub.runtime().broadcastChatMessage(roomId, message),
    broadcastRoomDetail: (roomId, event) => hub.runtime().broadcastRoomDetail(roomId, event),
    roomDetailEvent: buildServerEnvelope,
    scheduleLinkPreview: hub.linkPreviews.scheduleRoomLinkPreview,
    refreshPins: refreshPinsAfterMessageMutation,
    sendRoomSummaryToUser: async (roomId, userId) => {
      await hub.runtime().sendRoomSummaryToUser(roomId, userId);
    },
    logger: () => deps.logger()
  });
  const sessionCookies = createSessionCookies({
    name: config.SESSION_COOKIE_NAME,
    secure: config.SESSION_COOKIE_SECURE,
    maxAgeSeconds: config.SESSION_TTL_MS / 1000
  });
  const accountService = createAccountService({
    users: services.getUserStore,
    deletions: services.getAccountDeletionRepository,
    loginFailures: limits.loginFailures,
    endSessionConnections: (input) => hub.accountLifecycle.endSessionConnections(input),
    invalidateCalls: (userId) => deps.invalidateCalls?.(userId),
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    queuePush: (userId, payload, options) => hub.notifications.queuePush(userId, payload, options),
    refreshActiveProfile: (user) => hub.roomLifecycle.refreshActiveProfile(user),
    broadcastProfileToFriends: (user, log) => hub.broadcastUserProfileToFriends(user, { log }),
    logger: () => deps.logger()
  });
  const rings = createRingService({
    repository: services.getRingRepository,
    invalidateTyping: hub.invalidateTyping,
    findUser: (userId) => services.getUserStore().getUserById(userId),
    findRoom: async (roomId) => {
      const room = await services.getRoomStore().getRoom(roomId);
      return roomAllowsSurface(room, 'main') ? room : null;
    },
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    answerInvitation: (input) => services.getMessageService().direct.respondInvite(input),
    prepareWebPush: (userId, payload, context) => hub.notifications.preparedPush(userId, payload, context),
    whileMessageLive: hub.fenceDirectMessage,
    nativePush: (userId, payload, context) => services.getNativePushService().sendToUser(userId, payload, context),
    preferences: (userId) => services.getNotificationPreferences().getPreferences(userId),
    ttlMs: config.RING_TTL_MS,
    windowMs: config.RING_RATE_WINDOW_MS,
    maxCount: config.RING_RATE_LIMIT
  });
  const conversationPool = () => {
    const pool = services.getPool();
    if (!pool) throw databaseUnavailable();
    return pool;
  };
  const conversationDeletion = createDmConversationDeleteService({
    pool: conversationPool,
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    refreshCallMisses: (userId, peerId) => deps.refreshCallMisses?.(userId, peerId)
  });
  const friendsService = createFriendsService({
    friends: services.getFriendStore,
    blockAndDelete: async (input) => {
      const { userId, targetId } = input;
      const { result, deleted } = await transaction(conversationPool(), async (client) => {
        const result = await services.getFriendStore().blockUser(input, client);
        const deleted = 'unfriended' in result && (await conversationDeletion.removeLocked(client, userId, targetId));
        return { result, deleted };
      });
      if (deleted) conversationDeletion.publish(userId, targetId);
      return result;
    },
    contactStatus: services.contact.status,
    contactStatuses: services.contact.statuses,
    callRefusal: services.callRefusal,
    invalidateTyping: hub.invalidateTyping,
    ringInvitation: rings.create,
    isOnline: (userId) => hub.isUserOnline(userId),
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    invalidateCalls: (userId, peerId) => deps.invalidateCalls?.(userId, peerId),
    ...(deps.refreshCallMisses ? { refreshCallMisses: deps.refreshCallMisses } : {}),
    queuePush: (userId, payload, context) => hub.notifications.queuePush(userId, payload, context)
  });
  const directMessages = createDirectMessagesService({
    messages: services.getMessageService,
    readService: () => services.getHistoryServices().read,
    contactStatus: services.contact.status,
    authorizeMessage: (client, sender, recipient) =>
      authorizeMessage(kyselyOn(client), sender, recipient, services.contactLimits),
    authorizeMessageEdit: (facts) => authorizeMessageEdit(facts, services.contactLimits),
    invalidateTyping: hub.invalidateTyping,
    recordPairMessage: (client, sender, recipient, startedAsStrangers) =>
      recordPairMessage(kyselyOn(client), sender, recipient, startedAsStrangers),
    afterDirectMessage: recordSupportThread,
    officialAccountId: OFFICIAL_ACCOUNT_ID,
    authorizeOfficialReply: (client, recipientId) => authorizeOfficialReply(kyselyOn(client), recipientId),
    authorizeOfficialAlert: (client, recipientId) => authorizeOfficialAlert(kyselyOn(client), recipientId),
    officialAccountMessaged: (sender) => void staffAlerts.supportMessage(sender),
    findUser: (userId) => services.getUserStore().getUserById(userId),
    isDmMuted: (userId, peerUserId) => services.getNotificationPreferences().isDmMuted({ userId, peerUserId }),
    roomExists: async (roomId) => roomAllowsSurface(await hub.getRoom(roomId), 'main'),
    expireRoomInvitations: (senderId, roomId) => hub.roomLifecycle.expireRoomInvitations(senderId, roomId),
    limiter: limits.dm,
    media: services.getMediaServices,
    replies: () => createReplyRepository({ client: services.getPool() }),
    delivery: services.getMessageDeliveryServices,
    projectMedia: hub.projection.projectMedia,
    projectReply: hub.projection.projectReply,
    directEmit: config.MESSAGE_DIRECT_EMIT_ENABLED,
    broadcastDirectMessage: hub.broadcastDirectMessage,
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    ...(deps.refreshCallMisses ? { callMessageDeleted: deps.refreshCallMisses } : {}),
    notifyRecipient: (recipientId, sender, message) =>
      hub.notifications.broadcastDmNotification(recipientId, sender, message),
    scheduleLinkPreview: hub.linkPreviews.scheduleDirectLinkPreview
  });
  const notificationSettings = createNotificationSettingsService({
    preferences: services.getNotificationPreferences,
    pushes: services.getPushSubscriptions,
    pushConfig: () => services.getPushService().config,
    pushLimiter: limits.pushSubscriptions,
    setPresence: (userId, presenceStatus) => hub.registry.setUserPresenceStatus(userId, presenceStatus),
    notifyUser: (userId, event) => hub.broadcastToUser(userId, event),
    broadcastProfileToFriends: (user, log) => hub.broadcastUserProfileToFriends(user, { log })
  });
  const privacy = createPrivacyService(
    () => {
      const pool = services.getPool();
      if (!pool) throw databaseUnavailable();
      return kyselyOn(pool);
    },
    (userId, event) => hub.broadcastToUser(userId, event)
  );
  forceHatSeason(config.NEW_YEAR_FORCE);
  forceMidnightWindow(config.NEW_YEAR_FORCE_MIDNIGHT);
  const hats = createHatsService({
    db: () => {
      const pool = services.getPool();
      if (!pool) throw databaseUnavailable();
      return kyselyOn(pool);
    },
    notify: (userId, event) => hub.broadcastToUser(userId, event),
    profileChanged: async (userId) => {
      const user = await services.getUserStore().getUserById(userId);
      if (!user) return;
      hub.roomLifecycle.refreshActiveProfile(user);
      await hub.broadcastUserProfileToFriends(user, { log: deps.logger() });
    },
    peopleInCall: (userId) => {
      let people = 0;
      for (const room of hub.presenceRooms.values()) {
        const seated = [...room.peers.values()].some((peer) => peer.accountUserId === userId);
        if (seated) people = Math.max(people, room.peers.size);
      }
      return people;
    },
    voiceTimeZones: (userId) => {
      const zones: string[] = [];
      for (const room of hub.presenceRooms.values()) {
        for (const { accountUserId, hatTimeZone, metricsPresenceLostAt } of room.peers.values()) {
          // A seat that lost its socket is only held for a reconnect: nobody is in voice there.
          if (accountUserId === userId && hatTimeZone !== undefined && metricsPresenceLostAt === undefined) {
            zones.push(hatTimeZone);
          }
        }
      }
      return zones;
    },
    reportFailure: (error) => deps.logger().error({ err: error }, 'failed to evaluate New Year hats')
  });
  const deviceTokens = createDeviceTokenService({
    tokens: services.getDeviceTokens,
    enabled: () => config.RUSTORE_PUSH.enabled,
    limiter: limits.pushSubscriptions
  });
  const avatarsService = createAvatarsService({
    storage: services.getAvatarStorage,
    linkPreviewStorage: services.getLinkPreviewStorage,
    users: services.getUserStore,
    rooms: services.getRoomStore,
    refreshActiveProfile: (user) => hub.roomLifecycle.refreshActiveProfile(user),
    broadcastProfileToFriends: (user, log) => hub.broadcastUserProfileToFriends(user, { log }),
    announceRoomUpdate: (roomId, room) => hub.roomLifecycle.announceRoomUpdate(roomId, room)
  });

  // A change in the open reports reaches every administrator online; it never fails the report.
  async function announceReports(filed: AdminReportsEvent['filed']): Promise<void> {
    try {
      const repository = services.getReportRepository();
      if (!repository) return;
      const openReports = await repository.countOpen();
      for (const staffId of await staff.memberIds('reports.review')) {
        hub.broadcastToUser(staffId, { type: 'admin.reports', openReports, filed });
      }
    } catch (error) {
      deps
        .logger()
        .error({ evt: LOG_EVENTS.REPORT_ANNOUNCE_FAILED, err: error }, 'failed to announce reports to administrators');
    }
  }

  // Without a database (an app on fakes) these services fail with 503 internal_error.
  const required = <T>(repository: T | null | undefined): T => {
    if (!repository) throw databaseUnavailable();
    return repository;
  };

  const staff = createStaffService({
    namedSuperadminIds: config.PLATFORM_ADMIN_USER_IDS,
    repository: () => required(services.getStaffRepository()),
    actions: () => required(services.getAdminActionRepository()),
    siteOrigin: config.SITE_ORIGIN
  });

  const staffAlerts = createStaffAlertsService({
    recipientIds: config.STAFF_ALERT_USER_IDS,
    staff,
    notifyAsOfficial: directMessages.notifyAsOfficial,
    adminOrigin: config.ADMIN_ORIGIN,
    reportFailure: (error) =>
      deps.logger().error({ evt: LOG_EVENTS.STAFF_ALERT_FAILED, err: error }, 'failed to alert staff')
  });

  const reports = createReportService({
    repository: () => required(services.getReportRepository()),
    staff,
    canReadRoom: (roomId, userId) => services.getRoomStore().canUserReadRoomChat(roomId, userId),
    removeRoomMessage: async (input) =>
      required(services.getModerationServices()).messageService.removeRoomMessageAsOperator(input),
    removeDirectMessage: (input) => directMessages.removeAsOperator(input),
    reportsChanged: (filed) => void announceReports(filed)
  });

  const support = createSupportService({
    pool: conversationPool,
    staff,
    sendAsOfficial: directMessages.sendAsOfficial,
    hasLiveConversation: (userId) => hasLiveDirectMessage(kyselyOn(conversationPool()), userId, OFFICIAL_ACCOUNT_ID),
    projectMedia: hub.projection.projectMedia,
    visibility: () => services.getMediaServices()?.visibility ?? null
  });

  const callFeedback = createCallFeedbackService({
    repository: () => required(services.getCallFeedbackRepository()),
    staff,
    stays: (asks) => required(services.getAdminRoomsRepository()).lastStays(asks),
    submitted: (answer) => void staffAlerts.callFeedback(answer)
  });

  const liveRooms = () =>
    [...hub.presenceRooms.values()]
      .filter((room) => isAdminPresenceRoom(room) && room.peers.size > 0)
      .map((room) => ({
        roomId: room.id,
        since: callSince(room),
        mediaRegion: room.mediaRegion ?? 'spb',
        voicePeers: room.peers.size
      }));
  const admin = createAdminService({
    staff,
    stats: () => required(services.getAdminStatsRepository()),
    systemSnapshots: () => required(services.getSystemSnapshotRepository()),
    live: deps.liveNumbers,
    liveRooms,
    feedback: () => required(services.getCallFeedbackRepository()),
    livekitEnabled: () => deps.liveKit.config().enabled,
    secondaryMediaConfigured: deps.liveKit.regions.includes('moscow') || Boolean(config.LIVEKIT_SECONDARY_METRICS_URL),
    version: packageJson.version,
    startedAt: Date.now()
  });

  const metricsDatabase = () => kyselyOn(required(services.getPool()));
  const metricsReport = createMetricsReportService({ staff, database: metricsDatabase, gate: createReportGate() });
  const voiceDiagnostics = createVoiceDiagnosticsService({
    staff,
    database: metricsDatabase,
    gate: createReportGate({ keepMs: 0 }),
    liveSince: (roomId) => {
      const room = hub.presenceRooms.get(roomId);
      return room?.peers.size ? callSince(room) : null;
    },
    audit: (entry) =>
      deps.logger().info({ evt: LOG_EVENTS.VOICE_DIAGNOSTICS_READ, ...entry }, 'staff voice diagnostics requested')
  });
  const siteAcquisition = createSiteAcquisitionService(staff, services.getSiteAcquisitionDatabase, metricsDatabase);
  const siteCollection = createSiteCollection(config.SITE_ANALYTICS);
  async function recordSiteCollectionStatus(enabled: boolean) {
    const pool = services.getPool();
    if (!pool) return;
    try {
      await recordCollectionTransition(kyselyOn(pool), enabled);
    } catch (err) {
      deps.logger().warn({ err }, 'site acquisition collection status could not be recorded');
    }
  }
  const people = createPeopleService({ staff, database: metricsDatabase, secret: services.peopleReferenceSecret });

  const adminAccounts = createAdminAccountsService({
    staff,
    accounts: () => required(services.getAdminAccountsRepository()),
    standing: () => required(services.getAccountStandingRepository()),
    deletions: services.getAccountDeletionRepository,
    actions: () => required(services.getAdminActionRepository()),
    onlineUserIds: deps.liveAccountIds,
    endSessionConnections: (input) => hub.accountLifecycle.endSessionConnections(input),
    profileChanged: async (userId) => {
      const user = await services.getUserStore().getUserById(userId);
      if (!user) return;
      hub.roomLifecycle.refreshActiveProfile(user);
      await hub.broadcastUserProfileToFriends(user, { log: deps.logger() });
    },
    logger: () => deps.logger()
  });

  const adminRooms = createAdminRoomsService({
    staff,
    presenceRooms: () => hub.presenceRooms.values(),
    repository: () => required(services.getAdminRoomsRepository()),
    describeAddress: services.describeAddress,
    feedbackInRoom: async (roomId, from, until) =>
      (
        await required(services.getCallFeedbackRepository()).listForRoomSpan(roomId, new Date(from), new Date(until))
      ).map(({ userId: _userId, guestId: _guestId, ...answer }) => answer)
  });

  const adminWidgets = createAdminWidgetsService({
    staff,
    rooms: () => required(services.getAdminRoomsRepository()),
    stats: () => required(services.getAdminStatsRepository()),
    liveCalls: () => liveRooms().flatMap(({ roomId, since }) => (since === null ? [] : [{ roomId, since }])),
    flagEnabled: config.WIDGET_ENABLED,
    limits: {
      maxRoomPeers: config.MAX_ROOM_PEERS,
      createRateLimit: config.ROOM_CREATE_RATE_LIMIT,
      createRateWindowMs: config.ROOM_CREATE_RATE_WINDOW_MS,
      powDifficulty: config.ROOM_CREATE_POW_DIFFICULTY
    }
  });

  const desktopReleaseService = createDesktopReleaseService({
    url: config.DESKTOP_RELEASE_URL,
    cacheMs: config.DESKTOP_RELEASE_CACHE_MS,
    timeoutMs: config.DESKTOP_RELEASE_TIMEOUT_MS,
    // The process logger of the moment: the app's, once it started.
    logger: {
      get warn() {
        const logger = deps.logger();
        return logger.warn.bind(logger);
      }
    }
  });

  const rRelease = createRReleaseService({
    url: config.R_RELEASE_URL,
    cacheMs: config.DESKTOP_RELEASE_CACHE_MS,
    timeoutMs: config.DESKTOP_RELEASE_TIMEOUT_MS,
    logger: {
      get warn() {
        const logger = deps.logger();
        return logger.warn.bind(logger);
      }
    }
  });
  const rInvitation = createRInvitationService({
    settings: config.R_BETA,
    release: rRelease,
    usage: () => {
      const pool = services.getPool();
      return pool && createRInvitationRepository(kyselyOn(pool));
    }
  });
  const rStatistics = () => {
    const pool = services.getPool();
    return pool && createRStatisticsRepository(kyselyOn(pool));
  };
  const rMetrics = createMetricsRService({
    staff,
    database: () => {
      const pool = services.getPool();
      return pool && kyselyOn(pool);
    }
  });

  return {
    rooms: roomsService,
    peerEviction,
    peerModeration,
    roomChat,
    sessionCookies,
    account: accountService,
    friends: friendsService,
    privacy,
    hats,
    rings,
    directMessages,
    deleteConversation: conversationDeletion.remove,
    notificationSettings,
    deviceTokens,
    avatars: avatarsService,
    reports,
    callFeedback,
    admin,
    metricsReport,
    voiceDiagnostics,
    desktopMetrics: createMetricsDesktopService({
      staff,
      database: () => {
        const pool = services.getPool();
        return pool && kyselyOn(pool);
      },
      acquisition: siteAcquisition
    }),
    siteAcquisition,
    roomCreation: createRoomCreationReport(staff, metricsDatabase),
    siteCollection,
    recordSiteCollectionStatus,
    people,
    adminAccounts,
    adminRooms,
    adminWidgets,
    staff,
    support,
    desktopRelease: desktopReleaseService,
    rInvitation,
    rStatistics,
    rMetrics
  };
}

export type DomainServices = ReturnType<typeof createDomainServices>;
