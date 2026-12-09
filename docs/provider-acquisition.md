# Payment partnership acquisition

The admin queue is at `/catalog/payments/acquisition`. The existing payment partnerships page holds dated fee schedules and citations. Review incoming terms before creating rate or agreement records. The public calculator uses published rates and user-entered proposals. Private partner economics uses explicit scenario inputs.

Run the worker from the deployed app directory with the cPanel Node runtime:

```sh
node scripts/process-provider-acquisition.mjs
```

The worker imports the local cPanel send ledger, scans Gabe’s Maildir, records matches, sends aggregated reply notifications, and processes due weekday follow-ups. A reply, automated notice, or delivery failure conservatively stops further automatic outreach. The cPanel transfer status records MTA acceptance separately from external delivery. A worker interrupted during a send requires a ledger check before retry.

The mail archives and encryption key are private to the hosting account. Inbound attachments are quarantined and unavailable in the app. Deploy and verify a malware scanner before releasing any attachment. Correspondence text is rendered as plain text. Vendor requests and extracted terms are review items. Sensitive records must travel through a verified provider channel after owner approval.

The 14 partnership MCP tools require an active administrator editor credential. Correspondence and agreement tools return metadata. Complete correspondence requires portal access. Commercial follow-up drafts require review and are not automatically sent.
