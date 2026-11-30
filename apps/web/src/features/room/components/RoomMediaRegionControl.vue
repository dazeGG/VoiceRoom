<script setup lang="ts">
import { Server } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Select, SignalBars, Spinner, type SignalLevel } from '@voiceroom/ui-kit/components';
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
  size?: 'md' | 'lg';
  measureRtt?: (stunUrl: string, signal: AbortSignal) => Promise<number | null>;
}>();
const emit = defineEmits<{ 'open-change': [open: boolean] }>();
const settings = ref<RoomMediaSettings | null>(null);
const open = ref(false);
const saving = ref(false);
const pings = ref<Partial<Record<string, number | null>>>({});

const currentRegion = computed(() => state.roomMediaRegion ?? settings.value?.region ?? 'spb');
const options = computed(() =>
  (settings.value?.regions ?? []).map((region) => ({
    value: region,
    label: regionLabel(region),
    disabled: !settings.value?.canSwitch || saving.value,
    description: pingText(region)
  }))
);

function setOpen(value: boolean): void {
  if (open.value === value) return;
  open.value = value;
  emit('open-change', value);
}

onBeforeUnmount(() => setOpen(false));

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
    if (next.regions.length <= 1) setOpen(false);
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
  let round: AbortController | null = null;
  const sample = () => {
    round?.abort();
    round = new AbortController();
    const signal = AbortSignal.any([stop.signal, round.signal]);
    for (const probe of settings.value?.probes ?? []) {
      void (props.measureRtt ?? measureStunRtt)(probe.stunUrl, signal)
        .catch(() => null)
        .then((rtt) => {
          if (signal.aborted) return;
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
  const rtt = pings.value[region];
  if (rtt === undefined) return t('Замеряем…');
  return rtt === null ? t('Нет ответа') : t('{p0} мс', { p0: rtt });
}

function signalLevel(rtt: number | null | undefined): SignalLevel {
  if (rtt == null) return 0;
  if (rtt <= 60) return 3;
  return rtt <= 120 ? 2 : 1;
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
  <div v-if="settings && options.length > 1" class="room-media-region-control">
    <Select
      :open="open"
      :model-value="currentRegion"
      :options="options"
      :label="t('Медиасервер комнаты: {p0}', { p0: regionLabel(currentRegion) })"
      :panel-label="t('Медиасервер комнаты')"
      :aria-busy="saving || undefined"
      :size="size ?? 'md'"
      placement="bottom-end"
      flip
      @update:open="setOpen"
      @update:model-value="switchRegion"
    >
      <template #trigger-icon>
        <Spinner v-if="saving" :size="16" />
        <Server v-else />
      </template>
      <template #trigger-label="{ text }">
        {{ saving ? t('Переключаем…') : text }}
      </template>
      <template #option-trailing="{ option }">
        <template v-if="option.description">
          <Spinner v-if="pings[option.value] === undefined" :size="12" :label="option.description" aria-hidden="true" />
          <span v-else-if="pings[option.value] === null">{{ option.description }}</span>
          <samp v-else>{{ option.description }}</samp>
        </template>
        <SignalBars :level="signalLevel(pings[option.value])" />
      </template>
      <template #footer>
        {{
          settings.canSwitch
            ? t('Голос и трансляции ненадолго переподключатся у всех участников.')
            : t('Сервер комнаты выбирает её владелец.')
        }}
      </template>
    </Select>
  </div>
</template>
