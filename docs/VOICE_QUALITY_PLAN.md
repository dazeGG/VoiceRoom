# Voice quality, staff triage and diagnostic reports

**Status — first release in development, 21 December 2026.** Follow [Git Flow](GIT_FLOW.md#multi-task-initiatives). Check off evidence as it becomes available. Production dates and component versions remain open.

## What the operator needs to know

Within 30 seconds, the operator should be able to answer three questions.

1. Did anyone report trouble or show signs of a disrupted conversation?
2. Is there evidence of a shared service problem? How many people and calls were affected?
3. What needs attention now, and what can be investigated later?

Keep the default view short. Give staff a way to verify each claim and prepare a bounded diagnostic report for a human or an agent. The summary must work without a model, production shell access or a live log query.

**First useful milestone.** Move complaints and observed events to the top, collapse technical details, correct misleading units and provide a safe report from existing records. Ship this independently of a new speech quality model. Leave live voice behaviour and historical totals unchanged during this milestone.

## Current evidence

Code references describe the baseline at `c8f84f2f`. The observations below motivate tests. They do not measure the accuracy of the current classifier.

| Area | What happens today | Consequence |
| --- | --- | --- |
| Browser | [Stats collection](../packages/call/src/engine/room/stats.ts) normally polls every three seconds. [Counter growth](../packages/call/src/engine/media/rtc-stats.ts) treats a decrease as a fresh stream. | An inbound loss correction from 100 to 99 can contribute 99 new losses. Its production frequency is unknown. |
| Voice verdict | [Shared policy](../packages/shared/src/voice-quality.ts) estimates speech from packets at 20 ms each. [Room tracking](../apps/api/src/realtime/voice-track.ts) keeps five overlapping polls per speaker and attributes trouble across listeners. | Speech density, delay and attribution affect the verdict. The feedback percentage in [call quality](../packages/call/src/engine/room/call-quality.ts) uses played samples, so its denominator differs. |
| History | [Minute classification](../apps/api/src/domains/admin/admin-rooms.repository.ts) turns two bad polls into a bad minute. [Staff explanations](../apps/admin/src/pages/call/verdict.ts) multiply warning polls by three seconds. | One synthetic 250 ms concealment event at 30 packets per poll produced five bad polls, a red minute and 15 reported seconds of trouble. With 150 packets per poll the same event produced one warning and a green minute. |
| Coverage | Native receive sends aggregate `nativeHeard` separately from per-speaker `heard`. [The connected state](../packages/call/src/engine/ui/status.ts) defaults a missing verdict to good. | A participant can have evidence about sending and little evidence about listening. Silence, missing observations and clean measurements need distinct meanings. |
| Staff views | [Call list](../apps/admin/src/pages/rooms/quality.ts) highlights 8% bad participant-minutes. [Call details](../apps/admin/src/pages/CallPage.vue) use 5%, show five charts for a default participant and place feedback below them. | The same call can have different prominence. A brief CPU peak can dominate the explanation. Participant-minutes also hide an individual problem in a large room. |

### Historical checks from the investigation

- For 1–19 December 2026 in Moscow, 881 of 1,508 red participant-minutes had a majority of good polls. In 800 of 2,560 yellow participant-minutes every warning was attributed to delay. Neither observation establishes how much speech was lost.
- Across available feedback, 10 explicit «Чистый звук» answers and one «Плохой звук» answer matched a single sampled stay by room, account or guest, nearby end time and duration within 10 seconds. Six of those ten positive stays had a red minute. The negative stay had two yellow minutes and no red minute. These were voluntary responses with very few negatives. Never tune a threshold to reproduce these eleven answers.
- Preserve the cases as synthetic fixtures. Keep production identifiers, raw feedback, logs, screenshots and report files out of the repository.

## Target staff experience

| Surface | Visible by default | Available on request |
| --- | --- | --- |
| Quality overview | Completed calls, calls with detected issues, calls with complaints, insufficient evidence, trend against a comparable period and any active shared incident | Existing signal distributions, coverage, platform and media-region breakdowns, links to affected calls |
| Live calls | Who is present, elapsed time, connection loss, recovery in progress and affected people | Current observations and freshness. A live warning is provisional. |
| Call history | Time, room, participants, duration, brief issue description and a separate feedback indicator | Filter by complaint, disruption, disconnect or insufficient data. Expand presence or open a call. |
| Call detail | Feedback first, short evidence summary, affected people, neutral presence timeline, significant events and next action | Per-person directions, technical charts, original counters, event history, limitations and report preparation |
| Feedback | Rating, selected tags, comment where permitted and a link to the matching call if established | Matching evidence, diagnostic report and related history when authorized |

Use the existing quality page for service trends and the call page for investigation. Keep time ranges, deep links, account navigation, keyboard access and staff permission boundaries. Load heavy detail on demand once the summary API exists. Keep engineering views accessible without an AI service.

### How to phrase the result

Keep observations, complaints and suggested causes separate. The first line describes the strongest supported event. Add a complaint badge independently, including when telemetry appears healthy. Never let a positive review erase an outage. Show unknown coverage alongside any observed failure.

| Evidence | Example staff copy | Action |
| --- | --- | --- |
| Adequate measurements, no detected issue | «Заметных сбоев не обнаружено» | None |
| Complaint without a matching event | «Есть жалоба на звук. Причину установить не удалось» | Prepare a report |
| Repeated receive deterioration | «У одного участника мог прерываться звук» | Inspect listener evidence and compare other listeners |
| Confirmed connection loss and recovery | «Связь прервалась и восстановилась» | Show recorded times and scope |
| Similar symptoms across independent calls | «В нескольких комнатах одновременно возникли проблемы» | Open the affected group and check shared infrastructure |
| Missing or insufficient observations | «Недостаточно данных для оценки звука» | Explain the missing direction or interval |

Use words as well as color. Reserve red emphasis for severe or ongoing disruption. Keep transient warnings separate from confirmed disconnects. Avoid inferred blame such as a faulty Wi-Fi link or overloaded device from a single peak. A normal departure, mute, idle room or missing poll alone cannot establish failure.

## Two releases

| Release | Integration branch | Scope | Exit |
| --- | --- | --- | --- |
| 1 — Voice Diagnostics | `feature/voice-quality` | A–D and E instrumentation, bench and shadow comparison | Reviewed task PRs, combined verification, one PR into develop and a verified dev deployment. Existing live policy stays in charge. |
| 2 — Voice Quality | `feature/voice-quality-rollout` from updated develop | E promotion decision, F and G | Calibrated policy, unified issue summaries and shared incident monitoring. Keep the current policy when evidence is insufficient. |

Use separate task branches for counters, coverage, admin triage, report service, export access, telemetry, episodes, feedback, bench and shadow classification. Combine tightly coupled contract and consumer changes when needed for a working task PR. Review the combined release on dev before a separate release PR to main. Each release has its own stabilization, component tags and back-merge under normal Git Flow.

Between releases collect paired observations and blinded ratings after an authorized first rollout. Review after one to two weeks as a planning estimate. Decide from coverage and severe-case evidence, never elapsed time alone.

### Release 1 implementation record

Reviewed task PRs cover [shadow comparison](https://github.com/dazeGG/VoiceRoom/pull/434), [staff triage](https://github.com/dazeGG/VoiceRoom/pull/435), [listening tools](https://github.com/dazeGG/VoiceRoom/pull/436), [counter corrections](https://github.com/dazeGG/VoiceRoom/pull/437), [report API](https://github.com/dazeGG/VoiceRoom/pull/438), [negotiated measurements](https://github.com/dazeGG/VoiceRoom/pull/439), [preview and CLI](https://github.com/dazeGG/VoiceRoom/pull/440) and [opt-in attachments](https://github.com/dazeGG/VoiceRoom/pull/441). See [the investigation guide](VOICE_DIAGNOSTICS.md) and [the trial runbook](testing/voice-bench.md).

- The three additive migrations passed a local up, three downs and reapply on PostgreSQL 16. The generated schema matched. Revert the application first in a live environment. Leave nullable measurements, shadow data and the attachment table in place for compatible readers.
- The web and guest transports negotiate each socket. Existing clients remain on the legacy report. A missing measurement, a gap or a receive-path change excludes that interval from the paired comparison. Version 1 estimates browser speech from packets and uses a native aggregate denominator. Neither path attributes a native gap to an individual speaker. Identical stream identity with continuously increasing counters can conceal an actual restart.
- The staff preview lists available sections. The download checks permissions again. It includes validated measurement rollups, shadow episodes and unexpired numeric attachments for a unique match. Samples are bounded and prioritize legacy warning minutes. Recovery, personal history, deployment attribution and raw logs remain unavailable.
- Shadow data recorded before the native stream bound fix under-reports native calls with several speakers: their healthy polls were counted as anomalous.
- **Speech watch (second trial policy).** The replay bench and a blind listening test by one person on 25 patterns showed that the length of the longest break decides how a call sounds: no break was unnoticed at up to 30 % spread loss, 80-230 ms was annoying, 310 ms and longer lost words. The first shadow policy missed many such breaks and could not judge an outage. Browser clients now judge every speaker once a second and report the tallies in the negotiated diagnostics; the API records them in `shadow.watch` beside the first policy. Whose side it is on follows the live attribution rule per speaker. Known gaps: native receive (the desktop helper and VoiceRoom R) reports one total for all speakers and is not covered, and the limits rest on one listener. They drive nothing live.
- The current policy still drives live decisions. The new thresholds are exploratory. Before promotion collect real blinded listening results, review severe cases, evaluate a separate sampled hearing question, and measure browser cost and storage under realistic load. Connection and failed-join evidence is limited to previously retained events. No new microphone level or clipping data is collected. Dev verification and operator timing are separate checks.

## Delivery order

Each row is a reviewable unit or a small series of PRs. Dependencies describe the earliest safe start. Work through A, B and C for the first milestone. D and E can proceed alongside the reporting work after A. F and G depend on new evidence.

| Unit | Depends on | Result |
| --- | --- | --- |
| A | Existing code | Reproducible measurements and corrected counter handling |
| B | Existing data, A fixtures | Simpler staff UI with honest labels and one legacy summary policy |
| C | Existing data, B entry points | Versioned read-only diagnostic report and local access for agents |
| D | A | Better collection, incident intervals and feedback association |
| E | A and D for the full comparison | Calibrated candidate policy evaluated alongside the current one |
| F | B, C, D and evidence from E | Consistent issue summaries, filters and live behaviour |
| G | D and F | Service trends, shared incident detection and release comparisons |

### A — Correct the measurements

- [x] Reproduce counter decreases, overlapping windows, muted tracks, native receive and missing samples using actual exported functions. Start with [call counters](../packages/call/test/jsdom/call-counters.test.ts), [voice quality](../packages/shared/test/voice-quality.test.ts) and [room tracking](../apps/api/test/realtime/unit/voice-track.test.ts).
- [x] Handle inbound loss separately from monotonic counters. Use stream identity, source continuity and receipt counters to distinguish a correction from a new stream. Rebaseline uncertain intervals. Preserve other valid deltas. Review outbound handling independently. Check negative estimates, first sample, duplicate reads, track replacement, reconnection and late reports.
- [ ] Investigate implausible recovery totals per stream. Check the first lifetime sample, counters that reset independently, missing silent counters, duplicate tracks, packet duration, DTX, simultaneous speakers and stale windows. Preserve anomalous values for diagnosis with a reason flag. Do not silently clamp a broken interval into a good one.
- [ ] Document units and denominators in shared contracts and reports. Keep estimated speech, total decoded audio, synthesized output, loss, buffer delay and elapsed event time distinct. A sum over concurrent speakers can exceed wall time. Record missing fields as unknown.
- [ ] Benchmark the existing polling loop and room-wide verdict computation before optimizing. Use two-person, typical group and largest supported room fixtures. Record client poll time, server processing time, WebSocket bytes, retained memory and database bytes per participant-hour.

**Acceptance.** A correction of 100 to 99 on a continuing stream adds zero new losses. A real restart cannot replay lifetime counters. Replayed stale observations cannot extend a fresh issue. Each fix has a failing regression test before the fix. Record any remaining ambiguity.

### B — Simplify staff views using available data

- [x] In [call details](../apps/admin/src/pages/CallPage.vue), lead with the complaint or strongest observed event. Keep duration and people once. Move charts, CPU, transport, address grouping and [participant facts](../apps/admin/src/pages/call/CallPersonPanel.vue) behind a disclosure. Open technical details on deliberate selection.
- [x] Replace the colored minute bar in the default list with a short summary. Retain the legacy view inside diagnostics with its actual unit. Remove claims that `warning polls × 3` measures lost speech from labels, accessible descriptions, tooltips and summaries. Use counts of flagged observations and their denominator where that is all we know.
- [x] Share one interim summary function across list and detail. Surface observed disconnects only where explicitly recorded. Otherwise describe legacy warnings as signals to review. Keep room-level historical filters clearly scoped. Do not introduce a third percentage threshold or label old data with new categories.
- [x] Reuse kit components and disclosure patterns from [the quality page](../apps/admin/src/pages/quality/QualityConnectionPage.vue). Hide feedback, feedback-derived ordering and filters from staff without permission. Keep the existing personal-call exclusions.

**Acceptance.** A staff member can locate a negative review and identify the affected participant without opening a chart. The same call has consistent wording in list and detail. The 250 ms fixture never claims 15 seconds of missing audio. Sparse or absent data cannot produce a reassuring diagnosis. Verify keyboard navigation, narrow layouts, live refresh and access restrictions.

### C — Prepare a report for humans and agents

- [x] Define a strict versioned report in `packages/shared` first. Add one API service shared by a staff download and a read-only developer command. Start with completed calls by call reference or feedback reference. Return a preview of included sections and omissions before download. No automatic external submission.
- [ ] Resolve the same call boundaries as [admin history](../apps/api/src/domains/admin/admin-rooms.repository.ts). Handle repeated room use, late feedback, multiple stays, rejoining guests and erased records. Only attach feedback to an individual when the match is unique and consistent. Return ambiguous or unavailable otherwise. Never use a client-supplied identifier as authorization.
- [x] Build the first report from retained records. Use a single observation cutoff, stable ordering, explicit limits, read timeouts and truncation markers. Keep a compact summary plus optional bounded detail around anomalies. Show what could not be collected. Do not grant the API host journal access for this feature.

| Proposed section | Minimum content |
| --- | --- |
| `meta`, `coverage` | Schema and policy versions, UTC bounds, generation time, available intervals by direction, stale sources, matching confidence, omissions and truncation |
| `summary`, `feedback` | Observed issues, scope, recovery status, explicit tags and rating when permitted. Reference the evidence behind each claim. |
| `participants`, `events` | Report-local aliases, platform, known build, receive engine, join and leave offsets, recovery and device events in time order |
| `audio`, `network`, `capture`, `playout` | Incoming and outgoing observations, units, numerators, denominators, maxima, event intervals, sample counts and uncertainty |
| `server`, `comparison`, `releases` | Available media-node snapshots, comparable calls, personal baseline where permitted, version and deployment evidence. Distinguish true client builds from inferred release times. |

- [x] Require both `rooms.view` and `stats.view` for the combined report. Enforce existing restrictions server-side for every lookup. Apply `people.view` and audited reads to individual history. Exclude origin data even for privileged exports. Recheck authorization on download and use the same policy for CLI access.
- [x] Allowlist report fields. Exclude audio, chat, user text, names, account and guest IDs, addresses, address keys, precise locations, invite links, secrets and raw log lines. Treat all client fields as untrusted. Keep pseudonymous exports private. Audit who requested which scope and when without logging the payload. Apply cache prevention and bounded request rates.
- [x] Supply a short investigation template. Ask the agent to list observations with evidence references, compare both directions and other rooms, rank hypotheses with counterevidence, state unknowns and recommend the next check. Keep fixes and external sharing separate from report generation.

**Acceptance.** Using only the report, a reviewer can distinguish a complaint from a confirmed incident and explain missing information. Test a valid export, insufficient permissions, revoked access, private calls, cross-room references, ambiguous matches, deleted data, oversized histories and absent logs. Verify field exclusion against serialized output and parity between UI and CLI. An unavailable comparison must not block the rest of the report.

### D — Improve evidence without recording calls

- [x] Extend the existing three-second report with optional fields for actual elapsed time, sequence or continuity, receive engine, collector version and per-signal availability. Validate bounds and reject impossible combinations. Use a monotonic clock for local durations and server receipt times for correlation. Preserve clock uncertainty.
- [x] Where supported, collect played and concealed samples, silent concealment, event deltas, discarded packets, buffer target and measured delay, acceleration, deceleration and output underruns. Reuse existing reads. Separate microphone audio from screen audio and shared output counters from per-track counters. Missing browser support stays explicit.
- [x] Give native receive a listener-side assessment from valid aggregate samples. Add a played-sample denominator and coverage. Attribute a specific speaker only if the engine supplies that evidence. Test native-to-browser fallback and prevent double counting during a switch.
- [ ] Store compact records for connection loss, recovery, failed joins, microphone stalls, output disruption and repeated speech impairment. Capture direction, observation bounds, evidence and recovery. Keep attempts without a stay separate from completed calls. Never turn normal leaves into failures.
- [ ] Keep ordinary minute aggregates. Prototype a 30–60 second bounded in-memory ring of numeric deltas, with a byte ceiling, per-call event cap and explicit overflow marker. Retain small incident summaries throughout the call so an early problem survives to feedback. Clear transient data after the prompt expires, the user declines or a new call starts. No continuous raw poll archive.
- [x] After a negative rating, offer a separate opt-in to attach extra diagnostic context. Show what is included. Bind any upload to the intended finished call with a scoped, expiring reference. Prevent duplicate uploads. A failed or declined attachment must never lose the rating. Keep the existing prompt frequency limits.
- [ ] Explore clipping, low input level and processing interruptions as optional local numeric signals. Validate before using them in summaries. Do not infer word loss, echo or intelligibility from level alone. Review disclosures in [Legal](LEGAL.md) and product copy before collecting new data.

**Acceptance.** A browser listener, a native listener, a fallback and an unsupported client each have correct coverage. Legacy clients remain usable. A long idle call cannot grow memory indefinitely. Verify consent, expiry, erasure, interrupted uploads and absence of audio in captured payloads. Compare resource costs with A before considering faster polling.

### E — Calibrate against listening and conversation

- [ ] Separate four outcomes per direction where observable. Track speech continuity, conversational delay, connection reliability and device or processing faults. Keep causes and confidence separate from symptom severity. Score measured intervals only.
- [ ] Build episodes from consecutive non-overlapping deltas. Track cumulative concealed milliseconds, recovery frequency and worst measured interval. Merge overlapping warning windows for presentation. Never derive exact individual gap length from cumulative counters. Track interruption duration only when start and recovery are observed. Mark open intervals and gaps in coverage.
- [ ] Evaluate speech activity and packet duration estimates against known input. Keep packet-derived speech estimates labeled as estimates. Compare continuous and sparse speech, silence and overlapping speakers. A spike in delay alone must not become a speech dropout.
- [ ] Extend [the loss bench](../scripts/voice-bench/loss-bench.mts) on an isolated local stack. Randomize clean controls, evenly spaced loss, bursts at equal average loss, jitter, delayed packets, CPU load and output stalls. Include different speakers, soft and fast speech, noise modes, different devices, small groups and mixed browser/native paths. Use approved test recordings or synthetic input only.
- [ ] Collect blinded ratings for audible interruptions, understandability and conversational difficulty. Keep clean reference trials and held-out speakers, sessions and device conditions. Add an optional sampled post-call question about hearing others, such as «Насколько хорошо было слышно собеседников?». Separate general satisfaction, explicit audio tags and complaints about the other direction.
- [ ] Run the candidate alongside the existing verdict without changing room events, indicators, recovery controls or old aggregates. Store versioned paired counts, disagreements and coverage. Include trials where the old policy was green. Compare severe misses, false warnings per listening hour, detection and recovery times, unclassified share and measured resource costs by platform.

**Promotion decision.** Set numeric targets and minimum denominators from the baseline before scoring held-out trials. Publish the confusion matrix, sample sizes and uncertainty for each supported path. Require fewer false warnings without worse severe-incident detection on the agreed evaluation set. Verify confirmed disconnects always surface. If evidence is weak or coverage falls, keep the old policy active and identify missing trials. Eleven voluntary reviews cannot settle this decision.

### F — Apply one policy across surfaces

- [ ] Keep versioned signal classification and episode rules in shared code. Let the server aggregate participant evidence into a call summary used by history, detail, filters and export. Preserve the worst supported individual issue and affected count. Deduplicate overlapping episodes across listeners for call-level duration. Keep listener exposure separately labeled.
- [ ] Introduce distinct fields for observation coverage, detected issue types, severity, affected people, recovery and permitted feedback. Preserve the existing live message vocabulary during compatibility rollout. Use sustained evidence for warnings, a separate recovery condition to prevent flicker and immediate handling for confirmed loss. Distinguish connected transport from verified audio.
- [ ] Add server-side filters before pagination. Keep filter totals and ordering consistent with the visible rows and the same permission checks. Mark incomplete live data and legacy periods. Support deep links from feedback to a resolved call and from a service incident to its affected calls.
- [ ] Replace the interim staff summary only for eligible data. Keep live status changes independently switchable. Validate the existing [voice verdict tests](../packages/call/test/jsdom/voice-verdict.test.ts) and cover admin, Web, Widget and Meet. Leave CPU relief and microphone recovery thresholds unchanged pending separate evidence.

**Acceptance.** A single affected listener remains visible in a large room. A shared event is counted once per call. A complaint survives healthy telemetry. A delay-only case has no invented speech gap. A connected client with unavailable measurements stays connected without claiming verified audio. The API, UI and report agree for the same cutoff and policy version.

### G — Detect changes that need attention

- [ ] Use the existing room call boundaries for call counts. Count each eligible completed call once on its end date in Europe/Moscow. Keep active calls separate. Retain the existing stay-based [daily metrics](METRICS.md#daily-voice-quality) as a distinct series. Never derive call counts by summing participant-minutes.
- [ ] Partition completed calls into detected issue, no detected issue with adequate coverage, and insufficient evidence. An observed failure still counts if the rest is incomplete. Report complaints as an overlapping count. Show the coverage denominator, response volume and provisional periods. Count unsuccessful join attempts with their own denominator.
- [ ] Compare independent rooms in the same time range, actual media node where known, client family, build and receive path. Compare against similar hours and comparable traffic. For personal history, compare only eligible prior sessions and explain data gaps. Avoid exporting the underlying people or rooms. Defer ISP grouping until a suitable privacy-reviewed source exists.
- [ ] Test an incident detector against isolated failures, correlated multi-room spikes, missing server telemetry, region moves and low-volume periods. Require persistence and minimum independent observations before raising a shared alert. Group duplicates, update scope and close after recovery. Keep the first rollout inside the staff console.
- [ ] Compare old and new builds over matching platforms, regions and call sizes. Track join failures, interruptions, microphone recovery, complaints and telemetry coverage. Distinguish reduced reporting from improved quality. Suppress unsupported conclusions when samples are small or deployments overlap.

**Acceptance.** One troubled household or a single long call cannot establish a service-wide failure. A simulated shared incident opens once, links to supporting evidence and resolves. A new build with missing reports shows a coverage warning. Overview totals reconcile with authorized history across midnight, late closures and reconnects.

## Data lifecycle, rollout and rollback

1. **Contracts first.** Extend strict TypeBox contracts in `packages/shared` before producers and consumers. Test both older readers and older writers, open tabs, supported Android builds and native helper versions. Stage new enum values or payloads with reader support before emission. Use negotiated capabilities or a separate versioned endpoint where older validators reject unknown fields.
2. **Storage.** Prefer existing samples and events for B and C. For D–G use additive schema changes, explicit policy versions and separate candidate aggregates. Define retention for each new field before ingestion. Keep diagnostic detail within the existing 90-day limit and set shorter expiry for attachments. Include deletion, guest erasure, late records and the quality freeze guards in migration tests. Do not rewrite frozen days or backfill exact episodes from minute totals.
3. **Order.** Ship compatible API readers before dependent producers. Enable report generation, extra collection, candidate evaluation, staff summaries, live indicators and shared alerts independently. Start with fixtures and dev, then limited exposure with explicit deployment authorization. Compare each step against the preceding baseline and record the enabled cohort, revisions and observation window.
4. **Stop conditions.** Disable the affected path if it leaks restricted fields, increases call failures, causes duplicate events, breaks older clients, loses measured coverage or exceeds the agreed resource budget. Keep feedback and calls working when reporting fails. Revert to the previous reader or classifier while preserving historical versions. Test database down and reapply on disposable databases. Production recovery uses compatible application rollback and forward migrations.
5. **Scope boundary.** Defer hosted AI analysis, automatic external uploads, MCP integration, custom MOS or ML scoring and permanent high-frequency storage. Revisit only when the on-demand report and listening trials reveal a specific gap.

## Verification checklist for implementation PRs

| Area | Evidence to attach |
| --- | --- |
| Shared and call engine | Regression tests on real functions, old/new contract fixtures, counter resets, mixed engines and deterministic episode replay |
| API and database | [Voice tracking](../apps/api/test/realtime/unit/voice-track.test.ts), [stay persistence](../apps/api/test/rooms/integration/voice-sessions.test.ts), [quality history](../apps/api/test/ops/integration/metrics-quality.test.ts), permission matrix, migration up/down/reapply and regenerated schema where applicable |
| Staff and user views | Rendered behaviour tests, role checks, existing [quality page](../apps/admin/test/quality-connection.test.ts) and [feedback](../apps/web/test/components/call-feedback.test.ts) suites, full-stack user journeys for changed paths |
| Operational cost | Same scenarios and hardware before and after, percentiles and absolute costs from A, report size and query time, bounded behaviour at capacity |
| Product decision | Blind listening results, disagreements with feedback, coverage and known limitations, rollback rehearsal and named policy version |

Run targeted workspace tests first. After code edits run `npm run format`, `npm run check`, `npm test` and `npm run build`. Use `TEST_DATABASE_URL` for API integration tests and `npm run e2e` with the full stack for affected Web journeys. Search every Web spec for changed roles, accessible names and classes. Update [metrics definitions](METRICS.md), [logging guidance](LOGGING.md) and [privacy documentation](LEGAL.md) with the implementation that changes them.

**Completion test.** Give an operator a clean call, a complaint without supporting counters, a single-listener disruption, a shared outage and a call with missing data. For each, the operator should identify the scope, evidence and next action within 30 seconds. A separate reviewer should be able to check the conclusion from the restricted report without shell or database access.
