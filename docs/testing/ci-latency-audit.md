# VoiceRoom test and release latency audit

19 December 2026 · Baseline `7728b5e9` · Read-only analysis of hosted CI

**Recommendation.** Keep the regression tests. Reduce repeated work, run the tests for the changed product and its consumers, and shorten the path from a green build to a healthy deployment. The five-minute release target needs changes to both verification and delivery.

This is a proposal. No nightly run, faster gate or deployment change was enabled by this audit. The existing local changes for two PostgreSQL shards and reuse after a direct back-merge have no hosted measurements yet. Their expected gains must not be added to savings from skipping the same work.

## What users wait for

The sample is the [100 most recent Actions runs](https://github.com/dazeGG/VoiceRoom/actions) ending at [run 50488330027](https://github.com/dazeGG/VoiceRoom/actions/runs/50488330027), 7–19 December UTC. Durations use creation to last update. Reruns include waiting between attempts. Grouping uses workflow events and branch names. Multiple runs of one PR count separately. Medians use successful runs, excluding cancellations and unsuccessful runs. These are elapsed times, with parallel jobs counted once.

| Workflow | Successful runs | Median including reruns | Median for single-attempt successes |
| --- | ---: | ---: | ---: |
| Feature PR | 9 | 11:06 | 10:04 (6) |
| Release or hotfix PR into main | 15 | 11:19 | 8:22 (11) |
| Back-merge PR into develop | 11 | 10:08 | 10:08 (11) |
| Develop push with app rollout | 20 | 8:05 | 8:05 (20) |
| API tag | 8 | 3:12 | 2:56 (7) |
| Web tag | 7 | 4:10 | 4:10 (7) |
| Widget tag | 7 | 3:36 | 3:36 (7) |
| Admin tag | 3 | 3:06 | 3:06 (3) |

In the latest release the [PR run](https://github.com/dazeGG/VoiceRoom/actions/runs/50486404561) started at 12:18:05 UTC. The [Web](https://github.com/dazeGG/VoiceRoom/actions/runs/50487665876) and [Widget](https://github.com/dazeGG/VoiceRoom/actions/runs/50488271080) workflows finished at 12:36:16 and 12:41:07. Both production workflows were complete after **23:02**. The develop run ended after **38:13**. It overlapped Widget. Workflow completion includes release notes and cleanup, so record the first successful public version check separately in future.

### Critical path

In the 11 single-attempt release and hotfix successes, the last prerequisite of Git Flow policy was the API aggregate seven times and voice join four times. Median job times and step times below are independent. Adding them would double-count parallel work.

| Job | Median | Observation |
| --- | ---: | --- |
| Voice room join | 7:21 | 3:02 to start the stack and pull browsers, 4:02 for journeys |
| API with PostgreSQL | 6:58 | 5:09 executing tests with coverage, 0:46 installing packages. The dependent coverage verdict took another 0:37 |
| Voice features | 6:29 | 3:08 starting a second stack, 2:44 for journeys |
| Web tests | 5:55 | Six workspaces run in sequence. Web took 2:27, UI kit 0:45 and Call 0:44 |
| Widget | 4:58 | 2:12 for stack startup, 0:54 for browser cases |
| Cross-browser audit | 4:31 | Three engines on one runner |
| Lint / types / conventions / build | 3:54 / 3:20 / 2:39 / 2:03 | Each installs dependencies. Each checks or builds the entire app set |

Replaying the recorded start and end times with selected jobs removed gives these bounds. This model leaves queues and the time after the last prerequisite unchanged.

- Moving the UI audit, installer, Personal, Site and Docs together off the critical path saved **zero seconds in all 11 runs**. It would free runners. Queue effects are unmeasured.
- Even eliminating PostgreSQL and its aggregate entirely would save a median **1:00**, ranging from zero to 4:07. The earlier 2–4 minute estimate for sharding applies only to favorable runs.
- Leaving just routing, the existing check matrix, its aggregate and the final policy gives a modeled median **5:03**. Cutting tests alone cannot deliver a two-minute feature PR. Keep required checks and narrow their actual scope.

## Inventory and duplication

Git contains 777 JS/TS test files and 25 browser specs. The 777 include 313 API (147 unit, 166 integration), 40 Shared, 208 Web, 75 Call, 60 UI kit, 34 Admin, 2 Meet, 4 Widget, 4 Site, 1 Docs and 36 script files. Python installer tests and shell checks are additional. There are ten voice smoke specs, nine voice feature specs, three Widget, two UI audit and one Meet. At the time of the audit the README listed eight voice feature specs.

No two of the 802 files share a Git blob. A sample of repeated test titles covered different Admin endpoints, kit components or API layers. There is no demonstrated case for bulk deletion. Preserve the deployment contract checks. The build job checks built artifacts and the Web job already skips the two expensive rebuild cases. Browser discovery lists specs without executing them.

### What to take out of the default path

Approximate case timings use adjacent single-worker Playwright log timestamps in [the microphone hotfix](https://github.com/dazeGG/VoiceRoom/actions/runs/50486404561). They include fixture overhead and are not estimates of total pipeline savings.

| Candidate | Default | Run before merge when |
| --- | --- | --- |
| [Typography capture](../../apps/web/ui-audit-e2e/focus.spec.ts#L144), about 24 s | Manual diagnostics. It records screenshots and sizes without comparing a baseline. Keep the actual size, contrast, zoom and keyboard assertions | A reviewer needs visual evidence |
| [Missed-call expiry](../../apps/web/e2e/friend-call-expiry.spec.ts), about 50 s | Nightly real-time expiry. Keep deterministic lifecycle tests and a short real call | Rings, timeouts, call state, notifications or missed-call UI change |
| [Seasonal UI](../../apps/web/e2e/new-year-decor.spec.ts), about 17 s, and [localization](../../apps/web/e2e/localization.spec.ts), about 10 s | Nightly outside their owners | Seasonal flags, relevant layout, shared surfaces, copy, language or locale persistence change |
| [Chat polish](../../apps/web/e2e/manual-chat-polish.spec.ts), about 22 s, drafts and typing | Nightly outside chat and its consumers | Messaging, DM, room preview, composer, identity or shared chat UI change |
| [UI audit](../../apps/web/ui-audit-e2e/) | Full three-engine matrix nightly. Retain focused checks on affected PRs | Kit, focus, styles or browser behavior change. Always exercise viewer isolation for session, cache, storage and account transitions |
| Meet, installer, Site and Docs | Nightly outside their dependency graph | Their runtime, packaging, publication or shared inputs change |
| [Microphone stalls](../../apps/web/e2e/mic-stall.spec.ts), about 66 s, and [recovery](../../apps/web/e2e/microphone-recovery.spec.ts), about 43 s | Nightly on unrelated changes | Capture, audio devices, media publication, reconnect or the call engine change. Keep both for a microphone hotfix |

Keep the real [voice join and screen playback](../../apps/web/e2e/room-voice.spec.ts) for voice-facing changes. They occupied about nine seconds together once the stack was ready. Retain real SFU denial, reconnect, auth, migrations, rollback, deployment contracts and compatibility for their owners. Never replace the real reaction storage and permission checks with their mocked case.

### Repeat failures

Seven successful PR workflows needed more than one attempt. On the first attempt four failed in API integration and three hit the **same 60-second timeout** in [desktop screen sharing](../../apps/web/e2e/friend-call.spec.ts) ([run 1](https://github.com/dazeGG/VoiceRoom/actions/runs/47947713917/attempts/1), [run 2](https://github.com/dazeGG/VoiceRoom/actions/runs/48747617641/attempts/1), [run 3](https://github.com/dazeGG/VoiceRoom/actions/runs/48988578881/attempts/1)). One also failed in a context menu. A green retry does not establish the root cause.

First retain failed voice traces and timestamp pairing, capture, publication, subscription and first video frame. Reproduce under load. For API failures examine [native admission](../../apps/api/test/admission/integration/native-voice-admission.test.ts#L1286) clock alignment, [room frame delivery](../../apps/api/test/realtime/integration/room-event-frames.test.ts#L51) and [leased seats](../../apps/api/test/rings/integration/voice-call-lifecycle.test.ts#L1357). Replace fixed quiet periods with observable completion conditions where possible. Keep assertions and rerun only failed jobs.

## Implementation order at audit time

1. **Measure and stabilize.** Separate queue time, dependency setup, tests, build, rollout, public version readiness and cleanup. Validate the existing local sharding and reuse work on hosted runners before crediting savings. Measure runner minutes as well as elapsed time. Keep TypeScript strict, the type coverage rule and the G08 thresholds. The data does not isolate a material gain from lowering them.
2. **Fix release selection.** [Component routing](../../scripts/ci/changed-components.mts) recognizes version-only changes for publication. [Test routing](../../scripts/ci/test-lanes.mts) still treats manifests and lockfiles as broad changes. [Policy](../../scripts/ci/verification-policy.mts) independently forces full verification on main. Both must change together. Ignore only verified, paired component version fields when deriving test scope. Still build and verify the versioned component. Check both trees, match every modified lock entry, and fall back to full for ambiguous inputs, dependencies, migrations, shared contracts, deployment and CI changes.
3. **Run the candidate policy alongside the current policy first.** Replay historical failures and compare declared versus executed cases. Require zero unexplained omissions. Retain the protected job names, positive evidence and final policy. Bind reuse to the tested tree, protected base, successful attempt and versioned selection. Run a complete suite nightly and on demand with read-only permissions, no deployment, explicit coverage baseline, independent concurrency and failure notification. Cover develop explicitly and main when their trees differ. A scheduled run must never suppress a release. A nightly regression should restore full checks for its affected area until fixed.
4. **Reduce setup and serialization.** Split the six frontend suites into parallel groups with explicit per-workspace evidence. Use the affected workspaces plus reverse dependencies for lint, type checks and builds. Preserve full checks for shared tooling and uncertain graph edges. Reuse trusted dependency layers, keep browser databases isolated, and measure queue contention before adding runners. For API and G08 inputs retain the complete coverage inventory. A partial suite cannot supply the existing coverage verdict.
5. **Shorten delivery independently.** All 20 app pushes built API, Web, Admin and Widget. The median time after policy was **5:03**, including a median 2:28 to finish the parallel builds. Start by reusing unchanged outputs while preserving the joint dev rollout in [Git Flow](../GIT_FLOW.md). Component-only dev rollout would require an explicit policy change. On production tags prepare trusted builds for the approved main commit, validate the tag and promote only artifacts verified for the exact source, dependencies, build inputs and target. Never promote untrusted PR artifacts. Keep API-before-dependent-client ordering, rollback images, environment locks, backups and public health checks.

The latest production Web and Widget image builds spent 57 s and 70 s respectively installing dependencies, compared with 17 s and 15 s compiling. The Web rollout reported 47 s of [cleanup](../../scripts/cd/remote-deploy.sh) after Compose health. Move expensive image and builder pruning to locked maintenance with disk monitoring, preserving backup retention and rollback protection. This shortens workflow completion and releases the queue earlier. It does not move the instant when Compose first became healthy.

### Selection replay

For the latest 12 first-parent main transitions, the current selector returned full scope 12 times. An in-memory replay excluded paired version metadata only after comparing manifests and the lockfile in both trees. Six narrowed (#432, #431, #423, #421, #416, #414). Six remained full (#429, #427, #425, #419, #411, #403). The replay used merged trees, so validate against actual PR merge trees before enforcing it.

- [Site #421](https://github.com/dazeGG/VoiceRoom/actions/runs/49222185520) changed just two version files. Site checks finished at 1:33, the workflow at 8:10. Site verification plus the observed final overhead models about **1:47**, subject to protected checks.
- [Microphone #432](https://github.com/dazeGG/VoiceRoom/actions/runs/50486404561) still selects 15 groups and four workspaces after filtering version changes. With other job timings held fixed it would take **7:57** instead of 12:04. Reaching five minutes also requires faster stack startup and narrower browser groups.

## Proposed budgets and local commands

Track medians and p90 separately for clean and retried runs. The following are proposed median budgets for focused changes. A missed budget must never silently skip work.

| Stage | Goal | Acceptance measure |
| --- | ---: | --- |
| Local feedback | 0:30 | Start of command to results for the changed behavior |
| Feature PR | 2:00 | PR event to required checks complete on a narrow change |
| Release or hotfix PR | 5:00 | PR event to required checks complete, including the affected smoke tests |
| Nightly | ~20:00 | Full inventory with coverage and all browser fixtures. Completion matters more than time |
| Delivery | Separate metric | Merge to expected version on dev and tag to expected version on production. Also report total PR-to-ready time |

One Windows run per command with dependencies installed gave the following wall times. Cache state varied. These are examples for focused feedback.

| Command from the repository root | Result |
| --- | --- |
| `npm -w @voiceroom/call test -- test/jsdom/mic-send.test.ts test/jsdom/microphone-graph.test.ts` | 47 passed in 11.2 s |
| `npm run test:api -- rooms --fixture unit` | 78 passed in 20.9 s |
| `npm -w @voiceroom/admin test -- test/product.test.ts test/system.test.ts` | 12 passed in 24.3 s |

Running all five Call files changed in #432 together took 40.1 s for 143 passing cases. Keep that wider set in CI. For a five-minute **end-to-end** production target, budget verification and delivery together. A five-minute PR followed by today's median Web tag already consumes 9:10 before human approval and tag creation.

### Trial budgets for fast changes

These are engineering targets to test on a small, single-component change. Use elapsed seconds for the slowest parallel job, including setup. Keep manual approval and tag creation visible as separate intervals in the total.

| Target | Routing and queue | Parallel checks and build | Policy and handoff | Publication, rollout and public probe |
| --- | ---: | ---: | ---: | ---: |
| Feature PR ready for merge | 20 s | 85 s | 15 s | Measured separately |
| Standard release PR ready for merge | 25 s | 255 s | 20 s | Measured separately |
| Narrow hotfix through production, automated time | 20 s | 140 s | 20 s | 120 s |

Pilot the two-minute PR on isolated Admin or static changes. Pilot the five-minute production path on a single static client. The current Web tag alone exceeds the 120 s delivery budget. For dev, measure time until the affected component is usable and time until every component has finished. Publish a readiness signal only after the actual version probe passes. Do not equate an early signal with a completed multi-component rollout.

Review the first ten runs for each path. Compare against the same change class, record cache misses and reruns, and expand eligibility only where the full comparison run finds no missed failures. Cross-component releases, dependency changes and high-risk hotfixes keep the necessary wider checks even when they exceed these budgets.


## Rollout and measurement

The preceding measurements describe the baseline. This branch implements the following changes. Hosted results for the new workflows are still required.

- The verification workflow checks main at 00:17 UTC and develop at 00:47 UTC. Each run pins one checkout and uses its first parent for the G08 baseline. Both branches run even with identical trees because their coverage baselines may differ. Manual dispatch runs the complete inventory on the selected ref. Neither path publishes or deploys.
- On PRs the router prints its proposal. The full inventory runs in shadow mode until the target branch has a successful nightly less than 36 hours old. A failed, cancelled, missing or inaccessible latest completed nightly restores shadow mode. The policy reports excluded jobs and cases, flags failures for investigation and requires the full result in shadow mode. Set the repository variable `CI_VERIFY_MODE=shadow` to hold this rollout during investigation. Check scheduled run failure notifications in Actions.
- A scoped PR keeps required check names. Web, Call/UI kit and the other clients run in three independent jobs. The aggregate checks the exact set of workspaces with completed tests. G08 always merges all three producers for selected coverage inputs. Its thresholds and the type coverage rule are unchanged.
- Replay against the last 12 merged main PRs covered 21 attempts with 25 failed jobs and no omitted or unmapped failing jobs. Six final selections narrowed. On 20 develop PRs, 42 of 43 attempts were resolved, with 58 failed jobs and no recorded omissions. Run 47919922876 was cancelled before routing completed. The replay checks historical jobs and attributable steps. It cannot prove the result of every skipped test or measure new runner times.
- Run `node scripts/ci/run-timing.mts dazeGG/VoiceRoom <run-id> [more-run-ids]` for completed CI and tag runs. Each JSON line reports initial wait, elapsed and summed runner seconds across attempts. Job start offsets include dependencies and possible approval waits. Step grouping is approximate for combined steps. A successful public probe sets the readiness offset. Review the first ten observations per change class and separate clean runs from retries.
- [Delivery configuration and host maintenance](../../scripts/cd/delivery-maintenance.md) covers private package access, digest reuse and the scheduled Docker cleanup that must be installed on deployment hosts.
