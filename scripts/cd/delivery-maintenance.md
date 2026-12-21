# Delivery builds and host maintenance

Successful pushes to develop can supply an image or client bundle when the target's
tracked Docker inputs and pinned base digests are unchanged. The dev rollout
still applies API and Web together before publishing Admin and Widget.
Develop delivery candidates and cache scopes are confined to dev.
Production preparation runs on protected main pushes. Validated tags require
the preparation key for the exact tagged commit and target. The workflow
retrieves the immutable image digest from an artifact attached to a successful
push run of the expected branch workflow. A missing artifact, unsuccessful run,
missing image or changed input triggers a build from the checked-out commit.

Client delivery creates separate private GHCR packages for Admin and Widget.
Keep their visibility private and give this repository's Actions workflows
write access. The workflow extracts the bundle from the selected digest into
the existing per-run artifact. Registry and Actions artifact retention can
evict reusable builds. The workflows can rebuild whenever either is missing.
The image publisher also records the chosen digest in the deployment's own
workflow run. The host pulls it by digest and retains the local release tag for
Compose and rollback.

The public Web probe verifies the running image's version against the version
served at `/_app/version.json`. The Admin publisher compares the artifact's
entry checksum with the file mounted in Caddy, then the unauthenticated public
probe checks the staff handoff redirect. Widget verifies both its public loader
and embed entry. API checks the public health
response after Compose reports the selected rollout healthy. A public probe
failure fails delivery and holds release notes until the probe passes.

## Schedule host Docker maintenance

On each Docker host run the maintenance script daily as the same account used
to deploy. It takes the shared deployment lock and skips the pass if a rollout
or another maintenance process holds it. Schedule it outside the usual release
window so a long prune does not queue a release.

For example, install the script from a verified main checkout at a path
accessible to the deploy account and add this entry to that account's crontab.

```cron
27 3 * * * /usr/bin/bash /opt/voiceroom/maintain-deploy-host.sh /srv/voiceroom/dev /srv/voiceroom/production
```

Use the actual deploy directories as arguments, including any stack whose
containers may all be removed while it is offline. The script also discovers
deploy directories from existing containers.

Collect cron output and monitor Docker filesystem space and inode use. The
script reports both before and after maintenance. The current and previous
tagged images of each discovered VoiceRoom stack are retained. Tagged cleanup
skips when the release inventory is unavailable, and Docker still protects
images referenced by existing containers. The rollout retains database and
environment backup rotation and age-based backup retention.
