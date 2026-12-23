<script setup lang="ts">
import { Avatar, Pressable } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { computed } from 'vue';
import type { RoomPeer } from '@/api/rooms';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';

const props = defineProps<{ peer: RoomPeer }>();

defineEmits<{ enter: [] }>();

const avatar = computed(() =>
  getAvatarPresentation({
    avatarAccent: props.peer.avatarAccent || undefined,
    avatarColorKey: props.peer.avatarColorKey,
    avatarUrl: props.peer.avatarUrl || undefined,
    isLocal: false,
    name: props.peer.name?.trim() || t('Гость')
  })
);
</script>

<template>
  <!-- Nothing is watched before joining: the tile only says so, and a click enters
       the room, where the stream can be opened. -->
  <Pressable
    inset
    class="stream-tile stream-tile--preview lobby-stream-tile"
    data-vr-part="screen-tile"
    :aria-label="t('Войти и смотреть стрим {p0}', { p0: peer.name })"
    @click="$emit('enter')"
  >
    <span class="stream-tile__preview"
      ><span class="lobby-stream-tile__note">{{ t('Стрим откроется после входа') }}</span></span
    >
    <span class="stream-tile__copy">
      <span class="stream-tile__plate">
        <Avatar
          :name="peer.name?.trim() || t('Гость')"
          :background="avatar.background"
          :foreground="avatar.foreground"
          :size="16"
        >
          <template #fallback>{{ avatar.initials }}</template> </Avatar
        >{{ t('Стрим') }}
      </span>
    </span>
  </Pressable>
</template>
