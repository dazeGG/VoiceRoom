<script setup lang="ts">
import {
  Avatar,
  Badge,
  Button,
  Callout,
  ContextMenu,
  ListItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  Pressable
} from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { Bell, ChevronRight, Inbox, LayoutDashboard, Lock, Mic, Palette, ShieldCheck, Smile } from '@lucide/vue';
import { computed, ref, shallowRef, type Component } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { formatNumber, t } from '@/shared/i18n';
import type { SettingsTab } from '../settings/types';
import { useSelfStatus } from '../../model/use-self-status';
import SidebarPromo from '../lobby/SidebarPromo.vue';
import PhoneHeader from './PhoneHeader.vue';

const props = defineProps<{
  user: AuthUser;
  adminUrl: string | null;
  adminBadge: number;
  unreadNotifications: number;
  recoveryCodesReminder: boolean;
}>();
const emit = defineEmits<{
  openSettings: [tab: SettingsTab];
  openNotifications: [];
  openRecoveryCodes: [];
  snoozeRecoveryCodes: [];
  toast: [message: string];
}>();

const myHats = useMyHatsStore();
const hatSection = useHatSectionStore();
const { selfName, selfPresence, statusOptions, statusSaving, selectStatus } = useSelfStatus(
  () => props.user,
  (message) => emit('toast', message)
);
const statusLabel = computed(
  () => statusOptions.value.find((option) => option.value === selfPresence.value)?.label ?? ''
);
const statusOpen = ref(false);
const statusTrigger = shallowRef<HTMLElement | null>(null);

function openStatus(event: MouseEvent): void {
  statusTrigger.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  statusOpen.value = true;
}

function openAdmin(): void {
  window.open(props.adminUrl ?? '', '_blank', 'noopener');
}

const settings = computed<{ tab: SettingsTab; label: string; icon: Component }[]>(() => [
  { tab: 'notifications', label: t('Настройки уведомлений'), icon: Bell },
  { tab: 'appearance', label: t('Внешний вид'), icon: Palette },
  { tab: 'sound', label: t('Звук'), icon: Mic },
  { tab: 'privacy', label: t('Конфиденциальность'), icon: Lock },
  { tab: 'security', label: t('Безопасность'), icon: ShieldCheck }
]);
</script>

<template>
  <PhoneHeader :title="t('Вы')" />
  <div class="phone-screen__scroll">
    <Pressable class="phone-row" display="flex" inset hoverable @click="emit('openSettings', 'profile')">
      <Avatar
        :name="selfName"
        :src="user.avatarUrl"
        :color-key="user.avatarColorKey"
        :background="user.avatarAccent || undefined"
        :hat="myHats.shownHat"
        :size="56"
        :online="selfPresence === 'online'"
        :afk="selfPresence === 'away'"
        :dnd="selfPresence === 'dnd'"
        show-dot
        ring="var(--vr-bg)"
      />
      <span class="phone-row__text">
        <span class="phone-row__title"
          ><span class="phone-row__name"><EmojiText :text="selfName" /></span
        ></span>
        <span class="phone-row__caption">@{{ user.login }} · {{ t('Профиль') }}</span>
      </span>
      <ChevronRight v-bind="iconSm" aria-hidden="true" />
    </Pressable>

    <ListItem interactive :caption="statusLabel" :text="t('Статус')" aria-haspopup="menu" @activate="openStatus">
      <template #leading><Smile v-bind="iconSm" aria-hidden="true" /></template>
    </ListItem>

    <Callout
      v-if="recoveryCodesReminder"
      class="phone-me__callout"
      tone="warning"
      :title="t('Защитите аккаунт')"
      :text="t('Создайте коды восстановления — без них забытый пароль не вернуть')"
    >
      <Button variant="primary" size="lg" @click="emit('openRecoveryCodes')">{{ t('Создать коды') }}</Button>
      <Button variant="ghost" size="lg" @click="emit('snoozeRecoveryCodes')">{{ t('Напомнить через 3 дня') }}</Button>
    </Callout>

    <h2 class="phone-screen__label">{{ t('Переписка') }}</h2>
    <ListItem interactive :text="t('Упоминания и ответы')" @activate="emit('openNotifications')">
      <template #leading><Inbox v-bind="iconSm" aria-hidden="true" /></template>
      <template v-if="unreadNotifications > 0" #meta>
        <Badge
          :count="unreadNotifications"
          :label="t('{p0} непрочитанных', { p0: formatNumber(unreadNotifications) })"
        />
      </template>
    </ListItem>

    <h2 class="phone-screen__label">{{ t('Настройки') }}</h2>
    <ListItem
      v-for="item in settings"
      :key="item.tab"
      interactive
      :text="item.label"
      @activate="emit('openSettings', item.tab)"
    >
      <template #leading><component :is="item.icon" v-bind="iconSm" aria-hidden="true" /></template>
      <template #meta><ChevronRight v-bind="iconSm" aria-hidden="true" /></template>
    </ListItem>
    <ListItem v-if="adminUrl" interactive :text="t('Открыть админку')" @activate="openAdmin">
      <template #leading><LayoutDashboard v-bind="iconSm" aria-hidden="true" /></template>
      <template v-if="adminBadge > 0" #meta>
        <Badge :count="adminBadge" :label="t('открытых жалоб: {p0}', { p0: adminBadge })" />
      </template>
    </ListItem>

    <div class="phone-me__promo"><SidebarPromo :user="user" phone /></div>
  </div>

  <ContextMenu
    v-if="statusOpen"
    open
    presentation="sheet"
    :x="0"
    :y="0"
    v-bind="{ ariaLabel: t('Статус пользователя') }"
    :restore-focus="statusTrigger"
    @close="statusOpen = false"
  >
    <template #default="{ close }">
      <MenuRadioGroup
        :model-value="selfPresence"
        :aria-label="t('Статус')"
        @update:model-value="(value) => selectStatus(value, close)"
      >
        <MenuRadioItem
          v-for="option in statusOptions"
          :key="option.value"
          :value="option.value"
          :label="option.label"
          :description="option.note"
          :disabled="Boolean(statusSaving)"
          @select.prevent
        >
          <template #icon
            ><span :class="['sidebar__status-dot', `sidebar__status-dot--${option.value}`]"></span
          ></template>
        </MenuRadioItem>
      </MenuRadioGroup>
      <template v-if="myHats.hats?.season">
        <MenuSeparator />
        <MenuItem :label="t('Новогодняя шапка')" @select="hatSection.request" />
      </template>
    </template>
  </ContextMenu>
</template>
