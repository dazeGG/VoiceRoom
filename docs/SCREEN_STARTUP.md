# Screen streaming quality and diagnostics

Run `node scripts/voice-bench/screen-startup-bench.mts` against a **disposable local LiveKit server** on `ws://127.0.0.1:17880` (development key `devkey`, secret `secret`). The script refuses non-loopback endpoints. It creates and deletes only its own uniquely named room, opens isolated headless Chromium pages, and uses a synthetic moving/text canvas: no real microphone, screen, account or production connection.

The temporary Vite server imports the application's current `getScreenPublishVideoOptions(getScreenProfileForMode('games'))`; encoding settings are not copied into the harness. A synthetic audio track is published first, exercising a pre-existing voice connection. The cases are a late viewer of a new share, resubscription after a seven-second pause, and a new share on the same connection.

Each case collects sender/receiver samples once per second for 15 seconds: encoded/decoded/rendered FPS, playback drops, dimensions, bitrate, bandwidth estimate, and encoder limitation. A fixed text/fine-line region is compared against the publisher's exact canvas pixels using RGB MAE and PSNR; the region does not move, so differing frame times do not masquerade as blur. Lower MAE/higher PSNR is better. A null PSNR together with zero MAE denotes an exact match. These visual measurements have no universal pass threshold: compare initial samples with that run's later steady samples.

**FEATURE BRANCH / NOT YET IN DEVELOP OR PRODUCTION:** Passing the **resolution/FPS gate** requires three consecutive observations of at least 1280×720 and 27 rendered FPS, with the first qualifying observation within five seconds. Missing measurements, a changed RTP stream, and gaps between samples break the sequence. An incomplete sequence is inconclusive, not a pass. The process exits nonzero if any case does not pass. Sanitized signaling summaries record timing, video-section directions, codec mappings, track IDs, startup-bitrate hints and sender encodings; raw SDP, ICE credentials and candidate addresses are not retained.

Options: `SCREEN_BENCH_URL`, `SCREEN_BENCH_KEY`, `SCREEN_BENCH_SECRET`, `SCREEN_BENCH_SECONDS` (5–600), `SCREEN_BENCH_BASELINE=1` (omit the startup repair for an A/B comparison), `SCREEN_BENCH_VARIANT` (below), `SCREEN_BENCH_ISOLATED_LOOPBACK` (below), and `RESULTS` (JSON output path, defaults to the OS temporary directory). Browser/room/server cleanup runs on failure too; the external SFU is not started or stopped by the script. Run baseline and repaired cases sequentially on an otherwise idle machine; concurrent builds/tests contaminate FPS measurements.

This is a repeatable local baseline, **not proof of Internet or desktop-game performance**. Inspect the recorded encoder implementation and compare received/rendered FPS; headless software encoding may itself be limited. Full resolution and FPS also do not prove visual fidelity: a blurry 720p frame still has 720 pixels of height. Do not claim that a real incident is fixed from this benchmark alone.

## Isolated encoding experiments

`SCREEN_BENCH_VARIANT` changes only the benchmark publication, never application settings or production defaults:

| Variant | Difference from the application's current games profile |
| --- | --- |
| `default` (also when unset) | None; currently H264 when supported, primary + low simulcast layer, `maintain-resolution` |
| `single-layer` | Disable simulcast and remove the extra layer; keep codec, bitrate ceiling, frame-rate ceiling, backup codec and degradation preference |
| `motion-framerate` | Change only degradation preference to `maintain-framerate`; preserve layers and bitrate ceilings |

Unknown values fail before creating a browser or room. Every run draws the same moving scene from frame zero. Do not combine a variant with `SCREEN_BENCH_BASELINE=1` when testing encoder layers: keep the startup repair constant. Run sequentially, repeat in reversed order, and keep the machine and background workload comparable. For example, with the disposable SFU already running, in PowerShell:

```powershell
$env:SCREEN_BENCH_SECONDS = '130'
$env:SCREEN_BENCH_BASELINE = '0'
$env:SCREEN_BENCH_LOW_VIEWER = '1'
foreach ($variant in @('default', 'single-layer', 'motion-framerate')) {
  $env:SCREEN_BENCH_VARIANT = $variant
  $env:RESULTS = Join-Path $env:TEMP "screen-encoding-$variant.json"
  node scripts/voice-bench/screen-startup-bench.mts
  # Nonzero is a measured gate failure; inspect its JSON before choosing a default.
}
Remove-Item Env:SCREEN_BENCH_VARIANT, Env:SCREEN_BENCH_SECONDS, Env:SCREEN_BENCH_BASELINE, Env:SCREEN_BENCH_LOW_VIEWER, Env:RESULTS
```

JSON records the requested variant and publication options, actual RTP layers (individual encoded/sent FPS, dimensions, codec and encoder), and actual sender encoding parameters in `signaling`. **Verify those observations before calling a result a one-versus-two H264 encoder comparison**: a requested layer can be inactive under dynacast, a browser may choose another codec, and headless Chromium does not reproduce the desktop GPU encoder. Do not sum layer FPS as if it were displayed FPS. `VOICE_ROOM_WEBRTC_HW_ENCODER=0` in the desktop application only removes its overrides; it is not a forced software-encoding mode and this harness does not change that desktop setting.

**FEATURE BRANCH / NOT YET IN DEVELOP OR PRODUCTION:** At 126 seconds or more the benchmark selects startup-and-sustained mode; shorter runs are startup-only and cannot prove two-minute stability. All three expected named cases must pass. Sustained assessment uses actual rendered FPS and resolution for every sample after 5000 ms, requires at least 120000 ms observed first-to-last span, continuity with the prior sample, and gaps no greater than 1800 ms. Missing playback, changed streams or nonmonotonic times are inconclusive; a later collapse is not hidden by a good suffix. Use 130 seconds to allow sampling overhead, not as proof by itself. Decoded and send FPS remain diagnostics. These sampled gates do not establish every-frame cadence, capture-to-render latency, game impact or actual monitor presentation.

Set `SCREEN_BENCH_LOW_VIEWER=1` to add a second viewer requesting the low layer, preventing the comparison from relying only on a high-quality viewer that lets dynacast deactivate the low encoder. Keep this option identical across variants. The JSON includes `lowViewerEnabled` and separate `lowReceiver` samples to verify its actual resolution/FPS. Unset remains the original one-viewer benchmark.

Use 120–600 seconds per case for multi-minute observations. The native desktop capture path, actual game/GPU contention, capture-to-render latency and Internet adaptation need a separate real-game measurement before changing production defaults.

## Startup repair and maintenance

With `livekit-client` 2.22.4 and LiveKit 1.13.2, the games profile puts `x-google-start-bitrate=5850` in the **local offer**. In Chromium 149 the hint was attached to H264 payload 103, whereas the SFU accepted H264 payload 109 without the hint. Starting video after audio then reproduced an approximately 0.4 Mbps bandwidth estimate, low FPS and a 960×540 layer even on loopback. The default profile is still 720p/30 FPS, with 5 Mbps primary and 1.5 Mbps low-layer maxima; raising those maxima does not repair the missing hint.

`screen-start-bitrate.ts` copies the SDK's own initial estimate to the **accepted remote answer** for the published screen's MID and codec family. The wrapper is local to that publisher transport, installed before screen publication, and removes itself after the first accepted patched answer. Bundled placeholders keep matching payload parameters. It does not change audio, codec profiles, min/max bitrate, congestion control, dynacast or degradation preference. Unsupported munging falls back to the original answer; reconnect creates a new transport/seed. A camera-first connection without a fresh screen hint is left alone.

This intentionally uses the typed internal `Room.engine.pcManager.publisher` boundary: LiveKit has no public SDP transform hook. Re-run the A/B harness and unit tests on SDK upgrades, and remove the shim when upstream applies the screen estimate to the accepted remote codec. No dependency files or browser prototypes are patched in the application. The benchmark's PeerConnection wrapper only records sanitized signaling.

### Local A/B evidence (2026-11-06)

Sequential Chromium 149 runs against LiveKit 1.13.2, with the same synthetic 720p/30 scene:

| Observation | Baseline | Repaired |
| --- | --- | --- |
| First share, three consecutive 720p / ≥27 FPS samples | Not reached in 15 s | Began at 2.038 s, confirmed at 4.068 s |
| Resume after a seven-second subscription pause | Began at 4.054 s | Began at 2.032 s |
| Republish on the same connection | Began at 9.142 s | Began at 2.020 s |
| First received frame's dimensions | 960×540 | 1280×720 |
| First static-region RGB MAE (lower is better) | 18.26 | 2.08 |
| First static-region PSNR | 18.01 dB | 37.16 dB |

Times are relative to opening/resuming the viewer, not the capture picker. The initial case deliberately waits three seconds after publication before subscribing. These are observations, not an SLA: an earlier repaired run's republish took 6.075 s to satisfy the strict three-sample FPS gate (already 720p, encoder limitation `none`). No WAN shaping, hardware game capture or camera-first startup was validated here. Raw JSON stays outside the repository in the OS temporary directory (`voiceroom-screen-startup-baseline-final.json` and `voiceroom-screen-startup-fixed-final.json`).

## Production diagnostics

Sender publication and visible remote-stage startup are sampled once per second for at most 30 seconds, and the window ends in one summary record (below). The selected RTP layer is the largest reported resolution, **not aggregate simulcast FPS**, so an inactive high layer can report zero while a lower layer is active. Late viewers can start a new sender window; leaving viewers do not. Stop, unmount or a hidden stage ends the observation, and a read that resolves afterwards cannot revive it. Missing values stay `null` and a measured zero stays zero.

The window does not log each sample, the capture-pipeline counters, or start and end markers. When it ends (`complete` at 30 seconds, or `stopped` earlier) it writes one `screen startup summary` in `room:screen-startup` and reports it (`screen startup diagnostics`). The record stays within the 18-key intake limit. Shared keys: `probeId`, `trackId`, `direction`, `profileId`, `reason`, `elapsedMs`, `samples`, `errors`, `firstFrameMs`, `stableMs`, `minFpsAfterStable`, `medianFps`, `maxHeight`, `codec`. A sender adds `limitation`, `encoder`, `backend` and `maxGapMs` (18 keys). A viewer adds `fpsSource`, `freezes` and `lost` instead (17 keys). `backend` is the pipeline backend (`wgc` or `dxgi`) and is `null` when the desktop reports no pipeline; `maxGapMs` is the largest pipeline gap in the window, also `null` without a pipeline.

The main frame rate is the sent rate for a sender. For a viewer it is the rendered rate, read from the video element's playback counter, and `fpsSource` says `rendered`. When that counter has not counted a single frame during the whole observation, the viewer is measured by the decoded rate instead and `fpsSource` says `decoded`: Firefox reports zero playback frames for a playing MediaStream video, and production viewers there showed 0 rendered FPS while decoding 21–30 FPS. Once the counter has counted a frame, a stage that decodes but does not paint reads as zero. The rendered rate needs two samples, so a viewer's first sample has none.

`firstFrameMs` is the elapsed time of the first sample whose main frame rate is above zero. `stableMs` is the elapsed time of the first sample in the first run of three consecutive samples whose main frame rate is at least 27 and whose height equals the largest height seen in the window; it is `null` when that run never happens. Samples are consecutive only when they are at most 1.5 seconds apart, so a failed read breaks the run. A later taller frame therefore keeps an earlier 720p run from counting as stable. `minFpsAfterStable` is the lowest main frame rate at or after `stableMs`, or `null` when the window never became stable. `limitation` is the sender's most frequent `qualityLimitationReason` other than `none`, or `none` when no other reason was seen. `codec`, `encoder` and `backend` are the last non-null value in the window. Medians ignore missing frame rates. `samples` counts successful reads, including ones with missing numbers. `errors` counts failed reads and never contains the exception text. Of the desktop's capture report the observers read only delivered and backpressure-dropped frame counts, the backend and the capture gap; session and restart identity are not read.

The record uses the existing throttled client-log intake, not a new endpoint, and contains no SDP, credentials, addresses, room or account ids, or captured pixels. Intake may be disabled or unavailable, so production confirmation still needs a fresh real game share with a sender summary and a viewer summary.

For a controlled native-versus-Chromium comparison, use the same owned moving window and hardware, with native enabled versus `VOICE_ROOM_NATIVE_CAPTURE=0`, repeat in reverse order, and record actual backend and load. The existing own-window smoke updates every 50 ms and tests lifecycle only; it is not a 30 FPS gate. Monitor DXGI versus window WGC is not a same-source backend comparison.

### Sustained summaries

The 30-second window hides late drops. A separate observer samples every two seconds for the whole publication and keeps one-minute buckets, for at most 120 minutes. It logs a `screen sustained summary` only for a degraded minute: `lowSamples` above zero (main frame rate below 15), a sender minute whose `backpressure` is above zero, or a viewer minute whose `freezes` are above zero. At most 10 of those minute records are logged per publication. Further degraded minutes still count, they just are not logged one by one. The minute record is at most 18 keys: `probeId`, `trackId`, `direction`, `elapsedMs`, `samples`, `errors`, `minFps`, `medianFps`, `lowSamples`, `avgBitrate`, `minHeight`. A sender adds `minCaptureFps`, `minEncodedFps`, `maxGapMs` (from the pipeline, only on desktops that report it) and `backpressure`. A viewer adds `freezes`, `lost` and `fpsSource` (the source as described above, at the time of the record).

Every 15 minutes the observer logs a running `screen sustained total` with `final: false`, so a share whose page closes without a clean stop still leaves a record; take the last total of a `probeId`. On stop, and when the 120-minute cap ends sampling, it always logs one with `final: true`. Keys: `probeId`, `trackId`, `direction`, `final`, `elapsedMs`, `minutes`, `degradedMinutes`, `samples`, `errors`, `minFps`, `medianFps`, `lowSamples`, `avgBitrate`, `minHeight`. A sender adds `maxGapMs` and `backpressure` (16 keys); a viewer adds `fpsSource`, `freezes` and `lost` (17 keys). A quiet publication therefore logs only its totals. `degradedMinutes` includes minutes past the 10-record cap. `minutes` counts buckets that had a sample or an error, including the partial bucket closed on stop.

Client logs are reported (`screen sustained diagnostics`) when a degraded minute or a running total is logged, and once on stop. A new viewer does not restart this observer; it ends with the publication or when the stage closes. It never changes a track, an encoding or a subscription. Exceptions are only counted in `errors`. For a sender `minFps` is the sent frame rate, for a viewer the main frame rate named by `fpsSource`. Missing data stays `null`. Minima and medians ignore missing values, `samples` includes them, and `lowSamples` means below 15 FPS, not below 27. A sender observer can run without viewers; dynacast yielding zero sent FPS then does not prove bad playback.

## Released state and compatibility (as of 2026-11-09)

Web 2.12.15 and desktop 1.4.12 were published on November 8. The released work includes phase-preserving native pacing (55% early window and 45% minimum gap), acquisition/Map/write/pause telemetry and sustained summaries. Simulcast, codec preference and `maintain-resolution` policy remain unchanged. Desktop and web are separate releases: a website update does not deliver a native helper, and older clients need not have updated. No shared-texture bridge has been implemented. Release state is not proof of a controlled real-game improvement.

The native path is WGC/DXGI texture → GPU conversion → staging/CPU readback → stdout pipe → utility relay → structured clone → renderer `VideoFrame` → track generator → WebRTC. Copies exist, but do not establish the bottleneck of any session. The queue is bounded to two in-flight frames; do not presume an unbounded backlog. Native `framesReceived` is measured after delivery to the renderer, not at WGC/DXGI input. `qualityLimitationReason=none` does not rule out CPU/GPU stalls; available bandwidth is a WebRTC estimate, not measured physical capacity.

## Dated production findings, not controlled experiments

The November findings below come from the per-sample, `screen capture pipeline` and per-minute records that were replaced by the summaries above on 2026-11-23; their fields (acquired, written, Map and write timing) are no longer logged.

- **November 7–8:** one MediaFoundation observation had capture around 19 FPS and sent around 6; other OpenH264 observations also showed low FPS, including native capture around 20–24 and later 3–7 FPS. A separate brief startup divergence was approximately 27 capture → 4 encoded FPS. These are different scenes/devices, not proof of a single encoder or capture cause. Scene motion was unknown; low FPS on static content alone is not a defect.
- **November 9:** a 20:29 UTC dump contained 2,076 unique events, 60 startup windows (23 sender, 37 receiver; 42 complete), 158 pipeline records in 11 sender windows, and 396 sustained summaries across 20 publications, not 20 people. All reported pipeline windows used DXGI; this is not a backend comparison.
- At 16:41 Moscow time, a 1080p30 sender and receiver ran over two minutes near 30 FPS, with zero reported freezes or lost packets; this was not controlled before/after evidence. At 18:04, an interval had average Map up to 27.49 ms, peak 77.86 ms, ten backpressure drops and about 549 ms commanded relay pause at startup; sent median was 27.8 FPS. This identifies a candidate for controlled measurement, not a universal readback bottleneck.
- At 21:22, an interval showed zero acquired/written/skipped frames and a 2.967 s acquisition gap, followed by a 4.532 s gap with max Map 6.21 ms and max write 4.1 ms; a paired ~53 s viewer reported median rendered 6 FPS and 24 freezes. Source inactivity versus an unmeasured capture-loop stall is unresolved. At 21:30, gaps of 2.44–4.23 s coincided with a roughly 32-minute viewer observer reporting 514 freezes and 63 lost packets, with minute medians varying from 0 to 30 FPS. Do not count overlapping observers as distinct people.

Log flush can lag by up to five minutes; `probeId` encodes the start in base 36. Client clocks are not synchronized: do not compute end-to-end latency from absolute sender/receiver timestamps. Missing samples are not zero, and a partial observer is not a full-duration measurement. The local encoding A/B and controlled real-game comparisons remain unproven; failed benchmark attempts with `cases: []` are not performance results.

## Next experiments and acceptance gates (proposed, not an SLA)

1. On the same hardware, load and continually moving game scene, compare DXGI with an alternative capture backend (including native versus Chromium where available). Test monitor and window separately, and first and late viewer, pause/resume and republish. Confirm the intended desktop helper version. For 720p30, require at least 27 **rendered** FPS within 3–5 seconds and sustained for at least two minutes; measure cadence, frame age/queue, freezes, loss and game FPS impact. Evaluate 1080p separately. A static scene is not an FPS gate. Record repetitions and failures, not just successful startup samples.
2. The summaries cannot distinguish no new source frames from a capture-loop stall. Where that matters, add only bounded, privacy-safe timeout/result and wait/lock/conversion timing instrumentation. Preserve failure evidence and compare capture, write, send and render without assuming a gap identifies DXGI or encoder causation.
3. Run the isolated encoding variants above sequentially and in reverse order with the same low-viewer setting and startup repair. Verify actual layers, codec and encoder, and compare decoded/rendered FPS, bitrate, visual error and weak-receiver/network adaptation before any policy change. `single-layer` and `motion-framerate` are separate experiments; retain resolution priority for text. Do not globally disable hardware acceleration, frame dropping, adaptation or congestion control, or force a higher bitrate floor.
4. Only if controlled load repeatedly establishes material readback cost, benchmark an experimental Electron 44.7.1 native shared texture → `sharedTexture` → renderer `getVideoFrame()` → existing track bridge PoC. Verify process-local handles, synchronization, formats, fallback, lifetime through `allReferencesReleased`, `VideoFrame.close()`/release, and actual copy costs including downstream hidden readback. Do not promise end-to-end zero-copy or replace the WebRTC engine on assumption.

### Disposable local SFU for the isolated A/B

**Loopback topology observation (2026-11-10):** On Docker Desktop for Windows, the published-loopback-port setup below reached signaling but could not establish an ICE connection in this environment. An alternative test used LiveKit 1.13.2 and Chromium 149 in separate task-owned containers sharing a `--network none` namespace, with no published ports and no external ICE servers. Chromium used task-local `--allow-loopback-in-peer-connection` and `--disable-features=WebRtcHideLocalIpsWithMdns`; neither flag changes the application. The default one-viewer run passed all three startup cases and one 130-second-per-case run passed the sampled rendered-FPS/resolution sustained gate, with at least 125 seconds observed per case. The short run does not itself establish stability. The isolated Linux/headless result does not establish Windows desktop capture, game impact, actual display presentation or Internet performance. Prior Docker Desktop failures remain connectivity failures, not FPS measurements.

The recipes below target LiveKit 1.13.11-vr.1. To reproduce the historical run, use the original checkout and lockfile with client 2.22.4, LiveKit 1.13.2 and Chromium 149. The results above apply to that historical run.

`SCREEN_BENCH_ISOLATED_LOOPBACK=1` opts the benchmark browser into exactly those two flags; unset or `0` preserves its normal browser arguments, and any other value is rejected. Use `1` **only** in a disposable, isolated network namespace: disabling mDNS host obfuscation can reveal local addresses to the SFU. The benchmark explicitly uses an empty ICE-server list in either mode. For example, from the repository root in PowerShell, with Docker Desktop running and enough disk for the pinned images and dependencies:

```powershell
$id = [guid]::NewGuid().ToString('N').Substring(0, 12)
$volume = "screen-bench-$id"; $sfu = "screen-bench-sfu-$id"
$prep = "screen-bench-prep-$id"; $startup = "screen-bench-start-$id"; $full = "screen-bench-full-$id"
$image = 'mcr.microsoft.com/playwright:v1.61.1-noble'
try {
  docker volume create --label voiceroom.task=screen-bench $volume
  # A read-only source mount is copied to a disposable volume; npm ci never changes host node_modules or lockfile.
  docker run --rm --label voiceroom.task=screen-bench --mount "type=bind,source=$((Get-Location).Path),target=/src,readonly" --mount "type=volume,source=$volume,target=/work" $image bash -lc 'cd /src && tar --exclude=./.git --exclude=./.omx --exclude=node_modules --exclude=dist -cf - . | tar -xf - -C /work'
  if ($LASTEXITCODE -ne 0) { throw 'Source copy failed' }
  docker run --rm --network none --label voiceroom.task=screen-bench --mount "type=volume,source=$volume,target=/work" node:24.18.0-bookworm-slim sh -c 'mkdir -p /work/.node && cp -a /usr/local/. /work/.node/'
  if ($LASTEXITCODE -ne 0) { throw 'Node copy failed' }
  docker run --name $prep --label voiceroom.task=screen-bench --mount "type=volume,source=$volume,target=/work" $image bash -lc 'export PATH=/work/.node/bin:$PATH; cd /work; npm ci --no-audit --no-fund'
  if ($LASTEXITCODE -ne 0) { throw 'Dependency install failed' }
  docker run -d --name $sfu --label voiceroom.task=screen-bench --network none -e 'LIVEKIT_KEYS=devkey: secret' ghcr.io/dazegg/livekit-server:v1.13.11-vr.1@sha256:637c3df899b897110a93be2fe0eb1efd6dce5c4057cb50ae30fd6613d6277091 --dev --bind 127.0.0.1 --node-ip 127.0.0.1 --udp-port 17882 --rtc.tcp_port 0 --rtc.enable_loopback_candidate
  if ($LASTEXITCODE -ne 0) { throw 'SFU start failed' }
  Start-Sleep -Seconds 3
  foreach ($run in @(@{name=$startup; seconds=15; file='startup'}, @{name=$full; seconds=130; file='full'})) {
    docker run --name $run.name --label voiceroom.task=screen-bench --network "container:$sfu" --mount "type=volume,source=$volume,target=/work" -e SCREEN_BENCH_URL=ws://127.0.0.1:7880 -e SCREEN_BENCH_ISOLATED_LOOPBACK=1 -e SCREEN_BENCH_SECONDS=$run.seconds -e RESULTS=/work/result.json $image bash -lc 'export PATH=/work/.node/bin:$PATH; cd /work; node scripts/voice-bench/screen-startup-bench.mts'
    $exit = $LASTEXITCODE
    docker cp "$($run.name):/work/result.json" "screen-bench-$id-$($run.file).json"
    if ($LASTEXITCODE -ne 0) { throw 'Missing result JSON' }
    $result = Get-Content -Raw "screen-bench-$id-$($run.file).json" | ConvertFrom-Json
    Write-Host "$($run.file) exit=$exit gate=$($result.gate.status) cases=$($result.cases.Count)"
    if ($result.cases.Count -ne 3) { throw 'Incomplete cases: inspect JSON before retrying' }
  }
} finally {
  docker logs $sfu 2>&1 | Out-File "screen-bench-$id-sfu.log"
  docker stop $sfu 2>$null
  docker rm $startup $full $sfu $prep 2>$null
  docker volume rm $volume 2>$null
}
```

The image and lockfile dependencies may need downloading during preparation; measured containers have no network. SFU debug logs can contain ephemeral SDP, ICE credentials and addresses, so keep them private. Preserve failed JSON as well as passing results. The script runs the full measurement if all three startup cases exist, even when their FPS gate fails.

The Windows published-loopback-port recipe below remains unverified for ICE in this environment; successful container startup does not prove ICE connectivity. Use only a disposable loopback server and no production accounts, rooms, microphone or screen. Stop only the container created here. Run without concurrent builds/tests, inspect JSON even on nonzero exit, repeat in reverse order with separate output files, then test `motion-framerate` independently if useful.

```powershell
$container = 'voiceroom-screen-ab-' + (Get-Date -Format 'yyyyMMddHHmmss')
docker run -d --rm --name $container --label voiceroom.task=screen-encoding-ab `
  -p 127.0.0.1:17880:7880 -p 127.0.0.1:17881:17881 -p 127.0.0.1:17882:17882/udp `
  -e 'LIVEKIT_KEYS=devkey: secret' ghcr.io/dazegg/livekit-server:v1.13.11-vr.1@sha256:637c3df899b897110a93be2fe0eb1efd6dce5c4057cb50ae30fd6613d6277091 `
  --dev --bind 0.0.0.0 --node-ip 127.0.0.1 --rtc.tcp_port 17881 `
  --udp-port 17882 --rtc.enable_loopback_candidate
try {
  $env:SCREEN_BENCH_SECONDS = '130'
  $env:SCREEN_BENCH_LOW_VIEWER = '1'
  $env:SCREEN_BENCH_BASELINE = '0'
  foreach ($variant in @('default', 'single-layer')) {
    $env:SCREEN_BENCH_VARIANT = $variant
    $env:RESULTS = Join-Path $env:TEMP "screen-encoding-$variant.json"
    node scripts/voice-bench/screen-startup-bench.mts
  }
} finally {
  docker stop $container
  Remove-Item Env:SCREEN_BENCH_SECONDS, Env:SCREEN_BENCH_LOW_VIEWER, Env:SCREEN_BENCH_BASELINE, Env:SCREEN_BENCH_VARIANT, Env:RESULTS -ErrorAction SilentlyContinue
}
```

## References and limits

- [Discord: How It All Goes Live (2024)](https://discord.com/blog/how-it-all-goes-live-an-overview-of-discords-streaming-technology) motivates examining the whole chain, adaptation and cadence rather than average FPS alone.
- [Discord: Improving Go Live on AMD GPUs (2024)](https://discord.com/blog/from-blocky-to-brilliant-improving-video-quality-on-discord-go-live-on-amd-gpus) describes rate-control, frame-drop and encoder interactions: a hypothesis, not the established cause here.
- [Electron sharedTexture v44.7.1](https://github.com/electron/electron/blob/v44.7.1/docs/api/shared-texture.md) documents the experimental API for the gated PoC.

These sources do not establish Discord's current private pipeline, its exact startup bitrate, or Windows zero-copy based on another platform's results.
