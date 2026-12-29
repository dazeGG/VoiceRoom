<script setup lang="ts">
import {
  Avatar,
  Button,
  Callout,
  Dialog,
  Field,
  RadioGroup,
  SegmentControl,
  SettingRow,
  SettingsGroup,
  TextField,
  OverlayPresence
} from '@voiceroom/ui-kit/components';
import { computed, ref } from 'vue';
import type { ContactKind } from '@voiceroom/shared/contracts/privacy';
import { t } from '@/shared/i18n';
import { displayNameOf } from '@/shared/utils/display-name';
import { usePrivacySettings } from '../../model/use-privacy-settings';

defineProps<{ phone?: boolean }>();
const selectedKind = ref<ContactKind>();

const {
  privacy,
  blocked,
  logins,
  busy,
  failure,
  blockFailure,
  pendingBlock,
  groups,
  audienceHints,
  options,
  updateAudience,
  add,
  remove,
  unblock
} = usePrivacySettings();

const selectedGroup = computed(() => groups.value.find((group) => group.kind === selectedKind.value));
const sheetOptions = computed(() => {
  const group = selectedGroup.value;
  return group
    ? options.value.map((option) => ({ ...option, description: audienceHints.value[group.kind][option.value] }))
    : [];
});

function chooseAudience(value: string | null): void {
  const group = selectedGroup.value;
  const option = options.value.find((entry) => entry.value === value);
  if (!group || !option) return;
  updateAudience(group.key, option.value);
  selectedKind.value = undefined;
}
</script>

<template>
  <div :class="phone ? 'phone-settings' : 'settings__sound'">
    <Callout v-if="failure" role="status" tone="warning" :text="failure" />
    <p v-else-if="!privacy" role="status">{{ t('Загружаем…') }}</p>
    <SettingsGroup
      v-if="privacy"
      :variant="phone ? 'card' : 'plain'"
      :heading="phone ? t('Кто может связаться') : t('Кто может со мной связаться')"
    >
      <template v-for="group in groups" :key="group.kind">
        <SettingRow
          v-if="phone"
          interactive
          :label="group.label"
          :value="
            privacy[group.key] === 'friends'
              ? t('Друзья')
              : options.find(({ value }) => value === privacy?.[group.key])?.label
          "
          :disabled="busy"
          aria-haspopup="dialog"
          @activate="selectedKind = group.kind"
        />
        <SettingRow v-else :label="group.label" :description="audienceHints[group.kind][privacy[group.key]]">
          <template #control>
            <!-- @vue-generic {import('@voiceroom/shared/contracts/privacy').ContactAudience} -->
            <SegmentControl
              v-bind="{ ariaLabel: group.label }"
              :value="privacy[group.key]"
              :options="options"
              layout="equal"
              @change="updateAudience(group.key, $event)"
            />
          </template>
        </SettingRow>
        <template v-if="privacy[group.key] === 'selected'">
          <form
            :class="phone ? 'phone-settings__login-form' : 'settings__privacy-form'"
            :aria-label="group.label"
            @submit.prevent="void add(group.kind)"
          >
            <Field :label="t('Логин')">
              <TextField
                v-model="logins[group.kind]"
                :size="phone ? 'lg' : undefined"
                name="login"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                :spellcheck="false"
                required
              />
            </Field>
            <Button type="submit" variant="soft" :size="phone ? 'lg' : 'md'" :disabled="busy">{{
              t('Добавить')
            }}</Button>
          </form>
          <SettingRow
            v-for="entry in privacy.allowList.filter((entry) => entry.kind === group.kind)"
            :key="entry.user.id"
            :label="displayNameOf(entry.user)"
            :description="`@${entry.user.login}`"
          >
            <template #leading>
              <Avatar
                :name="displayNameOf(entry.user)"
                :src="entry.user.avatarUrl"
                :color-key="entry.user.avatarColorKey"
                :background="entry.user.avatarAccent"
                :size="32"
              />
            </template>
            <template #control>
              <Button
                variant="ghost"
                :size="phone ? 'lg' : 'sm'"
                :disabled="busy"
                @click="remove(group.kind, entry.user.id)"
                >{{ t('Убрать') }}</Button
              >
            </template>
          </SettingRow>
        </template>
      </template>
    </SettingsGroup>

    <SettingsGroup
      :variant="phone ? 'card' : 'plain'"
      :heading="t('Чёрный список')"
      :description="t('Эти пользователи не могут писать вам и звонить.')"
    >
      <Callout v-if="blockFailure" role="status" tone="warning" :text="blockFailure" />
      <div v-else-if="!blocked" class="settings__notification-empty" role="status">{{ t('Загружаем…') }}</div>
      <div v-else-if="!blocked.length" class="settings__notification-empty">
        {{ t('Заблокированных пользователей нет.') }}
      </div>
      <SettingRow v-for="user in blocked" :key="user.id" :label="displayNameOf(user)" :description="`@${user.login}`">
        <template #leading>
          <Avatar
            :name="displayNameOf(user)"
            :src="user.avatarUrl"
            :color-key="user.avatarColorKey"
            :background="user.avatarAccent"
            :size="32"
          />
        </template>
        <template #control>
          <Button
            variant="ghost"
            :size="phone ? 'lg' : 'sm'"
            :disabled="Boolean(pendingBlock)"
            @click="void unblock(user.id)"
          >
            {{ t('Разблокировать') }}
          </Button>
        </template>
      </SettingRow>
    </SettingsGroup>
  </div>
  <OverlayPresence :show="Boolean(phone && selectedGroup && privacy)">
    <Dialog
      v-if="phone && selectedGroup && privacy"
      open
      layout="sheet"
      :title="selectedGroup.label"
      @close="selectedKind = undefined"
    >
      <RadioGroup
        :aria-label="selectedGroup.label"
        :model-value="privacy[selectedGroup.key]"
        :options="sheetOptions"
        @update:model-value="chooseAudience"
      />
    </Dialog>
  </OverlayPresence>
</template>
