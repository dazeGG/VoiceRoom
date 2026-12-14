<script setup lang="ts">
import { computed } from 'vue';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';
import type { LiveRoom } from '@voiceroom/shared/contracts/admin';
import { formatCount, formatPeople, formatSince, plural } from '../../format.ts';
import type { CallRef } from '../../tabs.ts';
import { Pressable } from '@voiceroom/ui-kit/components';
import { AvatarStack, Button, PageSection } from '../../ui';
import { SERVER_REGIONS } from '../../ui/server-region.ts';
import { connectionOf, roomName } from './overview-details.ts';

/** More rooms than this are cut off; the rest are in the calls section. */
const SHOWN = 5;

const props = defineProps<{
  rooms: readonly LiveRoom[];
  now: number;
  /** People in voice by media server, «Москва 3 · Петербург 1»; absent from an API a release behind. */
  byRegion?: string | undefined;
}>();
const emit = defineEmits<{ openCall: [call: CallRef]; openCalls: [] }>();

const rows = computed(() =>
  props.rooms.slice(0, SHOWN).map((room) => ({
    room,
    name: roomName(room),
    since:
      room.since === null ? '—' : props.now - room.since < 60_000 ? 'только что' : formatSince(room.since, props.now),
    region: room.mediaRegion ? SERVER_REGIONS[room.mediaRegion].label : '—',
    connection: connectionOf(room.peers),
    /** The row's accessible name replaces its content, so it must say all of it. */
    spoken: [
      `Открыть звонок: ${roomName(room)}`,
      formatPeople(room.peers.length),
      room.since === null
        ? ''
        : props.now - room.since < 60_000
          ? 'начался только что'
          : `идёт ${formatSince(room.since, props.now)}`,
      room.mediaRegion ? `сервер ${SERVER_REGIONS[room.mediaRegion].label}` : '',
      `связь: ${connectionOf(room.peers).text.toLowerCase()}`
    ]
      .filter(Boolean)
      .join(', '),
    avatars: room.peers.map((peer) => ({
      id: peer.peerId,
      ...getAvatarPresentation({
        name: peer.name,
        avatarUrl: peer.account?.avatarUrl ?? undefined,
        avatarColorKey: peer.account?.avatarColorKey ?? peer.avatarColorKey,
        avatarAccent: peer.account?.avatarAccent ?? undefined,
        isLocal: false
      })
    }))
  }))
);
const people = computed(() => props.rooms.reduce((sum, room) => sum + room.peers.length, 0));
const note = computed(() =>
  props.rooms.length === 0
    ? ''
    : [
        `${formatPeople(people.value)} в ${formatCount(props.rooms.length)} ${plural(props.rooms.length, ['комнате', 'комнатах', 'комнатах'])}`,
        props.byRegion
      ]
        .filter(Boolean)
        .join(' · ')
);
</script>

<template>
  <PageSection title="Сейчас в звонках" :note="note">
    <p v-if="rooms.length === 0" class="admin-metric-note">Сейчас никто не в звонке</p>
    <ul v-else class="admin-now-list">
      <li v-for="{ room, name, since, region, connection, spoken, avatars } in rows" :key="room.roomId">
        <Pressable
          class="admin-now-row"
          display="grid"
          inset
          hoverable
          :aria-label="spoken"
          @click="emit('openCall', { kind: 'live', roomId: room.roomId })"
        >
          <span class="admin-now-row__name">{{ name }}</span>
          <span class="admin-now-row__people"><AvatarStack :items="avatars" :max-avatars="4" :size="28" /></span>
          <span class="admin-now-row__since">{{ since }}</span>
          <span class="admin-now-row__region">{{ region }}</span>
          <span class="admin-now-row__state">
            <span class="admin-now-row__dot" :class="'admin-tone--' + connection.tone" aria-hidden="true" />{{
              connection.text
            }}
          </span>
        </Pressable>
      </li>
    </ul>
    <div v-if="rooms.length > SHOWN" class="admin-now-more">
      <Button size="sm" variant="plain" @click="emit('openCalls')">Все звонки</Button>
    </div>
  </PageSection>
</template>
