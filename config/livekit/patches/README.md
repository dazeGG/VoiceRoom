# LiveKit v1.13.11-vr.1

This build uses LiveKit v1.13.11 (`385aa40f9292fe1db8caad87301e4b285b7c198a`)
with [upstream PR #5146](https://github.com/livekit/livekit/pull/5146) applied via
`git apply`. The patch holds `pendingTracksLock` across the published and
pending track lookups, preserving `usedtx=1` in the publisher answer when a
track moves between the two collections. It includes the upstream regression
test, which runs without audio devices.

The image uses the Dockerfile from the pinned upstream commit. The image and
the Desktop Windows qualification binary set `version.Version` to
`1.13.11-vr.1` in their build checkout since upstream declares it as a Go
constant. Desktop fetches this patch from a pinned VoiceRoom commit.

When a LiveKit release includes PR #5146, update the deployment and fixture
pins to that upstream release, restore the released Windows binary in Desktop
CI, and remove this patch and its image workflow.
