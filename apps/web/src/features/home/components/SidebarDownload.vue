<script setup lang="ts">
import { IconButton, Spinner, DropdownMenu, MenuItem, MenuLabel, BrandIcon } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { Download } from '@lucide/vue';
import { computed, ref } from 'vue';
import { fetchDesktopRelease, type DesktopRelease } from '@/api/desktop';
import { DESKTOP_BUILDS, detectDesktopBuildId, type DesktopBuildId } from '@/platform/desktop-builds';
import { desktopBuildUrl, startDesktopBuildDownload } from '@/platform/desktop-download';

const release = ref<DesktopRelease | null>(null);
const releaseLoading = ref(false);
let pendingRelease: Promise<DesktopRelease | null> | undefined;
const downloadingId = ref('');
const availableBuilds = computed(() => DESKTOP_BUILDS.filter((build) => desktopBuildUrl(release.value, build.id)));
const linuxBrowser = detectDesktopBuildId() === 'linux-x64';

async function ensureRelease(): Promise<DesktopRelease | null> {
  if (release.value) return release.value;
  if (pendingRelease) return pendingRelease;
  releaseLoading.value = true;
  pendingRelease = fetchDesktopRelease()
    .then((value) => (release.value = value))
    .catch(() => null)
    .finally(() => {
      releaseLoading.value = false;
      pendingRelease = undefined;
    });
  return pendingRelease;
}

async function download(buildId: DesktopBuildId, close: () => void): Promise<void> {
  if (downloadingId.value) return;
  downloadingId.value = buildId;
  try {
    startDesktopBuildDownload(release.value ?? (await ensureRelease()), buildId);
  } finally {
    downloadingId.value = '';
    close();
  }
}
</script>

<template>
  <DropdownMenu side="top" :aria-label="t('Скачать приложение')" @update:open="(open) => open && ensureRelease()">
    <template #trigger>
      <IconButton class="sidebar-download" :label="t('Скачать приложение')" :size="32">
        <Download aria-hidden="true" />
      </IconButton>
    </template>

    <template #content="{ close }">
      <MenuLabel :text="t('Скачать приложение')" />
      <MenuItem
        v-for="build in availableBuilds"
        :key="build.id"
        :label="build.label"
        :disabled="Boolean(downloadingId) && downloadingId !== build.id"
        @select.prevent="download(build.id, close)"
      >
        <template #icon>
          <Spinner v-if="downloadingId === build.id" aria-hidden="true" />
          <BrandIcon v-else :icon="build.icon" size="lg" />
        </template>
      </MenuItem>
      <MenuLabel
        v-if="linuxBrowser && !releaseLoading && !desktopBuildUrl(release, 'linux-x64')"
        :text="t('На Linux VoiceRoom работает в браузере.')"
      />
    </template>
  </DropdownMenu>
</template>
