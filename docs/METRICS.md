# Product metrics history

Definition 1 uses Europe/Moscow calendar dates and weeks that start Monday at 00:00. Recorded voice coverage starts on October 15, 2026 at 17:17:58 UTC. Socket dates have day precision. A window that starts before coverage is partial, and a window that has not ended is provisional. Historical actions and guest sightings depend on surviving records. Meaningful activity and cohort coverage identify voice coverage and separately label surviving messages, reactions, calls and room creations. Any window that uses these reconstructed sources is partial.

- A live group is a room with at least 900 seconds of overlap between two or more known people during one week. Clip closed stays to the week and count overlapping tabs of one person once. Sum overlap once per room and deduplicate people who were present during overlap. Report static main, temporary main, widget and unknown rooms. Call and Meet rooms are excluded. Stays without known people contribute to coverage.
- Meaningful DAU, WAU and MAU count distinct people over 1, 7 and 30 dates, including the report date. Qualifying actions are voice stays of at least 60 seconds, messages, reactions, placed or answered calls, and intentional room creation. Voice starts counting on the date of the first qualifying minute. Each window has an account-only count and distinct counts per action. Connected WAU and MAU use account socket activity.
- Retention stores the size of each first-observed cohort and distinct returning members in weeks 1, 2 and 4. A future return week has no count.
- Direct call records give the caller and start time. New calls record the first confirmed acceptance and which participant accepted, even when neither participant ends up connecting. The call's history preserves that fact after the ringing record is pruned. Older calls use first joint connection as an approximation for the recipient's acceptance. Room invites are separate, and ownership alone does not establish who created a room.

The 90-day scrubs remove identifying voice and socket detail. A scrubbed stay keeps its join and leave times, recorded room category, media region and region-switch flag. Person milestones keep the first and last known sightings, first known voice connection and registration where available. They carry the source window and a partial-coverage flag and remain until erasure. Aggregate history is indefinite and carries coverage, its definition version, timezone and calculation time.

Product metrics subtract disconnect gaps from confirmed presence and clip it to
seven days from first admission. Older stays fall back to their operational
bounds where confirmation was unavailable. The same segments feed live groups,
meaningful activity, retention, funnel overlap and quality. Meaningful voice
accrues its first connected minute across the segments of a stay. Last-seen
milestones use the actual presence end. The legacy `product_days` roll-up
continues to use operational join and leave times.

Each scrub transaction takes the same PostgreSQL advisory lock and uses a repeatable-read snapshot. The sweeps run one at a time and skip the tick if the history lock is busy. The guard tracks the exact voice and activity cutoffs independently and can be reused while no new rows need materialization. Inserts take a shared advisory lock without waiting. An insert that races a sweep marks its row pending, so the next sweep can save its milestones and account for its effect on frozen rows before scrubbing it. A closure racing the `product_days` snapshot adds late coverage to the new aggregates when applicable. Frozen totals stay fixed, and each affected row counts a late stay once in `coverage.late_records` and marks voice coverage partial. History periods must have ended at least seven days before the sweep's as-of time. The stay clip bounds the affected periods, and each scrub removes all detail in its snapshot past the exact cutoff.

Database protection, guard horizons, aggregates, milestones and source columns survive a rollback to the previous API. The migration down step removes its catalog entry, and reapplying it preserves the retained data. Legacy scrub statements work for materialized ranges and refuse pending detail. Restore a metrics-capable API to advance a cutoff or process late input. Account purge works on either release. A pending account deletion stays restorable during the grace period. In production the guard cannot be removed by an app rollback because down migrations are disabled there.

Deliberate uninstall requires stopping API maintenance and taking a backup. If conversion capture has been installed, remove its triggers, functions, columns and tables first. With the API switched to a version that tolerates removal and the migration catalog rolled back, drop the `metrics_guard_*`, `metrics_invalidate_*`, `metrics_erase_*` and `metrics_discard_erased_guest_stay` triggers from `voice_sessions`, `user_activity_days` and `users` before dropping their functions. Then drop the seven `metrics_*` tables and the `metrics_room_kind` and `metrics_late` columns from the source tables. This discards the frozen history and removes database enforcement of scrub cutoffs and guest erasure.

Run `npm --workspace @voiceroom/api run metrics:history:dry-run` against a migrated database. The report uses the detail available now and defaults to the current 90-day cutoff. To preview a different cutoff, pass `-- --cutoff <ISO 8601 timestamp with timezone>`. The socket cutoff uses the Moscow date of that timestamp. The read-only report shows totals for every covered week, labels stored totals as frozen, and lists the proposed aggregate and milestone counts. Overlap hours are `overlap_seconds / 3600`.

Account deletion and guest erasure are separate operations. For guest erasure, run `npm --workspace @voiceroom/api run metrics:erase-guest -- <guestId>` with the guest browser UUID. The command returns counts of deleted guest milestones and closed stays. The stays' quality samples are deleted with them. A SHA-256 hash of the UUID and the erasure time prevent stays that began before erasure from returning when they close. Stays that begin after erasure can create new observations. Call-feedback authorship follows its own retention. Frozen aggregate totals stay available.

Opt-in diagnostic attachments to negative feedback are keyed to the author's
finished stay. They retain up to 20 numeric polls from the last minute of the
call for up to seven days. The report can read them as client-supplied evidence
alongside the stay. Attachments do not contribute to historical metrics.

## Known limitations

- Application rollback supports the last released API, version 1.7.0 before metrics. Intermediate commits of the metrics branch are never deployed.
- When a stay beyond the seven-day clip closes after its link open was scrubbed, the funnel cannot attribute it to an entry week or count it in `late_records`.

## Conversion capture

The web app records a foreground visit when the app first becomes visible and
again after at least 30 minutes continuously hidden or covered. It sends a
source category on its first sighting. Detection checks an opened room route
first, then the desktop bridge, the site's `entry=site` browser CTA marker or
`start=room` room-creation CTA marker,
the exact `utm_campaign` values `community`, `partner` and `launch`, a bare
app address with no referrer, and finally unknown. The API validates the room
and resolves the person from its session or the existing guest browser key.
The app snapshots the initial URL before the home route consumes `start=room`.
Earlier releases classified these room-creation arrivals as unknown. Historical
source totals keep the classification recorded at the time.

The conversion intake receives only an event kind, an optional random guest
UUID, a room ID for room events and a coarse category when applicable. It
keeps one valid entry per person and room for each 30-day window. Capture
classifies the entry using the strong link available at the time and stores
the earliest eligible attempt time. Cleanup cannot reopen a stored window. Initial room
links and room links handed to a running desktop shell create entries, including
those that use shallow navigation. Room creation, previews, reloads and returns
leave the entry count unchanged. The caller marks an explicit action in the
WebSocket join command. The desktop handoff's browser button marks an
explicit attempt. Closing the prompt joins automatically. A reload clears the
previous choice. The API timestamps the attempt before admission. A
link-open request may arrive up to two minutes after the attempt and still start
its funnel. Successful roster admission supplies a timestamp on
the closed stay. Guests automatically placed into voice on opening a link
contribute to admissions for virality, while the strict funnel requires an
explicit attempt. Automatic reconnects do not create an entry or attempt.
Presence stops at the recorded loss time and resumes on successful admission.
The operational voice hours and history retain the original seat closure time.

HTTP conversion and Desktop intake, voice conversion, weak links, room creators
and guest messages share one three-slot capture budget per API process. A
capture takes a slot before checking out a connection from the ten-connection
pool. Excess Desktop writes return a retryable response. Other excess captures
are skipped. Conversion captures and the registration claim use 1.5-second SQL
statement and lock timeouts, run independently of the maintenance lock, and
log write failures. Intake accepts at most 20 new guest IDs per address key and Moscow
calendar date. A passive guest's first and last sightings stay in 90-day
detail. A link open, confirmed voice, a message or room creation promotes the
guest to a durable milestone.

Registration claims a guest with a confirmed action at most once inside the transaction
that creates the account. Registration tries the guest's claim lock before
checking the erasure tombstone and reading guest evidence. If erasure holds
the lock, the account is created without a claim. On a successful claim the
account inherits the earliest sightings and voice milestones and keeps its
own observation and source dates for guest
erasure. The browser retires the guest key on a successful claim.
The registration source is the first category observed on that guest in the
preceding 30 days, or unknown if no eligible observation exists. A same-browser
sign-in contributes to distinct-person counts only while exactly one account
has observations within 90 days. A strong registration link takes precedence.

Conversion weeks use Moscow time. Funnel and virality arrivals are grouped
by the entry week, room creations by creation week, and source counts and
registrations without activation by registration week. Activation uses five
continuous minutes of confirmed overlap with another person in the same room.
Each linked registration can be credited to one earliest eligible room, and
creator self-traffic is excluded when the creator is known. Each link open
captures the creator reference available at that time, or unknown. The
reference expires with the open. Creator erasure clears the reference.
Periods
record collection coverage and mature 30 days after the end of the entry week.
Open weeks keep reflecting late session closures after maturity. Each week
freezes when its own input reaches the cleanup cutoff. A stay can affect a
later funnel if its clipped presence overlaps that funnel's entry window in
the same room. The sweep counts late confirmed stays once per matching frozen
entry week while the open is still retained. Captures beyond a frozen week's
snapshot appear in its late-record coverage.

The same scrub transaction freezes conversion totals before advancing the
conversion horizon and removing 90-day detail. Frozen weekly rows and
anonymous event coverage counters contain no person or room identifiers.
The minimal registration link stays with the milestones until erasure.
The database refuses deletion of unfrozen conversion detail by default. Account
deletion and guest erasure use transaction-local erasure mode to remove their
respective conversion detail and links.

## Staff reporting

The staff endpoint `GET /api/admin/metrics` requires `stats.view`. It accepts
up to 366 inclusive Moscow dates and defaults to the latest 30. Weekly rows
cover the calendar weeks intersecting those dates. A repeatable-read snapshot
reads stored totals, coverage and calculation time first. Live queries use
the open periods and the dates needed for rolling windows, cohort returns,
and funnel attribution. Live cohorts include passive guests from their first
foreground sighting and deduplicate them against durable milestones and strong
links. Cleanup freezes those anonymous contributions before deleting sighting
detail. An entirely frozen report reads the stored rows and
anonymous conversion coverage counters only. Overview refreshes this
report every five minutes and when the window gains focus.

| Screen | Measures |
|---|---|
| «Обзор» | Live groups for the current Moscow week: rooms, overlap hours, unique people and room kinds. Where detail covers it, the previous week is clipped to the same elapsed time and uses stays closed by that point. Meaningful people appear in the week chart; the seven-day activity windows, connected accounts and unknown-person stays and hours are on «Аудитория». |
| «Аудитория» → «Активность» | Daily, seven-day and 30-day meaningful people, the signed-in overlay and action breakdown, with the connected-account baseline. Weekly room kinds and overlap separate shared time from the legacy voice person-hours series. |
| «Аудитория» → «Возвращаемость» | First-observed account and guest cohorts with W1, W2 and W4 counts and denominators. An eligible return week with no return shows zero. An untracked or future week is unavailable, an incomplete one is provisional, and cohorts below five have counts without rates. |
| «Привлечение» → «Воронка» | The 30-day voice and registration funnels, source counts and known/unknown creator summaries. The creator breakdown contains anonymous weekly rows sorted by the four counts. Creator numbers have no continuity across weeks. Older frozen rows may only have known/unknown totals. |
| «Качество» → «Связь» | Daily voice quality for all closed stays or one client, media region and room category combination, with links to call history and feedback. |
| «Привлечение» → «Сайт» | Site pageviews, visits by source, CTA clicks and distinct-visit CTA rates for the selected period. |
| «Аудитория» → «Люди» | Account and guest lists paginated by last observation, with up to 90 selected Moscow dates. A row contains an opaque reference, kind, account display name or guest pseudonym, the Moscow week of first observation, the date of last observation and a recency bucket. List filters use fields visible on the row. Audited detail shows milestones, coverage, recent qualifying actions and up to eight short room references. Detail also shows the most recent in-window voice name for unlinked guests or an opaque reference to the current account card for linked guests. |

Voice steps count distinct people and must occur in order within one room:
valid link open, explicit attempt, confirmed admission, then five continuous
minutes of confirmed overlap. The other person can change if there is no gap.
Strict registrations must follow activation within the entry window.
Registrations without activation use the registration week. Virality counts
an eligible guest arrival once per creator in the entry week, with joined
guests based on confirmed presence. A linked registration is credited to at
most one eligible room. The strong link keeps completion flags once the
corresponding weeks freeze so evidence removed by a later scrub cannot move
credit to a second room. Live-group concurrency resolves strong and then weak
links at the report reference time before counting overlap. Frozen group totals
are preserved. Weak links deduplicate distinct people without reassigning an
activity, cohort or credit.

People routes require `people.view`, granted to admins and superadmins.
They send `Cache-Control: no-store`. Raw account, guest and room IDs, address
keys, IPs, tokens and message content are omitted. Each successfully served
detail requires a committed `person_detail_read` audit entry in `admin_actions`
with the staff actor and an opaque account or guest reference. Opening a linked
account card requires its own committed entry under the same permission. An
audit failure fails the request. Recent actions, rooms and guest names have a strict
90-day cutoff even before cleanup. Expired detail shows the retained milestones.
Voice action counts on a card count qualifying closed stays in that window.

The exact acceptance timestamp in the call's history is removed under the
history lock after the relevant cutoff is materialized. The remaining capture
marker keeps precise-era calls from being counted again by the legacy
approximation. The reporting migration keeps acceptance fields, archived
attribution and audit records through rollback.

For a guest message, the chat repository uses the authenticated voice seat
and captures the guest attribution after the message commits. Capture stores
the action key and time without message content or a room identifier. These
writes use the shared capture budget and 1.5-second SQL statement and lock timeouts
and run independently of the maintenance advisory lock. The detail survives
room and message deletion. The database guard permits deletion in guest
erasure or in scheduled cleanup after materialization covers the cutoff.

## Daily voice quality

See the [voice quality and diagnostics plan](VOICE_QUALITY_PLAN.md) for proposed changes to staff summaries, measurement and incident investigation.

Version 1 of `voice_session_samples.diagnostics` groups observations by the active
receive engine and the minute of server receipt. Elapsed milliseconds come from
the client's monotonic clock. Interpret elapsed values as collector intervals
that can span a minute boundary.
Baseline reads, engine switches and gaps over ten seconds carry no elapsed
coverage. Audio counters separate microphone tracks, screen audio tracks and
native aggregate receive. A signal is present for a poll when every measured
source in its group supplied it. Source continuity counts and each signal's poll
count indicate coverage. An absent value means unknown.

The browser's received sample count includes concealed samples. Silent
concealment is a subset of all concealment. To find the average actual or target
buffer delay in seconds, divide that delay's sample-seconds sum by its emitted
sample count. Native listener totals pair concealment and events with the
decoded sample denominator, using emitted buffer samples where the decoder
count is unavailable. The legacy native concealment estimate excludes silent
concealment where reported. Shared browser output has its own duration, synthesized
duration and underrun counts. See [WebRTC statistics definitions](https://www.w3.org/TR/webrtc-stats/).

Each Moscow date has all-stay totals and separate rows for each observed
client, media region and room category combination. Desktop app, browser
and mobile are separate client kinds. Mobile apps and mobile browsers share
the mobile category. The region is the stay's final media region. Room
categories are static main, temporary main, widget, direct call, personal
Meet and unknown. Values missing from older stays use the unknown category.
Small breakdowns keep their actual counts.

A closed stay contributes once to each date it overlaps and contributes its
confirmed voice time within that day. Older stays use operational join and
leave times where confirmation was unavailable. A poll minute belongs to the
day of its recorded minute when any of its time overlaps confirmed presence.
Coverage includes the count of sampled minutes and a separate
observation count for each signal. Loss is the client's uplink packet loss,
jitter is the average time spent in the jitter buffer, and RTT is the
average round trip. Concealment and gaps use the listener side, with the
same minimum speech and per-minute calculation as the call history. For
these five signals, the median and p90 interpolate between measured
minute values and the worst is the maximum. Poll verdicts are the original
good, unstable and bad counts. Their median, p90 and worst are the ceiling
ranks in order of severity. A missing measurement has no percentile, and
a measured zero stays zero.

The sample schema starts on October 31, 2026 at 12:00 UTC. Earlier dates
have partial coverage and can still contain stay and voice-minute counts.
Surviving stays with previously scrubbed detail also mark a date partial.
Current dates are provisional. A stay recorded after a date was frozen
increments its late-record coverage count and leaves its stored totals fixed.

The history transaction freezes the dates that are about to lose stay
dimensions or samples. Each date must meet the seven-day completion rule.
Database triggers require a quality snapshot for the clipped interval before deleting its samples or call events and before
clearing the stay dimensions that those snapshots use. Person erasure can
still delete a stay and its dependent detail. The 90-day detail retention
and scrub cutoffs are unchanged. Frozen rows and their protection survive
rollback and reapplication. Only dates, dimensions, counts, distributions,
coverage, the timezone, definition version and calculation time are stored
in the durable quality table.

For deliberate uninstall, also remove the `metrics_guard_quality_*` and
`metrics_mark_late_quality_stay` triggers and their functions before dropping
`metrics_voice_quality_days` or the sample and event tables.

## Product room creation

`GET /api/admin/metrics/room-creation` requires `stats.view` and takes the
same inclusive Moscow dates as site acquisition, with a 30-day default and
a 366-day maximum. It returns totals and account, guest, permanent and temporary
counts overall and for each button, plus one total per Moscow date. Each room
counts once in its creator category and once in its room type category.
The first successfully recorded day is `trackingSince`. Before that day,
daily totals are null and a wholly earlier range has no totals. A covered
date with no recorded creations has a zero. The first date may be partial,
and today's total continues to grow.

Only successful product room creations through `POST /api/rooms` enter
`metrics_room_creation_days`. Its only columns are Moscow date, button,
creator category, room type, and an aggregate count. The table keeps no person
or room identifiers and is excluded from retention and erasure. API rollback
preserves the table. The metrics upsert runs independently of the response.
If the write fails, the room remains available and that creation is absent
from the totals.

| Button | Origin |
| --- | --- |
| `site_cta` | `start=room` from the public site, including creation through the lobby dialog or permanent-room offer. |
| `guest_home` | Create from the guest home page without an offer. |
| `permanent_room_offer` | Continue as a guest or create through the lobby after signing in from the offer opened on the guest home page. |
| `lobby` | Open the create-room dialog from the lobby. |
| `mobile_start` | Press create on the mobile start screen. |
| `room_start` | Press create on the start screen in the room client. |
| `unknown` | The client omitted the button or sent an unrecognized value. |

Apply the app database migration before starting the API that writes these
totals. An updated API can count creations from old web clients as `unknown`
until the updated web bundle is in use.

## Public-site acquisition

`GET /api/admin/metrics/acquisition` requires `stats.view` and returns only
aggregates. It supports the same inclusive Moscow date range as the product
report, up to 366 dates with a 30-day default. An accepted visit or CTA is
evidence of collection on its Moscow date. An empty date can mean an outage,
disabled collection, or no traffic, and is unavailable. A range with a mix of
observed and unavailable dates reports totals from the observed dates and marks
them partial. A date with events is also partial unless the API recorded collection
as enabled for the full Moscow day. The API stores enable and disable transitions
in the main database at startup and records a disable on graceful shutdown.
Configuration changes take effect when the API restarts. An abrupt shutdown
does not record a disable. The response includes the number of observed dates. An unreachable
database or a range without any observed dates produces an unavailable section.
The optional `days` array holds one entry per Moscow date of the range, in order,
with `pageviews`, `visits`, `createRoomClicks`, `downloadClicks` and `browserClicks`. A date without an
observed row, including a date before `trackingSince`, has null values, not zero.
The non-null values add up to the report totals.
Today is provisional. Frozen daily totals retain their collection evidence.

The tracker counts links to `/app?start=room` on tracked pages as `create_room`,
including «Создать комнату» and «Показать экран». The `createRoom` report metric
includes the click count, visits with at least one click, and their share of all visits.
On `/download`, `download` counts platform download clicks («Скачать»), and
`open_in_browser` counts its browser CTA («Открыть в браузере»). These measure clicks.
The download click is distinct from the transfer of an installer or the first
launch. Each rate uses the number of tracked visits with that CTA divided by
all tracked visits in the same scope. The source of a visit is the first
recorded pageview's category, or the first recorded click's category if no
pageview arrived. Visits use the stock Umami visit ID. The collector discards
Umami's cache token, so a change of Moscow clock hour starts a new visit.
A tab key also rotates after 30 minutes idle. A tracked visit may contain only
a click, for example when the pageview failed. Daily counts are additive:
the version's hour boundary aligns with Moscow midnight.

For an existing installation, reapply `config/umami/acquisition.sql` as
`umami_owner` using step 3 below. Apply it before releasing the updated tracker
so retention can include the new event. The migration appends click and visit
columns, preserves existing frozen rows, and can be reapplied. Existing API
versions can read the upgraded views. The new API omits `createRoom` and
`createRoomClicks` until the new columns are available and still reports the
other site metrics. Frozen dates from before the event shipped have zero recorded
create-room clicks and visits.

### Collector and persisted fields

The pinned image is `ghcr.io/umami-software/umami:3.5.1@sha256:3a7d6bc4a873db874c0674fd38cddb2507d416dc7beccacd19e2d196d02222a0`.
The pinned [collection route](https://github.com/umami-software/umami/blob/v3.5.1/src/app/api/send/route.ts)
and [client detection](https://github.com/umami-software/umami/blob/v3.5.1/src/lib/detect.ts)
derive identifiers and device and location dimensions even for some omitted
input fields. A narrow API adapter accepts only an allowlisted public path,
source bucket, event name and random tab key. It sends a fixed loopback IP,
fixed user-agent value and empty browser, OS and device fields to Umami.
Loopback bypasses location lookup. The server mixes the tab key into a daily
salt and discards the raw key. The browser does not receive Umami identifiers
or tokens. The adapter's rate limit uses an in-memory key derived from the
client address, and its request log omits the intake path.

The pinned PostgreSQL [writer and schema](https://github.com/umami-software/umami/tree/v3.5.1/prisma)
store the following populated analytics fields:

| Table | Fields populated |
| --- | --- |
| `website_event` | Internal event, website, session and visit IDs, server timestamp, fixed site hostname, allowlisted path, event type, CTA name for clicks and source bucket in `tag`. |
| `session` | Internal session and website IDs and server timestamp. |
| `voice_room_analytics.frozen_acquisition` | Moscow date, coarse source, pageview and visit counts, CTA click counts and clicked-visit counts. |
| `voice_room_analytics.frozen_day` | Moscow date and calculation time. |

Query and fragment values, raw referrers, titles, location, screen, language,
device, browser, OS, event properties, session properties, attribution IDs and
real IP and user agent are omitted or blank. The tracker sends no cookies.
Umami's own telemetry is off. Its device-based bot filter is off because the
adapter supplies a constant user agent.

Caddy allows `GET` and `HEAD /site-analytics/tracker.js` and
`POST /site-analytics/collect` on the canonical origin while collection is
enabled. The static loader at `/site-analytics-loader.js` checks privacy
signals and loads the tracker asynchronously. The collector also enforces
origin, DNT/GPC, a bounded body and a per-address rate limit. Caddy strips
cookie, authorization and referrer headers before proxying. No Umami
dashboard or raw Umami API route is published.

### Operator setup and restore

Run these steps only after approval. Publish and verify the updated policy
first on both the public and app origins. The main stack has no extra database
initialization hook and the PostgreSQL data directory already exists. In the
existing project directory, create the additional database with the local
PostgreSQL operator account:

```sh
docker compose exec postgres sh -c 'exec psql -U "$POSTGRES_USER" -d postgres'
```

```sql
CREATE ROLE umami_owner LOGIN;
CREATE ROLE umami_reader LOGIN;
CREATE ROLE umami_retention LOGIN;
\password umami_owner
\password umami_reader
\password umami_retention
CREATE DATABASE umami OWNER umami_owner;
REVOKE ALL ON DATABASE umami FROM PUBLIC;
GRANT CONNECT ON DATABASE umami TO umami_reader, umami_retention;
```

Deploy this release with collection and the profile off on the first setup.
Refresh the installed managed logging override before enabling the profile, using the installer in
[Logging](./LOGGING.md#install-and-activate). In the stack's protected `.env`,
add `site-analytics` to `COMPOSE_PROFILES`
so subsequent rollouts keep the services in the project. Set these values
with URL-encoded role passwords and a separate random secret (`openssl rand -hex 32`):

```dotenv
SITE_ANALYTICS_ENABLED=false
UMAMI_DATABASE_URL=postgresql://umami_owner:<password>@postgres:5432/umami
UMAMI_READER_DATABASE_URL=postgresql://umami_reader:<password>@postgres:5432/umami
UMAMI_APP_SECRET=<random-secret>
UMAMI_WEBSITE_ID=<uuid-from-private-dashboard>
UMAMI_DASHBOARD_PORT=3033
```

1. Run `docker compose up -d umami`. In the `voiceroom` journal namespace, check the Umami container's syslog tag for completed migrations and server readiness. Umami is limited to 384 MiB.
2. From the operator workstation run `ssh -N -L 3033:127.0.0.1:3033 <approved-host>` and open `http://127.0.0.1:3033`. For a second stack on the same host, set a distinct `UMAMI_DASHBOARD_PORT` and use it as the remote tunnel port. Change the initial Umami administrator password immediately, then create one website for the canonical public host. Keep website sharing and all additional capture features disabled. Copy the website UUID into `UMAMI_WEBSITE_ID`.
3. Run `docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U umami_owner -d umami < config/umami/acquisition.sql`. As `umami_owner`, insert the site row with the selected UUID and the actual Moscow activation date before opening intake. For an existing site, reapply the SQL and keep its existing row.

   ```sql
   INSERT INTO voice_room_analytics.site (website_id, tracking_since)
   VALUES ('<website-uuid>', '<YYYY-MM-DD>');
   ```

4. Install the retention timer below. Publish the site bundle with its tracker
   using the normal release procedure. Set `SITE_ANALYTICS_ENABLED=true` and
   apply the configuration to the API and Caddy for the approved acceptance soak.

### Host retention timer

From the deployed project directory, create a root-only file with the raw
`umami_retention` role password on one line. Use a distinct instance name
for each stack on the host. This example uses `production`:

```sh
sudo install -m 0600 /dev/null /root/voiceroom-umami-production-password
sudoedit /root/voiceroom-umami-production-password
sudo bash scripts/umami/install.sh production "$PWD" /root/voiceroom-umami-production-password
sudo rm /root/voiceroom-umami-production-password
systemctl status voiceroom-umami-retention@production.timer
sudo journalctl --namespace=voiceroom -u voiceroom-umami-retention@production.service -n 30
```

The installer enables hourly catch-up with systemd before the initial purge.
If the initial purge fails, the installer reports the failure and the timer stays enabled.
It installs the SQL, launcher and role credential outside the checkout. The
launcher uses `docker compose exec -T postgres psql` against the existing
database, including after an application rollback that removes Umami. The
database operation takes the local history advisory lock for one transaction
at a time. It freezes each eligible Moscow day in its own transaction before
deleting expired events, sessions and auxiliary or orphaned identifiers in
committed batches of at most 5,000 rows. The cutoff is 2,160 hours before the
run started. A retry resumes from already committed days and batches. The
guard blocks deleting expired event rows without a frozen day. The reader
role can select the aggregate and coverage views. The retention role can
execute retention routines. Both roles lack access to raw event and session
tables.

To disable collection, set `SITE_ANALYTICS_ENABLED=false` and apply it to the
API and Caddy. The timer keeps running with collection off and through
application rollback. The Umami database, frozen totals and guards survive
rollback. The default deploy backup covers the main database. If you back up
`umami`, use the same local access and backup retention controls. After
restoring `umami`, keep collection off, verify roles and the site row, reapply
`acquisition.sql` as `umami_owner`, then run:

```sh
sudo systemctl start voiceroom-umami-retention@production.service
```

For deliberate uninstall after decommissioning the analytics database, stop
and disable the instance and remove its credential and project path:

```sh
sudo systemctl disable --now voiceroom-umami-retention@production.timer
sudo systemctl stop voiceroom-umami-retention@production.service
sudo rm /etc/voiceroom/umami/production/pg-password /etc/voiceroom/umami/production/deploy-path
sudo rmdir /etc/voiceroom/umami/production
```

After uninstalling the last instance, remove the shared unit templates,
`/etc/voiceroom/umami/retain.sh` and `/etc/voiceroom/umami/retain.sql`, then
run `sudo systemctl daemon-reload`.

For erasure, handle requests through the published privacy contact. A current
visit can be located with the random `id` in the requester tab's
`sessionStorage['vr-site-analytics-visit']` and the Moscow date(s) it was
active. Accept the key privately as proof of the visit, with no account or IP
lookup. For the pinned release, derive the session ID using its [UUID and salt
algorithm](https://github.com/umami-software/umami/blob/v3.5.1/src/lib/crypto.ts).
In the following command set the visit key, date, and configured website UUID
in the operator shell:

```sh
docker compose exec -T umami node - "$visit_key" "$moscow_date" "$website_id" <<'NODE'
const {createHash} = require('node:crypto');
const [key, day, website] = process.argv.slice(2);
const hash = value => createHash('sha512').update(value).digest('hex');
const daySalt = hash(new Date(`${day}T00:00:00+03:00`).toUTCString());
const name = hash(website + '127.0.0.1' + 'VoiceRoom Analytics' + hash(daySalt + key) + hash(process.env.APP_SECRET));
const dns = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');
const id = createHash('sha1').update(dns).update(name).digest().subarray(0, 16);
id[6] = (id[6] & 15) | 80;
id[8] = (id[8] & 63) | 128;
console.log(id.toString('hex').replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5'));
NODE
```

Run a purge first. Then connect as `umami_owner` and set the variables in
`psql` with the website UUID and the derived session ID:

```sql
\set website_id '<website-uuid>'
\set session_id '<derived-session-uuid>'
BEGIN;
DELETE FROM public.website_event WHERE website_id = :'website_id' AND session_id = :'session_id';
DELETE FROM public.session WHERE website_id = :'website_id' AND session_id = :'session_id';
COMMIT;
```

If the tab key is gone, there is no stored account, IP or other lookup that
can recover the visit. Frozen daily totals contain no visit identifiers and
survive erasure.

### Host acceptance

On the approved 4 GiB host, run two equal 10-minute windows during comparable
voice, screen-share, messaging and landing-page traffic. Run the baseline
with collection off, then repeat with the tracker working and a successful
retention run during the window. Start the enabled window after Compose has
settled. In a separate shell during that window, run
`sudo systemctl start voiceroom-umami-retention@production.service`, exercise the two public
CTAs, and check that «Привлечение» → «Сайт» receives the counts. Use the same probe below
for both windows, with `label=baseline` or `label=enabled`. Leave API request
logging at info for both runs. Run the probe in Bash as a journal reader.

```sh
set -euo pipefail
api_container=$(docker compose ps -q api)
api_metadata=$(docker inspect --format '{{.Name}} {{.Id}}' "$api_container")
read -r api_name api_id <<< "$api_metadata"
api_tag="voiceroom/${api_name#/}/${api_id:0:12}"
start=$(date -u +%s)
docker compose ps -q | xargs -r docker inspect --format '{{.Name}} {{.Id}} {{.RestartCount}} {{.State.OOMKilled}}' | sort > "$label.containers.before"
for i in $(seq 1 120); do
  awk '/^SwapTotal:/ { total=$2 } /^SwapFree:/ { print total-$2 }' /proc/meminfo
  sleep 5
done > "$label.swap-kib"
end=$(date -u +%s)
docker compose ps -q | xargs -r docker inspect --format '{{.Name}} {{.Id}} {{.RestartCount}} {{.State.OOMKilled}}' | sort > "$label.containers.after"
journalctl -k --since "@$start" --until "@$end" > "$label.kernel"
grep -Ei 'out of memory|oom-kill|killed process' "$label.kernel" > "$label.oom" || true
journalctl --namespace=voiceroom --since "@$start" --until "@$end" \
  --output=json --all --no-pager "SYSLOG_IDENTIFIER=$api_tag" |
  python3 scripts/api-journal-p95.py | tee "$label.api-p95"
awk 'NR==1 { start=$1; max=$1 } $1>max { max=$1 } END { print "swap growth KiB", max-start }' "$label.swap-kib"
diff -u "$label.containers.before" "$label.containers.after"
test ! -s "$label.oom"
if grep -q ' true$' "$label.containers.after"; then
  echo 'A container was OOM-killed' >&2
  exit 1
fi
```

Pass when enabled swap growth is zero, the kernel and containers record no
OOM, and enabled API p95 is at or below baseline for comparable request counts
and mix. Repeat an unrepresentative window. The host acceptance result is
pending an operator run.

## Desktop lifecycle and adoption

The packaged Desktop app owns a random UUIDv4 installation ID in Electron
`userData`. The app creates a new ID after that storage is reset. The installer
stays silent. The app checks «Отправлять анонимную статистику» (enabled by
default) before collecting and again before every send, including queue drain
and activation. Turning it off drops all pending statistics. On re-enable the
client sends newly collected facts and does not reconstruct observations from
when the setting was off.

### Wire contract for VoiceRoomDesktop

Both POST requests take JSON, with a 1 KiB body limit and a shared rate limit
of 120 requests per minute per address key. Lifecycle intake admits up to
10 unseen installation IDs per address key and Moscow date of receipt.
The daily counter stores the keyed address and a count without installation
IDs. Cleanup removes expired counter dates. Known installations continue to
send under the request rate limit. Successful ingestion, duplicates and facts
ignored by the enrollment cap return `200 {"ok":true}`. Drop completed or
rejected facts. On transport errors,
`429` or `503`, retry within the applicable lifetime, subject to the setting,
with backoff and the same payload. Schedule intake independently of sign-in,
registration, launch, update and call handling.

- `POST /api/metrics/desktop/lifecycle` sends one fact with credentials omitted.
  Supply lowercase UUIDv4 `installationId` and `factId`, `at` as canonical UTC
  ISO time with milliseconds, `version` as numeric major.minor.patch with an
  optional prerelease suffix (up to 64 characters), `platform` from
  `win32 | darwin | linux | unknown` and `arch` from
  `x64 | arm64 | ia32 | arm | unknown`. Extra fields are rejected, as are
  timestamps more than five minutes ahead of the server or more than seven days
  before receipt. Facts dated before intake was enabled are acknowledged and discarded.
  The reported time supplies the lifecycle observation date and the daily-use
  deduplication key. The server records its own receipt time for funnel ordering.
- `kind: "first_launch"` records the first launch once per installation.
  `kind: "launch"` is a separate fact for each primary-process start,
  including the first start. `kind: "version_update"` records a confirmed
  update and gives the version actually running after the update. Generate
  one stable random fact ID per observation and reuse it across retries.
- `kind: "daily_use"` adds three booleans, `shellVisible`, `inCall` and
  `trustedUsage`. Accumulate these locally for one Moscow date and send one
  completed summary for the date. Use the time of the first qualifying
  signal on that date as `at`, or any observation time on that date if all
  three flags are false. A visible shell, a call or other trusted indication
  of deliberate app use qualifies. A background process in the tray with
  all flags false supplies only a daily observation. The server accepts at
  most one summary per installation and Moscow date.
- `POST /api/metrics/desktop/activation` takes only `{"installationId":"<uuidv4>"}`.
  The hosted app sends it with its same-origin session cookie immediately
  after a completed sign-in or registration, using the installation ID from
  the trusted shell bridge. The server requires the configured site Origin,
  the matching request host and the Desktop user-agent marker. The session
  must be valid and issued to a Desktop user agent in the preceding 15 minutes.
  The server reads the session without refreshing it or recording account
  activity. It resolves the account and uses the server's session creation time.
  Send the first-launch fact before requesting activation when possible. If it
  has not arrived, activation returns `503` and leaves the installation and
  session unchanged. Retry using the same body and session while statistics
  are enabled. The hosted app checks `voiceRoomDesktopStatistics.pendingActivation()`
  before each attempt and calls `completeActivation(installationId)` after a
  successful response. The shell returns null for an opted-out installation or
  after its eligible activation has been acknowledged. A session can
  pair one installation, and an installation can pair once. During a
  retry the hosted app must still have the same session and enabled setting.
  The client owns the knowledge that this is the installation's first
  eligible authentication. The server can verify the session and request
  checks, while the platform marker and installation ID are client assertions.
  The random installation ID is a secret that the bridge exposes only to the
  trusted hosted app and that the product never shows to other users. A caller
  that obtains another installation's ID can misattribute one activation with
  their own eligible session. The pairing grants no authority. Repeats and later
  pairings leave the first activation intact, including after account
  erasure. Lifecycle facts and person activity remain independent.

### Reporting, retention and erasure

`GET /api/admin/metrics/desktop` requires `stats.view`. It accepts inclusive
`from` and `to` Moscow dates, defaulting to 30 days and capped at 366 days.
The adoption panel shows counts of observed first launches, primary launches
and confirmed version updates in the selected dates. Activation and use count
distinct installations in first-launch cohorts whose full 30-day observation
window has elapsed. Cohort dates and the inclusive lower and exclusive upper
bounds use the earlier of the first launch's reported time and server receipt.
Use is timed by server
receipt and activation by server session creation.
The 30-day denominator excludes installations with an open window. Use
requires at least one qualifying daily summary within the window. The panel
labels Desktop lifecycle and use as app-reported. Lifecycle coverage starts
when the server accepts its first lifecycle fact. The section is unavailable
before that. The response identifies partial and provisional
periods and counts late records affecting frozen dates.

The optional `lifecycle.days` array holds `firstLaunches`, `launches` and
`versionUpdates` for every Moscow date of the range, in order. It combines frozen
anonymous daily totals with live detail exactly as the totals do, so the values add
up to them. Dates before lifecycle tracking began are null; a later date without facts is 0.

Site CTA clicks use the acquisition report for the selected dates. Files
are served by the download server, which keeps no count of them, so
`assetDownloads` is always null. Missing sources report unavailable values. The
two sources have independent totals and no cross-source identity.

The first launch, first activation, last launch and last known version are
kept until installation erasure. The activation table is the only link to an
account. Soft and hard account deletion remove that row. The first activation
timestamp remains on the installation to preserve its adoption milestone
and prevent a later account from claiming it.

The history cleanup transaction deletes identifiable facts 90 days after
server receipt. Before deletion it folds expiring facts and mature cohorts into
anonymous daily totals. A date remains open until the whole Moscow day and its
30-day cohort windows are before the cutoff. Open totals combine the retained
detail with the anonymous counts. A database guard requires a persisted day
and cutoff before deleting facts. An admitted observation contributes to any
open period it affects. If its lifecycle count belongs to a frozen date, it
increments that date's late-record counter once and leaves the total fixed. Cleanup and
operator erasure use the existing history advisory lock. The schema and guard
survive migration rollback and reapplication.

For installation erasure, run
`npm --workspace @voiceroom/api run metrics:erase-desktop -- <installationId>`.
The command deletes identifiable facts, milestones and any pairing in one
transaction and reports the number of deleted installations. It keeps a
SHA-256 hash of the random UUID and the erasure time to suppress retransmitted
facts for that installation. Anonymous frozen totals remain available.

## VoiceRoom R statistics

VoiceRoom R sends one report about one finished local day to
`POST /api/metrics/r`, at most once per id and day in the normal case. The
contract is `RStatisticsReport` in
`packages/shared/src/contracts/r-beta.ts`. These statistics are never joined
with accounts, stays in voice or call quality data.

- The route needs no session and reads no cookie or `Authorization`. It stores
  no account or address. Its request log line has no `userId` and no `ipHash`,
  and the body is never logged.
- The address keys an in-memory limiter (60 requests an hour) as the keyed hash
  of `lib/ip-key.ts`. The limiter is not persisted.
- The body is limited to 16 KB; unknown fields are refused. `day` may be at most
  14 days old and one day ahead of the server's UTC date.
- `(id, day)` is unique: a later report replaces the earlier one.
  `r_statistics_reports` keeps the report and the date it arrived, no time.

The API maintenance task `r_statistics_fold` deletes reports
`R_STATISTICS_KEEP_DAYS` (90) days after their `day` and adds them, in the same
statement, to `r_statistics_days`: per day, app version, processor and video
cards, the number of reports, the sums of launches, unclean ends, freezes,
encoder fallbacks and minutes, and the medians over reports of the median CPU,
the 95th percentile and the memory. A processor and video card combination with
fewer than 3 reports (so fewer than 3 ids) in a day and app version is stored as
`other` without video cards. The totals carry no ids and are kept.

`GET /api/admin/metrics/r?from=&to=` needs `stats.view` and answers
`RStatisticsSummary`: distinct ids, versions, the top processors and video
cards, voice and stream medians, encoders with their median frame rate, the
hardware share of stream minutes, and the sums of unclean ends, freezes and
fallbacks. It reads only the reports still kept one by one (at most 90 days,
30 by default). An id changes every calendar month, so distinct ids over a
longer range are not distinct computers. Read `r_statistics_days` with SQL for
older days.

