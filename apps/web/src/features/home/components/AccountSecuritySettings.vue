<script setup lang="ts">
import { Field, Spinner, SettingRow, SettingsGroup, TextField, Button } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { KeyRound, Laptop, Lock, MonitorSmartphone } from '@lucide/vue';
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue';
import {
  fetchAccountSecurity,
  fetchAccountSessions,
  revokeAccountSession,
  revokeOtherAccountSessions,
  type AccountSession,
  type RecoveryCodesStatus
} from '@/api/auth';
import { PASSWORD_MIN_LENGTH } from '@/features/auth/account';
import { usePasswordSettings } from '../model/use-password-settings';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import {
  formatLastSeen,
  recoveryCodesSummary,
  securityErrorMessage,
  sessionDeviceLabel
} from '../model/account-security';
import type { ToastOptions } from '../model/toasts.store';
import RecoveryCodesDialog from './RecoveryCodesDialog.vue';
import DeleteAccountDialog from './DeleteAccountDialog.vue';

const props = withDefaults(
  defineProps<{
    login: string;
    phone?: boolean;
    // Set when the lobby reminder brought the user here.
    highlightRecoveryCodes?: boolean;
    // Set after "Это не я" on a new sign-in.
    highlightPassword?: boolean;
  }>(),
  { highlightRecoveryCodes: false, highlightPassword: false }
);

const emit = defineEmits<{ open: [screen: 'password']; toast: [message: string, options?: ToastOptions] }>();

const { currentPassword, newPassword, newPasswordConfirm, changingPassword, submitPasswordChange } =
  usePasswordSettings((...args) => emit('toast', ...args));

const recoveryCodesButton = ref<{ button: HTMLElement | null }>();
const phoneRecoveryRow = useTemplateRef<{ $el: HTMLElement }>('phoneRecoveryRow');
const currentPasswordInput = ref<{ input: HTMLInputElement | null }>();

const recoveryCodes = ref<RecoveryCodesStatus | null>(null);
const sessions = ref<AccountSession[]>([]);
const loading = ref(true);
const endingSessionId = ref('');
const endingOthers = ref(false);
const codesDialogOpen = ref(false);
const deleteDialogOpen = ref(false);
const hasOtherSessions = computed(() => sessions.value.some((session) => !session.current));
const lowOnCodes = computed(() =>
  Boolean(recoveryCodes.value && recoveryCodes.value.remaining > 0 && recoveryCodes.value.remaining <= 2)
);

const recoveryCodesHighlighted = computed(() => props.highlightRecoveryCodes && recoveryCodes.value?.remaining === 0);

watch(
  recoveryCodesHighlighted,
  (highlighted) => {
    if (highlighted) {
      const row = props.phone ? phoneRecoveryRow.value?.$el : recoveryCodesButton.value?.button;
      row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  },
  { flush: 'post' }
);

watch(
  [() => props.highlightPassword, currentPasswordInput],
  ([highlight, field], _before, onCleanup) => {
    const input = field?.input;
    if (!highlight || !input) return;
    // After the settings dialog has placed its own initial focus.
    const timer = window.setTimeout(() => {
      input.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input.focus();
    }, 80);
    onCleanup(() => window.clearTimeout(timer));
  },
  { immediate: true, flush: 'post' }
);

onMounted(() => {
  void load();
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [security, list] = await Promise.all([fetchAccountSecurity(), fetchAccountSessions()]);
    recoveryCodes.value = security.recoveryCodes;
    sessions.value = list;
  } catch (error) {
    emit('toast', securityErrorMessage(error, t('Не удалось загрузить настройки безопасности')), { variant: 'error' });
  } finally {
    loading.value = false;
  }
}

async function endSession(session: AccountSession): Promise<void> {
  if (endingSessionId.value || endingOthers.value) return;
  endingSessionId.value = session.id;
  try {
    await revokeAccountSession(session.id);
    sessions.value = sessions.value.filter((entry) => entry.id !== session.id);
    emit('toast', t('Сеанс завершён'));
  } catch (error) {
    emit('toast', securityErrorMessage(error, t('Не удалось завершить сеанс')), { variant: 'error' });
  } finally {
    endingSessionId.value = '';
  }
}

async function endOtherSessions(): Promise<void> {
  if (endingSessionId.value || endingOthers.value) return;
  endingOthers.value = true;
  try {
    const ended = await revokeOtherAccountSessions();
    sessions.value = sessions.value.filter((session) => session.current);
    emit('toast', ended > 0 ? t('Завершено сеансов: {p0}', { p0: ended }) : t('Других сеансов нет'));
  } catch (error) {
    emit('toast', securityErrorMessage(error, t('Не удалось завершить сеансы')), { variant: 'error' });
  } finally {
    endingOthers.value = false;
  }
}
</script>

<template>
  <div :class="phone ? 'phone-settings' : 'account-security'">
    <SettingsGroup
      v-if="!phone"
      :heading="t('Пароль')"
      :description="t('После смены пароля завершатся все сеансы, включая этот.')"
    >
      <form class="account-security__password" @submit.prevent="submitPasswordChange">
        <div class="settings__password-fields">
          <Field :label="t('Текущий пароль')">
            <TextField
              ref="currentPasswordInput"
              v-model="currentPassword"
              name="current-password"
              type="password"
              placeholder="••••••••"
              autocomplete="current-password"
            />
          </Field>
          <Field :label="t('Новый пароль')">
            <TextField
              v-model="newPassword"
              name="new-password"
              type="password"
              :placeholder="t('Минимум {p0} символов', { p0: PASSWORD_MIN_LENGTH })"
              autocomplete="new-password"
            />
          </Field>
          <Field :label="t('Повторите пароль')">
            <TextField
              v-model="newPasswordConfirm"
              name="new-password-confirm"
              type="password"
              placeholder="••••••••"
              autocomplete="new-password"
            />
          </Field>
        </div>
        <div class="account-security__password-foot">
          <Button
            variant="primary"
            class="settings__save account-security__action"
            :class="{ 'account-security__action--highlight': highlightPassword }"
            type="submit"
            :disabled="changingPassword || !currentPassword || !newPassword || !newPasswordConfirm"
          >
            <Spinner v-if="changingPassword" aria-hidden="true" /> {{ t('Сменить пароль') }}
          </Button>
        </div>
      </form>
    </SettingsGroup>

    <SettingsGroup v-if="phone" variant="card" :heading="t('Вход')">
      <SettingRow interactive :label="t('Сменить пароль')" @activate="emit('open', 'password')">
        <template #leading><Lock v-bind="iconMd" aria-hidden="true" /></template>
      </SettingRow>
      <SettingRow
        ref="phoneRecoveryRow"
        interactive
        :disabled="!recoveryCodes"
        :label="t('Коды восстановления')"
        :description="recoveryCodes ? recoveryCodesSummary(recoveryCodes) : undefined"
        :value="recoveryCodes?.remaining === 0 ? t('Создать') : undefined"
        @activate="codesDialogOpen = true"
      >
        <template #leading><KeyRound v-bind="iconMd" aria-hidden="true" /></template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-else :heading="t('Коды восстановления')">
      <div v-if="loading && !recoveryCodes" class="settings__notification-empty" role="status">
        {{ t('Загружаем…') }}
      </div>
      <template v-else-if="recoveryCodes">
        <SettingRow
          :class="{ 'account-security__row--warning': recoveryCodes.remaining === 0 || lowOnCodes }"
          :label="recoveryCodes.remaining > 0 ? t('Коды созданы') : t('Коды не созданы')"
          :description="recoveryCodesSummary(recoveryCodes)"
        >
          <template #leading>
            <span class="account-security__icon" aria-hidden="true"><KeyRound v-bind="iconMd" /></span>
          </template>
          <template #control>
            <Button
              ref="recoveryCodesButton"
              variant="primary"
              class="settings__save account-security__action"
              :class="{ 'account-security__action--highlight': recoveryCodesHighlighted }"
              @click="codesDialogOpen = true"
            >
              {{ recoveryCodes.generatedAt ? t('Создать новые') : t('Создать коды') }}
            </Button>
          </template>
        </SettingRow>
        <div v-if="lowOnCodes" class="settings__gate-hint">
          {{ t('Кодов почти не осталось — создайте новый набор.') }}
        </div>
      </template>
    </SettingsGroup>

    <SettingsGroup
      :variant="phone ? 'card' : 'plain'"
      :heading="t('Устройства')"
      :description="t('Где открыт ваш аккаунт. Незнакомый сеанс завершите — пароль после этого лучше сменить.')"
    >
      <template v-if="hasOtherSessions && !phone" #actions>
        <Button
          variant="ghost"
          size="sm"
          class="settings__unblock-button"
          :disabled="endingOthers || Boolean(endingSessionId)"
          @click="void endOtherSessions()"
        >
          {{ endingOthers ? t('Завершаем…') : t('Выйти на других устройствах') }}
        </Button>
      </template>
      <div v-if="loading && sessions.length === 0" class="settings__notification-empty" role="status">
        {{ t('Загружаем…') }}
      </div>
      <template v-else-if="sessions.length > 0">
        <SettingRow
          v-for="session in sessions"
          :key="session.id"
          role="group"
          :aria-label="sessionDeviceLabel(session)"
          :label="sessionDeviceLabel(session)"
        >
          <template #leading>
            <span class="account-security__icon" aria-hidden="true">
              <MonitorSmartphone v-if="['VoiceRoom Desktop', 'VoiceRoom R'].includes(session.client)" v-bind="iconMd" />
              <Laptop v-else v-bind="iconMd" />
            </span>
          </template>
          <template #description>
            {{ session.current ? t('Это устройство') : formatLastSeen(session.lastSeenAt)
            }}{{ session.location ? ` · ${session.location}` : '' }}
          </template>
          <template v-if="!session.current" #control>
            <Button
              :variant="phone ? 'danger-ghost' : 'ghost'"
              :size="phone ? 'lg' : 'sm'"
              class="settings__unblock-button"
              :disabled="endingOthers || Boolean(endingSessionId)"
              @click="void endSession(session)"
            >
              {{ endingSessionId === session.id ? t('Завершаем…') : t('Завершить') }}
            </Button>
          </template>
        </SettingRow>
      </template>
      <div v-else class="settings__notification-empty">{{ t('Активных сеансов нет.') }}</div>
      <SettingRow
        v-if="phone && hasOtherSessions"
        interactive
        centered
        tone="danger"
        :disabled="endingOthers || Boolean(endingSessionId)"
        :label="endingOthers ? t('Завершаем…') : t('Выйти на других устройствах')"
        @activate="void endOtherSessions()"
      />
      <div v-if="sessions.some((session) => session.location)" class="settings__gate-hint">
        {{ t('Город определяется по IP-адресу с помощью') }}
        <a href="https://db-ip.com" target="_blank" rel="noreferrer">DB-IP</a>{{ t('; сам адрес не сохраняется.') }}
      </div>
    </SettingsGroup>

    <SettingsGroup v-if="phone" variant="card">
      <SettingRow
        interactive
        centered
        tone="danger"
        :label="t('Удалить аккаунт')"
        @activate="deleteDialogOpen = true"
      />
    </SettingsGroup>
    <SettingsGroup v-else :heading="t('Удаление аккаунта')">
      <SettingRow
        :description="
          t('Аккаунт скроется сразу и удалится через 7 дней. До этого его можно восстановить, войдя с паролем.')
        "
      >
        <template #control>
          <Button variant="danger-ghost" size="sm" @click="deleteDialogOpen = true">
            {{ t('Удалить аккаунт') }}
          </Button>
        </template>
      </SettingRow>
    </SettingsGroup>
  </div>

  <DeleteAccountDialog
    :open="deleteDialogOpen"
    @close="deleteDialogOpen = false"
    @toast="(...args) => emit('toast', ...args)"
  />

  <RecoveryCodesDialog
    :open="codesDialogOpen"
    :login="login"
    :replacing="Boolean(recoveryCodes?.generatedAt && recoveryCodes.remaining > 0)"
    @close="codesDialogOpen = false"
    @generated="(status: RecoveryCodesStatus) => (recoveryCodes = status)"
    @toast="(...args) => emit('toast', ...args)"
  />
</template>
