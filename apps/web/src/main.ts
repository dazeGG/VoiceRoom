import { createPinia, setActivePinia } from 'pinia';
import { createApp } from 'vue';

import App from './App.vue';
import { installCallPorts } from '@voiceroom/call/engine/ports';
import { setDecorVisibilityReader } from '@voiceroom/ui-kit/decor-motion';
import { createWebCallPorts } from './features/room/adapters/web-call-ports';
import { createAppRouter, initialRouteFailed, loadFailedPagesInFull } from './router';
import { installScrollbarVisibility } from './platform/scrollbar-visibility';
import { captureInstallPrompt } from './platform/install-prompt';
import { isAppVisible } from './platform/app-visibility';
import { startConversionCapture } from './platform/conversion-capture';
import { startDesktopTelemetry } from './platform/desktop-telemetry';
import { startWebVitals } from './platform/web-vitals';
import { useCallActivityStore } from './shared/call-activity.store';
import { whenIdle } from './shared/utils/idle';
import { installBodyClasses } from './stores/page.store';
import { t, useLocaleStore } from './shared/i18n';
import { useToastsStore } from './features/home/model/toasts.store';
import { trackLobbySession } from './pages/lobby-startup';
import {
  installNotificationOpenListener,
  notificationReloadAllowed,
  watchNotificationAccount
} from './shared/notifications/notification-open';
import { paintStartupTheme, preloadThemeCss } from './shared/theme/theme.store';

setDecorVisibilityReader(isAppVisible);
// The browser may offer installation before any page that shows the offer has mounted.
captureInstallPrompt();

const pinia = createPinia();
const router = createAppRouter();
// Imperative code (the room client, services) reads stores outside components.
setActivePinia(pinia);
paintStartupTheme();
trackLobbySession();
installCallPorts(createWebCallPorts(pinia, router));
installBodyClasses();
installScrollbarVisibility(document);

const rootProps = { initialRouteFailed: false };
installNotificationOpenListener(router, (open) => {
  useToastsStore(pinia).pushToast(t('Пока вы в звонке, сообщение ждёт'), {
    duration: 0,
    actions: [{ label: t('Открыть'), onClick: open }]
  });
});
watchNotificationAccount();
loadFailedPagesInFull(
  router,
  (href) => {
    window.location.href = href;
  },
  notificationReloadAllowed
);
const app = createApp(App, rootProps).use(pinia).use(router);
startConversionCapture(router);
// The first route is known before the shell renders, so a phone never sees the
// block screen of a route it may open. It mounts also when that route failed.
// The inline splash can paint while the single app stylesheet downloads.
// If that file never arrives, mounting the shell would replace the splash with
// an unstyled app. The same full-page failure as a route chunk that did not
// load; its reload button fetches the page, and the stylesheet, again.
const stylesMissing = import('./styles/main.scss').then(
  () => false,
  () => true
);
void Promise.all([initialRouteFailed(router), useLocaleStore().init(), preloadThemeCss(), stylesMissing]).then(
  ([failed, , , stylesheetFailed]) => {
    rootProps.initialRouteFailed = failed || stylesheetFailed;
    app.mount('#app');
  }
);
whenIdle(() => void startWebVitals().catch(() => {}));
void startDesktopTelemetry(() => useCallActivityStore(pinia).active);
