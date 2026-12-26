import {
  canonicalSelection,
  FULL_SELECTION,
  VOICE_SPECS,
  voiceFixture,
  type Selection
} from './verification-policy.mts';
import { type measuredInputs, reverseConsumers, type RoutingWorkspace } from './routing-inputs.mts';

export interface TreeInputs {
  workspaces: RoutingWorkspace[];
  measured: ReturnType<typeof measuredInputs>;
}
interface ComponentIntent {
  app: boolean;
  site: boolean;
  docs: boolean;
  installer: boolean;
}
const apiLanes = ['api-unit', 'api-integration', 'test', 'goal-g05'];
const smokeJourneys = ['voice-chat', 'voice-call', 'voice-guest'];
const sorted = (values: Set<string>) => [...values].sort();
export const allTests = (why: string) => ({ selection: FULL_SELECTION, reason: 'ALL: ' + why });

// Shared UI defaults to every feature: mobile opens ChatPanel; friend calls
// embed the DM composer. Narrow production code only at exclusive surfaces.
const voiceSurfaces = [
  {
    group: 'voice-chat',
    path: /^apps\/web\/src\/(?:shared\/chat\/EmojiPickerPanel\.vue|styles\/chat\/_emoji-picker\.scss)$/
  },
  { group: 'voice-call', path: /^apps\/web\/src\/features\/friend-call\/FriendCall(?:Tiles|Stage)\.vue$/ },
  { group: 'voice-guest', path: /^apps\/web\/src\/features\/room\/components\/MobileCall(?:Grid|Focus|Pip|Tile)\.vue$/ }
];
// Narrow on presentation and domain leaves, not on their enclosing features.
// Room transport and chat-session wiring also deliver rename/delete events;
// they, session/shell/entry and other unclassified runtime inputs remain broad.
const lifecycle = ['voice-room-delete', 'voice-room-edit', 'voice-room-realtime'];
const webInputs = (...inputs: string[]) => inputs.map((input) => 'apps/web/src/' + input);
const browserOwners = [
  {
    groups: ['voice-expiry'],
    inputs: [
      'apps/api/src/domains/notifications/',
      ...webInputs('features/home/components/lobby/dm/', 'features/home/components/lobby/DmView')
    ]
  },
  {
    groups: [],
    inputs: [
      ...['admin', 'staff', 'reports', 'feedback'].map((domain) => 'apps/api/src/domains/' + domain + '/'),
      ...webInputs(
        'features/call-feedback/',
        'pages/WidgetsPage.vue',
        'api/staff.ts',
        'api/reports.ts',
        'api/feedback.ts'
      )
    ]
  },
  {
    groups: ['voice-reactions'],
    inputs: [
      'apps/api/src/domains/messaging/',
      ...webInputs(
        'shared/chat/Reaction',
        'shared/chat/reaction-',
        'shared/chat/ReactorList',
        'shared/chat/Message',
        'shared/chat/EmojiPickerPanel',
        'api/reactions',
        'features/room/components/RoomChat',
        'styles/chat/_emoji-picker',
        'styles/chat/_reaction'
      )
    ]
  },
  {
    groups: ['voice-context-menu'],
    inputs: [
      'apps/api/src/domains/social/',
      'apps/api/src/domains/notifications/',
      'apps/api/src/domains/messaging/',
      ...webInputs(
        'features/home/model/friend-menu',
        'features/home/model/use-friend-presence',
        'features/home/components/lobby/dm/',
        'features/home/components/lobby/DmView',
        'features/home/model/use-dm-',
        'entities/profile-card/',
        'api/dm.ts',
        'api/friends.ts',
        'features/home/components/lobby/SidebarFriendRow',
        'features/home/components/lobby/FriendContextMenu'
      )
    ]
  },
  {
    groups: ['voice-context-menu', ...lifecycle],
    inputs: webInputs(
      'shared/components/room-menu/',
      'features/room/room-settings',
      'features/room/components/RoomSettingsDialog',
      'features/home/components/lobby/LobbyRoomSettingsDialog'
    )
  },
  {
    groups: ['voice-localization'],
    inputs: webInputs(
      'shared/i18n/LanguageControl',
      'features/home/components/settings/AppearanceSettings',
      'features/home/components/SettingsModal',
      'styles/home/_settings.',
      'styles/home/_landing',
      'features/home/components/Landing'
    )
  },
  {
    groups: ['voice-desktop-root-boundary', 'voice-localization'],
    inputs: webInputs('service-worker.')
  },
  {
    groups: ['voice-themes'],
    inputs: webInputs(
      'shared/theme/custom-css',
      'features/home/components/settings/theme/',
      'features/home/model/use-theme-editor',
      'features/home/model/theme-presets'
    )
  },
  {
    groups: ['voice-mic-stall'],
    inputs: [
      'packages/call/src/engine/services/microphone-',
      'packages/call/src/engine/core/microphone-',
      'packages/call/src/engine/room/capture-diagnostics.ts'
    ]
  },
  {
    groups: ['voice-new-year-decor'],
    // Shared home and room layouts and the settings shell keep the broad fallback.
    inputs: [
      ...['Garland', 'Snowfall', 'Fireworks', 'LightTree', 'MascotIcon'].map(
        (name) => 'packages/ui-kit/src/components/' + name + '/'
      ),
      ...['garland', 'snowfall', 'fireworks', 'light-tree', 'mascot-icon'].map(
        (name) => 'packages/ui-kit/src/styles/components/_' + name + '.scss'
      ),
      'apps/web/public/voiceroom-icon-festive.svg',
      ...webInputs(
        'shared/season/new-year.ts',
        'shared/season/profile-hat.ts',
        'features/home/model/use-festive-header-height.ts',
        'features/home/components/Landing',
        'features/home/components/SettingsModal.vue',
        'features/home/components/settings/AppSettings.vue',
        'features/home/components/settings/HatSettings.vue',
        'features/home/components/settings/PromoCodeDialog.vue',
        'features/home/components/lobby/DmView.vue',
        'features/home/components/lobby/dm/DmProfilePanel.vue',
        'features/room/components/GuestTryOn.vue',
        'features/room/components/MobileCallTile.vue',
        'styles/home/_landing',
        'styles/home/_settings.scss',
        'styles/room/_guest-try-on.scss'
      )
    ]
  }
];
function featureGroups(path: string, broad = true) {
  const owners = browserOwners.filter(({ inputs }) => inputs.some((prefix) => path.startsWith(prefix)));
  return (broad && !owners.length ? browserOwners : owners).flatMap(({ groups }) => groups);
}

function auditFixture(path: string) {
  return /^apps\/(?:web\/(?:ui-audit-e2e\/|playwright\.ui-audit\.config\.ts$)|(?:web|admin)\/test\/browser\/)/.test(
    path
  );
}
function auditInput(path: string) {
  return [
    /^packages\/ui-kit\//,
    /^(?:apps\/(?:web|admin|api)|packages\/ui)\/src\/.*(?:session|storage|cache|account|auth|viewer)/i,
    /^(?:apps\/(?:admin|web|site)|packages\/(?:call|ui))\/.*(?:\.(?:s?css)$|focus)/i,
    /^apps\/admin\/src\/(?:shell\/|ui\/|pages\/Account(?:Block|Delete)Dialog|TimeRangePicker|time-range|staff\.store)/,
    /^apps\/web\/src\/(?:shared\/(?:i18n\/|chat\/(?:TypingIndicator|StructuredMessageContent))|features\/(?:auth\/session|home\/components\/(?:WhatsNew|settings\/Appearance))|entities\/room\/(?:room-membership|components\/RoomMemberList))/,
    /^apps\/site\/src\/(?:components\/|layouts\/|pages\/index\.astro|site\.ts)/
  ].some((input) => input.test(path));
}

// Keep all journeys on unclassified inputs. These leaves have narrower runtime owners.
function journeys(path: string) {
  if (
    /^packages\/call\/src\/engine\/(?:services\/microphone-|core\/(?:microphone-|types\.ts$)|ui\/devices\.ts$|room\/(?:capture-diagnostics|mic-send)\.ts$)/.test(
      path
    )
  )
    return ['voice-core', 'voice-call', 'voice-mic-stall'];
  if (
    /^(?:apps\/api\/src\/domains\/(?:admin|staff|reports|feedback)\/|apps\/web\/src\/(?:features\/call-feedback\/|api\/(?:staff|reports|feedback)\.ts$))/.test(
      path
    )
  )
    return ['voice-core'];
  if (path === 'packages/call/src/engine/room/room.ts')
    return ['voice-core', ...smokeJourneys, ...lifecycle, 'voice-reactions', 'voice-mic-stall'];
  const features = featureGroups(path);
  if (!features.includes('voice-mic-stall') && !features.includes('voice-expiry')) {
    if (features.includes('voice-reactions') && !path.includes('/RoomChat'))
      return ['voice-core', 'voice-chat', ...features];
    if (features.length && features.every((group) => ['voice-new-year-decor', 'voice-localization'].includes(group)))
      return ['voice-core', 'voice-guest', ...features];
  }
  return ['voice-core', ...smokeJourneys, ...features];
}

function voiceGroups(path: string) {
  if (path.startsWith('apps/web/src/features/legal/')) return ['voice-core'];
  const surface = voiceSurfaces.find((candidate) => candidate.path.test(path));
  if (surface) return ['voice-core', surface.group, ...featureGroups(path, false)];
  if (/^apps\/web\/e2e\/widget-/.test(path)) return ['voice-core', 'widget'];
  for (const [group, specs] of Object.entries(VOICE_SPECS)) {
    if (specs.some((spec) => path === 'apps/web/e2e/' + spec + '.spec.ts')) {
      return [...new Set(['voice-core', group])];
    }
  }
  return journeys(path);
}
function broadInput(path: string) {
  return (
    /(?:^|\/)(?:package(?:-lock)?\.json|[^/]*\.config\.[^/]+|tsconfig[^/]*\.json|Dockerfile[^/]*|Caddyfile[^/]*|\.nvmrc|\.npmrc)$/.test(
      path
    ) ||
    /(?:^|\/)(?:migrations|__fixtures__|fixtures)\//.test(path) ||
    /^apps\/api\/src\/(?:(?:lib|scripts)\/migrate\.ts|platform\/db\/schema\.ts)$/.test(path) ||
    /^(?:scripts|\.github|config|deploy|deployment)\//.test(path) ||
    /(?:^|\/)docker-compose[^/]*\.ya?ml$/.test(path)
  );
}

function observesG08(path: string, trees: TreeInputs[]) {
  return trees.some(
    ({ measured }) =>
      measured.exact.includes(path) ||
      measured.prefixes.some((p) => path.startsWith(p)) ||
      measured.fragments.some((p) => path.includes(p))
  );
}

export function selectTests(paths: string[], trees: TreeInputs[], intent: ComponentIntent, versions: string[] = []) {
  const lanes = new Set<string>();
  const groups = new Set<string>();
  const workspaces = new Set<string>();
  const owners = new Set<string>();
  const inputs = trees.flatMap((tree) => tree.workspaces);
  const reasons = new Set<string>();
  if (intent.app) ['check-lane', 'check'].forEach((id) => lanes.add(id));
  for (const name of ['site', 'docs', 'installer'] as const) if (intent[name]) lanes.add(name);
  if (trees.length !== 2) return allTests('missing base or tested workspace inventory');
  for (const dir of versions) {
    if (!trees.every((tree) => tree.workspaces.some((w) => w.dir === dir && w.name === '@voiceroom/' + dir.slice(5))))
      return allTests('unknown version owner: ' + dir);
    reasons.add(dir + ' version');
    if (dir === 'apps/site') lanes.add('site');
    else if (dir === 'apps/api') apiLanes.forEach((id) => lanes.add(id));
    else {
      workspaces.add(dir.slice(5));
      if (dir === 'apps/web') groups.add('voice-core');
      if (dir === 'apps/widget') groups.add('widget');
      if (dir === 'apps/meet') groups.add('personal');
    }
  }
  for (const path of paths) {
    if (auditFixture(path)) {
      groups.add('ui-audit');
      reasons.add('UI audit fixture');
      continue;
    }
    if (broadInput(path) || path.startsWith('packages/shared/'))
      return allTests('shared, configuration or verification input: ' + path);
    if (observesG08(path, trees)) {
      apiLanes.forEach((id) => lanes.add(id));
      reasons.add('G08 source or runtime input');
    }
    if (/^(?:apps\/docs\/|docs\/)|^(?:README|AGENTS|CLAUDE|DESIGN)\.md$/.test(path)) continue;
    if (path.startsWith('apps/get/')) {
      groups.add('personal');
      reasons.add('installer');
      continue;
    }
    const owner = inputs.find((w) => path.startsWith(w.dir + '/'));
    if (!owner) return allTests('unknown path: ' + path);
    reasons.add(owner.dir);
    // Only named tests are private to their runner. A helper beside them can
    // still be imported by browser fixtures (e.g. manual-chat-polish).
    if (path.startsWith(owner.dir + '/test/') && /\.test\.[cm]?[jt]sx?$/.test(path)) {
      if (!owner.tests) return allTests('unresolved test workspace: ' + owner.dir);
      if (owner.dir === 'apps/api') apiLanes.forEach((lane) => lanes.add(lane));
      else if (owner.dir === 'apps/site') lanes.add('site');
      // Run package tests and the suites that consume their package; a named
      // test alone is not a changed browser runtime input.
      else if (owner.dir === 'packages/ui-kit' || owner.dir === 'packages/call') owners.add(owner.name);
      else {
        const name = owner.name.replace(/^@voiceroom\//, '');
        if (!FULL_SELECTION.workspaces.includes(name)) return allTests('unresolved test workspace: ' + owner.dir);
        workspaces.add(name);
      }
      continue;
    }
    if (auditInput(path)) groups.add('ui-audit');
    owners.add(owner.name);
    switch (owner.dir) {
      case 'apps/api':
        apiLanes.forEach((id) => lanes.add(id));
        for (const g of [...journeys(path), 'widget', 'personal']) groups.add(g);
        // Keep the previous Web edge and its moved call diagnostics consumer.
        if (path.startsWith('apps/api/src/lib/')) owners.add('@voiceroom/web');
        if (
          path === 'apps/api/src/lib/client-log-intake.ts' &&
          inputs.some((w) => w.dir === 'packages/call' && w.tests)
        )
          workspaces.add('call');
        break;
      case 'packages/ui-kit':
      case 'packages/ui':
      case 'packages/call':
        for (const g of [...journeys(path), 'widget', 'personal']) groups.add(g);
        break;
      case 'apps/web':
        if (!/^apps\/web\/(?:src|test|e2e|public)\//.test(path)) return allTests('unknown Web input: ' + path);
        // The package suites reuse Web's test setup and helpers; call engine
        // cases also install real Web adapters (including lazy imports).
        // Select those tests, not their consumers: no package runtime changed.
        for (const name of ['call', 'ui-kit']) {
          if (
            inputs.some((w) => w.dir === 'packages/' + name && w.tests) &&
            (path.startsWith('apps/web/test/') || (name === 'call' && path.startsWith('apps/web/src/')))
          )
            workspaces.add(name);
        }
        for (const g of voiceGroups(path)) groups.add(g);
        if (/^apps\/web\/e2e\/(?![^/]+\.spec\.ts$)|embed|widget/i.test(path)) groups.add('widget');
        break;
      case 'apps/admin':
        if (!/^apps\/admin\/(?:src|test|public)\//.test(path)) return allTests('unknown Admin input: ' + path);
        break;
      case 'apps/meet':
        groups.add('personal');
        break;
      case 'apps/widget':
        groups.add('widget');
        break;
      case 'apps/site':
        // Web tests import Site's desktop download entry point and its helpers.
        if (path.startsWith('apps/site/src/')) owners.add('@voiceroom/web');
        break;
      default:
        return allTests('unknown workspace: ' + owner.dir);
    }
  }
  try {
    for (const w of reverseConsumers(
      trees.map((tree) => tree.workspaces),
      owners
    )) {
      if (!w.tests || w.dir === 'apps/api' || w.dir === 'packages/shared') continue;
      const name = w.name.replace(/^@voiceroom\//, '');
      if (w.dir === 'apps/site') lanes.add('site');
      else if (FULL_SELECTION.workspaces.includes(name)) workspaces.add(name);
      else return allTests('unresolved test workspace: ' + w.dir);
    }
    for (const owner of owners)
      if (!inputs.some((w) => w.name === owner)) return allTests('unresolved consumer: ' + owner);
  } catch {
    return allTests('unresolved workspace dependency');
  }

  if (workspaces.size) lanes.add('test-web');
  for (const group of groups) {
    const fixture = voiceFixture(group);
    if (fixture) lanes.add(fixture === 'voice' ? 'voice-join' : fixture);
  }
  if (groups.has('widget')) lanes.add('widget-smoke');
  if (groups.has('personal')) lanes.add('personal-smoke');
  if (groups.has('ui-audit')) lanes.add('ui-audit');
  if (lanes.has('site') || lanes.has('docs')) lanes.add('static-publication');
  if (
    intent.app &&
    ![...lanes].some((lane) => !['check', 'check-lane', 'static-publication', 'site', 'docs'].includes(lane))
  ) {
    return allTests('unexpectedly empty test selection for an app diff');
  }
  const selection: Selection = { lanes: sorted(lanes), groups: sorted(groups), workspaces: sorted(workspaces) };
  try {
    canonicalSelection(selection);
  } catch {
    return allTests('invalid candidate selection');
  }
  return {
    selection,
    reason: 'Affected: ' + (sorted(reasons).join(', ') || 'static or repository documentation only')
  };
}
