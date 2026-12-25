# LiveKit auth-gate

VoiceRoom puts its own auth-gate (`livekit-gate`, `apps/api/src/domains/admission/livekit-auth-gate.service.ts`) in front of self-hosted LiveKit, so leaving, a kick or a ban stops a client from reconnecting with a token it already holds.

## Why a gate

A LiveKit JWT is self-contained: LiveKit checks its signature and time claims and never asks VoiceRoom whether the holder is still allowed in. Removing a participant disconnects the current session but does not revoke the JWT, and a short TTL only bounds the replay window. So every new signaling upgrade and reconnect goes through the gate, which checks PostgreSQL first.

Rejected alternatives: short TTL alone (bounded replay), app-side checks only (do not stop a direct reconnect with an issued token), participant removal or permission changes only (do not revoke the token), LiveKit Cloud or a LiveKit fork (cost, vendor and maintenance risk).

## Runtime contract

- Browsers connect to `LIVEKIT_GATE_PUBLIC_URL`, never to LiveKit directly. LiveKit `7880` is internal-only in production compose.
- `/api/livekit-token` returns a LiveKit JWT plus a separate signed `vr_gate_credential` in the returned WSS URL. It answers `409 not_in_room` to a peer the room roster does not know, so every media participant is visible and moderatable.
- The gate strips `vr_gate_credential` before proxying the upgrade to LiveKit.
- The signal path is checked after URL normalisation, because the normalised path is what LiveKit receives.
- The gate joins the two sockets only after LiveKit answers `101` for a WebSocket. Any other answer is passed on with `Connection: close` and both sides close, so a connection never carries a second request past the check. Client bytes that arrive before the `101` are held (16 KiB at most). LiveKit has 15 seconds to answer.
- `livekit_gate_credentials` and `livekit_gate_principal_epochs` in PostgreSQL are the only admission authority. No positive admission cache is allowed.
- Uncertainty in the API, gate, PostgreSQL, migrations or config denies new joins and reconnects: security wins over availability.
- The gate also reads the JWT LiveKit will authenticate with (the `Authorization` header, else the single `access_token` query value) and refuses the upgrade unless `sub` is the credential's peer, `video.room` is the credential's room under `LIVEKIT_ROOM_PREFIX`, and `nbf` is not older than the credential. It does not verify the JWT signature; LiveKit does. Tokens LiveKit refreshes for a connected participant carry a later `nbf` and keep passing.

## Revocation

1. Leave, kick and ban increment the room principal epoch and revoke the matching gate credentials; a server mute revokes the principal's gate credentials too.
2. Only after that PostgreSQL transaction commits does the API remove the participant from LiveKit and report success.
3. If the database write fails, the operation fails instead of pretending the boundary holds.

A server mute revokes per principal, not per JWT: the muted account's next signal resume in that room is refused, and the client reconnects with a fresh admission that the durable mute row keeps microphone-free. That costs a short audible drop instead of a seamless resume.

## Identity

- Accounts are keyed by account id.
- Guests are keyed by the server-issued `room_peer_identities.id`, scoped to the room.
- IP is a ban signal only, never a principal, so banning one guest does not ban an account behind the same NAT.

## Configuration

- `LIVEKIT_INTERNAL_URL`: an internal LiveKit URL reachable only by backend services (production compose pins `ws://livekit:7880`).
- `LIVEKIT_GATE_PUBLIC_URL`: `wss://<livekit-domain>`.
- `LIVEKIT_GATE_SECRET`: at least 32 characters, distinct from `LIVEKIT_API_SECRET`.
- `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`: JWT minting and `RemoveParticipant`.
- `LIVEKIT_TOKEN_TTL_SECONDS` (`600`) for the JWT and `LIVEKIT_GATE_CREDENTIAL_TTL_SECONDS` (`21600`) for the gate credential, which is revocable server-side and reused by signal resumes.

## Validation

CI runs the boundary proof on every push (job "G05 strict LiveKit gate proof"):

```sh
G05_SELECTED_MECHANISM=external-auth-gate node scripts/lkv/run-strict-boundary-proof.mts --json --fail-on-blocked
```

## Managed desktop microphone experiment

The existing gate and PostgreSQL support a separately enabled desktop microphone owner. Set `NATIVE_VOICE_OWNER_V2=1` on the API and `VOICE_ROOM_NATIVE_OWNER_V2=1` at Windows desktop build time. The API requires receive stage, an explicit on preference, spare capacity, a fresh room and compatible main seats.

A managed browser or native microphone joins read-only with a unique SFU identity and single-use signaling admission. The API enables microphone publication only after observing that participant and confirming the predecessor was removed. A failed transfer can be retried with the same operation ID. A reconnect uses a fresh lease. A personal return to canonical microphone, camera and screen retires only that seat. Other eligible seats retain their active tracks. Mixed-version entry drains all managed participants and then returns the room to canonical audio. Disabling the feature also permits an authenticated returning client to recover canonical publication after verified retirement. An unavailable original SFU can delay that recovery. No new server or SFU process is required for deployment.

### Encrypted private calls

The separate `NATIVE_VOICE_PRIVATE_CALL_V1=1` API flag requires receive stage and a desktop client that explicitly requests native voice on the private bootstrap. Each Windows native participant may join a new two-party call before its own first ordinary media grant. Both users must already occupy their authenticated realtime call seats. The private credential carries a read-only bootstrap and permits one signaling upgrade. Activation grants microphone only on the observed participant SID. The clients independently complete the end-to-end key agreement before publishing audio. A browser fallback rotates the local API and SFU seat together after verified retirement, then performs the existing encrypted call handshake on the same call ID. An existing encrypted browser recipient can remain connected. A native recipient whose signed remote identity changes retires its own generation and returns through a fresh encrypted browser seat.

### Browser media alongside a native microphone

In private calls, `NATIVE_VOICE_PRIVATE_CALL_V1=1` and `NATIVE_VOICE_MIXED_V1=1` enable separate encrypted companions when both active native owners advertise `mixed: 1` at bootstrap. An authenticated request under `/api/call-rings/:callId/native-voice/media` binds both owners, a one-shot child identity, and an immutable camera/screen source set. Screen audio requires screen video and an empty set is receive-only. The first grant is read-only and the API verifies the participant SID before enabling publication. The browser companion uses the private call's end-to-end encryption and obtains the current remote alias and authorized sources from `/media/mapping`, bound to both generations. Renewals expire after 60 seconds. Retiring either owner revokes both companions before permitting browser rotation. An incompatible peer can continue with the existing encrypted browser fallback.

`NATIVE_VOICE_MIXED_V1=1` enables an additional main-room capability on an eligible native microphone owner. Each seated client must advertise both `nativeVoiceOwnerV2` and `nativeVoiceMixedV1`. The personalized snapshot advertises `nativeVoice.mixedV1`. An active native microphone owner can reserve one browser companion via `/api/native-voice/owner/media` with its authenticated seat, parent lease, an operation UUID and an immutable source list. An empty list grants viewing only. Camera and screen rights require the usual realtime media budget grant. Screen audio also requires screen video.

The gate forwards the signed read-only bootstrap once. Activation verifies the observed participant SID before enabling precisely the requested sources. All companions can subscribe. Their permissions exclude microphone, metadata updates and data publication. The full `room.media_owners.updated` mapping binds the companion identity and its sources to the same API peer as the native microphone. Renewing a child requires its owner to remain active. To change the source set, retire the child by its ID, then reserve a new child with a fresh operation. Reachable SFU confirmation is required before replacing a live child or returning the parent to canonical publication. An owner-V2 receiver without mixed support drains only media companions before joining and disables that capability for the room. Migration conservatively marks existing rooms ineligible. A credential writer from an older release cannot add an incompatible subscriber while a mixed child remains live. An older receiver follows the existing full canonical downgrade.

### Experimental native video in ordinary rooms

The API experiment requires `NATIVE_VOICE_EXPERIMENTAL_RAW_VIDEO=1` in addition to the opt-in native owner and mixed-media setup. The Windows x64 desktop build requires `VOICE_ROOM_EXPERIMENTAL_RAW_VIDEO=1` and `VOICE_ROOM_BUILD_MF_VIDEO=1`. The latter builds the helper with `windows-mf-video`. The helper checks H.264 hardware availability during probing and when joining. Each seated client must advertise H.264 receive support. An incompatible join retires the affected publishing owners so they can return to browser publication.

The existing camera action and desktop picker authorize capture. One local video source at a time can publish through the native microphone participant. The experiment uses H.264 simulcast for the 960×540 camera and the 720p30 or 1080p30 screen profiles. Only video-only screen shares with supported frame sizes and pixel formats use the experiment. Chromium continues to render remote video and handles combinations that require screen audio, another local video source, different profiles, or codecs such as the usual VP8 backup. The desktop launcher flag opts into H.264-only publication for supported receivers. Encrypted private calls use their existing paths.

`/api/native-voice/owner/raw-video` binds source permissions to the authenticated realtime seat and the active owner SID, and checks the existing realtime media budget. Its revisioned mapping authorizes the receiver to display those sources from the owner identity. Removing video returns the owner's grant to microphone only. An unresolved permission change retires the owner's identity before browser recovery.

Apply the owner video mapping migration before starting the API. Disable the experiment and wait for owner video leases to retire before rolling that migration back.
