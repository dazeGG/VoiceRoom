<script setup lang="ts">
import {
  Avatar,
  Badge,
  Button,
  Callout,
  Dialog,
  RadioGroup,
  SettingRow,
  SettingsGroup
} from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import {
  AtSign,
  ChevronDown,
  ChevronRight,
  Copy,
  Languages,
  LayoutDashboard,
  MessageSquare,
  Pencil,
  Settings,
  Snowflake
} from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { formatNumber, t } from '@/shared/i18n';
import { useLanguageOptions } from '@/shared/i18n/use-language-options';
import { isNewYearSeason } from '@/shared/season/new-year';
import { copyText } from '@/shared/utils/clipboard';
import { hatLabel } from '../../model/hat-label';
import type { PhoneScreenName } from '../../model/phone-screens';
import { useSelfStatus } from '../../model/use-self-status';

const props = defineProps<{
  user: AuthUser;
  adminUrl: string | null;
  adminBadge: number;
  unreadNotifications: number;
  recoveryCodesReminder: boolean;
}>();
const emit = defineEmits<{
  open: [name: PhoneScreenName];
  openRecoveryCodes: [];
  snoozeRecoveryCodes: [];
  writeDeveloper: [];
  toast: [message: string];
}>();

const myHats = useMyHatsStore();
const { selfName, selfPresence, statusOptions, statusSaving, selectStatus } = useSelfStatus(
  () => props.user,
  (message) => emit('toast', message)
);
const { locale, names, options: languages, select: selectLanguage } = useLanguageOptions();
const statusLabel = computed(
  () => statusOptions.value.find((option) => option.value === selfPresence.value)?.label ?? ''
);
const sheet = shallowRef<'status' | 'language'>();
const statusChoices = computed(() =>
  statusOptions.value.map(({ value, label, note }) => ({ value, label, description: note }))
);

function closeSheet(): void {
  sheet.value = undefined;
}

async function changeLanguage(value: string | null): Promise<void> {
  if (!value) return;
  await selectLanguage(value);
  if (locale.saveFailed) emit('toast', t('Не удалось сохранить язык'));
  closeSheet();
}

async function copyLogin(): Promise<void> {
  try {
    await copyText('@' + props.user.login);
    emit('toast', t('Скопировано'));
  } catch {
    emit('toast', t('Не удалось скопировать'));
  }
}

function openAdmin(): void {
  if (props.adminUrl) window.open(props.adminUrl, '_blank', 'noopener');
}
</script>

<template>
  <div class="phone-screen__scroll phone-me">
    <div class="phone-me__hero">
      <Avatar
        :name="selfName"
        :src="user.avatarUrl"
        :color-key="user.avatarColorKey"
        :background="user.avatarAccent || undefined"
        :hat="myHats.shownHat"
        :size="96"
        :online="selfPresence === 'online'"
        :afk="selfPresence === 'away'"
        :dnd="selfPresence === 'dnd'"
        show-dot
        ring="var(--vr-bg)"
      />
      <h2 class="phone-me__name"><EmojiText :text="selfName" /></h2>
      <Button variant="plain" size="lg" :aria-label="t('Скопировать логин')" @click="copyLogin">
        @{{ user.login }} <Copy v-bind="iconSm" aria-hidden="true" />
      </Button>
    </div>

    <div class="phone-me__actions">
      <Button variant="outline" size="lg" fill wrap aria-haspopup="dialog" @click="sheet = 'status'">
        <template #icon
          ><span :class="['sidebar__status-dot', 'sidebar__status-dot--' + selfPresence]"></span
        ></template>
        {{ statusLabel }} <ChevronDown v-bind="iconSm" aria-hidden="true" />
      </Button>
      <Button variant="outline" size="lg" fill @click="emit('open', 'profile')">
        <template #icon><Pencil v-bind="iconSm" aria-hidden="true" /></template>
        {{ t('Профиль') }}
      </Button>
    </div>

    <Callout
      v-if="recoveryCodesReminder"
      tone="warning"
      :title="t('Защитите аккаунт')"
      :text="t('Создайте коды восстановления: без них забытый пароль не вернуть.')"
    >
      <template #actions>
        <Button variant="primary" size="lg" @click="emit('openRecoveryCodes')">{{ t('Создать коды') }}</Button>
        <Button variant="ghost" size="lg" @click="emit('snoozeRecoveryCodes')">{{ t('Позже') }}</Button>
      </template>
    </Callout>

    <SettingsGroup variant="card">
      <SettingRow
        interactive
        :label="t('Упоминания и ответы')"
        :chevron="!unreadNotifications"
        @activate="emit('open', 'mentions')"
      >
        <template #leading><AtSign v-bind="iconSm" aria-hidden="true" /></template>
        <template v-if="unreadNotifications" #control>
          <Badge
            :count="unreadNotifications"
            :label="t('{p0} непрочитанных', { p0: formatNumber(unreadNotifications) })"
          />
        </template>
      </SettingRow>
      <SettingRow
        v-if="myHats.hats?.season || isNewYearSeason()"
        interactive
        :label="t('Новогодняя шапка')"
        :value="hatLabel(myHats.hats?.worn ?? null)"
        @activate="emit('open', 'hats')"
      >
        <template #leading><Snowflake v-bind="iconSm" aria-hidden="true" /></template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup variant="card">
      <SettingRow
        interactive
        :label="t('Язык')"
        :value="names[locale.current]"
        aria-haspopup="dialog"
        @activate="sheet = 'language'"
      >
        <template #leading><Languages v-bind="iconSm" aria-hidden="true" /></template>
      </SettingRow>
      <SettingRow interactive :label="t('Настройки')" @activate="emit('open', 'settings')">
        <template #leading><Settings v-bind="iconSm" aria-hidden="true" /></template>
      </SettingRow>
      <SettingRow v-if="adminUrl" interactive :label="t('Открыть админку')" @activate="openAdmin">
        <template #leading><LayoutDashboard v-bind="iconSm" aria-hidden="true" /></template>
        <template v-if="adminBadge > 0" #control>
          <Badge :count="adminBadge" :label="t('открытых жалоб: {p0}', { p0: adminBadge })" />
        </template>
      </SettingRow>
    </SettingsGroup>

    <Button variant="gradient" size="lg" :hint="t('Вопрос, идея или ошибка')" @click="emit('writeDeveloper')">
      <template #icon><MessageSquare aria-hidden="true" /></template>
      {{ t('Написать разработчику') }}
      <template #trailing><ChevronRight aria-hidden="true" /></template>
    </Button>
  </div>

  <Dialog
    :open="sheet !== undefined"
    layout="sheet"
    :title="sheet === 'status' ? t('Статус') : t('Язык')"
    :on-close="closeSheet"
  >
    <RadioGroup
      v-if="sheet === 'status'"
      :options="statusChoices"
      :model-value="selfPresence"
      :disabled="Boolean(statusSaving)"
      :aria-label="t('Статус')"
      @update:model-value="(value) => selectStatus(value ?? undefined, closeSheet)"
    >
      <template #item="{ option }">
        <span v-if="option" :class="['sidebar__status-dot', 'sidebar__status-dot--' + option.value]"></span>
        {{ option?.label }}
      </template>
    </RadioGroup>
    <RadioGroup
      v-else
      :options="languages"
      :model-value="locale.current"
      :aria-label="t('Язык')"
      @update:model-value="changeLanguage"
    />
  </Dialog>
</template>
