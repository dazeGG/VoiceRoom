<script setup lang="ts">
import { Button, Dialog, DropdownMenu, FileDrop, IconButton, MenuItem, Pressable } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { Camera, FileText, Image as ImageIcon, Paperclip, Plus } from '@lucide/vue';
import { computed, ref } from 'vue';
import { MAX_ATTACHMENTS } from '@voiceroom/shared/contracts/messages';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import type { AttachmentComposeStore } from './attachment-compose';
import { IMAGE_ATTACHMENT_ACCEPT } from './image-attachment';

const {
  store,
  disabled,
  buildDiagnostics = null,
  portrait
} = defineProps<{
  store: AttachmentComposeStore;
  disabled?: boolean;
  buildDiagnostics?: ((signal: AbortSignal) => Promise<File>) | null | undefined;
  /** A phone: a bottom sheet with the gallery, the camera and files. */
  portrait?: boolean;
}>();

const emit = defineEmits<{ error: [message: string] }>();

let closeMenu: ((restoreFocus?: boolean) => void) | undefined;

async function attachDiagnostics(close: () => void): Promise<void> {
  if (!buildDiagnostics) return;
  close();
  try {
    await store.addDiagnostics(buildDiagnostics);
  } catch (cause) {
    emit('error', cause instanceof Error ? cause.message : t('Не удалось приложить диагностику'));
  }
}

function chooseFile(choose: () => void, close: (restoreFocus?: boolean) => void): void {
  closeMenu = close;
  choose();
}

const sheetOpen = ref(false);
const unavailable = computed(() => disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS);

// The chooser opens from the press itself; only then does the sheet go away.
function chooseFromSheet(choose: () => void): void {
  choose();
  sheetOpen.value = false;
}

async function addSelectedFiles(files: File[]): Promise<void> {
  closeMenu?.(false);
  closeMenu = undefined;
  try {
    await store.addFiles(files);
  } catch (cause) {
    emit('error', cause instanceof Error ? cause.message : t('Не удалось загрузить файл'));
  }
}
</script>

<template>
  <FileDrop
    v-if="portrait"
    v-slot="{ choose: choosePhoto }"
    class="attachment-upload"
    variant="trigger"
    :input-label="t('Фото')"
    :accept="IMAGE_ATTACHMENT_ACCEPT"
    multiple
    :disabled="unavailable"
    :validate-accept="false"
    @files="void addSelectedFiles($event)"
  >
    <FileDrop
      v-slot="{ choose: chooseShot }"
      variant="trigger"
      :input-label="t('Камера')"
      accept="image/*"
      capture="environment"
      :disabled="unavailable"
      :validate-accept="false"
      @files="void addSelectedFiles($event)"
    >
      <FileDrop
        v-slot="{ choose: chooseAnyFile }"
        variant="trigger"
        :input-label="t('Файл')"
        multiple
        :disabled="unavailable"
        @files="void addSelectedFiles($event)"
      >
        <IconButton :label="t('Добавить вложение')" :size="44" :disabled="unavailable" @click="sheetOpen = true">
          <Plus aria-hidden="true" />
        </IconButton>
        <Dialog
          :open="sheetOpen"
          layout="sheet"
          trim="bare"
          :closable="false"
          :title="t('Добавить вложение')"
          :on-close="() => (sheetOpen = false)"
        >
          <div class="attachment-sheet">
            <Pressable class="attachment-sheet__choice" @click="chooseFromSheet(choosePhoto)">
              <ImageIcon aria-hidden="true" />
              {{ t('Фото') }}
            </Pressable>
            <Pressable class="attachment-sheet__choice" @click="chooseFromSheet(chooseShot)">
              <Camera aria-hidden="true" />
              {{ t('Камера') }}
            </Pressable>
            <Pressable class="attachment-sheet__choice" @click="chooseFromSheet(chooseAnyFile)">
              <Paperclip aria-hidden="true" />
              {{ t('Файл') }}
            </Pressable>
          </div>
          <Button
            v-if="buildDiagnostics"
            class="attachment-sheet__diagnostics"
            variant="ghost"
            size="lg"
            @click="void attachDiagnostics(() => (sheetOpen = false))"
          >
            <template #icon><FileText aria-hidden="true" /></template>
            {{ t('Приложить диагностику') }}
          </Button>
        </Dialog>
      </FileDrop>
    </FileDrop>
  </FileDrop>
  <FileDrop
    v-else
    v-slot="{ choose }"
    class="attachment-upload"
    variant="trigger"
    :accept="IMAGE_ATTACHMENT_ACCEPT"
    multiple
    :disabled="disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS"
    :validate-accept="false"
    @files="void addSelectedFiles($event)"
  >
    <DropdownMenu
      side="top"
      align="start"
      :aria-label="t('Добавить вложение')"
      :disabled="disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS"
    >
      <template #trigger>
        <IconButton :label="t('Добавить вложение')" :size="32">
          <Plus aria-hidden="true" />
        </IconButton>
      </template>
      <template #content="{ close }">
        <MenuItem
          :label="t('Загрузить фото')"
          :disabled="disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS"
          @select.prevent="chooseFile(choose, close)"
        >
          <template #icon><ImageIcon v-bind="iconSm" /></template>
        </MenuItem>
        <FileDrop
          v-slot="{ choose: chooseAnyFile }"
          variant="trigger"
          :input-label="t('Прикрепить файл')"
          multiple
          :disabled="disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS"
          @files="void addSelectedFiles($event)"
        >
          <MenuItem
            :label="t('Прикрепить файл')"
            :disabled="disabled || store.busy || store.drafts.length >= MAX_ATTACHMENTS"
            @select.prevent="chooseFile(chooseAnyFile, close)"
          >
            <template #icon><Paperclip v-bind="iconSm" /></template>
          </MenuItem>
        </FileDrop>
        <MenuItem
          v-if="buildDiagnostics"
          :label="t('Приложить диагностику')"
          :description="t('Версия, система и журнал приложения')"
          @select.prevent="void attachDiagnostics(close)"
        >
          <template #icon><FileText v-bind="iconSm" /></template>
        </MenuItem>
      </template>
    </DropdownMenu>
  </FileDrop>
</template>
