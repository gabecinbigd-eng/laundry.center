# Laundry.center delivery runbook

## Scope

The Express app uses MariaDB for users, memberships, catalog, service, supplier and payment workflows. The standalone CMS uses private SQLite for contacts and mail. Neither customer work orders nor CMS deals are software tickets. This module uses one separate private SQLite file for the product backlog on a single host, following the CMS storage pattern. It requires no customer database migration. Keep the file outside release directories and web roots. Multiple hosts would need a shared transactional service first.

The checkout at e52e2cc had no configured Git remote or tracked CI pipeline. Verify provider, protected branch, check issuers, private staging, backups, rollback and independent worker credentials before connecting automatic delivery. No host, mailboxes, launch date, model budget or schedule are assumed. The seven addresses in agent-team.json are proposed AI identities.

## Use the profiles

Open this repository as the trusted project in a local Codex client supporting [custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents). Start a fresh thread. For example, ask “Use the ba agent to refine this Laundry.center ticket. Return the proposed transition and list missing evidence.” Include the reviewed Codex handoff from the ticket and applicable runbook instructions. Supply redacted source excerpts to roles without shell access. Keep parent tools and sandbox narrowly scoped. The profiles inherit parent permissions. Never supply administrative cookies or keys to models.

The expected response shape is shown below. Proposals require review by the assigned operator. There is no executable command channel in the response.

```json
{"ticket":"LC-12","version":4,"action":"refine","fields":{"dependencies":"No new services identified"},"evidence":["fixture spec v2"],"blockers":[],"nextOwner":"ba"}
```

## Enable manual operation on a private instance

1. Use the pinned Node version and install dependencies. Create a private directory accessible only to the application account. Set LC_AGENT_DATABASE to an absolute path for a new SQLite file there. Never point it at the CMS store. On the first authorized visit, controls and events are created idempotently. The initial state is paused.
2. In the server environment, assign LC_AGENT_OWNER_ID to the sponsor's verified active platform admin user ID. For each role use a distinct authorized active admin operator ID in LC_AGENT_PM_ID, LC_AGENT_PDM_ID, LC_AGENT_PO_ID, LC_AGENT_BA_ID, LC_AGENT_DEV_ID, LC_AGENT_QA_ID and LC_AGENT_OPS_ID. Missing or multiply assigned identities cannot act. Do not grant global admin access to bots. Leave missing roles unassigned. These operators record reviewed work on behalf of profiles. This is a global product board. All assigned operators can read the board. Never store raw customer messages, secrets or tenant data here.
3. Restart the private instance. Open Workspace → Agent operations at /admin/agents. As owner, expand configure, optionally enter the launch date and select Open. Save, then use suggest. Each ticket lists only the acting operator’s available actions. Expand History to inspect earlier evidence. Refresh after conflicts. The server checks the session, CSRF token, role, ticket version, unique submission ID and required fields.
4. Download the current Chicago day’s live Markdown summary at /admin/agents/report. Archive a reviewed copy privately if needed. It is generated on demand. No delivery, historical snapshot or customer adoption measurement is implied. Countdown includes today and excludes launch day.

## Weekday operating process

Times are America/Chicago. This is a manual checklist. No cron job runs, and manual access remains available on weekends.

| Time | Operator | Action and evidence |
|---|---|---|
| 07:00 | Sam · pm | Reconcile open work, checks and risks. Use plan to record milestone, date and dependencies. Block with a reason, dependency and responsible party. Resume only after documenting resolution. |
| 07:10 | Maria · po | Suggest or discover, then record research findings with dated sources, consent and assumptions. Use redacted summaries. Outreach stays in draft. |
| 07:10 | John · pdm | Discover or research, then prioritize. Include criteria, ROI range, time to return, metric, baseline, target and window. Label unknowns. Priority 1 goes first, then oldest ticket. |
| 08:00 | Mike · ba | Refine the highest priority item, then record prompt, access rules, estimate, scenarios and recovery plan with ready. Seek clarification for missing facts. |
| After ready | Tom · dev | Claim one ticket, use an isolated branch, run checks, submit PR, full SHA, test results and acceptance mapping. Use changed if a reviewed commit moves. |
| After submit | John · pdm | Verify the exact SHA against each criterion. Accept with a walkthrough or return with reasons. Use revise to restart discovery on material scope changes. |
| After acceptance | Vicki · qa | Test a clean checkout of the same SHA. Reject with defect reference, severity and reproduction or pass with regression and telemetry evidence. A fix requires fresh reviews. |
| 15:00 | Sarah · ops | Record preflight provenance, recovery evidence and blockers. Ready for Release is the current ceiling. No merge or deployment occurs. |
| 17:00 | John and Sam | Review the daily report, add measured evidence, rank tomorrow’s work and identify decisions for Gabe. Record no release when appropriate. |

The server serializes writes with BEGIN IMMEDIATE. The latest event snapshot defines the current state. SQLite triggers reject event edits and deletes through ordinary SQL. The host administrator still controls the file. Manual evidence is self-reported. No provider verifies PR heads or CI. The code reserves release states but rejects promotion until trusted integrations exist. Never interpret a recorded pass as remote CI success.

## Pause and recovery

Select Paused in configure. This stops new ticket writes while retaining reads. Review history before retrying interrupted actions. A blocked development ticket frees the slot. Sam may resume it once the slot is free. For a stuck claim, block it and have John revise after resolution if scope must change. Remove the database setting and restart to disable the routes. Back up using SQLite online backup or stop all writers before copying the store. Verify integrity and ticket versions in a private restore before reopening. Keep the CMS and MariaDB backups separate.

## Verification

Run node --test test/agent-workflow.test.mjs for a temporary synthetic workflow and HTTP access checks. Run npm test -- --test-concurrency=2 if concurrent startup causes the existing CMS HTTP fixture to time out. The tests never contact customers or deploy.
