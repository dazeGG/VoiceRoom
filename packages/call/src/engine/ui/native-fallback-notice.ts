import { t } from '@voiceroom/ui-kit/i18n';
import { state } from '../core/room-runtime.store';
import { showToast } from './toast';

/**
 * Says that native voice gave way to the browser and, when the failure turned an
 * open microphone off, how to turn it on again. The hint is left out if by now
 * the user has done so, or deafen or a server mute would make it useless.
 */
export function showNativeFallbackNotice(microphoneCut: boolean): void {
  const hint = microphoneCut && state.muted && !state.outputMuted && !state.self?.serverMuted;
  showToast(
    t('Нативный звук недоступен. Голос переключён на браузер'),
    hint
      ? {
          description:
            state.microphoneMode === 'push-to-talk'
              ? t('Микрофон выключен: отпустите клавишу Push-to-talk и нажмите снова')
              : t('Микрофон выключен: включите его кнопкой микрофона'),
          duration: 8000
        }
      : {}
  );
}
