# 4DFW CMS

Standalone Node 24 service. Data is stored in SQLite outside the web root. Each installed project gets a distinct slug, sender, directory and contact set. LaundroCat administration links to its assigned project when CMS_URL is configured. A CMS login is independent of mailbox authentication.

## Set up LaundroCat

1. Set up the HTTPS hostname and create a Passenger app with `passenger.cjs` as the startup file. The app root is private. Keep the document root separate.
2. Set `CMS_DATABASE` to an absolute private SQLite path. From the app root run `node provision.mjs gabe@4dfw.biz laundrocat LaundroCat /absolute/private/credential-file`. Provisioning generates a new password only for a new account, saves it mode 0600, and stores its scrypt hash in SQLite. Use the password file through an authorized private channel.
3. LaundroCat defaults to `https://cms.4dfw.biz` and accepts a `CMS_URL` override for the admin link. Its admin link opens `/p/laundrocat/centers`. The public claim finder is `/directory/laundrocat`. Staff review claims using independent evidence and record a decision. Approval is an evidence record and does not alter workspace membership or existing location permissions.
4. Import using `node import.mjs laundrocat < national-centers.jsonl`. The importer requires a physical U.S. address with state, city and ZIP and preserves distinct suites. Conflicting source records remain individually traceable. Acquire independent owner and service evidence.
5. Use the workflow queue to author timed emails and enroll documented opt-ins. Schedule `node process-workflows.mjs` in the hosting account. Supply a verified HTTPS `CMS_ORIGIN` and `CMS_MAILING_ADDRESS` privately and enable `CMS_SEND_ENABLED=true` only when ready. Configure each project's sender as a mailbox authorized by the host. For Gabe’s cPanel inbox schedule `node process-inbox.mjs` before the outbound worker. It attaches exact thread replies to the timeline and pauses scheduled emails. Initial mail sent outside the CMS, replies without thread references, and other channels can be logged manually. The worker records local mail acceptance, and unresolved sends need operator review.

The directory extract is available using `python export-overture.py 2026-11-18.0` with DuckDB installed. This may scan large remote parquet columns. Source coverage depends on available Overture listings and address quality. See [Overture attribution and licensing](https://docs.overturemaps.org/attribution/). Commercial acquisition workflows and prospecting notes are private to each project.

SMS, LinkedIn and social actions, physical mail delivery, tracking pixels and Zapier are pending integrations. The timeline accepts manual records now. Forwarding generally cannot be inferred reliably from an open-tracking pixel. No tracking code runs in outbound campaigns.

## Marketing and CRM rollout

The additive marketing schema initializes through `openStore`. Before a production update, back up the SQLite database with the SQLite online backup API. Preserve the original app files for code rollback. The existing center, owner, claim, queue, and activity tables retain their IDs and data.

With a project membership, open **Audiences**, **Forms**, **Campaigns**, **Automations**, or **Deal board**. Import previews accept up to 500 contacts per batch. Imports never set marketing consent. Each published lead page is routed to its configured center. The optional embed uses an iframe at the page’s `/embed` URL and restricts framing to the configured HTTPS origin. Saved segments can be changed before scheduling; scheduled recipients and personalized copy are snapshotted, with consent and suppression rechecked at dispatch.

Automations use a structured JSON step editor. To advance automations without activating sends, schedule `node process-workflows.mjs` with `CMS_SEND_ENABLED=false`. Any activated automation may create tasks and queue mail. The legacy workflow worker and new broadcast transport share the existing live-send gate. Campaign test messages are restricted to the operator’s project login email and run through the same gate. Messages with unknown transport results remain held for manual reconciliation. The worker never retries an already claimed send automatically.

Optional delivery, bounce, and click events can be ingested through `POST /events/mail`. A trusted adapter must verify the provider’s event first, then send a JSON body with `id`, `kind`, and `messageId`. Supply `X-CMS-Signature` as a 13-digit Unix millisecond timestamp, a period, and the lowercase HMAC-SHA256 of the timestamp plus period and exact body. Configure `CMS_EVENT_SECRET` privately. No external event adapter or click tracker is enabled by default. Local mail acceptance is tracked independently from delivery. Replies to known threads use the existing cPanel inbox worker.

No live sends were used in the fixture. The service inquiry created a contact, consent record, and follow-up task. The test simulated one send and a reply, then confirmed the later queued email stopped. SMS, LinkedIn, physical mail and Zapier remain future integrations.

## Contact research and writing prompts

Open a contact’s **Research** view for public company, professional profile, and news searches. Confirm the name, role, and business before saving a finding as verified. The CMS records the source link, operator, and review date. Public search links are available immediately. To run searches inside the CMS, configure an approved Brave Search API key as `CMS_BRAVE_SEARCH_KEY` in the private Passenger app environment. The integration sends business names, professional names, and the linked business city/state for search. It keeps provider candidates transient. Apollo and ZoomInfo are separate licensed services and are not connected.

Open **Email prompt** from a contact, or use the prompt link in Campaigns. The prompt pulls the project voice, relevant offerings, contact name, linked center, and verified findings. Edit **Project portal voice and offerings** to update the reference copy for a project. The Laundry Center profile starts with wording and page links from the existing site. Prompts are assembled in the CMS and can be copied manually. They do not call an external AI service or send emails.

Outbound mail is plain text and contains no open-tracking pixel. Reporting can accept signed click events when an approved provider adapter is connected. Workflow transport remains under the existing outbound gate.

### First-party campaign tracking

Enable tracking on a campaign before sending. Supply an optional public share copy as plain text, with no private details, personalization, or links. The delivery includes a tracking preferences link that suppresses subsequent collection for that contact in the project. Disabling tracking preserves the original plain-text format. Existing links continue redirecting when collection is disabled.

Authenticated project members can see campaign reports and delivery timelines. Counts describe requests, with unique counts based on distinct delivery IDs per event type. Unknown clients and likely proxy, scanner, and prefetch requests may include activity unrelated to reading. Retention defaults to 90 days and can be set with `CMS_TRACKING_RETENTION_DAYS` (1–365). The regular workflow job prunes events even when sending is paused. Link and share tokens remain available after event expiry.

For optional IP-derived request location, configure `CMS_TRACKING_TRUSTED_PROXIES` with exact immediate peer IPs. Configure the trusted ingress to strip incoming `X-CMS-Geo-Country` and `X-CMS-Geo-Region` headers and overwrite them with its own IP-derived country and optional region. Keep location disabled if the ingress cannot guarantee this. The application does not store raw IPs or user-agent strings. Review Apache, CDN and other ingress access logs separately. Exclude tracking paths or redact IP addresses and opaque tokens at those layers where supported.

### Consent and outbound policy

Migration 5 is additive and runs through `openStore`. Take and verify an online SQLite backup first. Existing suppressions remain effective. Only active legacy opt-ins backed by a consent record become subscribed to the `general` topic. Existing bounces and known marketing handoffs are backfilled when the delivery history identifies them. Imports and ownership claims do not opt contacts in. A form discloses its topic beside the unchecked checkbox. Marketing templates and public forms default to the `general` topic and can use the same custom slug. The contact’s **Subscriptions** page shows consent history, time zone, suppression and eligibility. Campaigns show queue counts and policy reasons.

Keep `CMS_SEND_ENABLED=false` for the cPanel outbound cron. The launch worker also requires `CMS_MARKETING_LIMITS` as a JSON object with owner-approved values for:

- `spacingMinutes`, `cap24h`, `cap7d`, and `expirationHours`.
- `startHour` (0–23), `endHour` (1–24), and IANA `fallbackZone`. End is exclusive. Windows may cross midnight.
- `provider`, `providerPerMinute`, and `domainPerMinute`. Configure `pool` and `poolPerMinute` only when the transport actually identifies its outbound IP or pool.
- Optional `groups` entries with `kind` (`list` or `tag`), `name`, `spacingMinutes`, `cap24h`, and `cap7d`. Matching records across projects use the strictest limits.
- Optional `temporaryBackoffSeconds` for the local MTA temporary failure exit, defaulting to 300 seconds.

Scheduled broadcasts, automated queue items, legacy workflows, and the server-side `queueIntegrationMarketing` entry use the same address ledger. The current CMS exposes no public send API, resend-confirmation handler, or essential transactional template flow. The marketing transport requires a classified marketing message or an authenticated operator preview and rejects transactional messages. Keep account resets, receipts and future subscription confirmations on a dedicated transactional sender with fixed purpose-specific copy. Do not route them through campaign templates.

The cPanel transport uses a stable Message-ID and relies on the local MTA to retry a message after it accepts responsibility. A timeout or unsuccessful handoff remains in review. Verify the Message-ID in the MTA or provider before any operator replay. The current local transport does not expose provider idempotency keys or the outbound IP. Public lead signup abuse counters use the direct peer and a hashed normalized email, separately from outbound limits. Verify that Passenger exposes the client peer before relying on independent per-client limits behind a proxy.

The trusted webhook bridge must verify the upstream provider and sign the existing exact-body envelope. Normalize permanent failures to `bounced` (hard bounce only) and `complaint`; use `temporary_failure` for delivery attempts the MTA is still retrying. Use `throttled` with an integer `retryAfterSeconds` from the provider to pause new sends using that account. The bridge is not provisioned by this migration. Configure DKIM signing to cover both unsubscribe headers and verify a delivered message in a provider sandbox before launch. See [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058).
