<script setup lang="ts">
// The desktop app: what it adds and one row per build. The build for this
// computer starts filled with the accent; a click selects that build and
// downloads the latest release. The install note under the builds follows the selected system.
import { t } from '@/shared/i18n';
import { Check, Clapperboard, Copy, Download, Gamepad2, Keyboard, Power } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import { fetchDesktopRelease, type DesktopRelease } from '@/api/desktop';
import {
  DESKTOP_BUILDS,
  APPIMAGE_CMD,
  QUARANTINE_CMD,
  detectDesktopBuildId,
  formatDesktopReleaseMeta,
  type DesktopBuildId
} from '@/platform/desktop-builds';
import { desktopBuildUrl, startDesktopBuildDownload } from '@/platform/desktop-download';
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
const selectedId = ref<DesktopBuildId | null>(null);
const availableBuilds = computed(() => DESKTOP_BUILDS.filter((build) => desktopBuildUrl(release.value, build.id)));
const selectedLinux = computed(() => selectedId.value === 'linux-x64');
const linuxAvailable = computed(() => Boolean(desktopBuildUrl(release.value, 'linux-x64')));
const command = computed(() => {
  if (selectedLinux.value && linuxAvailable.value) return APPIMAGE_CMD;
  if (selectedId.value === 'mac-arm64' || selectedId.value === 'mac-x64') return QUARANTINE_CMD;
  return '';
});
const downloadingId = ref('');
const copiedCommand = ref('');

onMounted(() => {
  selectedId.value = detectDesktopBuildId();
  void fetchDesktopRelease()
    .then((value) => (release.value = value))
    .catch(() => undefined)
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
  const value = command.value;
  try {
    await copyText(value);
  } catch {
    // Clipboard may be unavailable; still show feedback.
  }
  copiedCommand.value = value;
  window.setTimeout(() => (copiedCommand.value = ''), 2000);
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
        v-for="build in availableBuilds"
        :key="build.id"
        class="desktop-card__build"
        :class="{ 'desktop-card__build--recommended': build.id === selectedId }"
        :disabled="downloadingId === build.id"
        @click="download(build.id)"
      >
        <span class="desktop-card__build-icon">
          <BrandIcon :icon="build.icon" size="sm" />
        </span>
        <span class="desktop-card__build-copy">
          <span class="desktop-card__build-name">{{ build.label }}</span>
          <span class="desktop-card__build-meta">{{
            formatDesktopReleaseMeta(build, release?.assets?.[build.id], release, releaseLoading)
          }}</span>
        </span>
        <Check v-if="downloadingId === build.id" v-bind="iconSm" aria-hidden="true" />
        <Download v-else v-bind="iconSm" aria-hidden="true" />
      </Pressable>
    </div>

    <div v-if="selectedId" class="desktop-card__note">
      <template v-if="command">
        <p v-if="selectedLinux">
          {{ t('Откройте Терминал в папке со скачанным файлом. Выполните команду, затем запустите файл.') }}
        </p>
        <p v-else>{{ t('Приложение не подписано. После установки один раз выполните в Терминале:') }}</p>
        <div class="desktop-card__cmd">
          <code>{{ command }}</code>
          <Button variant="plain" size="sm" @click="copyCommand">
            <template #icon
              ><Check v-if="copiedCommand === command" v-bind="iconXs" aria-hidden="true" />
              <Copy v-else v-bind="iconXs" aria-hidden="true"
            /></template>
            {{ copiedCommand === command ? t('Скопировано') : t('Копировать') }}
          </Button>
        </div>
      </template>
      <p v-else-if="selectedLinux">
        {{ releaseLoading ? t('Получаем последний релиз…') : t('На Linux VoiceRoom работает в браузере.') }}
      </p>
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
