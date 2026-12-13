<script setup lang="ts">
import { ExternalLink, LogOut, PanelLeftClose, PanelLeftOpen, Search } from '@lucide/vue';
import { Avatar, IconButton, ListItem, MascotIcon, Separator, type AvatarProps } from '@voiceroom/ui-kit/components';
import { computed, nextTick, onBeforeUnmount, onMounted, useId, useTemplateRef } from 'vue';
import type { StaffRole } from '@voiceroom/shared/contracts/staff';
import type { Staff } from '../staff.store.ts';
import { TAB_LABELS, pathOf, type AdminTab } from '../tabs.ts';
import GlobalSearch from './GlobalSearch.vue';
import SidebarNavigation from './SidebarNavigation.vue';
import { useSidebar } from './use-sidebar.ts';

const props = defineProps<{
  staff: Staff;
  tabs: readonly AdminTab[];
  current: AdminTab;
  openReports: number;
  supportUnread?: number;
}>();
const emit = defineEmits<{
  select: [tab: AdminTab];
  signOut: [];
  openAccount: [id: string];
  openRoom: [room: { id: string; name: string | null }];
}>();

const roles: Record<StaffRole, string> = { moderator: 'модератор', admin: 'админ', superadmin: 'суперадмин' };
const {
  layoutCollapsed,
  peeking,
  visible,
  width,
  maxWidth,
  resizing,
  toggle,
  showPreview,
  pinPreview,
  hidePreview,
  startResize,
  resize,
  finishResize,
  cancelResize,
  resizeWithKeyboard
} = useSidebar();
const sidebarId = useId();
const toggleLabel = computed(() => (layoutCollapsed.value ? 'Развернуть боковую панель' : 'Свернуть боковую панель'));
const first = computed(() => props.tabs[0] ?? 'overview');
const user = computed(() => props.staff.user);
const avatar = computed<AvatarProps>(() => ({
  name: user.value.displayName,
  src: user.value.avatarUrl,
  colorKey: user.value.avatarColorKey,
  background: user.value.avatarAccent,
  size: 32
}));
const toggleHost = useTemplateRef<HTMLElement>('toggleHost');
const search = useTemplateRef<InstanceType<typeof GlobalSearch>>('search');

/** Ctrl+K: the folded menu opens over the content so the field is there to type in. */
async function focusSearch(): Promise<void> {
  if (!visible.value) {
    pinPreview();
    await nextTick();
  }
  search.value?.focus();
}
function onShortcut(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
  event.preventDefault();
  if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;
  void focusSearch();
}
onMounted(() => document.addEventListener('keydown', onShortcut));
onBeforeUnmount(() => document.removeEventListener('keydown', onShortcut));

function openAccount(id: string): void {
  hidePreview();
  emit('openAccount', id);
}
function openRoom(room: { id: string; name: string | null }): void {
  hidePreview();
  emit('openRoom', room);
}

function select(tab: AdminTab, event: MouseEvent): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  hidePreview();
  emit('select', tab);
}

function resizeFromKey(event: KeyboardEvent): void {
  resizeWithKeyboard(event);
  if (layoutCollapsed.value) toggleHost.value?.querySelector('button')?.focus();
}
</script>

<template>
  <div
    class="admin-sidebar"
    :class="{ 'admin-sidebar--collapsed': layoutCollapsed, 'admin-sidebar--resizing': resizing }"
    :style="{ '--admin-sidebar-width': width + 'px' }"
    @pointerenter="showPreview"
    @pointerleave="hidePreview"
  >
    <div v-if="layoutCollapsed" class="admin-sidebar__rail">
      <MascotIcon class="admin-sidebar__mark" variant="still" tone="brand" :size="24" />
      <IconButton label="Найти" :size="32" class="admin-sidebar__rail-search" @click="focusSearch">
        <Search aria-hidden="true" />
      </IconButton>
      <SidebarNavigation
        :tabs="tabs"
        :current="current"
        :open-reports="openReports"
        :support-unread="supportUnread ?? 0"
        compact
        :preview-open="visible"
        @select="select"
      />
      <div class="admin-sidebar__rail-profile" :title="user.displayName"><Avatar v-bind="avatar" /></div>
    </div>
    <div ref="toggleHost" class="admin-sidebar__toggle" :class="{ 'admin-sidebar__toggle--peek': peeking }">
      <IconButton
        :label="toggleLabel"
        :aria-controls="sidebarId"
        :aria-expanded="visible"
        neutral-expanded
        :size="32"
        @click="toggle"
      >
        <PanelLeftOpen v-if="layoutCollapsed" aria-hidden="true" />
        <PanelLeftClose v-else aria-hidden="true" />
      </IconButton>
    </div>
    <aside v-if="visible" :id="sidebarId" class="admin-sidebar__panel">
      <a
        class="admin-sidebar__brand"
        :href="pathOf({ tab: first, accountId: null })"
        :title="TAB_LABELS[first]"
        @click="select(first, $event)"
      >
        <MascotIcon class="admin-sidebar__mark" variant="still" tone="brand" :size="24" />
        <strong>VoiceRoom</strong>
      </a>
      <GlobalSearch ref="search" class="admin-sidebar__search" @open-account="openAccount" @open-room="openRoom" />
      <SidebarNavigation
        :tabs="tabs"
        :current="current"
        :open-reports="openReports"
        :support-unread="supportUnread ?? 0"
        @select="select"
      />
      <div class="admin-sidebar__profile">
        <ListItem
          class="admin-sidebar__profile-details"
          :text="user.displayName"
          :caption="'@' + user.login + ' · ' + roles[staff.role]"
        >
          <template #leading>
            <span class="admin-sidebar__presence" role="img" aria-label="в сети"
              ><Avatar v-bind="avatar" show-dot online
            /></span>
          </template>
        </ListItem>
        <div class="admin-sidebar__actions">
          <IconButton :href="staff.siteUrl" label="Открыть VoiceRoom" target="_blank" rel="noopener">
            <ExternalLink aria-hidden="true" />
          </IconButton>
          <IconButton label="Выйти из админки" @click="emit('signOut')"><LogOut aria-hidden="true" /></IconButton>
        </div>
      </div>
    </aside>
    <Separator
      v-if="!layoutCollapsed || resizing"
      variant="resize"
      orientation="vertical"
      class="admin-sidebar__resizer"
      tabindex="0"
      :aria-controls="sidebarId"
      aria-label="Ширина боковой панели"
      :aria-valuemin="0"
      :aria-valuemax="maxWidth"
      :aria-valuenow="width"
      @pointerdown="startResize"
      @pointermove="resize"
      @pointerup="finishResize"
      @pointercancel="cancelResize"
      @keydown="resizeFromKey"
    />
  </div>
</template>
