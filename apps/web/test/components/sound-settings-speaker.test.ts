// The sound plays on the system device while the saved speaker is gone, so the
// settings say so, and choosing the system entry makes the move final.

import PhoneSoundSettings from '@/features/home/components/phone/settings/PhoneSoundSettings.vue';
import PhoneMicrophoneSettings from '@/features/home/components/phone/settings/PhoneMicrophoneSettings.vue';
import { readRoomSwitchConfirmEnabled } from '@/features/home/model/room-switch-confirmation';
import { readSoundSettings } from '@/features/home/model/sound-settings';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as callEngine from '@voiceroom/call/engine';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { restoreOutputDevice, setOutputDevice } from '@voiceroom/call/engine';
import {
  beginDesktopNativeVoiceConnection,
  endDesktopNativeVoiceConnection,
  readDesktopNativeVoiceConnectionPreference
} from '@/platform/desktop-native-voice';
import SoundSettings from '@/features/home/components/settings/SoundSettings.vue';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { renderWithApp } from '../helpers/render';

vi.mock('@voiceroom/call/engine', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  restoreOutputDevice: vi.fn(async () => true),
  setOutputDevice: vi.fn(async () => true)
}));

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function speaker(deviceId: string) {
  return { kind: 'audiooutput', deviceId, groupId: deviceId, label: deviceId };
}

function stubDevices(devices: ReturnType<typeof speaker>[]) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => devices.map((device) => Object.assign(new MediaDeviceInfo(), device)) }
  });
}

async function renderSettings() {
  await renderWithApp(SoundSettings, { props: { desktopApp: false } });
  return screen.getByRole('combobox', { name: 'Динамик' });
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(setOutputDevice).mockClear();
  vi.mocked(restoreOutputDevice).mockClear();
  stubOverlayDom();
  vi.stubGlobal('MediaDeviceInfo', class {});
});

afterEach(() => {
  endDesktopNativeVoiceConnection();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('noise suppression offers the four modes in order, with Auto selected by default', async () => {
  stubDevices([]);
  await renderSettings();
  const modes = screen.getByRole('radiogroup', { name: 'Шумоподавление' });
  expect(
    within(modes)
      .getAllByRole('radio')
      .map((option) => option.textContent?.trim())
  ).toEqual(['Авто', 'Выкл', 'Браузерный', 'RNNoise']);
  expect(within(modes).getByRole('radio', { name: 'Авто', checked: true })).toBeTruthy();
});

test('a saved speaker the system no longer has shows as unavailable, and the system one brings the sound back', async () => {
  localStorage.setItem('voice-room:output-device-id', 'gone');
  stubDevices([speaker('speakers')]);

  const trigger = await renderSettings();
  await waitFor(() => expect(trigger.textContent).toContain('Устройство недоступно'));

  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: 'Системный' }));

  await waitFor(() => expect(setOutputDevice).toHaveBeenCalledWith(''));
  expect(localStorage.getItem('voice-room:output-device-id')).toBeNull();
  expect(trigger.textContent).toContain('Системный');

  await user.click(trigger);
  expect((await screen.findAllByRole('option')).map((option) => option.textContent?.trim())).toEqual([
    'Системный',
    'speakers'
  ]);
});

test('a failed pick goes back to the saved speaker without leaving the sound off', async () => {
  localStorage.setItem('voice-room:output-device-id', 'gone');
  stubDevices([speaker('speakers')]);
  vi.mocked(setOutputDevice).mockResolvedValueOnce(false);

  const trigger = await renderSettings();
  await waitFor(() => expect(trigger.textContent).toContain('Устройство недоступно'));

  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: 'speakers' }));

  await waitFor(() => expect(restoreOutputDevice).toHaveBeenCalledWith('gone'));
  expect(localStorage.getItem('voice-room:output-device-id')).toBe('gone');
});

test('a saved speaker that is still there shows by its name', async () => {
  localStorage.setItem('voice-room:output-device-id', 'speakers');
  stubDevices([speaker('speakers')]);

  const trigger = await renderSettings();

  await waitFor(() => expect(trigger.textContent).toContain('speakers'));
  expect(trigger.textContent).not.toContain('Устройство недоступно');
});

test('native audio is hidden without the desktop bridge', async () => {
  stubDevices([]);
  await renderWithApp(SoundSettings, { props: { desktopApp: true } });
  expect(screen.queryByRole('switch', { name: 'Нативный звук (бета)' })).toBeNull();
});

const nativeVoiceSwitch = () => screen.getByRole('switch', { name: 'Нативный звук (бета)' });

test.each([undefined, false, true])('untouched native audio reflects server default %s', async (enabled) => {
  stubDevices([]);
  vi.stubGlobal('voiceRoomDesktopNativeVoice', {});
  await renderWithApp(SoundSettings, { props: { desktopApp: true, nativeVoiceDefaultEnabled: enabled } });
  expect(nativeVoiceSwitch().getAttribute('aria-checked')).toBe(String(enabled === true));
  expect(localStorage.getItem('voice-room:native-voice-preference')).toBeNull();
});

test('native audio persists explicit choices and turns off the active connection immediately', async () => {
  stubDevices([]);
  vi.stubGlobal('voiceRoomDesktopNativeVoice', {});
  const browser = await renderWithApp(SoundSettings, { props: { desktopApp: false } });
  expect(screen.queryByRole('switch', { name: 'Нативный звук (бета)' })).toBeNull();
  browser.unmount();

  beginDesktopNativeVoiceConnection();
  const first = await renderWithApp(SoundSettings, { props: { desktopApp: true, nativeVoiceDefaultEnabled: true } });
  const description = nativeVoiceSwitch().getAttribute('aria-describedby');
  expect(description && document.getElementById(description)?.textContent).toContain('системный звуковой движок');
  const user = userEvent.setup();
  await user.click(nativeVoiceSwitch());
  expect(nativeVoiceSwitch().getAttribute('aria-checked')).toBe('false');
  expect(localStorage.getItem('voice-room:native-voice-preference')).toBe('off');
  expect(readDesktopNativeVoiceConnectionPreference()).toBe('off');
  first.unmount();

  const second = await renderWithApp(SoundSettings, { props: { desktopApp: true, nativeVoiceDefaultEnabled: true } });
  expect(nativeVoiceSwitch().getAttribute('aria-checked')).toBe('false');
  nativeVoiceSwitch().focus();
  await user.keyboard(' ');
  expect(localStorage.getItem('voice-room:native-voice-preference')).toBe('on');
  expect(readDesktopNativeVoiceConnectionPreference()).toBe('off');
  beginDesktopNativeVoiceConnection();
  expect(readDesktopNativeVoiceConnectionPreference()).toBe('on');
  second.unmount();
  await renderWithApp(SoundSettings, { props: { desktopApp: true, nativeVoiceDefaultEnabled: false } });
  expect(nativeVoiceSwitch().getAttribute('aria-checked')).toBe('true');
});

test('the gate in the settings reaches the running call at once', async () => {
  await installWebCallPortsForTest();
  stubDevices([]);
  const setThreshold = vi.fn();
  const before = { ...state };
  Object.assign(state, { joined: true, localStream: {}, micProcessor: [{ type: 'gate', setThreshold }] });
  try {
    state.gateThresholdDb = -100;
    await renderWithApp(SoundSettings, { props: { desktopApp: false } });
    await userEvent.click(screen.getByRole('switch', { name: 'Шумовой гейт' }));
    expect(state.gateThresholdDb).toBe(-40);
    expect(setThreshold).toHaveBeenLastCalledWith(expect.closeTo(0.01, 6));

    screen.getByRole('slider', { name: 'Порог гейта в децибелах' }).focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(state.gateThresholdDb).toBe(-41);
    expect(readSoundSettings().gateThresholdDb).toBe(-41);

    await userEvent.click(screen.getByRole('switch', { name: 'Шумовой гейт' }));
    expect(setThreshold).toHaveBeenLastCalledWith(0);
  } finally {
    Object.assign(state, before);
  }
});

test('a microphone picked in the settings is the one the next call opens', async () => {
  await installWebCallPortsForTest();
  stubDevices([{ ...speaker('usb-mic'), kind: 'audioinput' }]);
  await renderWithApp(SoundSettings, { props: { desktopApp: false } });
  const microphone = screen.getByRole('combobox', { name: 'Микрофон' });
  await userEvent.click(microphone);
  await userEvent.click(await screen.findByRole('option', { name: 'usb-mic' }));
  expect(state.microphoneDeviceId).toBe('usb-mic');
  expect(readSoundSettings().microphoneDeviceId).toBe('usb-mic');

  await userEvent.click(microphone);
  await userEvent.click(await screen.findByRole('option', { name: 'Системный' }));
  expect(state.microphoneDeviceId).toBe('');
  expect(readSoundSettings().microphoneDeviceId).toBe('');
});

async function renderWithMeter(getUserMedia: () => unknown) {
  await installWebCallPortsForTest();
  localStorage.setItem('voice-room:gate-threshold-db', '-50');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices: async () => [] }
  });
  return renderWithApp(SoundSettings, { props: { desktopApp: false } });
}

test.each(['handoff', 'cutoff'] as const)(
  'closing sound settings while waiting for %s never opens the microphone',
  async (step) => {
    const pending = Promise.withResolvers<boolean>();
    const check = vi.fn(() => pending.promise);
    if (step === 'handoff') vi.spyOn(callEngine, 'requireBrowserMedia').mockImplementationOnce(check);
    else vi.stubGlobal('voiceRoomDesktopNativeVoice', { awaitCaptureCutoff: check });
    const getUserMedia = vi.fn();
    const settings = await renderWithMeter(getUserMedia);
    expect(check).toHaveBeenCalledOnce();
    settings.unmount();
    pending.resolve(true);
    await flushPromises();
    expect(getUserMedia).not.toHaveBeenCalled();
  }
);

test('changing rooms while recorder handoff is pending cancels the lobby meter intent', async () => {
  const pending = Promise.withResolvers<boolean>();
  const handoff = vi.spyOn(callEngine, 'requireBrowserMedia').mockReturnValueOnce(pending.promise);
  const getUserMedia = vi.fn();
  const settings = await renderWithMeter(getUserMedia);
  expect(handoff).toHaveBeenCalledOnce();
  state.roomId = 'new-room';
  pending.resolve(true);
  await flushPromises();
  expect(getUserMedia).not.toHaveBeenCalled();
  settings.unmount();
});

test('a permission grant after closing settings stops the acquired track before creating a meter', async () => {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }], getAudioTracks: () => [{ stop }] };
  const pending = Promise.withResolvers<typeof stream>();
  const getUserMedia = vi.fn(() => pending.promise);
  const context = vi.fn();
  vi.stubGlobal('AudioContext', context);
  const settings = await renderWithMeter(getUserMedia);
  expect(getUserMedia).toHaveBeenCalledOnce();
  settings.unmount();
  pending.resolve(stream);
  await flushPromises();
  expect(stop).toHaveBeenCalledOnce();
  expect(context).not.toHaveBeenCalled();
});

test('phone sound saves volume and room confirmation and opens advanced settings', async () => {
  await installWebCallPortsForTest();
  const onOpen = vi.fn();
  await renderWithApp(PhoneSoundSettings, { props: { onOpen } });
  const volume = screen.getByRole('slider', { name: 'Голоса и трансляции' });
  volume.focus();
  await userEvent.keyboard('{End}');
  expect(readSoundSettings().masterVolume).toBe(200);
  const interfaceVolume = screen.getByRole('slider', { name: 'Звуки интерфейса' });
  interfaceVolume.focus();
  await userEvent.keyboard('{Home}');
  expect(readSoundSettings().notificationVolume).toBe(0);
  const preview = screen.getByRole('button', { name: 'Проверить звуки' });
  await userEvent.click(preview);
  expect(preview).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('switch', { name: 'Спрашивать перед переходом' }));
  expect(readRoomSwitchConfirmEnabled()).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Дополнительно' }));
  expect(onOpen).toHaveBeenCalledWith('microphone');
});

test('phone advanced settings show the gate threshold only while on and offer available device choices', async () => {
  await installWebCallPortsForTest();
  stubDevices([speaker('speakers')]);
  await renderWithApp(PhoneMicrophoneSettings);
  const device = await screen.findByRole('combobox', { name: 'Динамик' });
  expect(screen.queryByRole('combobox', { name: 'Микрофон' })).toBeNull();
  await userEvent.click(device);
  await userEvent.click(await screen.findByRole('option', { name: 'speakers' }));
  await waitFor(() => expect(setOutputDevice).toHaveBeenCalledWith('speakers'));
  const gate = screen.getByRole('switch', { name: 'Шумовой гейт' });
  expect(screen.queryByRole('slider', { name: 'Порог гейта в децибелах' })).toBeNull();
  await userEvent.click(gate);
  const threshold = screen.getByRole('slider', { name: 'Порог гейта в децибелах' });
  threshold.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(threshold.getAttribute('aria-valuenow')).toBe(String(readSoundSettings().gateThresholdDb));
  await userEvent.click(gate);
  expect(screen.queryByRole('slider', { name: 'Порог гейта в децибелах' })).toBeNull();
});
