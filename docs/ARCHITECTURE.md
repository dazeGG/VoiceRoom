# VoiceRoom architecture

Rules for new code, the current state of the code, and where the two still
differ. Import rules live in `config/import-boundaries.v1.json` and `eslint.config.mjs`. The history of how the API got here
(`server.js` split, CommonJS → ES modules, JavaScript → TypeScript) is in git.

## 1. Repository shape: one monorepo

API, web, Meet, widget, site, admin, and the shared workspaces stay in one repository. `apps/admin` is
the Vue staff console (admin.voiceroom.ru), built on `packages/ui-kit` and signed in by handoff from the
main site; it talks to the API's admin routes.

- `packages/shared` owns the wire contracts (validators, realtime envelopes,
  screen profile ids, reserved peer ids). Consumers build the package from
  source and release on separate schedules, so contract changes must work
  across adjacent releases. See [Git Flow](GIT_FLOW.md).
- `packages/ui-kit` owns the Vue components, design tokens, styles and Storybook.
  `packages/ui` owns the shared browser helpers and widget views. Both packages
  expose source for their consumers and keep application imports outside their
  boundaries. Web owns product stores, locale registration and the client log
  reporting sink.
- `packages/call` owns the reusable call engine, its core views and the voice
  asset source. Web wires its full-product ports. Meet and widget compose the
  headless `@voiceroom/call/guest` controller and guest transport with their
  own API routes and entry and call screens. Each app emits the same versioned
  voice asset URLs from the shared asset source.
- `apps/widget` owns the v1 loader, iframe handshake, room creation proof,
  compact call shell and frame-local credentials and preferences. The loader
  and document are served at `/widget/v1/loader.js` and `/embed/v1/`.
  Hashed widget chunks live under `/_app/immutable/widget/`. The edge reads
  the widget's release and archive directories so open frames can load their
  earlier chunks. The embed document and public loader keep separate framing,
  caching and cross-origin policies.
  For local source development, `npm run dev:host:widget` serves the widget
  entry points on port 5182 and proxies widget API requests to the local API.
  When an embed disables its camera, the engine blocks camera capture and
  remote camera subscriptions. Widget admission supplies the room capability
  ceiling and the API and SFU enforce the screen and data publishing boundary.
- API (including workers and the LiveKit gate), web, admin, widget and the
  self-hosted Meet bundle have separate release series. The public site and
  docs keep their existing series. CI boots the whole stack for the voice-join
  smoke test.
- An API rollout updates the host checkout and applies every Compose service
  except `caddy`, removing orphaned services. The checkout owns the Caddy
  service definition in `docker-compose.yml`, including environment, ports and
  mounts. A Web rollout replaces the Caddy image using that definition. Release
  the API checkout first when a new Web image needs a Caddy Compose change.
  The host definition declares its contract version in
  `org.voiceroom.caddy-compose`. The Web image declares its minimum in
  `org.voiceroom.requires-caddy-compose`.

### Runtime versions

- Web checks its compiled-in build ID against `/_app/version.json` by equality.
  The same build generates both values. Deploying or rolling back to a
  different web build prompts an update once. An API restart can trigger a
  check, but the result still depends on the deployed web build.
- The API reports its own package version in service logs and the staff
  overview. Capture diagnostics report the web build ID and the desktop shell
  version in separate fields.
- The desktop shell updates itself from its own signed releases and reports
  update status through `window.voiceRoomDesktopUpdate`. The web notice uses
  that status, and the API desktop-download endpoint reads the desktop
  repository's latest release.
- Android HTTP, WebSocket and Ring delivery use the Android app version and
  the operator's `ANDROID_MIN_VERSION`. HTTP and WebSocket read the agent
  string. Ring delivery reads the version saved on the native push token.
- `WHATS_NEW_RELEASE` identifies the web release that ships the announcement
  slides. The API stores the account's newest acknowledgement in
  `whatsNewSeen`. Bare legacy versions predate every `web/X.Y.Z` announcement.
- Wire and data markers such as widget loader v1, native push payload v1 and
  `contractVersion` describe their protocols and schemas independently of
  package versions.

## 2. Languages and runtime

- Everything is strict TypeScript. The API and `packages/shared` run on Node 24
  type stripping with no build step: erasable syntax only, imports with
  explicit `.ts` extensions, `tsc` in `npm run check`. The web (Vue 3) is
  compiled by Vite and checked by `vue-tsc`. The UI workspaces export TypeScript
  source for their Vite consumers and share Vue as a peer dependency.
- JavaScript stays only where it must: the byte-pinned `.cjs` migrations,
  `scripts/geoip/fetch-dbip-city-lite.mjs` (host crontabs run it by path) and
  the AudioWorklet modules in `packages/call/assets` (served unbundled).
- Types are proved, not asserted, and `npm run check` enforces it:
  - No `as` (except `as const`), no non-null `!`, no `any`
    (`consistent-type-assertions: never`, `no-non-null-assertion`,
    `no-explicit-any`). Narrow with a guard or a contract check.
  - ESLint runs `strictTypeChecked` with four rules off (reasons in
    `eslint.config.mjs`): `no-unnecessary-condition` and two siblings trust a
    type over the runtime value, and lib.dom, LiveKit and the desktop bridge
    type optional features as always present; `no-invalid-void-type` is off
    for its own reason.
  - An overload set over an `unknown`-returning implementation is a cast and is
    banned everywhere. The only trust points are
    `apps/api/src/app/store-overrides.ts` (`standIn`) and test doubles under
    `**/test/helpers/**` and `**/test/fakes/**`. Do not add one.
  - Every tsconfig sets `strict`, `noUncheckedIndexedAccess`,
    `noImplicitOverride`, `noFallthroughCasesInSwitch` and
    `exactOptionalPropertyTypes`. A hand-written optional field that accepts
    `undefined` is `?: T | undefined`; contract, DOM and library inputs omit
    the key instead.
  - `scripts/check-type-coverage.mts` holds `type-coverage --strict` at 100% per
    area (api, web, admin, shared, scripts, tests) and rejects
    `type-coverage:ignore`. The byte-pinned `packages/shared/src/emoji.ts` and
    `.cjs` migrations are excluded.
- Line endings are LF everywhere (`.gitattributes`).

## 3. API layering

```
transport   domains/<d>/<name>.routes.ts      Fastify handlers: parse, authorize, call, reply
application domains/<d>/<name>.service.ts     use cases; own transactions; no HTTP types
domain      domains/<d>/<name>.policy.ts      pure rules (authorship, moderation, admission)
data        domains/<d>/<name>.repository.ts  SQL; the only writers of their tables
platform    platform/**                       http kit, origin guard, db
realtime    realtime/**                       WebSocket transport and in-memory presence
composition server.ts, app/**                 entry (server.ts), config, per-app runtime, wiring
```

Rules:

- A handler never touches SQL and never re-implements an authorization rule.
  Every rule about who may act on a resource lives in one policy function that
  both the HTTP route and the WebSocket path call.
- Cross-cutting request checks (origin/CSRF, request ids, security headers)
  are global Fastify hooks, not per-route calls.
- Route input and output are TypeBox schemas registered with Fastify. The
  schemas live in `packages/shared/src/contracts/<domain>.ts`; the web client
  types its calls from the same module, so a payload changes in one place.
- A route lets a service error through: the one error handler
  (`platform/http/http-kit.ts`) answers with the error's status and code, or
  a 500 with the route's `config.errorFallback` code. Routes do not catch to
  format a failure.
- Every failure is `{ ok: false, error, code }` with `code` from
  `contracts/errors.ts` (`ERROR_CODES`). The web shows the text for the code
  (`lib/api/error-texts.ts`, a `Record<ErrorCode, string>`), so adding a code
  without its text fails `npm run check`.
- WebSocket frames are typed by `contracts/realtime.ts`: `ClientCommands` and
  `ServerEvents` map each `type` to its payload. The server builds frames with
  `buildServerEnvelope`, the handler dispatches commands with an exhaustive
  `switch`, and the web receives `ServerEvent`.
- Route modules receive an explicit `ApiContext` plus their dependencies; no
  new module-level singletons.
- Configuration is read only by `app/config.ts` (`readApiConfig(env)`).
- An app is composed by `createApiRuntime({ env })` (`app/api-runtime.ts`):
  the service registry (stores and `domains/<d>/<d>.module.ts` wiring), the
  realtime hub, the domain services and the routes (`app/api-routes.ts`).
  Nothing lives in module scope, so every app a test builds has its own
  state. `server.ts` is only the process entry.
- A rule about who may act on a resource is a pure function in
  `domains/<d>/<name>.policy.ts`; services and realtime paths call it rather
  than repeat the comparison.
- `app/room-store.ts`, `app/user-store.ts` and `app/friend-store.ts` compose
  a domain's repositories into one object for the registry and test overrides.
  Domain and realtime code depend on the repository (or a `Pick` of it) they
  use, never on these composites.
- The process has one application pg pool, created by the registry (`connect`)
  or the worker entry, and handed to its repositories. The registry also owns
  the optional one-connection Umami pool for aggregate reads. Queries are Kysely over the
  generated `platform/db/schema.ts`. A repository-only transaction is
  `db.transaction()`; a service that passes one connection between
  repositories opens it with `transaction(pool, …)` from `platform/db/pool.ts`,
  and the repositories run on it through `kyselyOn(client)`.
- New advisory lock keys go in `lockKeys` (`platform/db/locks.ts`). Every
  writer that adds a ban takes the room admission lock, then the room-bans
  lock; revoking a ban takes the room-bans lock only. Never take them in the
  other order. LISTEN goes through `platform/db/listen.ts`.
- A service fails with a catalogued code by throwing
  `DomainError(code, status, message)` (`platform/http/domain-error.ts`); do
  not add another `*Error` class for that.
- The Android app updates slowly. API and realtime changes stay backward
  compatible for every app version at or above `ANDROID_MIN_VERSION`; raise
  the threshold (and ship a matching app) before removing anything an older
  app uses. The app sends `VoiceRoom-Android/<x.y.z>`; an older one gets HTTP
  426 `client_outdated` and WebSocket close 4426
  (`packages/shared/src/client-version.ts`).

## 4. Current state versus these rules

Old patterns still in the code. Do not copy them. When code falls behind a rule
above, list it here so nobody copies the old pattern.

| Gap | Where | Rule for new code |
| --- | --- | --- |
| Config read and defaulted outside `app/config.ts` | `lib/config.ts`, `lib/logger.ts`, `lib/push-service.ts`, `domains/admission/livekit-config.ts`, `workers/main.ts` (`process.env` default), `scripts/*.ts`, `app/api-runtime.ts` (`process.env` default) | Add the key, default and bound to `app/config.ts`; take the typed config, not `env` or `process.env` |
| LiveKit gate process entry lives in a domain and reads `process.env` | `domains/admission/livekit-auth-gate.service.ts` (`LIVEKIT_GATE_*`, `DATABASE_URL`, opens its own pool) | Process entries sit beside `server.ts` and `workers/main.ts`, read config once and hand the pool in |
| Routes copy the sign-in guard and the 429 reply | `signedIn` helpers and inline `code(401)` in 14 `domains/*/*.routes.ts` files; `Retry-After` replies written per route | Do not write another copy; add one shared guard or reply helper (`app/context.ts`, `platform/http/http-kit.ts`) and use it |
| Routes call the store and each other | `domains/rooms/rooms.routes.ts` (`deps.store()` for list and bookmarks); `ownerRefusal` imported from `rooms.routes.ts` by `media/avatars.routes.ts` and `rooms/peer-moderation.routes.ts`; `messaging/room-chat.service.ts` writes a live peer's `avatarColorKey` | A route calls a service; a service reaches another domain through a port; a helper two modules share is not exported from a routes file |
| The voice runtime is large and forwards a wide deps bag | `realtime/room-runtime.ts`, `realtime/voice-join.ts` | New realtime code depends on a `Pick` of the port it uses and imports pure functions directly; do not add fields to `RoomRuntimeDeps` |
| Two outbox implementations with different lease semantics | `domains/messaging/message-outbox.repository.ts`, `domains/notifications/notification-outbox.repository.ts` (a third claim variant in `domains/media/media-job.repository.ts`) | Do not write another copy; share the lease and claim code before changing either |
| Test seam `standIn` hands a fake over as the store, unchecked | `app/store-overrides.ts`, used in `app/service-registry.ts` | Tests use typed ports or `fake<T>()`; never add a trust point |
| `app/room-store.ts` builds a fallback `ActiveBanService` when no `bans` is injected | `app/room-store.ts` | For tests and scripts only; the app passes its one ban service |
| Advisory lock keys written inline | `account/login-event.repository.ts`, `admission/gate-credential.repository.ts`, `media/attachment.repository.ts`, `messaging/message-idempotency.repository.ts`, `messaging/pin.repository.ts`, `notifications/inbox.repository.ts`, `rooms/room.repository.ts` (all under `domains/`) | Add the key to `lockKeys` and call `lockXact` |
| A ban delete and the address re-keying take no lock | `domains/moderation/room-ban.repository.ts` (`deleteRoomBan`), `domains/moderation/active-ban.repository.ts` (`keyStoredAddresses`) | A new `room_bans` writer takes the room-bans lock |
| Without a database, routes answer 503 `internal_error` | `app/service-registry.ts`, `app/domain-services.ts` (no catalogued code; `http-kit.ts` masks status >= 500) | Add a catalogued code before surfacing a new 503 |
| Device state has two sources of truth | `packages/call/src/engine/core/room-device-ui.store.ts` against `packages/call/src/engine/core/types.ts`, copied by hand in `packages/call/src/engine/ui/devices.ts` and `packages/call/src/engine/services/microphone-service.ts` | One owner per value; the UI reads it and the action writes it; type `noiseMode` as `NoiseMode` |
| Reconnect jitter is written three times | `api/realtime.ts`, `packages/call/src/engine/recovery/realtime-recovery.ts`, `packages/call/src/engine/services/livekit/reconnect-policy.ts` | Do not add a fourth `Math.random()` backoff; share one jitter helper |
| Screen profile ids are free strings in the room client | `packages/call/src/engine/core/types.ts`, `packages/call/src/engine/media/profiles.ts` | Narrow ids in the client; keep the wire field `PublicPeer.screenProfileId` a plain string |
| Large components | `shared/chat/EmojiPickerPanel.vue` (495 lines) | Split by concern before adding to it |
| The lobby store is large | `features/home/model/lobby.store.ts` (577 lines) | New lobby state goes in its own store or `use-*.ts` composable, not in `lobby.store.ts` |
| `on(client)` query-shape guard: a value that is not a client falls back to the pool | `domains/media/attachment.repository.ts`, `domains/media/media-job.repository.ts` (`media-job-repository.test.ts` pins the fallback) | Kept on purpose. A new repository takes a typed `QueryClient` and does not guess the shape at run time |
| Optional authorizers with a deny-all default | `domains/media/media-visibility.service.ts` (`authorizeDirectAttachment`, `authorizeRoomAttachment`; production passes both, `release-metrics.test.ts` builds without) | Kept on purpose. A new dependency is required in the factory's type, not optional with a default |
| Nullable pool refused at run time | `domains/messaging/reaction.repository.ts`, `domains/messaging/reply.repository.ts` (`requireQuery` refuses a missing client; `reply-repository.test` asserts the refusal message) | Kept on purpose. Do not add another `requireQuery`; take a non-null client |
| `status: string` taken from the DB column or a metrics label | `domains/notifications/notification-outbox.repository.ts`, `lib/metrics.ts` (`HttpRequestStat`) | Kept on purpose. Narrow a status to a union where the code branches on it |
| Internal error classes that are not a `DomainError` | `MediaError` in `domains/media/storage.ts` (storage codes), `FetchError` in `lib/link-preview-fetcher.ts` (no HTTP status), `MessageDeliveryFenceError` in `domains/messaging/` | An error that reaches a route is a `DomainError` with a catalogued code; add the code first. Keep the internal classes internal |
| Run-time fail-safe on a typed result | `domains/moderation/moderation.service.ts` (`revoked?.status !== 'revoked'` on a typed `PrincipalRevocation` result) | Kept on purpose. Type a new port result as a union |
| Optional `credentialBoundary` | `realtime/room-runtime.ts` (`RuntimeCredentialBoundary \| null`; null without a 32-byte gate secret, then leases revoke through the room store) | Kept on purpose. Do not add another nullable collaborator to `RoomRuntimeDeps` |
| Large lobby components | `features/home/LobbyPage.vue` (494 lines), `features/home/components/lobby/Sidebar.vue` (284 lines) | Extract a composable or a child component before adding to either |

Paths in the web rows without a package prefix are under `apps/web/src/`, the rest under
`apps/api/src/`.

Every release-2.5 feature is on everywhere; `/api/capabilities` answers all of
them true only for clients built before that. Ship new features without a
runtime flag; one that must stay dark is an environment variable read in
`app/config.ts`, like `LINK_PREVIEWS_ENABLED`.

## 5. Web layering

```
main.ts, App.vue, router.ts   app shell: Pinia, vue-router (history mode), route guards
pages/                  one component per route (lobby, room, sign-in, legal, 404)
stores/                 app-wide page state (page.store.ts, the <body> classes)
features/<f>/           feature UI and state (home = the lobby, room, auth, legal,
                        call-feedback, app-update)
entities/               models and components both features use (room realtime,
                        presence, membership, moderation, profile card)
shared/                 UI primitives (Reka UI behind shared/ui), chat,
                        notifications, utils — never imports features
api/                    HTTP and WebSocket clients
platform/               desktop bridge, device boundary
styles/                 SCSS: tokens, mixins and one partial per BEM block
```

- The lobby (`home`) shows rooms; a room never imports the lobby. What a
  room needs from the lobby comes through `provide`/`inject`
  (`features/room/social.ts`); `entities`, `shared`, `platform` and `api`
  never import `features/home` or `features/room`. ESLint enforces both.
- Vue 3 `<script setup lang="ts">` only; the rules are in
  `apps/web/AGENTS.md`.
- `watch`/`watchEffect` synchronise with the outside world (DOM, listeners,
  timers). Values computed from state are `computed`; reactions to a user
  action belong in the action function, not in a watcher on the state it
  changed.
- App-wide state (session, lobby, inbox, preferences, theme, room runtime and
  room UI) is a Pinia setup store in `*.store.ts`. State owned by one
  component or subject is a `use-*.ts` composable (`useDmThread`,
  `useProfileDraft`, `useLobbyNotifications` in `home/model`;
  `useChatDraft` and `useChatScroll` in `shared/chat`, shared by room chat
  and DMs; `useRoomChatSession` in `features/room`). Context is
  `provide`/`inject` with a typed `InjectionKey` (`provideLobby`/`useLobby`).
  LiveKit objects, media streams, audio nodes and sockets go into reactive
  state only through `markRaw` or `shallowRef`.
- A view that should start fresh for a new subject is mounted per subject
  (`:key` or `v-if`) instead of resetting its state in a watcher: the
  settings mount on every opening and per account, a DM conversation per peer.
- Large surfaces are split by concern: `settings/*` one component per tab,
  `lobby/dm/*` for the direct thread, `RoomChatComposer` and pure layout in
  `room-chat-view.ts` for the room chat, `services/livekit/*` behind
  `livekit-service.ts`.
- Styles: no `<style>` in `.vue` files. Each BEM block has a partial in web's
  `styles/<area>` or `packages/ui-kit/src/styles`. Colours use the `--vr-*` tokens
  in `packages/ui-kit/src/styles/_tokens.scss`. State is `aria-*` or a BEM modifier
  class, never a `[data-*]` selector. `scripts/check-web-styles.mts` and
  `scripts/check-web-palette.mts` enforce this in `npm run check`.
- Browser, desktop, media and LiveKit fallbacks stay explicit and testable.
  `packages/call` owns the call engine and portable Vue views. Its engine
  uses host ports for identity/storage, transport, desktop capabilities and
  diagnostics. Web installs the adapter in its composition root and composes
  the call views with persistent chat, account, moderation and leave surfaces.
  Body classes derive from call page state and web shell state.
  See [Call engine architecture](../packages/call/src/engine/ARCHITECTURE.md).

## 6. Tests

- Tests exercise behaviour: call the module, render the component, send the
  request. They do not read source files and match their text; the only
  allowed file reads are deployment configuration (Caddyfile, compose files,
  Dockerfile, CSP) and migrations. `scripts/check-test-source-reads.mts` in
  `npm run check` fails a test that reads a code file under `src/`.
- API tests run against a real PostgreSQL (`test/db-harness.ts`) where the
  behaviour touches SQL.
- G08 has two patch checks, configured in
  `config/coverage/release-250-thresholds.json`. The v1-eligible
  `businessPathPatterns` (admission, the two media repositories, Web auth
  and call screen-receiver demand), at the extensions measured by v1, keep
  `changedBusinessCode` floors of
  **90% lines / 85% V8 blocks per changed file**. A changed member of the
  auth-admission or media strict group must also retain 95% whole-file blocks.
- `pooledBusinessCode` sets **90% lines / 85% V8 blocks for one PR-wide
  pool**. Its `pathPatterns` cover `apps/api/src/` and `packages/shared/src/`
  minus the per-file scope. Thus an admission `.mts` file, an extension not
  measured in v1, joins the pool. For each metric, sum covered/eligible
  counts on the patch, not percentages. An unloaded file contributes zero
  covered lines against its measurable changed lines. A 0/0 metric adds
  nothing; a 0/0-only patch is N/A. Blocks must intersect measurable
  changed lines. No protected file contributes to the pool or borrows its
  coverage. A rename within the pool or a mode-only change contributes no
  unchanged lines. A pure rename into scope still checks the promoted file.
- The CI artifact `coverage/release-250-patch.json` records the pooled verdict
  and every eligible changed file's
  covered/eligible lines and blocks, worst first (lower non-N/A patch
  percentage; N/A-only files last). The protected-base ratchet rejects lower
  floors in either check, a narrower scope, moving a protected path to the
  pool, or new exclusions.
- The collector inventories source files independently of what V8 loaded.
  The summary lists excluded paths with reasons and unloaded eligible files;
  their measurable lines are uncovered. A zero denominator is N/A (JSON
  `null`), not 100%. Lines are a source-line proxy: strip erasable TypeScript,
  ignore comments, blank lines and brace-only lines, then use the shortest
  overlapping V8 range. Blocks are observed V8 ranges, not AST decisions.
- CI merges the complete API/shared/G08 producer inventory, then checks the
  protected-base policy and base-to-tested patch. Locally, run
  `npm run coverage:g08 -- --base <revision>` with PostgreSQL and a committed
  test tree; without a base it measures the whole suite, not a PR diff.
  See the [v2 measurement and calibration](testing/g08-v2-calibration.md).
- Critical user flows have Playwright coverage under `apps/web/e2e`.

## 7. Runtime state and scaling

Presence, realtime connections and rate-limit counters live in process memory,
so the API runs as exactly one replica. The path to more replicas:

1. Rate limits and login-failure counters move to PostgreSQL (or Redis).
2. Presence moves to a shared store; fan-out uses PostgreSQL LISTEN/NOTIFY,
   which the message outbox already uses.
3. WebSocket sessions become sticky at the proxy.

LiveKit is a single node. Multi-node needs Redis for LiveKit and
region-aware admission.

## 8. Media pipeline

- Capture: one AudioContext, `source → RNNoise → gate (manual or automatic
  sensitivity) → gain (limiter only above 100%) → destination`, published as
  Opus 64 kbps with DTX and RED.
- Playback: each remote voice plays on its own media element, so Chrome's echo
  canceller uses it as reference; only a boost above 100% goes through the Web
  Audio mix.
- Screen share: VP9 for text, H.264 for motion, VP8 backup, degradation
  preference at publish, 30/60 FPS; screen audio stereo without RED.
- Network: UDP 7882, TCP 7881, and opt-in TURN/TLS on the shared :443
  (`TURN_ENABLED`), plus TURN/UDP 3478.

### Native voice receive

An authenticated main-room seat can obtain a hidden, subscribe-only LiveKit
companion. The Windows Desktop User-Agent and renderer capability and
preference are client-supplied rollout signals. A client can emulate them and
obtain the same receive access it already has in the room. Admission and
renewal bind the companion to the owning account, session and seat generation.
The configured room cap and the two-slot account cap include pending and
retiring leases. In a 60-second window, admission allows 10 requests per
session and 20 per account, and renewal allows 10 per session and 24 per
account.

On effective stage shutdown or loss of rollout eligibility, the API checks
active receive leases on its one-second sweep and sends a personal realtime
revocation to supporting renderers. On receipt, Chromium resumes voice within
the renderer's one-second helper stop timeout. The gate independently closes
signaling by the lease's five-second heartbeat deadline and requests SFU
participant removal through LiveKit RoomService. Established media on a
non-cooperating client can continue during a RoomService outage.

Native telemetry is correlated with an issued companion on the same stay,
with a 60-second reporting grace after retirement. The terminal fallback
occupies a reserved slot in the stay's event buffer and is written with the
finished stay.

## 9. Custom themes

Themes live on the device only; the API stores and validates nothing. The
rules for design work are in `../DESIGN.md`, "Themes".

### Where it is

| Part | Place |
| --- | --- |
| Colours: ranges, generated palette, the variables a theme sets | `packages/ui-kit/src/theme-colors.ts` (`themeColors`, `themeVariables`); no DOM, no Vue |
| Store, storage, safe mode | `apps/web/src/shared/theme/theme.store.ts`, `theme-data.ts`, `theme-storage.ts` |
| Painting | `apply-theme.ts` (class or generated sheet), `custom-css.ts` (compile), `custom-css-sheets.ts` (load, adopt, lock guard), `custom-css-support.ts` (size limit, browser support) |
| Code format and chat cards | `theme-code.ts`, `theme-message.ts`, `ThemeCard.vue`, `ThemeCompareDialog.vue` |
| Names for user CSS | `theme-parts.ts`; the help tables are `apps/docs/src/data/theme-reference.ts` |

### Store and storage

- `localStorage` `voiceroom.theme` is the active id; `voiceroom.themes` is a
  JSON list of own themes and changed standard ones (`id`, `name`, `seed`,
  `css`). A seed is `{ accent, background, radius, overrides }`.
- Each entry is validated on read and every colour in it is fitted to its range
  (`fitSeed`); painting fits once more. An entry this
  build cannot read (a newer shape) is not listed and is written back as it was.
  An unknown key in `overrides`, and unknown fields, are ignored on read and kept
  on write. A stored value that is not a JSON list is left alone until a theme is
  saved over it: keeping it would make saving impossible.
- `voiceroom.css` is the CSS for all themes, plain text. It belongs to no theme:
  choosing, adding or deleting one leaves it as it is. It is kept as it is typed
  in the settings, without a save button, and follows other tabs.
- The list is shared between tabs. A tab keeps the changes it has not managed to
  write by theme id (added, changed, removed) and replays them over what is
  stored, both when the `storage` event arrives and before it writes. So a write
  never drops another tab's themes. A draft of a theme that was deleted elsewhere
  is saved as a new theme.
- A write that fails (blocked or full storage) keeps the theme until the app is
  closed, and the UI says so.
- The seed alone picks the painting: the colours and radius of a standard theme
  are its `theme--*` class, anything else is the default class plus a generated
  `:root` sheet. A name or CSS changes neither; CSS goes on top of either, first
  the theme's, then the one for all themes, each in a sheet of its own. The same
  holds for drafts and for the theme pictures.
- The editor's draft is dropped silently only by «Отмена», the back button, a
  reload and signing out. Closing the settings or leaving the section asks first
  (`features/home/model/use-leave-guard.ts`).

### Theme code

`VR-XXXXX-XXXXX-XXXXX`, base32 alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`.
Case, spaces and dashes are ignored; `O` reads as `0`, `I` and `L` as `1`. In
order, the bits are: version (4, now 1), CRC-16/CCITT-FALSE of the version and
the body (16), radius (4), overrides flag (1), accent (24), background (24),
then, with overrides, a 12-bit mask in `THEME_COLOR_KEYS` order and 24 bits per
colour, zero-padded to a multiple of 5. A code never holds a name or CSS. The
order of `THEME_COLOR_KEYS` is part of the format; a change of the format takes
a new version, which older apps report as made by a newer one.

A chat message is someone else's text, so the search in it is bounded: at most
eight spaces or dashes between two symbols, and eight prefixes that are followed
by enough symbols to be a code. The checksum is carried along the symbols, so
only an end that matches it is decoded.

Reference vectors: accent `#66d5f7`, background `#0c0d0f`, radius 10 is
`VR-2S32M-CVAZE-30D1W`; accent `#ff9e6d`, background `#1d1222`, radius 14 is
`VR-21K5W-ZYF6T-78J48`.

### Custom CSS engine

- The compiler and its selector parser are a chunk of their own, outside the
  startup scripts. It is fetched before the first paint when the active theme has
  CSS or there is CSS for all themes, in the background when any saved theme has, and when the editor opens.
  Until it arrives the theme paints without the CSS; only the latest paint adds
  its CSS then, and a failed fetch is tried again by a later paint.
- The browser parses the text (`CSSStyleSheet.replaceSync`). `:root` and `html`
  become `:scope`, and the rules are wrapped in
  `@scope (:root) to ([data-vr-locked])`. `:has()` is narrowed so that it cannot
  look inside a locked surface.
- `@keyframes`, `@font-face` and `@property` cannot be scoped and stay at the top
  level; one that reuses a name of the app is dropped. `@import` and other
  at-rules that could leave the scope are dropped.
- The sheet is adopted after the app's own, so equal specificity goes to the
  user. External addresses are stopped by the CSP, not by the engine; `data:`
  images work, fonts from `data:` do not (`font-src 'self'`).
- Two guard sheets keep a locked surface as the theme drew it: every custom
  property the app declares or reads (unset ones as `initial`, so fallbacks
  apply), every inherited property and the root font size are restated on it.
  `apps/web/e2e/theme-css.spec.ts` asks the browser which properties inherit, so
  a new one fails there.
- While a locked dialog is open, `#app` is a stacking context at layer 0 and so
  are the pseudo-elements of `html` and `body`: custom CSS on them cannot cover
  the dialog, which hangs from `<body>`. The order among dialogs, menus and
  toasts does not change. A locked dialog therefore has to be modal (portaled).
- The limit is 1 MB of text. Without `@scope` support nothing is applied and the
  text is kept.

### Safe mode

`?safe=1` (removed from the address at once) or Ctrl+Alt+Shift+T paints the
default theme without the custom theme and any CSS, the one for all themes
included. It lasts for the tab or the
desktop app run (`sessionStorage` `voiceroom.theme.safe`), and ends with the
toast button, the button beside the CSS for all themes, another theme chosen in settings, a theme saved in the editor or
applied from a chat, or the shortcut.

### Known limits

The lock stops user CSS from styling a locked surface and what is inside it, not
every effect from outside:

- CSS on `html` or `body` can still hide, fade or scale the whole page, dialogs
  included.
- The call safety code sits inside the call stage, so CSS can hide, move or cover
  it.
- Surfaces that hang from `<body>` above the dialogs (toasts, menus, tooltips)
  can be restyled to cover one. Tooltips render outside the lock.
- Safe mode is the way out of all of these.
