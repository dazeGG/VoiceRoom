<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { MAX_PEOPLE_DAYS, type PeopleQuery } from '@voiceroom/shared/contracts/metrics';
import { fetchPeople } from '../api/metrics.ts';
import Notice from '../Notice.vue';
import { useCan } from '../staff.store.ts';
import TimeRangePicker from '../TimeRangePicker.vue';
import { PRODUCT_PRESETS, type TimeRange } from '../time-range.ts';
import { Button, Callout, EmptyState, ListItem, Panel, SegmentControl, Select } from '../ui';
import { useAdminResource } from '../use-admin-resource.ts';
import { metricsQuery, moscowMoment } from './metric-report.ts';
import PersonCard from './people/PersonCard.vue';

const emit = defineEmits<{ openAccount: [ref: string] }>();
const canView = useCan('people.view');
const kind = ref<PeopleQuery['kind']>('account');
const filter = ref<NonNullable<PeopleQuery['filter']>>('all');
const offset = ref(0);
const personRef = ref('');
const range = shallowRef<TimeRange>({ kind: 'preset', id: '30d' });
const presets = PRODUCT_PRESETS.filter(({ id }) => id === '7d' || id === '30d' || id === '90d');
const kinds = [
  { value: 'account', label: 'Аккаунты' },
  { value: 'guest', label: 'Гости' }
];
const limit = 25;

const filters = computed(() => [
  { value: 'all', label: 'Все' },
  { value: 'voice', label: 'Подключались к войсу' },
  ...(kind.value === 'guest' ? [{ value: 'linked', label: 'Связаны с аккаунтом' }] : [])
]);
const {
  data: page,
  failure,
  busy,
  reload
} = useAdminResource(
  () =>
    canView.value
      ? fetchPeople({
          ...metricsQuery(range.value, presets, Date.now(), MAX_PEOPLE_DAYS),
          kind: kind.value,
          filter: filter.value,
          offset: String(offset.value),
          limit: String(limit)
        })
      : Promise.resolve(null),
  [canView, kind, filter, offset, range],
  { failureText: 'Не удалось загрузить список людей' }
);
const resolved = computed(() =>
  page.value ? { from: Date.parse(`${page.value.from}T12:00`), to: Date.parse(`${page.value.to}T12:00`) } : null
);
function changeKind(value: string) {
  if (value !== 'account' && value !== 'guest') return;
  kind.value = value;
  filter.value = 'all';
  offset.value = 0;
}
function changeFilter(value: string | undefined) {
  if (value !== 'all' && value !== 'voice' && value !== 'linked') return;
  filter.value = value;
  offset.value = 0;
}
function changeRange(value: TimeRange) {
  range.value = value;
  offset.value = 0;
}
</script>

<template>
  <Callout v-if="!canView" tone="info" text="Этот раздел недоступен вашей роли." />
  <template v-else>
    <div class="admin-metric-toolbar">
      <SegmentControl :value="kind" :options="kinds" v-bind="{ ariaLabel: 'Кого показать' }" @change="changeKind" />
      <Select :model-value="filter" :options="filters" label="Отбор людей" @update:model-value="changeFilter" />
      <TimeRangePicker
        :value="range"
        :presets="presets"
        :with-time="false"
        :resolved="resolved"
        @change="changeRange"
      />
    </div>
    <p class="admin-metric-note">Период последнего наблюдения · до 90 дней · МСК</p>
    <Notice v-if="failure && !busy" :failure="failure" @retry="reload" />
    <p v-else-if="busy || !page" aria-busy="true" class="admin-metric-note">Загружаем список людей…</p>
    <Panel v-else :title="kind === 'guest' ? 'Гости' : 'Аккаунты'">
      <EmptyState v-if="!page.items.length" title="За этот период никого не нашли" compact />
      <ListItem
        v-for="person in page.items"
        :key="person.ref"
        interactive
        :text="person.kind === 'guest' ? `Гость ${person.label}` : person.label"
        :caption="person.expired ? 'Срок хранения подробностей истёк' : moscowMoment(person.lastSeenAt)"
        @activate="personRef = person.ref"
      />
      <div v-if="offset || page.nextOffset !== null" class="admin-metric-toolbar">
        <Button size="sm" variant="outline" :disabled="offset === 0" @click="offset = Math.max(0, offset - limit)"
          >Назад</Button
        >
        <Button
          size="sm"
          variant="outline"
          :disabled="page.nextOffset === null"
          @click="offset = page.nextOffset ?? offset"
          >Дальше</Button
        >
      </div>
    </Panel>
    <PersonCard
      v-if="personRef"
      :key="personRef"
      :person-ref="personRef"
      @close="personRef = ''"
      @open-account="emit('openAccount', $event)"
    />
  </template>
</template>
