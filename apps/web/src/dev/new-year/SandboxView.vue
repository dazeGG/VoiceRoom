<script setup lang="ts">
// The dev-only page at /dev/new-year: who sees what of the New Year greeting, and when.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button, Card, SegmentControl, Select, Slider, Switch } from '@voiceroom/ui-kit/components';
import { createRoom } from '@/api/rooms';
import FramePreview from './FramePreview.vue';
import { CALLS, CAST, DEVICES, HATS, JOINS, castScenario, readScenario, viewerOf, type Scenario } from './scenario';
import { JUMPS, TIMELINE_END, TIMELINE_START, momentAt, momentOf, sliderOf, wallClock, type ClockState } from './time';
import './sandbox.scss';

const TABS = [
  { value: 'people', label: 'Разные люди' },
  { value: 'big', label: 'Одна ситуация крупно' },
  { value: 'outside', label: 'Вне комнаты' }
] as const;
type Tab = (typeof TABS)[number]['value'];

const route = useRoute();
const router = useRouter();
const query = new URLSearchParams(window.location.search);

const tab = ref<Tab>(TABS.find(({ value }) => value === query.get('tab'))?.value ?? 'people');
const big = ref<Scenario>({ ...readScenario(query), view: 'room' });
if (big.value.who !== 'guest') big.value.who = 'account';
if (big.value.hat === 'group') big.value.hat = 'soon';
if (big.value.call === 'group') big.value.call = 'voice';

const startAt = Number(query.get('t') ?? '-20') * 1000;
const clock = ref<ClockState>({
  at: Number.isFinite(startAt) ? startAt : 0,
  anchor: Date.now(),
  speed: query.get('speed') === '10' ? 10 : 1,
  playing: query.get('play') !== '0',
  seek: 0
});
const t = ref(clock.value.at);
window.newYearClock = () => clock.value;

function remember(): void {
  const scenario = big.value;
  void router.replace({
    path: route.path,
    query: {
      tab: tab.value,
      who: scenario.who,
      device: scenario.device,
      call: scenario.call,
      hat: scenario.hat,
      join: scenario.join,
      motion: scenario.reduced ? 'reduced' : 'full',
      t: String(Math.round(t.value / 1000)),
      speed: String(clock.value.speed),
      play: clock.value.playing ? '1' : '0'
    }
  });
}

function set(next: Partial<ClockState>): void {
  clock.value = { ...clock.value, at: momentOf(clock.value), anchor: Date.now(), ...next };
  t.value = clock.value.at;
  remember();
}

function jump(to: number): void {
  set({ at: to, seek: clock.value.seek + 1 });
}

function change(next: Partial<Scenario>): void {
  big.value = { ...big.value, ...next };
  remember();
}

/** A choice from a list, read the way the address is, so it cannot be anything else. */
function choose(key: 'device' | 'call' | 'hat' | 'join', value: string): void {
  const read = readScenario(new URLSearchParams({ [key]: value }));
  change({ [key]: read[key] });
}

function openTab(value: string): void {
  tab.value = TABS.find((item) => item.value === value)?.value ?? 'people';
  remember();
}

function changeSpeed(value: string): void {
  set({ speed: Number(value) });
}

function changeViewer(value: string): void {
  change({ who: value });
}

const reduced = computed({
  get: () => big.value.reduced,
  set: (value: boolean) => change({ reduced: value })
});

const position = computed({
  get: () => sliderOf(t.value),
  set: (value: number) => jump(momentAt(value))
});

let timer: number | undefined;
onMounted(() => {
  timer = window.setInterval(() => {
    const now = momentOf(clock.value);
    if (now >= TIMELINE_END && clock.value.playing) set({ at: TIMELINE_END, playing: false });
    else t.value = Math.max(TIMELINE_START, now);
  }, 200);
});
onBeforeUnmount(() => {
  window.clearInterval(timer);
  delete window.newYearClock;
});

const options = <Key extends string>(source: Record<Key, string>) =>
  Object.entries<string>(source).map(([value, label]) => ({ value, label }));
const deviceOptions = Object.entries(DEVICES).map(([value, { label }]) => ({ value, label }));
const bigViewer = computed(() => viewerOf(big.value));
const guest = (view: Scenario['view']): Scenario => ({
  who: 'guest',
  device: 'desktop',
  call: 'voice',
  hat: 'soon',
  join: 'before',
  reduced: false,
  view
});
const lobby: Scenario = { ...guest('lobby'), who: 'account' };
const liveFailed = ref(false);
// The large frame is seen whole on the owner's screen.
const viewportHeight = Math.max(500, window.innerHeight - 120);

async function openLive(): Promise<void> {
  liveFailed.value = false;
  // Opened before the request: a browser blocks a window that comes later than the click.
  const page = window.open('', '_blank');
  try {
    const roomId = await createRoom();
    if (page) page.location.href = `/r/${encodeURIComponent(roomId)}?newyearMidnight=1`;
  } catch {
    page?.close();
    liveFailed.value = true;
  }
}
</script>

<template>
  <main class="ny-sandbox">
    <header class="ny-sandbox__header">
      <h1 class="ny-sandbox__heading">Новый год в комнате: кто что видит</h1>
      <p class="ny-sandbox__muted">
        Это настоящая комната с выдуманными людьми и своими часами. Ничего не уходит на сервер.
      </p>
      <SegmentControl
        kind="tabs"
        v-bind="{ ariaLabel: 'Раздел' }"
        :options="[...TABS]"
        :value="tab"
        @change="openTab"
      />
    </header>

    <Card as="section" class="ny-sandbox__clock">
      <div class="ny-sandbox__row">
        <Button variant="primary" @click="set({ playing: !clock.playing })">{{
          clock.playing ? 'Пауза' : 'Пустить время'
        }}</Button>
        <SegmentControl
          v-bind="{ ariaLabel: 'Скорость' }"
          :options="[
            { value: '1', label: '×1' },
            { value: '10', label: '×10' }
          ]"
          :value="String(clock.speed)"
          @change="changeSpeed"
        />
        <span class="ny-sandbox__now">В Москве {{ wallClock(t, 'moscow') }}</span>
      </div>
      <Slider
        v-model="position"
        :min="0"
        :max="1000"
        :step="1"
        aria-label="Время"
        :aria-value-text="wallClock(t, 'moscow')"
      />
      <p class="ny-sandbox__muted">Около полуночи шкала растянута. Назад тоже можно.</p>
      <div class="ny-sandbox__row">
        <Button v-for="item in JUMPS" :key="item.id" variant="outline" size="sm" @click="jump(item.t)">{{
          item.label
        }}</Button>
      </div>
    </Card>

    <section v-if="tab === 'people'" class="ny-sandbox__grid" aria-label="Один момент, разные люди">
      <FramePreview
        v-for="member in CAST"
        :key="member.person.key"
        :scenario="castScenario(member)"
        :title="`${member.person.name}: ${member.about}`"
        :subtitle="`На часах: ${wallClock(t, member.person.zone ?? 'moscow')}`"
        :max-width="member.device === 'phone' ? 240 : 560"
      />
    </section>

    <section v-else-if="tab === 'big'" class="ny-sandbox__big" aria-label="Одна ситуация крупно">
      <Card>
        <div class="ny-sandbox__row ny-sandbox__row--fields">
          <SegmentControl
            v-bind="{ ariaLabel: 'Кто смотрит' }"
            :options="[
              { value: 'account', label: 'Аккаунт (Алина)' },
              { value: 'guest', label: 'Гость (Игорь)' }
            ]"
            :value="big.who"
            @change="changeViewer"
          />
          <div class="ny-sandbox__field">
            <span class="ny-sandbox__muted">Устройство</span>
            <Select
              label="Устройство"
              :options="deviceOptions"
              :model-value="big.device"
              @value-change="choose('device', $event)"
            />
          </div>
          <div class="ny-sandbox__field">
            <span class="ny-sandbox__muted">Что в звонке</span>
            <Select
              label="Что в звонке"
              :options="options(CALLS)"
              :model-value="big.call"
              @value-change="choose('call', $event)"
            />
          </div>
          <div class="ny-sandbox__field">
            <span class="ny-sandbox__muted">Шапка</span>
            <Select
              label="Шапка"
              :options="options(HATS)"
              :model-value="big.hat"
              :disabled="big.who === 'guest'"
              @value-change="choose('hat', $event)"
            />
          </div>
          <div class="ny-sandbox__field">
            <span class="ny-sandbox__muted">Когда зашли в голос</span>
            <Select
              label="Когда зашли в голос"
              :options="options(JOINS)"
              :model-value="big.join"
              @value-change="choose('join', $event)"
            />
          </div>
          <span class="ny-sandbox__switch">
            <Switch v-model="reduced" v-bind="{ ariaLabel: 'Меньше движения' }" />
            Меньше движения
          </span>
        </div>
      </Card>
      <FramePreview
        :scenario="big"
        :title="`${bigViewer.name}: ${DEVICES[big.device].label}`"
        :subtitle="`На часах: ${wallClock(t, 'moscow')}`"
        :max-width="DEVICES[big.device].width"
        :max-height="viewportHeight"
      />
    </section>

    <section v-else class="ny-sandbox__grid" aria-label="Вне комнаты">
      <FramePreview :scenario="guest('leave')" title="Экран выхода гостя" :max-width="620" />
      <FramePreview :scenario="guest('register')" title="Окно регистрации гостя (после «примерки»)" :max-width="620" />
      <FramePreview :scenario="lobby" title="Лобби 1 января" :max-width="620" />
      <FramePreview :scenario="{ ...lobby, device: 'phone' }" title="Лобби 1 января, телефон" :max-width="240" />
    </section>

    <Card as="section">
      <h2 class="ny-sandbox__heading">Проверить вживую</h2>
      <p>
        Кнопка создаст настоящую комнату на этом стенде с подведёнными часами. Зайдите в голос: полночь наступит через
        15 секунд после входа. Чтобы увидеть себя не одного, откройте адрес той комнаты во втором окне.
      </p>
      <p v-if="liveFailed" role="alert">Комната не создалась: проверьте, что сервер стенда запущен.</p>
      <Button variant="outline" @click="openLive">Открыть комнату</Button>
    </Card>
  </main>
</template>
