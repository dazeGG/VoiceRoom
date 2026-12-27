<script setup lang="ts">
import { OverlayPresence } from '@voiceroom/ui-kit/components';
import { computed, ref, watch } from 'vue';
import { MAX_PEOPLE_DAYS, type PeopleQuery } from '@voiceroom/shared/contracts/metrics';
import { fetchPeople } from '../api/metrics.ts';
import { formatDay } from '../format.ts';
import { usePeriod } from '../frame.ts';
import Notice from '../Notice.vue';
import { useCan } from '../staff.store.ts';
import { PRODUCT_PRESETS } from '../time-range.ts';
import { Button, Callout, EmptyState, PageSection, SegmentControl, TableScroll } from '../ui';
import { useAdminResource } from '../use-admin-resource.ts';
import { formatDayMonth } from './day-series.ts';
import { metricsQuery } from './metric-report.ts';
import PersonCard from './people/PersonCard.vue';

const emit = defineEmits<{ openAccount: [ref: string] }>();
const canView = useCan('people.view');
const kind = ref<PeopleQuery['kind']>('account');
const offset = ref(0);
const personRef = ref('');
const presets = PRODUCT_PRESETS.filter(({ id }) => id === '7d' || id === '30d' || id === '90d');
// Its own range: the people list reaches back 90 days at most, which the other pages' choices do not.
const range = usePeriod({ section: 'people', presets, resolved: () => resolved.value });
watch(range, () => {
  offset.value = 0;
});
const kinds = [
  { value: 'account', label: 'Аккаунты' },
  { value: 'guest', label: 'Гости' }
];
const limit = 25;
const RECENCY: Record<'within_7_days' | 'within_30_days' | 'older', string> = {
  within_7_days: 'За 7 дней',
  within_30_days: 'За 30 дней',
  older: 'Давно'
};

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
          offset: String(offset.value),
          limit: String(limit)
        })
      : Promise.resolve(null),
  [canView, kind, offset, range],
  { failureText: 'Не удалось загрузить список людей' }
);
const resolved = computed(() =>
  page.value ? { from: Date.parse(`${page.value.from}T12:00`), to: Date.parse(`${page.value.to}T12:00`) } : null
);
function changeKind(value: string) {
  if (value !== 'account' && value !== 'guest') return;
  kind.value = value;
  offset.value = 0;
}
</script>

<template>
  <Callout v-if="!canView" tone="info" text="Этот раздел недоступен вашей роли." />
  <div v-else class="admin-people">
    <div class="admin-metric-toolbar">
      <SegmentControl :value="kind" :options="kinds" v-bind="{ ariaLabel: 'Кого показать' }" @change="changeKind" />
      <p class="admin-metric-note">Период последнего наблюдения · до 90 дней · МСК</p>
    </div>
    <Notice v-if="failure && !busy" :failure="failure" @retry="reload" />
    <p v-else-if="busy || !page" aria-busy="true" class="admin-metric-note">Загружаем список людей…</p>
    <PageSection v-else :title="kind === 'guest' ? 'Гости' : 'Аккаунты'">
      <EmptyState v-if="!page.items.length" title="За этот период никого не нашли" compact />
      <TableScroll v-else variant="plain" :label="kind === 'guest' ? 'Список гостей' : 'Список аккаунтов'">
        <table class="admin-data-table">
          <thead>
            <tr>
              <th scope="col">Кто</th>
              <th scope="col">Впервые пришли</th>
              <th scope="col">Недавность</th>
              <th scope="col" class="admin-data-table__num">Последний раз</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="person in page.items" :key="person.ref">
              <th scope="row">
                <Button variant="plain" size="sm" @click="personRef = person.ref">{{
                  person.kind === 'guest' ? `Гость ${person.label}` : person.label
                }}</Button>
              </th>
              <td>с {{ formatDayMonth(person.firstSeenWeek) }}</td>
              <td>{{ RECENCY[person.activity] }}</td>
              <td class="admin-data-table__num">{{ formatDay(person.lastSeenDate) }}</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>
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
    </PageSection>
    <OverlayPresence :show="Boolean(personRef)">
      <PersonCard
        v-if="personRef"
        :key="personRef"
        :person-ref="personRef"
        @close="personRef = ''"
        @open-account="emit('openAccount', $event)"
      />
    </OverlayPresence>
  </div>
</template>
