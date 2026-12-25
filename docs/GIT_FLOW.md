# Git Flow

This repository uses Git Flow for all development and releases. This file is the authoritative workflow for humans and agents; release plans may add gates but may not bypass it.

## Permanent branches

- `main` — production/stable release branch. Keep it deployable. Do not commit feature work directly here.
- `develop` — integration branch for accepted feature work. New feature branches start from `develop`.

## Working branches

- `feature/<short-name>` — all normal product work, UI/backend changes, documentation, chores, and planned fixes. Branch from `develop`; open PR back into `develop`.
- `release/<scope>` — release stabilization. Branch from `develop`; allow only versioning, QA fixes, and polish. Merge into `main` and back into `develop`.
- `hotfix/<short-name>` or `hotfix/<version>` — urgent production fixes. Branch from `main`; merge into `main` and back into `develop`.

## Multi-task initiatives

Use this route when a plan calls for several independently reviewed changes in one delivery milestone. Start `feature/<initiative>` from current `develop`. Record the task order, dependencies and acceptance checks in the plan. Keep the integration branch short-lived and sync with `develop` before final verification.

1. Start each `task/<short-name>` from the latest integrated feature. Independent tasks may run in parallel. Land prerequisites before dependent work or update the dependent task with the integrated prerequisite before review.
2. Open each task PR against its integration branch. Include scope, tests run and any gaps. The standard PR workflow targets `develop` and `main` only. Run affected tests, type and lint checks locally and relevant integration checks, including migration and rollback checks for database changes.
3. Have another reviewer check correctness, compatibility, data handling and missing regression coverage. Resolve material findings and verify the fixes. Keep cosmetic preferences out of the approval path. Squash the authorized task merge and remove the task branch. Record the PR in the milestone summary.
4. Review the combined result, run repository gates and open one integration PR into `develop` with task links, risks and rollback instructions. Standard CI applies. For app changes verify the dev deployment after merge. Keep deployment credentials and publication off task branches.
5. Follow the normal release workflow from verified `develop`. For another release, start a fresh integration branch from updated `develop`. Authorization for dev work does not cover `main`, production or tags.

## Pull request rules

- Default PR target for feature work is `develop`.
- Default PR target for release branches is `main`.
- Default PR target for hotfix branches is `main`; after merge, back-merge/cherry-pick to `develop`.
- Pull requests into `develop` and `main` must pass the repository policy, check, build, and test jobs before merge.
- PR titles must use the same Conventional Commit form as commit subjects because squash merge uses the PR title as the resulting commit subject.
- When the user explicitly asks an agent to merge a PR, default to squash merge and delete the source branch after merge unless the user says otherwise.
- Create normal ready-for-review PRs by default. Use draft PRs only when the user explicitly asks for a draft.

## Commit rules

- Use Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `perf:`, `style:`, `build:`, `ci:`, or `revert:`.
- Optional scopes are encouraged when they improve clarity, for example `fix(api): preserve transaction rollback`.
- Keep commits small and reviewable.
- Do not commit local screenshots or debugging artifacts such as `img.png` / `img_*.png` unless explicitly requested.
- Do not commit generated output, dependency stores, local runtime state, or secrets.

## Agent workflow

1. Before coding, run `git status --short --branch` and confirm the active branch.
2. If starting new work, branch from `develop` unless the user explicitly says otherwise.
3. Verify changes before claiming completion: targeted tests first, then typecheck/build when relevant.
4. Push feature branches to origin and open PRs into `develop`.
5. Do not merge PRs unless the user explicitly asks.
6. Do not push, tag, publish a release, or deploy unless the user explicitly requests that external action.

## Component releases

| Component | Version source | Tag | Workflow | Release output |
| --- | --- | --- | --- | --- |
| API | `apps/api/package.json` | `api/vX.Y.Z` | `release-api.yml` | Production API image for the API, workers, LiveKit gate and migrations |
| Web | `apps/web/package.json` | `web/vX.Y.Z` | `release-web.yml` | Production edge image and Web build |
| Admin | `apps/admin/package.json` | `admin/vX.Y.Z` | `release-admin.yml` | Static build on the staff-only admin domain |
| Widget | `apps/widget/package.json` | `widget/vX.Y.Z` | `release-widget.yml` | Static embed and loader at the existing v1 URLs |
| Meet | `apps/meet/package.json` | `meet/vX.Y.Z` | `release-meet.yml` | Personal Compose, installer and manifest with images pinned by digest |
| Public website | `apps/site/package.json` | `site/vX.Y.Z` | `release-static.yml` | Website and build archive |
| Public documentation | `apps/docs/package.json` | `docs/vX.Y.Z` | `release-static.yml` | Documentation and build archive |

Tags match their component's package version and point to first-parent commits on `main`.
Each tag creates a GitHub Release with English notes for its own series. Only Meet
sets GitHub's **Latest** release, used by the installer and get.voiceroom.ru.
Meet builds its own API and personal edge from the tag and has no production rollout.
Historical `v2.x` tags stay available for reference and their trigger is retired.

The root and the internal shared, call and UI packages are private and stay at
`0.0.0`. The first API, Web, Admin, Widget and Meet releases are all `1.0.0`.
For later releases, change only the versions being shipped and commit the matching
lockfile. Run the appropriate example from the repository root.

```bash
npm version 1.0.1 --workspace @voiceroom/web --no-git-tag-version --ignore-scripts
npm version 1.0.1 --workspace @voiceroom/site --no-git-tag-version --ignore-scripts
npm --prefix apps/docs version 1.0.1 --no-git-tag-version --ignore-scripts
```

App changes pushed to `develop` deploy the API, Web, Admin and Widget together to
dev. Site and docs publish to dev when their respective lanes run. Shared
contracts and portable UI changes also check their consumers before merge.

## Release workflow

1. Confirm `develop` is green. Create `release/<scope>` from the audited commit,
   for example `release/web-1.0.1` or `release/november-apps`. One branch may carry
   several component version bumps.
2. Keep the branch focused on version bumps, migrations, QA fixes and release
   polish. Document migrations, environment changes and rollback in the release PR.
3. Run the applicable gates, including any matching release-plan gates. Open the PR
   into `main`. Branch protection requires the checks on a branch up to date with
   `main`.
4. After approval and merge, create an annotated tag for each component being
   released on the first-parent commit of `main`. Push each tag individually.
   Verify each workflow and deployment before pushing dependent tags.
5. Back-merge the main release commit into `develop` so it inherits each version
   bump and stabilization fix. Delete the release branch after verification and the back-merge.

Ship API before any client that needs its changes. Keep the current and previous
released API and client versions interoperable in either direction. Evolve
`packages/shared` contracts backward-compatibly, including older open tabs and
native clients. Add database migrations to the API release and use additive schema
changes while previous readers and writers are still supported. Meet pins its own
matching API and includes its migration runner in the bundle.

Web owns the Caddy image and its routes, API proxy and TLS configuration. The API
release moves the host checkout, which supplies the Caddy service definition in
`docker-compose.yml` (environment, ports and mounts). The Web rollout applies
that definition when it replaces Caddy. If a Web image needs a Compose change,
ship the API release carrying it first. Set the Caddy service's
`org.voiceroom.caddy-compose` label to the new contract version and set the Web
image's `org.voiceroom.requires-caddy-compose` label to that minimum. The Web
rollout stops before replacing Caddy if the host Compose contract is missing or
below the image's requirement.

Admin and Widget publish their own build and CSP to that edge. The first Web
rollout seeds their files from the old image. Subsequent Web releases preserve
the selections, and Admin and Widget each switch their own files and policy.

### First split release

Before pushing the first tag, open **Settings → Environments → production**.
Under **Deployment branches and tags**, choose **Selected branches and tags**.
Remove the legacy `v*` rule and add six **Tag** rules, one each for `api/v*`,
`web/v*`, `admin/v*`, `widget/v*`, `site/v*` and `docs/v*`. Confirm that
historical `v2.x` tags are excluded from production. Meet publishes release
assets without using the production environment. [GitHub environment settings](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

On the production host, verify the required [persistent logging profile](LOGGING.md)
before the API rollout. If LiveKit still uses its legacy log driver, schedule
the first rollout when the voice-peer count is zero.

Push these tags individually from the approved first-parent commit on `main`.
Wait for each workflow and its checks before pushing the next tag.

1. Push `api/v1.0.0`. Confirm the host checkout matches the tag, migrations
   completed, and PostgreSQL, API, LiveKit and its gate are running. Check
   `/api/healthz` on production and join a test room from the existing Web client.
2. Push `web/v1.0.0`. Check that `/app` loads over HTTPS and `/_app/version.json`
   serves the new build ID. Verify the existing Admin and Widget still load from
   their seeded files before publishing either new artifact.
3. Push `admin/v1.0.0`. Confirm the publication succeeded, then open the staff
   console from the main app and check that the staff sign-in handoff works.
4. Push `widget/v1.0.0`. Confirm the publication succeeded. Load
   `/widget/v1/loader.js` and `/embed/v1/` through an existing embed and run a
   two-way voice check.
5. Push `meet/v1.0.0`. Confirm GitHub marks it **Latest** with `install.sh`,
   `manifest.json` and `docker-compose.personal.yml`, and check that
   `https://get.voiceroom.ru` resolves to that installer. On a `v2.15.0` test
   installation, run the one-time upgrade below. Verify `voiceroom status`
   reports `meet/v1.0.0` and two guests can join a room with two-way audio.

Existing `v2.15.0` Meet installations need this one-time upgrade to refresh the
local CLI. Subsequent releases use `sudo voiceroom upgrade`.

```sh
curl -fsSL https://get.voiceroom.ru | sudo sh -s -- upgrade
```

## Hotfix workflow

1. Create `hotfix/<short-name>` or `hotfix/<version>` from `main`.
2. Keep the change limited to the urgent production correction and its regression coverage.
3. Open the PR into `main`; after explicit approval and successful gates, merge and tag when applicable.
4. Back-merge or cherry-pick the exact fix into `develop` immediately.

### API updates during calls

People talking in rooms do not hold an API rollout. Their audio goes straight to LiveKit; a new API or gate only makes clients reconnect their signaling. Measured on 2026-12-25 with production images and two Chromium clients on one machine: replacing the gate paused the audio for 0.1–0.2 s, replacing the API for under 0.03 s, and the connection status showed «connecting» for a few seconds. Real networks and native clients were not measured.

Three things do end calls, so `remote-deploy.sh` checks them:

- Native desktop voice (`voice_room_api_native_voice_slots`): its lease needs a heartbeat every five seconds from the API process.
- Private calls (open rows of `room_rings`): a new API process closes their seats and clients do not return by themselves.
- A LiveKit container that Compose would replace, because its image or settings changed. That needs zero `voice_room_api_presence_peers`.

Production waits up to 45 minutes for the first two (`DEPLOY_QUIET_WAIT_SECONDS`), before taking any lock or backup, and changes nothing if they do not end. A LiveKit change is refused at once and the checkout is restored.

The rollout still reuses the running gate image when the images have equal gate signatures. Explicitly setting `VOICEROOM_GATE_IMAGE` for one deployment overrides automatic selection. An empty override refreshes the gate with the API image.

A gate that Compose would replace gets a standby first: `remote-deploy.sh` runs the migrations, starts the new gate beside the running one under the same network name, waits until it is ready, and removes it once the replaced service is healthy. New signal connections always find a gate, and clients reconnect once to the standby and once to the new service. The API still goes away for its own restart. A migration or a gate that fails stops the rollout before any container is replaced. Measured on 2026-12-25 on one machine with the CPU limits of dev: the gate was unreachable for 9.9 s before this change and for no measurable time after it. A full rollout that also replaces Caddy interrupts it for about a second.

Migrations therefore run while the previous API and gate still serve. They have to be compatible with that release, as "Component releases" already requires.

On graceful shutdown the API saves display clocks under the private media volume for up to two minutes. Main and widget clients have one minute after startup to rejoin through normal authorization with the same seat. History records separate attendance intervals. Crashes, changes to LiveKit, gate configuration or media assignment, private calls and Meet are outside this handoff.
