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
