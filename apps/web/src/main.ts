import { createPinia, setActivePinia } from 'pinia';
import { createApp } from 'vue';

import App from './App.vue';
import { installCallPorts } from '@voiceroom/call/engine/ports';
import { createWebCallPorts } from './features/room/adapters/web-call-ports';
import { createAppRouter, loadFailedPagesInFull } from './router';
import { installScrollbarVisibility } from './platform/scrollbar-visibility';
import { startConversionCapture } from './platform/conversion-capture';
import { startDesktopTelemetry } from './platform/desktop-telemetry';
import { startWebVitals } from './platform/web-vitals';
import { useCallActivityStore } from './shared/call-activity.store';
import { whenIdle } from './shared/utils/idle';
import { installBodyClasses } from './stores/page.store';
import { useLocaleStore } from './shared/i18n';
import './styles/main.scss';

const pinia = createPinia();
// Imperative code (the room client, services) reads stores outside components.
setActivePinia(pinia);
installCallPorts(createWebCallPorts(pinia));
installBodyClasses();
installScrollbarVisibility(document);

const router = createAppRouter();
const app = createApp(App).use(pinia).use(router);
loadFailedPagesInFull(router);
startConversionCapture(router);
// The first route is known before the shell renders, so a phone never sees the
// block screen of a route it may open. It mounts also when that route failed.
const mount = () => app.mount('#app');
void Promise.all([router.isReady().catch(() => {}), useLocaleStore().init()]).then(mount);
whenIdle(() => void startWebVitals().catch(() => {}));
void startDesktopTelemetry(() => useCallActivityStore(pinia).active);
