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
