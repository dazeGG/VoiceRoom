<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { Button, OverlayPresence } from '@voiceroom/ui-kit/components';
import { VoiceDiagnosticsPreview, VoiceDiagnosticsReport } from '@voiceroom/shared/contracts/voice-diagnostics';
import { api, ApiError } from '../../api/client.ts';
import { useCan } from '../../staff.store.ts';
import Dialog from '../../ui/Dialog.vue';

const props = defineProps<{ kind: 'callId' | 'feedbackId'; id: string }>();
const rooms = useCan('rooms.view');
const stats = useCan('stats.view');
const open = ref(false);
const busy = ref(false);
const error = ref('');
const preview = shallowRef<VoiceDiagnosticsPreview | null>(null);
const sections: Record<VoiceDiagnosticsPreview['coverage']['available'][number], string> = {
  participants: 'участники под номерами',
  feedback: 'оценки и отметки',
  events: 'события',
  samples: 'замеры связи',
  server: 'нагрузка серверов',
  comparison: 'сравнение с другими комнатами',
  context: 'приложенная диагностика',
  measurements: 'счётчики звука',
  shadow: 'сравнение оценок',
  releases: 'версии приложений'
};
let generation = 0;
function close() {
  generation++;
  open.value = false;
  busy.value = false;
  preview.value = null;
  error.value = '';
}
onBeforeUnmount(close);

async function prepare(download: boolean) {
  if (busy.value || !rooms.value || !stats.value) return;
  const request = ++generation;
  open.value = true;
  error.value = '';
  busy.value = true;
  const path = '/api/admin/voice-diagnostics?' + props.kind + '=' + encodeURIComponent(props.id);
  const fallback = 'Не удалось подготовить отчёт';
  try {
    if (!download) {
      const result = await api.get(path + '&preview=true', VoiceDiagnosticsPreview, fallback);
      if (request === generation) preview.value = result;
      return;
    }
    const report = await api.get(path, VoiceDiagnosticsReport, fallback);
    if (request !== generation || !rooms.value || !stats.value) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'voice-diagnostics.json';
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    close();
  } catch (cause) {
    if (request !== generation) return;
    const status = cause instanceof ApiError ? cause.status : 0;
    error.value =
      status === 409
        ? 'Отзыв подходит к нескольким подключениям'
        : status === 404
          ? 'Не удалось найти завершённый звонок'
          : cause instanceof ApiError
            ? cause.message
            : fallback;
  } finally {
    if (request === generation) busy.value = false;
  }
}
</script>
<template>
  <template v-if="rooms && stats">
    <Button size="sm" variant="ghost" @click="prepare(false)">Подготовить отчёт</Button>
    <OverlayPresence :show="open">
      <Dialog v-if="open" open title="Отчёт о связи" @close="close">
        <p v-if="busy">Готовим отчёт…</p>
        <p v-if="error">{{ error }}</p>
        <template v-if="preview">
          <p>В отчёт войдут {{ preview.coverage.available.map((key) => sections[key]).join(', ') }}.</p>
          <p v-if="preview.coverage.truncated.length">Часть данных не поместилась в отчёт.</p>
          <p v-if="!preview.coverage.inbound">Нет замеров входящего звука.</p>
          <p>
            Без имён, адресов, комментариев и аудио. Файл останется у вас. Делитесь им только с теми, у кого есть доступ
            к диагностике.
          </p>
        </template>
        <template #footer>
          <Button variant="ghost" @click="close">Закрыть</Button>
          <Button v-if="preview" :disabled="busy" @click="prepare(true)">Скачать JSON</Button>
        </template>
      </Dialog>
    </OverlayPresence>
  </template>
</template>
