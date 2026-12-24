import { createPinia, setActivePinia } from 'pinia';
import { createApp } from 'vue';

import App from './App.vue';
import { installCallPorts } from '@voiceroom/call/engine/ports';
import { setDecorVisibilityReader } from '@voiceroom/ui-kit/decor-motion';
import { createWebCallPorts } from './features/room/adapters/web-call-ports';
import { createAppRouter, loadFailedPagesInFull } from './router';
import { installScrollbarVisibility } from './platform/scrollbar-visibility';
import { isAppVisible } from './platform/app-visibility';
import { startConversionCapture } from './platform/conversion-capture';
import { startDesktopTelemetry } from './platform/desktop-telemetry';
import { startWebVitals } from './platform/web-vitals';
import { useCallActivityStore } from './shared/call-activity.store';
import { whenIdle } from './shared/utils/idle';
import { installBodyClasses } from './stores/page.store';
import { useLocaleStore } from './shared/i18n';
import { preloadThemeCss } from './shared/theme/theme.store';
import './styles/main.scss';

setDecorVisibilityReader(isAppVisible);

const pinia = createPinia();
const router = createAppRouter();
// Imperative code (the room client, services) reads stores outside components.
setActivePinia(pinia);
installCallPorts(createWebCallPorts(pinia, router));
installBodyClasses();
installScrollbarVisibility(document);

const app = createApp(App).use(pinia).use(router);
loadFailedPagesInFull(router);
startConversionCapture(router);
// The first route is known before the shell renders, so a phone never sees the
// block screen of a route it may open. It mounts also when that route failed.
const mount = () => app.mount('#app');
void Promise.all([router.isReady().catch(() => {}), useLocaleStore().init(), preloadThemeCss()]).then(mount);
whenIdle(() => void startWebVitals().catch(() => {}));
void startDesktopTelemetry(() => useCallActivityStore(pinia).active);
