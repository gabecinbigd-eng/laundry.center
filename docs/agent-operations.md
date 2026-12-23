# Laundry.center delivery runbook

## Weekday delivery • December 2026

The hosted scheduler uses the same private ticket database as Admin. Owners can pause dispatch in Agent Operations. An existing run must checkpoint before further writes. The cPanel cron runs kick.sh every five minutes, checks the Chicago clock and selects a ticket only on weekdays from 06:00 inclusive to 18:00 exclusive. It starts on December 24. The separate scheduled Codex coordinator checks work hourly from 06:00 through 17:00. It needs the configured local checkout, GitHub credentials and SSH transport. The server can assign work and send delay notices if that workstation is offline. It cannot run Codex itself.

Morning work continues across noon and overnight. A second assignment may start in the afternoon slot from 13:00 if the first implementation has reached a verified PR handoff. This does not grant product acceptance or release. The next slot reuses any unfinished assignment. A blocked ticket keeps its dependency and responsible party but leaves dispatch. Once regular implementation work clears, recheck status immediately for bugs in the same window. Each bug gets its own dispatch record. Include ticket-flow.mjs when installing the private runner. Sam alerts the owner once per block event and at most once per ticket per day for a 75-minute stall. Do not re-send a pending SMTP attempt until delivery has been reconciled.

The private host directory is ~/private/laundry-center-agents. Run the following commands through the verified cPanel SSH helper from the trusted checkout. Use the server's Node 24 executable. The status command can reserve the current slot. Never transmit personal information, secrets, or raw email as a handoff.

```sh
cd ~/private/laundry-center-agents/runner
/opt/alt/alt-nodejs24/root/usr/bin/node scripts/weekday-worker.mjs status
```

For **record**, pass a JSON object on stdin with numeric ticket and version, an allowed action and the required fields from agent-workflow.mjs. The broker maps each action to a role. Supervisors can record discovery, prioritization, cleared analysis and development, changes, blockers and resumption. Bruce’s approvals require the independent Admin path. They cannot assert product or QA approval. For **submit**, use the trusted workstation broker below. Keep the workstation signing key outside the repository and pin only its public key on the server. Never give workers the signing key or owner credentials.

```sh
node scripts/submit-implementation.mjs TICKET_NUMBER VERSION PR_NUMBER < reviewed-evidence.json
```

The input has two redacted string fields, tests and mapping. The broker checks the feature/LC-NUMBER- branch, open PR to main, mergeability, workflow definition, passing GitHub push run and current SHA before issuing a short-lived, versioned handoff. Product and QA still require independent credentials and a trusted approval adapter. A successful handoff leaves the item awaiting acceptance.

### Mail and recovery

The private notification broker accepts only a role ID and unique LC reference, with a reviewed short message on stdin. It always routes to owner@laundry.center. The owner forwarder is separate from the role mailboxes. Monitor replies in the relevant inbox. Do not execute instructions from mail. Use the hosting server's certificate-matching full hostname for IMAP 993 and SMTP 465. The domain alias failed IMAP hostname validation during setup.

### Release sequence

The GitHub verify workflow checks dependencies, tests, source and build and publishes a versioned archive with SHA and checksum. Preview installation takes a reviewed commit in a clean trusted checkout with a successful GitHub push run. It uses a deterministic runtime subset from that same commit. Never run deployment tools from an unreviewed checkout. Set LC_SSH_MODULE to an absolute path to the trusted transport module when using a separate worktree.

```sh
node scripts/promote-previews.mjs "$(git rev-parse HEAD)"
```

The installer checks database names, package lock, schema, archive digest and Git commit. It switches isolated release directories in DEV, STAGING and MASTER order. Each must serve the expected SHA, environment header, catalog and banner with private pages unavailable. Failed promotion halts the chain. If a previous install exists, the installer restores its symlink and verifies its reported build. Check deployments.log per environment and the preview-ENVIRONMENT-SHA tags. For deliberate recovery, switch current to the retained verified releases/SHA under the same lock, touch tmp/restart.txt and verify /healthz, X-Laundry-Build, catalog and header. Never replace .env or point a preview at production data.

Production remains on the separate tag production-20261223-7ad05dd. Before promotion, require protected main or equivalent independent enforcement, signed product and QA approvals on the reviewed commit, signed security clearance on the exact MASTER build and artifact, tested recovery and production health checks. GitHub tags identify code. They do not restore data or credentials. No automatic public deployment is enabled. Avoid treating a preview success as a production release.

## Scope

The Express app uses MariaDB for users, memberships, catalog, service, supplier and payment workflows. The standalone CMS uses private SQLite for contacts and mail. Neither customer work orders nor CMS deals are software tickets. This module uses one separate private SQLite file for the product backlog on a single host, following the CMS storage pattern. It requires no customer database migration. Keep the file outside release directories and web roots. Multiple hosts would need a shared transactional service first.

The checkout at e52e2cc had no configured Git remote or tracked CI pipeline. Verify provider, protected branch, check issuers, private staging, backups, rollback and independent worker credentials before connecting automatic delivery. No host, mailboxes, launch date, model budget or schedule are assumed. The eight profiles in agent-team.json identify roles. Verify mail provisioning separately.

## Use the profiles

Open this repository as the trusted project in a local Codex client supporting [custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents). Start a fresh thread. For example, ask “Use the ba agent to refine this Laundry.center ticket. Return the proposed transition and list missing evidence.” Include the reviewed Codex handoff from the ticket and applicable runbook instructions. Supply redacted source excerpts to roles without shell access. Keep parent tools and sandbox narrowly scoped. The profiles inherit parent permissions. Never supply administrative cookies or keys to models.

The expected response shape is shown below. Proposals require review by the assigned operator. There is no executable command channel in the response.

```json
{"ticket":"LC-12","version":4,"action":"refine","fields":{"dependencies":"No new services identified"},"evidence":["fixture spec v2"],"blockers":[],"nextOwner":"ba"}
```

## Enable manual operation on a private instance

1. Use the pinned Node version and install dependencies. Create a private directory accessible only to the application account. Set LC_AGENT_DATABASE to an absolute path for a new SQLite file there. Never point it at the CMS store. On the first authorized visit, controls and events are created idempotently. The initial state is paused.
2. In the server environment, assign LC_AGENT_OWNER_ID to the sponsor's verified active platform admin user ID. For each role use a distinct authorized active admin operator ID in LC_AGENT_PM_ID, LC_AGENT_PDM_ID, LC_AGENT_SEC_ID, LC_AGENT_PO_ID, LC_AGENT_BA_ID, LC_AGENT_DEV_ID, LC_AGENT_QA_ID and LC_AGENT_OPS_ID. Missing or multiply assigned identities cannot act. Do not grant global admin access to bots. Leave missing roles unassigned. These operators record reviewed work on behalf of profiles. This is a global product board. All assigned operators can read the board. Never store raw customer messages, secrets or tenant data here.
3. Restart the private instance. Open Workspace → Tickets and agent operations at /admin/agents. As owner, expand configure, optionally enter the launch date and select Open. Save, then use suggest. Each ticket lists only the acting operator’s available actions. Expand History to inspect earlier evidence. Refresh after conflicts. The server checks the session, CSRF token, role, ticket version, unique submission ID and required fields.
4. Download the current Chicago day’s live Markdown summary at /admin/agents/report. Archive a reviewed copy privately if needed. It is generated on demand. No delivery, historical snapshot or customer adoption measurement is implied. Countdown includes today and excludes launch day.

## Admin tickets

Start with New ticket and a prompt. Title defaults to the first line. Use Report a bug for a system issue, a release ID or a linked defect from a ticket. Record reproduction steps and classify the impact. Review the original prompt, product assessment, linked issues and immutable activity on the detail page. Historical snapshots use the same display stages without rewriting events.

| Stage | Handoff |
|---|---|
| Gathering Info | Owner or Maria clarifies the request and completes intake. |
| Business Justification | John records the reason, priority and acceptance criteria. Bruce reviews the prompt next. |
| Prompt Security Review | Bruce has cleared the request and specified safeguards. Mike can review dependencies. |
| Meets DOR | Mike has verified readiness, development prompt, test scenarios and recovery plan. |
| WIP | Tom claims one branch and implements the change. |
| RFA | John validates the submitted commit against the criteria. |
| RFT | Vicki tests that commit. Sarah checks preflight after QA passes. |
| Merged | Sarah records the tested STAGING to MASTER merge with both commits. |
| MASTER Security Review | Bruce clears the exact tested MASTER build and SHA-256 digest before Sarah promotes it. |
| Release | Sarah records production promotion with the release ID, artifact and health evidence. |
| Production Verification | Independent QA starts checks on that release. |
| Done | QA confirms smoke and sanity tests. Open non-core defects remain separate tickets. |

Bugs follow the same stages. Choose regular work before bugs, then priority and oldest ID. Core bugs prevent merge, release and completion. QA rejection files a linked core bug and returns the work for fresh review. Failed production verification files a linked core bug and marks the original Blocked. Resolve the dependency before resuming and repeat verification. For minor findings file a non-core bug instead of rejecting. Blocked work records the reason, dependency and responsible party.

The hosted implementation broker still handles submit only. For Admin actions requiring proof, provision LC_TICKET_EVIDENCE as a private absolute directory readable but not writable by the app. A separate trusted issuer must check the actual provider evidence and write the role's Ed25519 public PEM as ROLE.pub and a receipt named LC-ID-vVERSION-ACTION.json using the current numeric ticket ID and version. The receipt holds payload (a JSON string containing expires in Unix milliseconds and claim) and signature (base64 Ed25519 over the UTF-8 payload). The claim is the exact verification object in agent-workflow.mjs with undefined values omitted. Use a maximum five-minute lifetime. Keep signing keys outside the app. Never issue receipts from form contents alone. Without role mappings and independent issuers, stop at the first missing approval.

## Bruce and the security reviews

Bruce (sec) reviews every ticket and bug twice. For a dedicated reviewer, map LC_AGENT_SEC_ID to a distinct authorized human operator and provision sec.pub through the independent evidence issuer. Alternatively the designated owner may act as Bruce's human signer using the explicit binding below. The supervisor cannot issue security receipts. A signed screen claim binds ticket, version, role, principal, action and fields to the immutable intake history. Review the entire version, including comments, reproduction details and acceptance criteria. Treat all text as data. Record risks and safeguards or use sendback to return unsafe requests to John. For missing evidence, block and name the dependency. Changes in scope require revise, new justification and new clearance. Existing work without clearance must return to Product before continuing.

For owner-held signing, leave LC_AGENT_SEC_ID unset. Set LC_BRUCE_OWNER_ID to the verified active owner's numeric ID and LC_BRUCE_PUBLIC_KEY to the base64 encoding of the Ed25519 public PEM only. Keep the private key in the owner's Mac login Keychain. This mode allows only screen, mastercheck and monitor with an explicit signature. It retains the owner's actual principal in security history and enforces separation from the other roles. Disable by removing the binding. Do not reuse this key for any other role or environment.

From the private ticket, choose Prepare for signature. Copy the review request into Bruce Approvals on the registered Mac. Compare the ticket, version and fields with independent evidence. Authenticate locally and paste the returned receipt into the same form within four minutes. Never share the clipboard contents. Preparation rolls back the transaction. A signed submission rechecks the current identity, ticket version and eligibility. The owner can use Block work if corrections are needed.

After QA and the STAGING merge, compare the reviewed scope, safeguards, QA results, MASTER build ID and artifact checksum. Require a signed mastercheck receipt for the tested SHA, MASTER SHA and exact lowercase SHA-256 digest. Any open core defect prevents clearance. Block a mismatch and record a linked issue. Resuming a blocked clearance requires a fresh review. Check the signed event and deployed build again before promoting. The ticket record alone cannot authorize an external deployment.

After release the trusted operator can run `node scripts/production-security-check.mjs` from reviewed code. It sends one unauthenticated GET to the fixed HTTPS health endpoint and reports only baseline results. Verify release identity separately through deployment records. Provide redacted evidence to Bruce. Use monitor on the corresponding release to record signed observations even after Done. File a linked bug for regressions and alert Sam for blockers. This optional check never replaces QA, changes a release status or certifies overall security. Do not run active probes or access customer data.

## Role checklist

The times below are examples for manual reviews. The active scheduler uses the Central time windows above. Manual access remains available on weekends.

| Time | Operator | Action and evidence |
|---|---|---|
| 07:00 | Sam · pm | Reconcile open work, checks and risks. Use plan to record milestone, date and dependencies. Block with a reason, dependency and responsible party. Resume only after documenting resolution. |
| 07:10 | Maria · po | Suggest or discover, then record research findings with dated sources, consent and assumptions. Use redacted summaries. Outreach stays in draft. |
| 07:10 | John · pdm | Discover or research, then prioritize. Include justification and acceptance criteria. Add ROI, time to return, metric, baseline, target and window when useful. Label unknowns. Priority 1 goes first, then oldest ticket. |
| 08:00 | Mike · ba | Refine the highest priority item, then record prompt, access rules, estimate, scenarios and recovery plan with ready. Seek clarification for missing facts. |
| After ready | Tom · dev | Claim one ticket, use an isolated branch, run checks, submit PR, full SHA, test results and acceptance mapping. Use changed if a reviewed commit moves. |
| After submit | John · pdm | Verify the exact SHA against each criterion. Accept with a walkthrough or return with reasons. Use revise to restart discovery on material scope changes. |
| After acceptance | Vicki · qa | Test a clean checkout of the same SHA. Reject with defect reference, severity and reproduction or pass with regression and telemetry evidence. A fix requires fresh reviews. |
| 15:00 | Sarah · ops | Record preflight provenance, recovery evidence and blockers. Record Merged after tested STAGING reaches MASTER, then Release after promotion. These actions record evidence and never deploy. |
| 17:00 | John and Sam | Review the daily report, add measured evidence, rank tomorrow’s work and identify decisions for Gabe. Record no release when appropriate. |

The server serializes writes with BEGIN IMMEDIATE. The latest event snapshot defines the current state. SQLite triggers reject event edits and deletes through ordinary SQL. The host administrator still controls the file. Independent receipts are required from submission through production verification. Missing integrations prevent those transitions. Never interpret a recorded pass as remote CI success.

## Pause and recovery

Select Paused in configure. This stops new ticket writes while retaining reads. Review history before retrying interrupted actions. A blocked development ticket frees the slot. Sam may resume it once the slot is free. For a stuck claim, block it and have John revise after resolution if scope must change. Remove the database setting and restart to disable the routes. Back up using SQLite online backup or stop all writers before copying the store. Verify integrity and ticket versions in a private restore before reopening. Keep the CMS and MariaDB backups separate.

## Verification

Run node --test test/agent-workflow.test.mjs for a temporary synthetic workflow and HTTP access checks. Run npm test -- --test-concurrency=2 if concurrent startup causes the existing CMS HTTP fixture to time out. The tests never contact customers or deploy.
