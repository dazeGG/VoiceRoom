# VoiceRoom legal compliance

What the service does to meet Russian law (152-FZ on personal data, 149-FZ on
information, art. 1253.1 of the Civil Code on intermediaries), what is still
the operator's job outside the code, and the questions left for a lawyer. This
is an engineering summary, not legal advice.

## In the code

| Requirement | Where |
| --- | --- |
| Published personal data policy (152-FZ art. 18.1 part 2) | `/privacy` — `apps/web/src/features/legal/PrivacyPolicy.vue` |
| Public-site analytics disclosure | The public site footer and app privacy links open the same `/privacy` policy |
| Terms of use: minimum age 14, forbidden content, reports, intermediary liability | `/terms` — `TermsOfService.vue` |
| Attribution required by CC BY 4.0 (Twemoji, DB-IP, Font Awesome) and other licences | `/licenses` — `Licenses.vue` |
| Acceptance at sign-up | the notice above «Создать аккаунт» (Create an account) in `AuthDialog.vue` |
| Legal pages reachable from everywhere, phones included | landing footer, settings sidebar, `lib/platform/mobile-routes.ts` |
| Reports to the operator and removal of any message (art. 1253.1, 149-FZ art. 15.1 takedowns) | `POST /api/reports`, the admin app's reports section (`apps/admin`), `apps/api/src/domains/reports` |
| No IP address kept in the database: stays in voice, room creators and guest room bans keep a keyed hash of it (an IPv6 address by its /64) | `apps/api/src/lib/ip-key.ts`; old guest bans are keyed by the API's `room_ban_ip_key` maintenance task |
| Backups no older than 30 days | `scripts/cd/prune-backups.sh`, run by `remote-deploy.sh` after each rollout |

Facts the pages state (operator, contact address, retention periods) live in
`apps/web/src/features/legal/legal-info.ts`. When the code changes a
retention period, change it there too.

Voice and activity detail is scrubbed after 90 days. Scrubbed stays retain their
join and leave times, recorded room category, media region and region-switch
flag. Non-identifying aggregate counts stay available. Pseudonymous milestones
keep the first and last known sightings, first known voice connection and
registration where available, with their observation window and a
partial-coverage flag. Milestones remain until the applicable erasure.

Voice quality diagnostics add numeric totals to the existing participant-minute
records, including sample counts, buffer delay, output underruns and measurement
coverage. They follow the same retention and erasure rules as the minute records.

Account deletion removes account milestones and identifiable account detail.
Guest erasure is a separate operation. It requires the browser's guest UUID
and removes its guest milestones and closed stays. The service keeps a hash of
the UUID and the erasure time to discard older stays that close later.
Call-feedback authorship follows its own retention. See [Product metrics history](METRICS.md).

The web app keeps up to one minute of numeric call snapshots in memory. A
negative rating can include them only with explicit consent. The attachment
contains latency, buffer, outgoing packet and microphone duration counters,
with relative timing and the receive engine. It contains no audio, messages
or participant identifiers. The upload uses the existing installation id to
find the finished stay. Attachments expire within seven days and are deleted
with the stay during account deletion or guest erasure.

## Operator checklist

1. **Server location.** 152-FZ part 5 art. 18 requires personal data of
   Russian citizens to be collected and stored in a database in Russia, and
   the policy says so. Check the prod VPS location in the Aeza panel; if it is
   abroad, move the service before publishing the policy.
2. **Mailbox.** Done: `support@voiceroom.ru` runs on VK WorkSpace, with MX, SPF,
   DKIM and DMARC published; SPF, DKIM and DMARC passed in Gmail on 2026-11-01.
   The policy and the terms give it for data requests and complaints. Requests
   must be answered within 10 working days. The `mailru-domain` TXT record that
   verified the domain is no longer in DNS; put it back alongside SPF if VK
   WorkSpace reports the domain as unverified.
3. **Platform administrator.** Put your account id into
   `PLATFORM_ADMIN_USER_IDS` in the host `.env` (find it with
   `SELECT id FROM users WHERE login = '<login>'`), then
   `docker compose up -d api`. That account is a superadmin of the admin app at `https://admin.<DOMAIN>` (it needs a DNS record), where reports are reviewed and staff roles are given.
4. **Notice to Roskomnadzor** (152-FZ art. 22), filed online at
   pd.rkn.gov.ru before processing starts. Values for the form:
   - operator: Ефремов Владимир Владимирович, физическое лицо (самозанятый), ИНН and address as in your documents;
   - purpose: предоставление сервиса голосовых комнат и обмена сообщениями по пользовательскому соглашению; обеспечение безопасности сервиса;
   - categories: иные (логин, отображаемое имя, изображение профиля, сведения об устройстве и городе входа, сообщения, IP-адрес в случаях из политики); subjects: пользователи сервиса;
   - legal basis: п. 5 и п. 7 ч. 1 ст. 6 152-ФЗ;
   - actions: сбор, запись, систематизация, хранение, уточнение, использование, обезличивание, блокирование, удаление, уничтожение; processing: автоматизированная, с передачей по сети интернет;
   - third-party recipient: ООО «Много приложений» (RuStore push delivery of the Android app: device token and notification content);
   - cross-border transfer: нет (Web Push payloads are encrypted end to end; RuStore is in Russia; confirm with a lawyer);
   - database location: the country and hosting provider of the prod server;
   - start date and the person responsible for processing (yourself).
5. **Effective date.** Set `effectiveDate` and `privacyEffectiveDate` in `legal-info.ts` to the day the release that ships a change to the pages reaches prod.

## For a lawyer

- Whether the service counts as an «организатор распространения информации» (information dissemination organizer)
  (149-FZ art. 10.1). Inclusion in the register brings storage of messages and
  metadata and, for messengers, user identification by phone number.
- Whether login-and-password sign-up meets the 406-FZ authorisation rules
  (Russian phone number, Gosuslugi or a system owned by a Russian person), or
  whether the operator's own system counts as such.
- Whether Web Push through Google, Mozilla, Apple or Microsoft is a
  cross-border transfer that needs its own notice.
- Whether a separate consent document is needed beyond the contract basis.
- Whether handing RuStore the device token and readable notification content needs
  the user's consent or an operator's instruction (152-FZ art. 6 part 3), and
  whether the RuStore push service is operated by the same company as the store.
- Whether the RuStore module's own telemetry (below) makes the operator of this
  service responsible for it.

## Known gaps

- The RuStore push SDK in the Android app carries its own telemetry, which we do
  not control: `ru.rustore.sdk:metrics` (`stats.rustore.ru`) and Tracer crash
  reports (`sdk-api.apptracer.ru`). Its classes reference an Android device id,
  the manufacturer and the OS version. The policy words this as "may send": it
  comes from reading the SDK 6.9.1 classes, not from captured traffic, and we
  found no RuStore list of what the SDK sends. Recheck on an SDK upgrade.
- RuStore pushes carry readable text, unlike Web Push; «Скрывать текст
  уведомлений» (Hide notification text) removes the message text, not the sender's name in the title.- Deleted direct messages stay in the database as soft-deleted rows; only room
  messages are purged 30 days after deletion. The policy promises the purge for
  room messages only.
- The production logging profile must be installed before shipping the journal
  retention policy: a separate persistent namespace, hourly rotate/vacuum timer,
  and no Docker dual-log cache. The portable Compose fallback is size-capped but
  has no time-based expiry; it does not implement the production policy. See
  `LOGGING.md` for installation, verification and delivery limits.
- There is no account-level platform ban; restricting a violator's access is a
  manual database operation today.

## Conversion metrics privacy

The web app reports a sighting on its first visible open and when it returns
after at least 30 minutes continuously out of view. A valid room-link open
or an explicit voice join attempt records the room, time and either the
account from the server session or the existing random guest browser ID.
Events without an available ID contribute only to coverage counters.
The API records who created a room separately from ownership. Registration
can claim a guest ID once after a confirmed guest action such as a valid link
open, voice admission, a message or room creation. Its source is the first
coarse category observed for that guest in the preceding 30 days and may be
unknown («неизвестный»). Sign-in to an existing account records a same-browser
observation for distinct-person counts. A guest with live observations for
more than one distinct account has no usable sign-in link until only one
account remains. Conversion requests omit the HTTP referrer. Raw referrers,
URLs, query values, invite secrets, content and media are excluded from
conversion payloads and storage.

Guest sightings without a confirmed action, link opens, attempts, creator
facts, source detail, same-browser sign-in observations, guest message actions
(guest browser ID and send time), and call acceptances (time and which side
accepted) expire after 90 days unless erased earlier. The quota for new guest
browser IDs temporarily keeps a keyed address and a daily count for the Moscow
date. Scheduled cleanup deletes counts for past dates. The account-to-guest
registration link and durable milestones
remain until account deletion or guest erasure. Guest erasure removes inherited
values from the account milestones while retaining the account's own observations.
It keeps only a hash of the erased guest ID and the erasure time to prevent old
records from reappearing.
Weekly anonymous totals survive detail removal.
Staff with `people.view` can see a person's milestones, action counts and short
references for recent rooms. Each detail or linked account card opened from
People records the staff actor, the person's pseudonymous reference and the time
in the audit log.
The operator reviews the Russian privacy text and publishes it before
enabling conversion collection in production.

## Public-site analytics privacy

The public site's analytics uses self-hosted Umami on the VoiceRoom server in
Russia. It counts views of approved public pages, coarse referral categories
and clicks on «Скачать» and «Открыть в браузере». The browser buckets the
referrer locally. It checks Do Not Track (DNT) and Global Privacy Control (GPC)
before loading the tracker and before sending each event. No analytics cookies
are set. A random key kept in the tab groups events from a visit. The edge and
intake process an IP address transiently for the connection and rate limiting.
The tracker omits browser cookies and HTTP referrers. The collector stores no
raw IP addresses, full URLs, queries, fragments, raw referrers, device data or
account identifiers in analytics.

Authorized staff can see counts. The operator can access recent detail through
the private dashboard and handle erasure requests by email when the visit can
be identified. Scheduled cleanup deletes event and visit detail after 90 days
and retains only non-identifying daily totals by source. Restore the retention
schedule after any restore. Review and publish the Russian `/privacy` text on
the public site and the app before enabling collection. The operator sets the
policy effective date to the publication date.

## Desktop statistics privacy

Packaged Desktop uses a random installation UUID generated locally in
`userData`. Lifecycle intake stores the reported and server receipt times, app version, platform and
architecture for first launch, primary-process launches and confirmed version
updates. A daily summary reports whether the shell was visible, a call took
place or the shell detected deliberate use. Lifecycle intake carries no
account data, URLs, invite secrets or message or call content. The intake
quota stores a keyed address and a daily count of new installations without
installation IDs or raw IP addresses. Scheduled cleanup deletes quota
counters for past Moscow dates.

At the first completed sign-in or registration with statistics enabled, the
trusted shell and hosted-app bridge can pair the installation with the
server-resolved account once to count activation. Lifecycle history remains
installation-scoped. Tray time contributes no person activity. Authorized
staff with `stats.view` see aggregate counts. Desktop statistics are processed
on the VoiceRoom server.

«Отправлять анонимную статистику» is on by default in packaged Desktop.
Turning it off in the Desktop settings stops collection, queued sends and
activation, and drops unsent data. Review and publish the Russian `/privacy`
text before enabling collection in the packaged app.

Identifiable events and daily summaries expire 90 days after server receipt.
The server rejects lifecycle reports more than seven days old at receipt. Anonymous
aggregate history, along with first launch, first activation, last launch
and last known version, persist. Account deletion removes the account link.
Operators handle requests by installation UUID using the procedure in
[METRICS.md](METRICS.md#reporting-retention-and-erasure). Installation
erasure removes all installation detail and milestones. A hash of the UUID
and the erasure time prevent queued facts from restoring those records.

## VoiceRoom R statistics privacy

The policy's section «Статистика VoiceRoom R» states what R sends once a day
when its checkbox is on. A report carries a random id that R replaces every
calendar month, the hardware and Windows version, load, stream quality and
failure counts. It carries no account, session, name or address, and the API
reads and stores none; see [Product metrics history](METRICS.md). Reports are
kept 90 days (`R_STATISTICS_KEEP_DAYS`), then only daily totals without ids, in
which rare hardware is not named. There is no per-person erasure: nothing ties a
report to a person. The data is separate from call quality data, which belongs
to a stay in voice. The default state of the checkbox and the switch itself
live in the VoiceRoom R client, outside this repository.

