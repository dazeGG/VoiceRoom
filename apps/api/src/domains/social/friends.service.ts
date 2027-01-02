// Friends, friend requests, blocks and ringing a friend into a room. Every
// change that another person should see reaches them as an account event and,
// where it matters, a push.

import type { RingService } from '../rings/ring.service.ts';
import type { AccountMessage } from '../../realtime/account-events.ts';
import type {
  FriendLastMessage,
  IncomingRequest,
  OutgoingRequest,
  PairSummary,
  Relationship,
  SendRequestStatus
} from '@voiceroom/shared/contracts/social';
import type { PublicUser } from '@voiceroom/shared/contracts/users';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import type { PushPayload } from '../notifications/notification-dispatch.ts';
import { notificationActor, type SocialUser } from './social-views.ts';
import { pushSender } from '../notifications/push-sender.policy.ts';
import type { callRefusal, createContactService } from './contact.service.ts';

type Status<T extends string> = T extends string ? { status: T } : never;

interface FriendEntry {
  user: PublicUser;
  friendsSince: number | null;
  unreadCount: number;
  lastMessage: FriendLastMessage | null;
}

export interface FriendStore {
  listFriends(userId: string): Promise<FriendEntry[]>;
  countIncomingRequests(userId: string): Promise<number>;
  searchUsers(input: { query: string; excludeUserId: string }): Promise<PublicUser[]>;
  getFriendIds(userId: string): Promise<string[]>;
  listRequests(userId: string): Promise<{ incoming: IncomingRequest[]; outgoing: OutgoingRequest[] }>;
  sendRequest(input: {
    requesterId: string;
    addresseeLogin: string;
    addresseeUserId: string;
  }): Promise<
    | Status<'not_found' | 'self' | 'blocked'>
    | { status: 'accepted'; user: PublicUser }
    | { status: 'already_friends' | 'already_sent'; user: PublicUser }
    | { status: 'sent'; user: PublicUser; requestId: string }
  >;
  respondRequest(input: {
    userId: string;
    requestId: string;
    action: 'accept' | 'decline';
  }): Promise<
    | Status<'not_found'>
    | { status: 'blocked' | 'declined'; requesterId: string }
    | { status: 'accepted'; requesterId: string; user: PublicUser }
  >;
  cancelRequest(input: {
    userId: string;
    requestId: string;
  }): Promise<Status<'not_found'> | { status: 'cancelled'; addresseeId: string }>;
  removeFriend(input: { userId: string; friendId: string }): Promise<Status<'removed' | 'not_found'>>;
  pairSummary(userId: string, peerId: string): Promise<PairSummary>;
  listBlockedUserIds(userId: string): Promise<string[]>;
  listBlockedUsers(userId: string): Promise<PublicUser[]>;
  blockUser(input: {
    userId: string;
    targetId: string;
  }): Promise<Status<'not_found' | 'invalid'> | { status: 'blocked' | 'already_blocked'; unfriended: boolean }>;
  unblockUser(input: { userId: string; targetId: string }): Promise<Status<'unblocked' | 'not_found' | 'invalid'>>;
}

export interface FriendsDeps {
  friends(): FriendStore;
  blockAndDelete: FriendStore['blockUser'];
  contactStatus: ReturnType<typeof createContactService>['status'];
  contactStatuses: ReturnType<typeof createContactService>['statuses'];
  callRefusal(userId: string, peerId: string): Promise<ReturnType<typeof callRefusal>>;
  invalidateTyping(userId: string, peerId?: string): void;
  ringInvitation: RingService['create'];
  isOnline(userId: string): boolean;
  notifyUser(userId: string, event: AccountMessage): void;
  invalidateCalls?(userId: string, peerId: string): void;
  refreshCallMisses?(userId: string, peerId: string): void;
  queuePush(userId: string, payload: PushPayload, context?: Record<string, unknown>): Promise<unknown>;
}

export function createFriendsService(deps: FriendsDeps) {
  function friendPush(
    userId: string,
    type: 'friend.accepted' | 'friend.request',
    actor: SocialUser,
    dedupeKey: string
  ): void {
    void deps.queuePush(userId, {
      type,
      title: type === 'friend.accepted' ? 'Заявка принята' : 'Новая заявка в друзья',
      body: actor.displayName || actor.login || 'VoiceRoom',
      privateBody: 'Откройте VoiceRoom, чтобы посмотреть событие.',
      copy: {
        title: { key: type === 'friend.accepted' ? 'friendAcceptedTitle' : 'friendRequestTitle' },
        privateBody: { key: 'privateEvent' }
      },
      tag: type,
      dedupeKey,
      url: '/',
      sender: pushSender(actor)
    });
  }

  function announceAccepted(requesterId: string, accepter: SocialUser, context: Record<string, unknown>): void {
    const dedupeKey = `friend-accepted:${requesterId}:${accepter.id}`;
    deps.notifyUser(requesterId, { type: 'friend-accepted', userId: accepter.id });
    deps.notifyUser(requesterId, {
      type: 'notification.friend.accepted',
      dedupeKey,
      user: notificationActor(accepter),
      context
    });
    friendPush(requesterId, 'friend.accepted', accepter, dedupeKey);
    refreshCallMisses(requesterId, accepter.id);
  }

  function refreshCallMisses(userId: string, peerId: string): void {
    deps.refreshCallMisses?.(userId, peerId);
    deps.refreshCallMisses?.(peerId, userId);
  }

  async function list(userId: string) {
    const [friends, incomingRequestCount] = await Promise.all([
      deps.friends().listFriends(userId),
      deps.friends().countIncomingRequests(userId)
    ]);
    return {
      friends: friends.map((entry) => ({
        user: entry.user,
        friendsSince: entry.friendsSince ?? null,
        online: deps.isOnline(entry.user.id),
        unreadCount: entry.unreadCount,
        lastMessage: entry.lastMessage
      })),
      incomingRequestCount
    };
  }

  // The number of queries must not grow with the number of people found.
  async function search(userId: string, query: string) {
    if (!query.trim()) return [];
    const [results, friendIds, requests] = await Promise.all([
      deps.friends().searchUsers({ query, excludeUserId: userId }),
      deps.friends().getFriendIds(userId),
      deps.friends().listRequests(userId)
    ]);
    const friendSet = new Set(friendIds);
    const outgoing = new Set(requests.outgoing.map((row) => row.user.id));
    const incoming = new Set(requests.incoming.map((row) => row.user.id));
    const relationship = (id: string): Relationship =>
      friendSet.has(id) ? 'friend' : outgoing.has(id) ? 'outgoing' : incoming.has(id) ? 'incoming' : 'none';
    const contacts = await deps.contactStatuses(
      userId,
      results.map((candidate) => candidate.id)
    );
    return results.map((candidate) => ({
      user: candidate,
      online: deps.isOnline(candidate.id),
      relationship: relationship(candidate.id),
      messageReason: contacts.get(candidate.id)?.messageReason ?? ('blocked' as const)
    }));
  }

  async function requests(userId: string) {
    return deps.friends().listRequests(userId);
  }

  // A request to someone who already asked you is an acceptance.
  async function sendRequest(
    requester: SocialUser,
    target: { userId: string; login: string }
  ): Promise<{ status: SendRequestStatus; user: PublicUser } | Status<'not_found' | 'self' | 'blocked'>> {
    const result = await deps
      .friends()
      .sendRequest({ requesterId: requester.id, addresseeLogin: target.login, addresseeUserId: target.userId });
    switch (result.status) {
      case 'not_found':
      case 'self':
      case 'blocked':
        return { status: result.status };
      case 'already_friends':
      case 'already_sent':
        return { status: result.status, user: result.user };
      case 'accepted':
        announceAccepted(result.user.id, requester, { userId: requester.id, relationship: 'friend' });
        return { status: 'accepted', user: result.user };
      case 'sent':
        break;
    }
    const addressee = result.user;
    deps.notifyUser(addressee.id, { type: 'friend-request' });
    deps.notifyUser(addressee.id, {
      type: 'notification.friend.request',
      dedupeKey: `friend-request:${result.requestId}`,
      requester: notificationActor(requester),
      requestId: result.requestId
    });
    friendPush(addressee.id, 'friend.request', requester, `friend-request:${result.requestId}`);
    return { status: 'sent', user: result.user };
  }

  async function respond(
    user: SocialUser,
    requestId: string,
    action: 'accept' | 'decline'
  ): Promise<{ status: 'accepted'; user: PublicUser } | Status<'declined' | 'not_found' | 'blocked'>> {
    const result = await deps.friends().respondRequest({ userId: user.id, requestId, action });
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'accepted') {
      announceAccepted(result.requesterId, user, { userId: user.id, relationship: 'friend', requestId });
      return { status: 'accepted', user: result.user };
    }
    if (result.status === 'blocked') return { status: 'blocked' };
    return { status: 'declined' };
  }

  async function cancel(userId: string, requestId: string): Promise<Status<'cancelled' | 'not_found'>> {
    const result = await deps.friends().cancelRequest({ userId, requestId });
    if (result.status === 'not_found') return { status: 'not_found' };
    deps.notifyUser(result.addresseeId, { type: 'friend-request' });
    return { status: 'cancelled' };
  }

  async function remove(userId: string, friendId: string): Promise<Status<'removed' | 'not_found'>> {
    const result = await deps.friends().removeFriend({ userId, friendId });
    if (result.status === 'not_found') return { status: 'not_found' };
    deps.invalidateCalls?.(userId, friendId);
    deps.notifyUser(friendId, { type: 'friend-removed', userId });
    refreshCallMisses(userId, friendId);
    return { status: 'removed' };
  }

  async function blocked(userId: string) {
    const [ids, users] = await Promise.all([
      deps.friends().listBlockedUserIds(userId),
      deps.friends().listBlockedUsers(userId)
    ]);
    return { blocked: ids, users };
  }

  // The blocked side is told the friendship ended, never that a block was
  // applied: their UI simply shows the person is no longer a friend.
  async function block(
    userId: string,
    targetId: string,
    deleteConversation = false
  ): Promise<{ status: 'applied'; result: 'blocked' | 'already_blocked' } | Status<'not_found' | 'invalid'>> {
    const result = await (deleteConversation
      ? deps.blockAndDelete({ userId, targetId })
      : deps.friends().blockUser({ userId, targetId }));
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'invalid') return { status: 'invalid' };
    deps.invalidateTyping(userId, targetId);
    deps.invalidateCalls?.(userId, targetId);
    if (result.unfriended) {
      deps.notifyUser(targetId, { type: 'friend-removed', userId });
      refreshCallMisses(userId, targetId);
    }
    return { status: 'applied', result: result.status };
  }

  async function unblock(userId: string, targetId: string): Promise<Status<'unblocked' | 'not_found'>> {
    const result = await deps.friends().unblockUser({ userId, targetId });
    if (result.status === 'unblocked') deps.invalidateTyping(userId, targetId);
    return { status: result.status === 'not_found' ? 'not_found' : 'unblocked' };
  }

  // The persisted operation is also used by the new HTTP lifecycle routes.
  async function ring(caller: SocialUser, roomId: string, targetUserId: string) {
    const refusal = await deps.callRefusal(caller.id, targetUserId);
    if (refusal) return { status: refusal };
    const result = await deps.ringInvitation(caller, roomId, targetUserId);
    return result.status === 'rung' ? { status: 'rung' as const } : result;
  }

  // A profile's «Вы вдвоём», for an account the viewer may see: not themselves, not the official account, not across a block.
  async function together(
    userId: string,
    peerId: string
  ): Promise<Status<'not_found'> | { status: 'ok'; together: PairSummary }> {
    if (userId === peerId || isOfficialAccount({ id: peerId })) return { status: 'not_found' };
    const contact = await deps.contactStatus(userId, peerId);
    if (!contact || contact.messageReason === 'blocked') return { status: 'not_found' };
    return { status: 'ok', together: await deps.friends().pairSummary(userId, peerId) };
  }

  return { list, search, requests, sendRequest, respond, cancel, remove, blocked, block, unblock, ring, together };
}

export type FriendsService = ReturnType<typeof createFriendsService>;
