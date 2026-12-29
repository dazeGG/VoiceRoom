// What domain services tell an account's sockets, in the older in-process
// spelling, and its WebSocket event. Services send AccountMessage; only this
// module knows the wire names.

import type { ServerEvents } from '@voiceroom/shared/contracts/realtime';
import type { ServerEnvelope } from '@voiceroom/shared/realtime';
import { buildServerEnvelope } from './envelope.ts';

type Tagged<Type extends string, Fields> = { type: Type } & Fields;

export type AccountMessage =
  | Tagged<'presence', ServerEvents['friend.presence']>
  | { type: 'friend-request' }
  | Tagged<'friend-accepted' | 'friend-removed', { userId: string }>
  | Tagged<'ring.incoming', ServerEvents['ring.incoming']>
  | Tagged<'call.incoming', ServerEvents['call.incoming']>
  | Tagged<'call.state', ServerEvents['call.state']>
  | Tagged<'call.missed.updated', ServerEvents['call.missed.updated']>
  | Tagged<'user-updated', ServerEvents['friend.updated']>
  | Tagged<'notification-settings-updated', ServerEvents['notification.settings.updated']>
  | Tagged<'dm-message' | 'dm.message.edited', ServerEvents['dm.message']>
  | Tagged<'dm-read', ServerEvents['dm.read']>
  | Tagged<'dm.voice.listened', ServerEvents['dm.voice.listened']>
  | Tagged<'dm.message.deleted', ServerEvents['dm.message.deleted']>
  | Tagged<'dm.conversation.deleted', ServerEvents['dm.conversation.deleted']>
  | Tagged<'notification.dm.message', ServerEvents['notification.dm.message']>
  | Tagged<'notification.room.message', ServerEvents['notification.room.message']>
  | Tagged<'notification.friend.request', ServerEvents['notification.friend.request']>
  | Tagged<'notification.friend.accepted', ServerEvents['notification.friend.accepted']>
  | Tagged<'room.kicked' | 'room.banned', ServerEvents['room.kicked']>
  | Tagged<'account.login.new', ServerEvents['account.login.new']>
  | Tagged<'account.privacy.updated', ServerEvents['account.privacy.updated']>
  | Tagged<'account.hats.updated', ServerEvents['account.hats.updated']>
  | Tagged<'account.login.resolved', ServerEvents['account.login.resolved']>
  | Tagged<'admin.reports', ServerEvents['admin.reports']>;

function toWsAccountEvent(message: AccountMessage): ServerEnvelope {
  switch (message.type) {
    case 'presence':
      return buildServerEnvelope('friend.presence', {
        userId: message.userId,
        online: message.online
      });
    case 'friend-request':
      return buildServerEnvelope('friend.request', { direction: 'incoming' });
    case 'friend-accepted':
      return buildServerEnvelope('friend.accepted', { userId: message.userId });
    case 'friend-removed':
      return buildServerEnvelope('friend.removed', { userId: message.userId });
    case 'ring.incoming':
      return buildServerEnvelope('ring.incoming', {
        fromUser: message.fromUser,
        room: message.room,
        expiresAt: message.expiresAt
      });
    case 'call.incoming': {
      const { callId, fromUser, attempt, revision, ringingExpiresAt, serverNow } = message;
      return buildServerEnvelope('call.incoming', { callId, fromUser, attempt, revision, ringingExpiresAt, serverNow });
    }
    case 'call.state':
      return buildServerEnvelope('call.state', { call: message.call });
    case 'call.missed.updated': {
      const { count, peerUserId, revision, serverNow, watermark } = message;
      return buildServerEnvelope('call.missed.updated', { count, peerUserId, revision, serverNow, watermark });
    }
    case 'user-updated':
      return buildServerEnvelope('friend.updated', { user: message.user });
    case 'notification-settings-updated':
      return buildServerEnvelope('notification.settings.updated', {
        preferences: message.preferences
      });
    case 'dm-message':
      return buildServerEnvelope('dm.message', { message: message.message });
    case 'notification.dm.message':
      return buildServerEnvelope('notification.dm.message', {
        dedupeKey: message.dedupeKey,
        peer: message.peer,
        message: message.message
      });
    case 'notification.room.message':
      return buildServerEnvelope('notification.room.message', {
        dedupeKey: message.dedupeKey,
        room: message.room,
        sender: message.sender,
        message: message.message
      });
    case 'notification.friend.request':
      return buildServerEnvelope('notification.friend.request', {
        dedupeKey: message.dedupeKey,
        requester: message.requester,
        requestId: message.requestId
      });
    case 'notification.friend.accepted':
      return buildServerEnvelope('notification.friend.accepted', {
        dedupeKey: message.dedupeKey,
        user: message.user,
        ...(message.context === undefined ? {} : { context: message.context })
      });
    case 'dm-read':
      return buildServerEnvelope('dm.read', { userId: message.userId });
    case 'dm.voice.listened': {
      const { peerId, messageId, attachmentId } = message;
      return buildServerEnvelope('dm.voice.listened', { peerId, messageId, attachmentId });
    }
    case 'dm.message.deleted':
      return buildServerEnvelope('dm.message.deleted', {
        messageId: message.messageId,
        ...(message.peerUserId === undefined ? {} : { peerUserId: message.peerUserId })
      });
    case 'dm.message.edited':
      return buildServerEnvelope('dm.message.edited', {
        message: message.message
      });
    case 'dm.conversation.deleted':
      return buildServerEnvelope(message.type, { peerId: message.peerId });
    case 'room.kicked':
    case 'room.banned':
      return buildServerEnvelope(message.type, {
        roomId: message.roomId,
        ...(message.peerId === undefined ? {} : { peerId: message.peerId })
      });
    case 'account.login.new':
      return buildServerEnvelope('account.login.new', { alert: message.alert });
    case 'account.hats.updated':
      return buildServerEnvelope('account.hats.updated', { hats: message.hats });
    case 'account.privacy.updated':
      return buildServerEnvelope('account.privacy.updated', { privacy: message.privacy });
    case 'account.login.resolved':
      return buildServerEnvelope('account.login.resolved', {
        alertId: message.alertId,
        resolution: message.resolution
      });
    case 'admin.reports':
      return buildServerEnvelope('admin.reports', { openReports: message.openReports, filed: message.filed });
  }
}

export { toWsAccountEvent };
