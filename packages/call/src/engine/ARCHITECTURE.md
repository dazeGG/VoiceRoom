# Call engine architecture

`packages/call` is TypeScript source compiled by its consumers. Web and Meet install their own ports before routing.
Web loads the engine mount beside the room page and keeps the binding across room mounts for lobby controls and
settings. Meet uses the headless guest controller to check the room and collect a name before mounting the same
engine. Module imports are safe before installation.

## Engine and host

- `core/room-runtime.store.ts` owns the reactive room runtime. Imperative modules use `state` and Vue reads the same
  object through `useRoomRuntimeStore().state`. LiveKit objects and browser media objects are marked raw.
- `core/call-page.store.ts` owns `screen`, `screenView`, `stripCollapsed`, `stageSummary` and `desktopScreenFullscreen`.
  Web combines those refs with its shell state and derives the body classes.
- The host supplies route inputs and shell callbacks at mount. Identity resolves account/guest entry, reads or
  rotates peer credentials and keeps the existing session guard. Web's peer-session adapter retains tab storage for
  compatibility. Other hosts can supply credentials and settings storage with their own scope.
- `transport.ts` describes room status, token and grant requests, and the realtime room lifecycle. Web maps API
  failures and realtime errors to their semantic codes and localized messages. Grant responses stay with the
  request that initiated them. The web realtime adapter retains its existing socket and membership lifecycle.
- Platform capabilities cover capture, native audio, hotkeys, load and the window. Web supplies the current
  desktop bridges at action time. The engine retains listener ownership, capture and teardown order.
- The browser media policy controls both camera capture and remote camera subscription. Web enables cameras.
  Screen and microphone subscriptions keep their own demand and visibility rules.
- Host hooks handle room creation, persistent membership, account bookmarks and ownership, moderation UI,
  leave screens, diagnostics and playback policy. The bookmark and ownership reads remain independent of joining.

## Lifecycle

`room/room.ts` orchestrates entry and leave. `room/voice-events.ts` applies roster frames in delivery order.
`recovery/` coordinates socket and media replacement. `services/livekit-service.ts` owns connection and publication
lifecycle as one unit. Keep the ordering between capture, the roster join, credential admission, LiveKit
connection and publication. Keep disconnect, pending capture disposal and teardown in their existing service owners.

`services/screen-capture-service.ts` owns source selection, constraints and permission cleanup.
`services/desktop-screen-audio.ts` owns PCM worklet and native audio cleanup. `services/screen-share-service.ts`
updates local share state and publication together. `services/microphone-service.ts` keeps noise suppression,
gating and device fallback on one capture pipeline. `room/participants.ts` owns peer media attachments.

### Windows native voice owner (internal)

A signed-in main-room join with explicit native preference and shell owner capability waits for its personal
active roster snapshot before opening either media route. A compatible renderer can map other owners even
when it uses Chromium itself. A seat checks its input, processing, notification audio and mixed-media needs
before reserving a lease. An eligible native connection starts with capture closed. After activation the helper
acknowledges processing settings, arms the lease, and then applies microphone intent. The shell's audio profile
advertises its supported noise modes. Older profiles support browser noise suppression only. Auto selects RNNoise
or browser suppression when automatic relief is active. Gain and gate updates preserve the selected mode.
A shell advertising `maxGain: 2` accepts input gain up to 200 percent. Changing the effective mode on an
armed input returns the call to Chromium through the lease fence. Remote publication SIDs come from
generation-bound snapshots and their identities must resolve through the authenticated roster.

A main-room seat with `mixedV1` and shell `browserPlayoutVersion: 1` sends the browser master mix through the
native render reference. The helper confirms the first PCM block before opening its microphone. When video or
screen audio is needed, a separate Chromium room receives those sources with automatic subscription disabled.
Its child lease lists exactly the local sources it may publish. Receiver-only leases use an empty list. A change
in published sources retires that lease before reconnecting with the updated grant. The native owner keeps voice.

Seats without mixed support return to Chromium for camera or screen media. Unsupported settings, a playout
fault or a failed companion also use the owner API for handover. The server confirms retirement of the parent
and its children. Recovery of an ambiguous transfer uses its operation ID and authenticated status. Browser capture
waits for the lease fence and the previous helper's stop receipt. The local cutoff survives leaving the room,
including the transition into an encrypted call. An unresolved stop is retried against the original call ID.
The desktop main process also confirms cutoff after a renderer reload. Muted, deafened and released push-to-talk
seats can start listening in Chromium. A later unmute or push-to-talk press acquires the microphone while that
intent remains current. Voice polls consume the armed helper's
playout counters until its seat retires. While a selected remote microphone can be heard, missing stats or
sustained active audio without decoded samples triggers the same fenced handover. Muted output and quiet
DTX do not imply decoder failure.

Private calls negotiate their separate shell/server capability before capture and require the acknowledged
call WebSocket join and a roster containing the local seat. A managed handover rotates the peer ID and seat
token and waits for the new authenticated join before entering the existing encrypted Chromium call path.

## Views and assets

`../views/` provides tiles, stage, dock and device settings as Vue views with typed state, events and slots. Web
composes those views with its account CTA, persistent chat, moderation and settings menus, and leave screens.
The widget retains its own runtime and uses only shared leaf utilities.

`../voice-assets.ts` declares the root-relative asset URLs. Web serves package bytes at those paths in dev and
emits the same paths in production. Its deploy contract hashes the emitted source bytes and publishes the
versioned URL manifest to the call host. Caddy applies the existing revalidation and versioned cache rules.
Cues are synthesized in the browser.

ESLint enforces the call package boundary for static imports, re-exports and literal dynamic imports.

## End-to-end encrypted 1:1 calls

A friend call room (`state.callId`) is always end-to-end encrypted. There is no setting and no cleartext fallback.

- **Encryption before connect.** `services/livekit/transport.ts` creates every call room candidate with LiveKit
  frame encryption and calls `setE2EEEnabled(true)` before `connect`. Until a key exists the SDK drops every
  outgoing frame, so a microphone published while the peer is still ringing leaks nothing.
- **Key agreement.** `e2ee/call-room-e2ee.ts` runs the per-call agreement from `e2ee/key-agreement.ts` over LiveKit
  participant attributes, with the peer the API roster seated (`state.serverPeerIds`). It installs each agreed key
  at its index and exposes `state.callE2ee`: `agreeing`, `secured` with the 4-emoji code, or `failed`.
- **What the call accepts from LiveKit.** It subscribes only to encrypted publications (`isCallPublicationAllowed`)
  and takes participant names from the roster, never from LiveKit.
- **RED.** The microphone sends RED only while the peer's agreement state says its receiver takes RED; a mismatch
  republishes the microphone (`republishCurrentMicrophone`). The web build patches the SDK so an explicit
  `red: true` is honoured under E2EE (`scripts/build/livekit-e2ee-red.ts`).
- **Native private calls.** The optional encrypted owner requires both participants to qualify for the private
  protocol. The older `syncNativeVoiceReceive` companion leaves these calls to the encrypted owner or Chromium.
