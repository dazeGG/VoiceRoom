# Product metrics history

Definition 1 uses Europe/Moscow calendar dates and weeks that start Monday at 00:00. Recorded voice coverage starts on October 15, 2026 at 17:17:58 UTC. Socket dates have day precision. A window that starts before coverage is partial, and a window that has not ended is provisional. Historical actions and guest sightings depend on surviving records. Meaningful activity and cohort coverage identify voice coverage and separately label surviving messages, reactions, calls and room creations. Any window that uses these reconstructed sources is partial.

- A live group is a room with at least 900 seconds of overlap between two or more known people during one week. Clip closed stays to the week and count overlapping tabs of one person once. Sum overlap once per room and deduplicate people who were present during overlap. Report static main, temporary main, widget and unknown rooms. Call and Meet rooms are excluded. Stays without known people contribute to coverage.
- Meaningful DAU, WAU and MAU count distinct people over 1, 7 and 30 dates, including the report date. Qualifying actions are voice stays of at least 60 seconds, messages, reactions, placed or answered calls, and intentional room creation. Voice starts counting on the date of the first qualifying minute. Each window has an account-only count and distinct counts per action. Connected WAU and MAU use account socket activity.
- Retention stores the size of each first-observed cohort and distinct returning members in weeks 1, 2 and 4. A future return week has no count.
- Direct call records give the caller and start time. New calls record the first confirmed acceptance and which participant accepted, even when neither participant ends up connecting. The call's history preserves that fact after the ringing record is pruned. Older calls use first joint connection as an approximation for the recipient's acceptance. Room invites are separate, and ownership alone does not establish who created a room.

The 90-day scrubs remove identifying voice and socket detail. A scrubbed stay keeps its join and leave times, recorded room category, media region and region-switch flag. Person milestones keep the first and last known sightings, first known voice connection and registration where available. They carry the source window and a partial-coverage flag and remain until erasure. Aggregate history is indefinite and carries coverage, its definition version, timezone and calculation time.

Each scrub transaction takes the same PostgreSQL advisory lock. If its clean guard covers the cutoff, it scrubs directly. Otherwise it locks the two source tables for a consistent snapshot, materializes one day ahead, and commits the guard and cleanup together. Periods must have ended at least seven days before the sweep's as-of time. A late source row invalidates the relevant guard. On the next materialization, each frozen row whose normalized inputs change gets one additional `coverage.late_records` and partial coverage for the affected source. The comparison uses surviving detail and previously recorded first sightings. The materialization updates milestones and clears the pending marker. Frozen totals stay fixed.

Database protection, guard horizons, aggregates, milestones and source columns survive a rollback to the previous API. The migration down step removes its catalog entry, and reapplying it preserves the retained data. The older API can scrub only ranges already materialized with a clean guard. Restore a metrics-capable API to advance a cutoff or process late input. Account purge works on either release. A pending account deletion stays restorable during the grace period. In production the guard cannot be removed by an app rollback because down migrations are disabled there.

Deliberate uninstall requires stopping API maintenance and taking a backup. If conversion capture has been installed, remove its triggers, functions, columns and tables first. With the API switched to a version that tolerates removal and the migration catalog rolled back, drop the `metrics_guard_*`, `metrics_invalidate_*`, `metrics_erase_*` and `metrics_discard_erased_guest_stay` triggers from `voice_sessions`, `user_activity_days` and `users` before dropping their functions. Then drop the seven `metrics_*` tables and the `metrics_room_kind` and `metrics_late` columns from the source tables. This discards the frozen history and removes database enforcement of scrub cutoffs and guest erasure.

Run `npm --workspace @voiceroom/api run metrics:history:dry-run` against a migrated database. The report uses the detail available now and defaults to the current 90-day cutoff. To preview a different cutoff, pass `-- --cutoff <ISO 8601 timestamp with timezone>`. The socket cutoff uses the Moscow date of that timestamp. The read-only report shows totals for every covered week and labels stored totals as frozen. It lists the rows a materialization would freeze at the reported horizon, the milestone count, and whether the same checks would let the scrub proceed. Overlap hours are `overlap_seconds / 3600`.

Account deletion and guest erasure are separate operations. For guest erasure, run `npm --workspace @voiceroom/api run metrics:erase-guest -- <guestId>` with the guest browser UUID. The command returns counts of deleted guest milestones and closed stays. The stays' quality samples are deleted with them. A SHA-256 hash of the UUID and the erasure time prevent stays that began before erasure from returning when they close. Stays that begin after erasure can create new observations. Call-feedback authorship follows its own retention. Frozen aggregate totals stay available.

## Conversion capture

The web app records a foreground visit when the app first becomes visible and
again after at least 30 minutes continuously hidden or covered. It sends a
source category on its first sighting. Detection checks an opened room route
first, then the desktop bridge, the site's `entry=site` browser CTA marker,
the exact `utm_campaign` values `community`, `partner` and `launch`, a bare
app address with no referrer, and finally unknown. The API validates the room
and resolves the person from its session or the existing guest browser key.

The conversion intake receives only an event kind, an optional random guest
UUID, a room ID for room events and a coarse category when applicable. It
keeps one valid entry per person and room for each 30-day window. Capture
classifies the entry using the strong link available at the time and stores
the earliest eligible attempt time. Cleanup cannot reopen a stored window. Initial room
links and room links handed to a running desktop shell create entries, including
those that use shallow navigation. Room creation, previews, reloads and returns
leave the entry count unchanged. The caller marks an explicit action in the
WebSocket join command. The API timestamps the attempt before admission. A
link-open request may arrive up to two minutes after the attempt and still start
its funnel. Successful roster admission supplies a timestamp on
the closed stay. Guests automatically placed into voice on opening a link
contribute to admissions for virality, while the strict funnel requires an
explicit attempt. Automatic reconnects do not create an entry or attempt.
When a disconnected seat closes after its reconnect reservation, activation and
occupancy use the recorded loss time. The operational voice hours and history
retain the original seat closure time.

There are at most two HTTP intake requests and two voice conversion writes in
flight per API process. Excess HTTP requests are accepted without a write. The
intake and registration claim run without the maintenance advisory lock. Their
SQL statement and lock timeouts are both 1.5 seconds, and write failures are
logged. Intake accepts at most 20 new guest IDs per address key and Moscow
calendar date. A passive guest's first and last sightings stay in 90-day
detail. A link open, confirmed voice, a message or room creation promotes the
guest to a durable milestone.

Registration claims a guest with a confirmed action at most once inside the transaction
that creates the account. The account inherits the earliest sightings and
voice milestones and keeps its own observation and source dates for guest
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
creator self-traffic is excluded when the creator is known. A deleted,
untracked or expired creator is reported in the unknown bucket. Periods
record collection coverage and mature 30 days after the end of the entry week.
Open weeks keep reflecting late session closures after maturity. Freezing occurs
when the cleanup horizon reaches required detail. Captures beyond a frozen week's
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
and funnel attribution. An entirely frozen report reads the stored rows and
anonymous conversion coverage counters only. Overview refreshes this
report every five minutes and when the window gains focus.

| Screen | Measures |
|---|---|
| «Обзор» | Live groups for the current Moscow week, with overlap hours, unique people, room kinds and unknown-person coverage. Where detail covers it, the previous week is clipped to the same elapsed time and uses stays closed by that point. The page also shows meaningful people and connected accounts. |
| «Продукт» | Daily, seven-day and 30-day meaningful people, the signed-in overlay and action breakdown, with the connected-account baseline. Weekly room kinds and overlap separate shared time from the legacy voice person-hours series. |
| «Продукт» | First-observed account and guest cohorts with W1, W2 and W4 counts and denominators. An eligible return week with no return shows zero. An untracked or future week is unavailable, an incomplete one is provisional, and cohorts below five have counts without rates. |
| «Продукт» | The 30-day voice and registration funnels, source counts and known/unknown creator summaries. The creator breakdown contains anonymous weekly rows sorted by the four counts. Creator numbers have no continuity across weeks. Older frozen rows may only have known/unknown totals. |
| «Продукт» | Daily voice quality for all closed stays or one client, media region and room category combination, with links to call history and feedback. Acquisition and desktop installation measures are reserved for later phases. |
| «Люди» | Account and guest lists paginated by last observation, with up to 90 selected Moscow dates and filters for voice or a linked account. A row contains an opaque reference, kind, account display name or guest pseudonym, the Moscow week of first observation, the date of last observation and a recency bucket. Detail shows milestones, coverage, recent qualifying actions and up to eight short room references. Detail also shows the most recent in-window voice name for unlinked guests or an opaque reference to the current account card for linked guests. |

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
with the staff actor and an opaque account or guest reference. An audit failure
fails the detail request. Recent actions, rooms and guest names have a strict
90-day cutoff even before cleanup. Expired detail shows the retained milestones.
Voice action counts on a card count qualifying closed stays in that window.

The exact acceptance timestamp in the call's history is removed under the
history lock after the relevant cutoff is materialized. The remaining capture
marker keeps precise-era calls from being counted again by the legacy
approximation. The reporting migration keeps acceptance fields, archived
attribution and audit records through rollback.

For a guest message, the chat repository uses the authenticated voice seat
and captures the guest attribution after the message commits. Capture stores
the action key and time without message content or a room identifier. At most
two captures run at once. They use 1.5-second SQL statement and lock timeouts
and run independently of the maintenance advisory lock. The detail survives
room and message deletion. The database guard permits deletion in guest
erasure or in scheduled cleanup after materialization covers the cutoff.

## Daily voice quality

Each Moscow date has all-stay totals and separate rows for each observed
client, media region and room category combination. Desktop app, browser
and mobile are separate client kinds. Mobile apps and mobile browsers share
the mobile category. The region is the stay's final media region. Room
categories are static main, temporary main, widget, direct call, personal
Meet and unknown. Values missing from older stays use the unknown category.
Small breakdowns keep their actual counts.

A closed stay contributes once to each date it overlaps and contributes only
its voice time within that day. Samples belong to the day of their recorded
minute. Coverage includes the count of sampled minutes and a separate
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

The existing advisory lock and history transaction freeze every affected
date, including dates on the far side of the scrub cutoff for a long stay.
The same seven-day completion rule applies. Database triggers require a
quality snapshot before deleting minute samples or call events and before
clearing the stay dimensions that those snapshots use. Person erasure can
still delete a stay and its dependent detail. The 90-day detail retention
and scrub cutoffs are unchanged. Frozen rows and their protection survive
rollback and reapplication. Only dates, dimensions, counts, distributions,
coverage, the timezone, definition version and calculation time are stored
in the durable quality table.

For deliberate uninstall, also remove the `metrics_guard_quality_*` and
`metrics_mark_late_quality_stay` triggers and their functions before dropping
`metrics_voice_quality_days` or the sample and event tables.
