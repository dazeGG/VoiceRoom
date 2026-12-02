# VoiceRoom performance

How to tell what a call join and a page really cost, on a test stand and for real
people. The number that matters most is the time from a click to hearing the room.

## What a join costs

A join is mostly round trips, so it costs the most where the line is longest. Round
trip to the St Petersburg server, measured from public probes on 2026-11-05: Moscow
11 ms, Yekaterinburg 30-50 ms, Novosibirsk 55-85 ms, Irkutsk 75 ms, Khabarovsk 106 ms,
Vladivostok 115 ms, Yuzhno-Sakhalinsk 140 ms.

What is left of a join, in round trips, and why it is not less:

| Stage | Round trips | Why |
| --- | --- | --- |
| Room check | 1 | Runs beside the microphone; skipped for 30 s after the room page made it |
| Token | 1 | Plus the server's own checks |
| Signal connection | 3 | TCP, TLS and the WebSocket upgrade. Moving it to the main domain did not help on the stand |
| Peer connection | about 3 | Join answer, then ICE and DTLS |
| Publishing the microphone | about 2 | No longer holds up hearing the others |

## Real joins

Each stay keeps `voice_sessions.join_timing`: milliseconds since the join started, as
the client measured them, on its real microphone and line. Where people are is not
kept, so joins are grouped by the round trip of the same stay:

```sql
WITH stays AS (
  SELECT s.join_timing, sum(m.rtt_ms_sum) / nullif(sum(m.rtt_polls), 0) AS rtt
  FROM voice_sessions s JOIN voice_session_samples m ON m.stay_id = s.id
  WHERE s.join_timing IS NOT NULL AND s.joined_at > now() - interval '30 days'
  GROUP BY s.id, s.join_timing
)
SELECT CASE WHEN rtt < 30 THEN '1: under 30 ms' WHEN rtt < 80 THEN '2: 30-80 ms' ELSE '3: over 80 ms' END AS line,
  count(*) AS joins,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (join_timing->>'totalMs')::int) AS total_p50,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY (join_timing->>'totalMs')::int) AS total_p95,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (join_timing->>'microphoneMs')::int) AS microphone_p50
FROM stays WHERE rtt IS NOT NULL GROUP BY 1 ORDER BY 1;
```

`join_timing` goes with the room's history after `VOICE_HISTORY_KEEP_DAYS`, as the
stay's minutes do, and with the row when an account is deleted.

### Desktop memory during a call

Desktop 1.9.0 and newer shells include an optional `memory` snapshot in
`room.voice.report`. It carries `totalMb` and, when available, `byType` with
working-set MB by Electron process type. The API accumulates memory separately for
each voice minute and writes it when the stay ends:

- `memory_total_mb_sum` and `memory_polls` give the minute's average.
- `memory_total_mb_max` gives its highest poll.
- `memory_by_type` holds `{mbSum, mbMax, polls}` for each observed process type.
  Each type counts only the polls that measured it.

Browsers, older shells and historical rows have null memory fields. MB here and
in the following histograms means 1024 KB. The total includes only the Electron
processes that the shell measures. The watchdog uses a 4096 MB threshold.

### Manual rollback of desktop memory columns

Roll out the API and `20261201150000_keep_voice_memory_telemetry` before the Web
release. This additive migration allows the previous API to keep writing samples.
For a schema rollback, drain active stays and stop all API instances that write
the new columns. Roll back this migration in a non-production environment when
it is at the head. This drops the four memory columns and keeps the stays and
all other sample fields. Production uses the existing database backup and restore
procedure because the migration CLI disables down migrations there.

### Manual rollback of voice load telemetry

Drain active voice stays, then stop every API instance running the version that
writes the new voice load telemetry. With
`20261123120000_keep_voice_load_telemetry` at the head, run
`npm --workspace @voiceroom/api run db:rollback` against the target database.
Start the previous API version after the rollback succeeds. The migration CLI
disables down migrations in production. The deploy script takes a database dump
that can be used to restore the previous schema.

The rollback permanently deletes `relief` events from `voice_call_events`, window
state counts and audio playout measurements from `voice_session_samples`, and
desktop shell versions from `voice_sessions`. Legacy call events, stay rows and
other sample data are retained.

## The join bench

`scripts/voice-bench/join-bench.mts` times every stage of a join in a real browser
without changing the app, so it measures any build. A second bot stays in the room,
so "first sound" means a subscription really happened. Its microphone is Chromium's
fake device, which opens at once; a real one takes longer, which only `join_timing`
shows.

To compare builds on a far line, run a production-like stack locally and put the
browser in a container of its own, its line shaped by a sidecar:

```sh
docker run -d --name bench --network <stack network> -v "$PWD:/repo:ro" \
  mcr.microsoft.com/playwright:v1.61.1-noble sleep 7200
docker run -d --name bench-tc --net container:bench --cap-add NET_ADMIN alpine:3.20 sleep 7200
docker exec bench-tc sh -c 'apk add -q iproute2 && tc qdisc add dev eth0 root netem delay 115ms'
docker exec -e BASE_URL=https://voiceroom.internal -e TRUST_SPKI=<certificate key hashes> \
  bench node /repo/scripts/voice-bench/join-bench.mts <roomId>
```

A `*.internal` domain gets a certificate from Caddy's own CA. Chromium does not cache
over a certificate error, so `TRUST_SPKI` trusts it by key instead; without it every
run measures an empty cache. `FLOW=account` measures a signed-in user entering from
the lobby. `CPU_SLOWDOWN=4` stands in for a weak phone.

Pointed at a live site, the bench joins a real room as two guests that other people
will see and that are written to its database.

## Slow queries and requests

Postgres logs each statement slower than `POSTGRES_LOG_SLOWER_THAN_MS` (250 by
default), without the values bound to it: `docker compose logs postgres`. For totals,
once per database:

```sh
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"'
```

```sql
SELECT calls, round(mean_exec_time) AS mean_ms, round(total_exec_time) AS total_ms, left(query, 100) AS query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;
```

`/api/metrics` has `voice_room_api_http_latency_seconds` (a histogram by method and
route) and `voice_room_web_vital` (what browsers measured of the pages they opened,
in milliseconds, CLS in thousandths). These histograms start over when the API restarts.

The full-stack Compose deployment enables LiveKit forwarding latency on its own
Prometheus endpoint. `livekit_forward_latency_ns_bucket` counts forwarding samples
by latency in nanoseconds. For a one-minute percentile, scrape every 15 seconds
and apply `histogram_quantile` to the one-minute rates of the buckets. The
`livekit_forward_latency` gauge reports a rolling one-minute p90 in nanoseconds
and updates every 15 seconds by default. These metrics cover transit inside the
SFU and require active media forwarding to produce samples.

Voice joins also send a best-effort `voice join outcome` client-log event on success,
failure or cancellation. Its elapsed time covers the whole attempt; the stage is
the last completed milestone, not a request duration. This requires client-log
intake to be enabled and reachable. Offline attempts, a closed page, or a full
100-outcome pending queue can lose events; queue overflow is counted in the next
delivered report. These events are separate from completed voice sessions.
Delivered events survive production container replacement through the persistent
host journal described in [`LOGGING.md`](./LOGGING.md#storage-across-deployments).
For guests, `roomId` and `reportedGuestId` provide untrusted correlation hints to
the existing voice history; the page's `clientSessionId` links related reports.
Persistence does not recover batches the client never delivered.

## Desktop startup and memory histograms

The Desktop renderer posts to `/api/client-desktop-telemetry`. The route shares
Web Vitals' IP rate budget and origin checks and accepts guest traffic.

- `voice_room_desktop_startup_ms{mark,platform}` records elapsed milliseconds
  from Electron process start. Marks are `appReadyMs`, `mainWindowCreatedMs`,
  `mainWindowReadyToShowMs` and `appDidFinishLoadMs`. The main window reports
  once per page session, including across web reloads, after all marks arrive
  or after 10 seconds. The histogram contains only available marks.
- `voice_room_desktop_memory_mb{scope,platform,state,in_call}` samples the
  Electron working set every 30 minutes while the renderer can run, including
  in the tray. `scope` is `total` or one of the nine Electron process types.
  `state` is `visible` or `hidden` (includes covered windows) and `in_call`
  is `true` or `false`. A suspended machine or delayed renderer timer delays
  the sample. The next interval starts when that sample completes.

Both metrics use the platform labels `win32`, `darwin`, `linux` or `unknown`.
The label values come from fixed lists, and the histograms reset when the
API restarts. Memory buckets include 4096 and 8192 MB, with larger samples
counted in the `+Inf` bucket. Use a longer lookback for the sparse samples. For
example, total memory p95 outside calls, by platform and window state:

```promql
histogram_quantile(0.95, sum by (le, platform, state) (
  rate(voice_room_desktop_memory_mb_bucket{scope="total",in_call="false"}[24h])
))
```

For p50, use `0.5`. For startup percentiles, use
`voice_room_desktop_startup_ms_bucket` and group by `le, mark, platform`.

## Check the whole service, not only video

Keep these workloads separate when measuring a change:

| Workload | What to measure or preserve |
| --- | --- |
| Lobby and idle/hidden app | CPU time, memory growth, timers and network requests after leaving a room |
| Voice without video | RNNoise/browser/off with the same input; capture continuity, mute/resume and push-to-talk latency |
| Chat | Open/reopen, live add/edit/delete while history loads, older pages and reconnect resync; no lost or resurrected messages |
| Reconnect and room changes | A delayed response from the previous session cannot update the new session; slow periodic work does not pile up |
| Server and workers | Route latency distribution, errors, event-loop delay, DB waits, eligible queue age and recovery after dependency failures |

Compare foreground and hidden states and repeat with a long conversation. A
synthetic video benchmark says nothing about microphone DSP or the cost of a
large chat DOM. A simulated CPU slowdown is useful, but does not replace a
representative low-end physical device. Network delay, burst loss and reconnects
need their own runs; lower CPU alone is not proof that users hear better audio.

The persisted `system_snapshots` rows are minute-level observations. Their
weighted HTTP average includes service requests; a percentile of those averages
is not request p95. Use the API's route histograms for request tails and retain
the sample count and process-start/reset boundary. Host CPU may include other
services. PostgreSQL cumulative transaction counters likewise need a time delta,
not comparison with the number of current users.

Inspect worker job kind and attachment state before treating old rows as a
user-visible backlog: cleanup bookkeeping for already-deleted media is not a
pending upload. A responding health/metrics endpoint does not alone prove that
every queue is making progress. Production inspection should remain bounded and
read-only; run artificial overload and fault injection on an isolated stand.

## Screen relief under sustained call strain

The existing call-strain detector, not a fixed app-CPU percentage, requests a
15 FPS capture limit for the rest of the call. This reduces the default 30 FPS
workload; an already selected 5 or 15 FPS profile stays unchanged. The chosen
profile, content hint, resolution constraints and audio tracks are retained.
Publishing a new screen or republishing it reapplies relief after publication;
this does not guarantee the very first frame is limited.

Desktop relief uses the existing acknowledged native capture-profile bridge.
Refusal falls back to browser constraints and is logged, not treated as proof of
actual work reduction. Native `source-60` is an explicit exception: changing its
profile to `source-15` would raise the helper's size ceiling from 1440p to 4K.
It therefore gets only the best-effort browser fallback until the desktop bridge
supports a genuinely FPS-only update. No CPU-pressure or network-classification
thresholds change with this limiter.

Run the bounded, isolated measurement when no builds or tests are competing:

```powershell
$env:RESULTS = '.omx/logs/screen-relief-abba.json'
node scripts/voice-bench/screen-relief-bench.mts
Remove-Item Env:RESULTS
```

It uses a synthetic camera at 720p/30, oscillator audio and a local peer pair,
never a real microphone, screen, account or production room. Four ABBA phases
invoke the real relief function on a flowing track and measure capture, encode
and rendered FPS, resolution, received audio, encoder cost and browser-process
CPU. Raw failed phases are retained too. Missing measurements are inconclusive,
not zero. Use a new output path for each run.

The work/voice gate requires 25–35 FPS before relief and 12–17 afterwards, with
unchanged 720p, track identity and codec, and positive received audio without
concealment. The separate CPU gate requires both relieved repetitions to be at
least 10% below both baselines with the same encoder and stable process counters.
CPU is milliseconds per wall second across browser processes, including sender
and receiver, not the app's percentage of the whole machine. This stand does not
prove native-helper savings, microphone DSP cost, low-end physical hardware,
Internet resilience or the cause of a particular user's high CPU.
