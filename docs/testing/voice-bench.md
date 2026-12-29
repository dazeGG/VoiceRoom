# Voice quality trial tools

`node scripts/voice-bench/trials.mts` prints a randomized synthetic design with clean controls and matched 10% spread and burst loss at continuous, intermittent and sparse packet activity. These are counts, not audio, packet injection, or human ratings. Development and holdout are design labels only: before real evaluation, assign disjoint approved speakers, sessions and device conditions to them and keep the holdout sealed until the policy is fixed. The matrix does not simulate jitter, CPU, output stalls, devices or native paths.

The existing `loss-bench.mts` is an interactive local stack experiment that changes network settings; do not run it on a shared or production stack. It randomizes two clean controls along with loss and jitter unless `ORDER=fixed` is set. It collects separate ordinal intelligibility and interruption answers (1 is best, 3 worst), in addition to the original overall rating. Blank or invalid answers are missing, not negative ratings. Conditions are printed at the end; the results file contains the key throughout, so keep it away from raters until all ratings are complete. Random netem loss is not deterministic evenly spaced loss. Use approved recordings and record speaker, device, session and split separately; the bench does not enforce holdout separation. Never interpret synthetic counts or unfilled responses as human judgments.

`node scripts/voice-bench/tracking-bench.mts` runs synthetic reports through the actual API room tracker, including stay collection. It reports elapsed wall time for 8 peers, 100 rounds and 800 reports. This is a local microbenchmark, not a capacity limit or network test; compare on the same machine and runtime, with warmup and repeated runs for decisions.

Local run on 2026-12-21, Windows, Node 24.18.0: 800 reports in 483.7 ms (one cold run, 8 peers, 100 rounds). This is only a reproducibility reference; no thresholds or human ratings were derived from it.

## Local tracker smoke measurement, 21 December 2026

Median milliseconds for 100 rounds after 10 warm-up rounds, five runs per size, Node 24.18.0. Each participant submits one synthetic report in every round. The default room cap is 12. The baseline uses the same script on the pre-change tracker.

| Peers | Baseline | Integrated tracker |
| --- | ---: | ---: |
| 2 | 12.29 | 8.89 |
| 8 | 250.98 | 237.48 |
| 12 | 1096.38 | 1257.02 |

Concurrent builds and tests affected timing. The 12-peer result merits an isolated rerun before promotion. These are legacy input reports with the shadow observer enabled on the integrated tracker. The run excludes browser polling, optional diagnostics, network, storage and rendering costs. Do not extrapolate it to production capacity.

## Replay bench: known packet patterns against both policies

`scripts/voice-bench/voice-replay.mts` plays speech between two peer connections in headless Chromium through a local UDP relay that drops or delays the speaker's audio RTP by a seeded schedule. It records the listener's playout, samples `getStats`, replays 3 s polls through the client's counter functions and the server's room tracker, and compares both policies with what was missing from the recording. It needs no Docker and no root, and changes nothing in the product.

```sh
node scripts/voice-bench/voice-replay.mts --out <dir> [--speech speech.wav] [--seeds 3] [--parallel 4] [--only clean,hole-1x300]
node scripts/voice-bench/voice-replay.mts --out <dir> --analyze-only
```

Keep `<dir>` outside git (the default is in the temp directory; `outputs/` is ignored). `--only` must include `clean`: clean runs calibrate the hole detector. The full set takes about a minute a run divided by `--parallel`. A loaded computer distorts the jitter buffer; if the clean scenario shows damage, discard the run.

Speech comes from `--speech` (any WAV the browser decodes). Without it the bench asks Windows SAPI, using a Russian voice when one is installed and the default English one otherwise. Do not use recordings of real people without their approval. One local Russian option is [Piper](https://github.com/OHF-Voice/piper1-gpl) with the `ru_RU-irina-medium` voice. Record which voice a result used.

Outputs: `summary.md` (ranges over seeds and six poll phases; the old policy as a whole, without its delay-only warnings, red only, and with the loss reported as the speaker's uplink; the shadow policy; the one-second speech watch, whose warning counts are seconds, not polls), `timelines.md` (second by second, first seed), `results.json`, `runs/` (recordings and raw stats), `source.wav`, `clips/` (one 14 s excerpt per scenario under shuffled names, loudness untouched, for a blind listening test) and `key/clips-key.json`. Keep the key away from raters.

### What a scenario means

- `hole-NxM`: N holes of M ms in speech within 3 s, 300 ms of speech lost in every variant. A hole of k frames drops k+1 packets, because RED returns the last one. `pause-*` puts the same drops in pauses. `single-15x20-red` drops 15 single packets to show RED hiding them.
- `spread-*`: evenly spaced loss for 15 s. `burst-*`: Gilbert-Elliott loss at the same mean, bursts of 2 or 8 packets. `bad-10s-then-clean`: 30 % in bursts for 10 s.
- `jitter-spikes`, `stall-*`: packets delayed, none dropped; a delayed packet holds back those behind it. Stalls and outages begin inside speech; `stall-500-onset` begins with a sentence, where WebRTC counts no concealment. `outage-*`: no audio RTP for 1, 3 or 8 s.

- `held-*`: patterns kept apart from choosing the speech watch's limits. Judge a change of the limits on these, with another voice; once a limit was tuned on them they are no longer held out.

### Speech watch results, 25 December 2026

Three seeds and six poll phases each. The limits were chosen on `ru_RU-irina-medium` and the first 25 patterns, then checked unchanged on `ru_RU-dmitri-medium` with the `held-*` patterns and seven earlier ones.

- Held-out voice: any warning in 216 of 234 runs with measured damage, first after 0.7-1.4 s in the median for a lone break or an outage. Outages of 2, 3 and 5 s were always noticed and red in 51 of 54 runs; the live policy noticed 38 of 54 and never turned red.
- **Known miss.** One seed in three of `held-hole-1x500`, `held-stall-350` and `stall-500` stayed green, as with the live policy. After about 150 ms NetEQ fades its made-up speech out and counts the rest of the break as silent concealment, so a break of 500 ms can report 110 ms. Over a second that looks like a pause with small losses, so the silent part cannot simply be added.
- For the same reason a lone break of 300-500 ms often shows yellow instead of red.
- False yellow remains for losses inside a pause (`held-pause-2x200`: up to 5 s). No run without damage turned red.

### How damage is measured

Source and recording share one audio clock. A path search follows the playout delay; a speech frame nothing near it resembles is missing (`gone`), a delay that grows mid-speech is a `break`, and a frame whose waveform falls far below what clean runs reach there is `altered` (concealment that imitates the voice). Damage counts only from a scenario's first impaired packet to 5 s after its last. Edges are uncertain by about 30 ms, and a single concealed 20 ms frame is often missed. Read `scheduled lost` and `WebRTC concealed` next to the measured numbers. Whether damage is audible is not decided here; that is what the clips are for.

### Where it differs from production

- One hop, no LiveKit server: no SFU forwarding, pacing, or separate publisher and subscriber legs, so an uplink loss cannot differ from a downlink loss. The `uplink` table only changes what the speaker reports.
- No NACK, no end-to-end encryption, no TURN or TCP, loopback round trip near zero.
- The speaker's source is a WebAudio stream: no echo cancellation, automatic gain, noise suppression or capture stalls. Browser playout only, not the native helper, and no CPU or output stalls.
- The offer prefers RED and the answer adds `usedtx=1` and `maxaveragebitrate` as `livekit-client` and the server would.
- The client glue that walks a LiveKit room (`stats.ts`) is repeated for one stream; counters, diagnostics, verdicts and the shadow policy are the real functions.
- RTCP, STUN and DTLS are never impaired, so an outage keeps the connection up.
- The relay listens on the computer's own network address, the one Chrome puts in its candidates, on two random ports for the length of a run.
