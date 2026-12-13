<script setup lang="ts">
import { MEANINGFUL_ACTIONS } from '@voiceroom/shared/contracts/metrics';
import { fetchPerson } from '../../api/metrics.ts';
import Notice from '../../Notice.vue';
import { Button, Callout, Dialog, EmptyState, ListItem, Stat, Stats } from '../../ui';
import { useAdminResource } from '../../use-admin-resource.ts';
import { ACTION_LABELS, moscowMoment } from '../metric-report.ts';

const props = defineProps<{ personRef: string }>();
const emit = defineEmits<{ close: []; openAccount: [ref: string] }>();
const { data, failure, reload } = useAdminResource(() => fetchPerson(props.personRef), [() => props.personRef], {
  failureText: 'Не удалось загрузить сведения о человеке'
});
const stamp = (value: string | null) => (value ? moscowMoment(value) : 'Нет данных');
</script>

<template>
  <Dialog open title="Сведения о человеке" @close="emit('close')">
    <Notice v-if="failure" :failure="failure" @retry="reload" />
    <p v-else-if="!data" aria-busy="true" class="admin-metric-note">Загружаем сведения…</p>
    <template v-else>
      <h3>{{ data.person.kind === 'guest' ? `Гость ${data.person.label}` : data.person.label }}</h3>
      <Button v-if="data.person.accountRef" variant="outline" @click="emit('openAccount', data.person.accountRef)">
        Открыть карточку аккаунта
      </Button>
      <div>
        <ListItem v-if="data.person.voiceName" dense text="Имя в войсе" :caption="data.person.voiceName" />
        <ListItem dense text="Первое наблюдение" :caption="stamp(data.person.firstSeenAt)" />
        <ListItem dense text="Последнее наблюдение" :caption="stamp(data.person.lastSeenAt)" />
        <ListItem dense text="Первое подключение к войсу" :caption="stamp(data.person.firstVoiceAt)" />
        <ListItem v-if="data.person.registeredAt" dense text="Регистрация" :caption="stamp(data.person.registeredAt)" />
      </div>
      <p v-if="data.person.partial" class="admin-metric-note">
        Неполный учёт с {{ stamp(data.person.sourceFrom) }} по {{ stamp(data.person.sourceThrough) }} МСК
      </p>
      <Callout v-if="data.person.expired" tone="info" text="Срок хранения подробностей истёк" />
      <template v-else>
        <h3>Действия за последние 90 дней</h3>
        <Stats label="Действия за последние 90 дней">
          <Stat v-for="action in MEANINGFUL_ACTIONS" :key="action" :label="ACTION_LABELS[action]">{{
            data.actions[action]
          }}</Stat>
        </Stats>
        <div>
          <h3>Недавние комнаты</h3>
          <EmptyState v-if="!data.rooms.length" title="Нет недавних комнат" compact />
          <ListItem
            v-for="room in data.rooms"
            :key="room.ref"
            dense
            :text="`Комната ${room.ref}`"
            :caption="stamp(room.lastAt)"
          />
        </div>
      </template>
    </template>
    <template #footer><Button variant="outline" @click="emit('close')">Закрыть</Button></template>
  </Dialog>
</template>
