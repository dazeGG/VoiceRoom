<script setup lang="ts">
import { Server } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { DropdownMenu, IconButton, MenuLabel, MenuRadioGroup, MenuRadioItem } from '@voiceroom/ui-kit/components';
import type { RoomMediaRegion, RoomMediaSettings } from '@voiceroom/shared/contracts/rooms';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { applyRoomMediaRegion } from '@voiceroom/call/engine/room/lifecycle';
import { showToast } from '@voiceroom/call/engine/ui/toast';
import { ApiError } from '@/api/client';
import { fetchRoomMediaSettings, updateRoomMediaRegion } from '@/api/rooms';
import { t } from '@/shared/i18n';
import { currentErrorMessage } from '@/shared/i18n/localized-text';
import { measureStunRtt } from '../media-region-ping';

const props = defineProps<{
  roomId: string;
  size?: 32 | 44;
  measureRtt?: (stunUrl: string, signal: AbortSignal) => Promise<number | null>;
}>();
const emit = defineEmits<{ 'open-change': [open: boolean] }>();
const settings = ref<RoomMediaSettings | null>(null);
const open = ref(false);
const saving = ref(false);
const pings = ref<Partial<Record<RoomMediaRegion, number | null>>>({});

const currentRegion = computed(() => state.roomMediaRegion ?? settings.value?.region ?? 'spb');
const regions = computed(() => settings.value?.regions ?? []);

watch(open, (value) => emit('open-change', value));

function regionLabel(region: RoomMediaRegion): string {
  return region === 'moscow' ? t('Москва') : t('Санкт-Петербург');
}

function callSession() {
  if (!state.joined || !state.peerId || !state.sessionToken) return undefined;
  return { peerId: state.peerId, sessionToken: state.sessionToken };
}

async function refreshSettings(signal?: AbortSignal): Promise<void> {
  try {
    const next = await fetchRoomMediaSettings(props.roomId, callSession(), signal);
    if (signal?.aborted || next.roomId !== props.roomId) return;
    settings.value = next;
    applyRoomMediaRegion(next);
  } catch {
    // When the API is older or the room is gone the selector stays hidden.
  }
}

watch(
  () => [state.joined, state.peerId],
  (_, __, onCleanup) => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void refreshSettings(controller.signal);
  },
  { immediate: true }
);

watch(open, (isOpen, _, onCleanup) => {
  if (!isOpen) {
    pings.value = {};
    return;
  }
  const stop = new AbortController();
  const tickets = new Map<RoomMediaRegion, number>();
  let round: AbortController | null = null;
  const sample = () => {
    round?.abort();
    round = new AbortController();
    const signal = AbortSignal.any([stop.signal, round.signal]);
    for (const probe of settings.value?.probes ?? []) {
      const ticket = (tickets.get(probe.region) ?? 0) + 1;
      tickets.set(probe.region, ticket);
      void (props.measureRtt ?? measureStunRtt)(probe.stunUrl, signal).then((rtt) => {
        if (signal.aborted || tickets.get(probe.region) !== ticket) return;
        pings.value = { ...pings.value, [probe.region]: rtt };
      });
    }
  };
  sample();
  const timer = setInterval(sample, 2000);
  onCleanup(() => {
    clearInterval(timer);
    stop.abort();
  });
});

function pingText(region: RoomMediaRegion): string | undefined {
  if (!settings.value?.probes?.some((probe) => probe.region === region)) return undefined;
  if (!Object.hasOwn(pings.value, region)) return t('Замеряем…');
  const rtt = pings.value[region];
  return rtt === null || rtt === undefined ? t('Нет ответа') : t('{p0} мс', { p0: rtt });
}

async function switchRegion(value: string | undefined): Promise<void> {
  if (value !== 'spb' && value !== 'moscow') return;
  const current = settings.value;
  if (!current?.canSwitch || saving.value || value === currentRegion.value) return;
  saving.value = true;
  try {
    const next = await updateRoomMediaRegion(
      props.roomId,
      { region: value, revision: state.roomMediaRevision ?? current.revision },
      callSession()
    );
    settings.value = next;
    applyRoomMediaRegion(next, true);
  } catch (failure) {
    showToast(failure instanceof ApiError ? currentErrorMessage(failure) : t('Не удалось переключить медиасервер'));
    if (failure instanceof ApiError && failure.status === 409) void refreshSettings();
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <DropdownMenu
    v-if="settings && settings.regions.length > 1"
    v-model:open="open"
    align="end"
    side="bottom"
    focus-checked
    :aria-label="t('Медиасервер комнаты')"
  >
    <template #trigger>
      <IconButton
        :label="t('Медиасервер комнаты ({p0})', { p0: regionLabel(currentRegion) })"
        tooltip-side="bottom"
        :size="size ?? 32"
      >
        <Server aria-hidden="true" />
      </IconButton>
    </template>
    <template #content>
      <MenuLabel
        :text="
          settings.canSwitch
            ? t('Голос и трансляции ненадолго переподключатся у всех участников.')
            : t('Все участники используют один медиасервер.')
        "
      />
      <MenuRadioGroup
        :model-value="currentRegion"
        :aria-label="t('Регион медиасервера')"
        @update:model-value="switchRegion"
      >
        <MenuRadioItem
          v-for="region in regions"
          :key="region"
          :value="region"
          :label="regionLabel(region)"
          :description="pingText(region)"
          :disabled="!settings.canSwitch || saving"
        />
      </MenuRadioGroup>
    </template>
  </DropdownMenu>
</template>
