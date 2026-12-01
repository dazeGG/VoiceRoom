<script setup lang="ts">
// The desktop app: what it adds and one row per build. The build for this
// computer starts filled with the accent; a click selects that build and
// downloads the latest release, or opens the releases page when it cannot be
// fetched. The install note under the builds follows the selected system.
import { t } from '@/shared/i18n';
import { faApple, faWindows } from '@fortawesome/free-brands-svg-icons';
import { Check, Clapperboard, Copy, Download, Gamepad2, Keyboard, Power } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import { fetchDesktopRelease, type DesktopRelease } from '@/api/desktop';
import {
  DESKTOP_BUILDS,
  QUARANTINE_CMD,
  detectDesktopBuildId,
  formatDesktopReleaseMeta,
  type DesktopBuildId
} from '@/platform/desktop-builds';
import { startDesktopBuildDownload } from '@/platform/desktop-download';
import { MascotIcon, BrandIcon, Pressable, Button } from '@voiceroom/ui-kit/components';
import { iconSm, iconXs } from '@voiceroom/ui-kit/icon-defaults';
import { copyText } from '@/shared/utils/clipboard';

// Embedded, it is a settings tab: no card of its own around it, the perks
// side by side so the whole tab fits without scrolling.
withDefaults(defineProps<{ title?: string; embedded?: boolean }>(), { title: 'VoiceRoom Desktop', embedded: false });

const PERKS = [
  {
    get text() {
      return t('Оверлей поверх игры');
    },
    icon: Gamepad2
  },
  {
    get text() {
      return t('Стрим со звуком системы');
    },
    icon: Clapperboard
  },
  {
    get text() {
      return t('Горячие клавиши в свёрнутом окне');
    },
    icon: Keyboard
  },
  {
    get text() {
      return t('Автозапуск и работа из трея');
    },
    icon: Power
  }
];

const release = ref<DesktopRelease | null>(null);
const releaseLoading = ref(true);
const releaseError = ref(false);
const selectedId = ref<DesktopBuildId>('mac-arm64');
const selectedMac = computed(() => DESKTOP_BUILDS.find((build) => build.id === selectedId.value)?.mac ?? false);
const downloadingId = ref('');
const cmdCopied = ref(false);

onMounted(() => {
  selectedId.value = detectDesktopBuildId();
  void fetchDesktopRelease()
    .then((value) => (release.value = value))
    .catch(() => (releaseError.value = true))
    .finally(() => (releaseLoading.value = false));
});

function download(buildId: DesktopBuildId): void {
  if (downloadingId.value) return;
  selectedId.value = buildId;
  downloadingId.value = buildId;
  startDesktopBuildDownload(release.value, buildId);
  window.setTimeout(() => (downloadingId.value = ''), 1500);
}

async function copyCommand(): Promise<void> {
  try {
    await copyText(QUARANTINE_CMD);
  } catch {
    // Clipboard may be unavailable; still show feedback.
  }
  cmdCopied.value = true;
  window.setTimeout(() => (cmdCopied.value = false), 2000);
}
</script>

<template>
  <section
    :id="embedded ? undefined : 'download'"
    class="desktop-card"
    :class="{ 'desktop-card--embedded': embedded }"
    :aria-label="t('Десктоп-приложение')"
  >
    <div class="desktop-card__head">
      <span class="desktop-card__icon"><MascotIcon variant="blink" :size="32" /></span>
      <span class="desktop-card__titles">
        <span class="desktop-card__title">{{ title }}</span>
        <span class="desktop-card__sub">{{ t('Всё то же, что в браузере, и немного больше') }}</span>
      </span>
    </div>

    <ul class="desktop-card__perks">
      <li v-for="perk in PERKS" :key="perk.text" class="desktop-card__perk">
        <span class="desktop-card__perk-icon"><component :is="perk.icon" :size="14" aria-hidden="true" /></span>
        {{ perk.text }}
      </li>
    </ul>

    <div class="desktop-card__builds">
      <Pressable
        v-for="build in DESKTOP_BUILDS"
        :key="build.id"
        class="desktop-card__build"
        :class="{ 'desktop-card__build--recommended': build.id === selectedId }"
        :disabled="downloadingId === build.id"
        @click="download(build.id)"
      >
        <span class="desktop-card__build-icon">
          <BrandIcon :icon="build.mac ? faApple : faWindows" size="sm" />
        </span>
        <span class="desktop-card__build-copy">
          <span class="desktop-card__build-name">{{ build.label }}</span>
          <span class="desktop-card__build-meta">{{
            formatDesktopReleaseMeta(build, release?.assets?.[build.id], release, releaseLoading, releaseError)
          }}</span>
        </span>
        <Check v-if="downloadingId === build.id" v-bind="iconSm" aria-hidden="true" />
        <Download v-else v-bind="iconSm" aria-hidden="true" />
      </Pressable>
    </div>

    <div class="desktop-card__note">
      <template v-if="selectedMac">
        <p>{{ t('Приложение не подписано. После установки один раз выполните в Терминале:') }}</p>
        <div class="desktop-card__cmd">
          <code>{{ QUARANTINE_CMD }}</code>
          <Button variant="plain" size="sm" @click="copyCommand">
            <template #icon
              ><Check v-if="cmdCopied" v-bind="iconXs" aria-hidden="true" />
              <Copy v-else v-bind="iconXs" aria-hidden="true"
            /></template>
            {{ cmdCopied ? t('Скопировано') : t('Копировать') }}
          </Button>
        </div>
      </template>
      <p v-else>
        {{
          t(
            'Приложение не подписано. Если Windows покажет предупреждение, нажмите «Подробнее» → «Выполнить в любом случае».'
          )
        }}
      </p>
    </div>
  </section>
</template>
