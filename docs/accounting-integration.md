# Accounting integration

## Connect and validate the sandbox

1. Create a development app and a US QuickBooks Online sandbox company in Intuit’s developer portal. Enable the Accounting scope. Register the exact HTTPS redirect URI `/workspace/accounting/qbo/callback` on the LaundroCat origin.
2. Run `npm run migrate` against the test MariaDB instance. The database account needs permission to create the accounting audit triggers.
3. In the server secret configuration, set `PUBLIC_URL`, `QBO_SANDBOX_CLIENT_ID`, `QBO_SANDBOX_CLIENT_SECRET` and `QBO_SANDBOX_TOKEN_KEY`. The token key is a dedicated 32-byte hex value. Keep it out of source control. OAuth uses a state bound to the same signed-in owner, workspace and browser session. Tokens are encrypted at rest and refreshed under a connection lock.
4. Open **Workspace → Accounting**. A verified, workspace-wide owner connects the company, chooses the posting owner, validates each account or item, and approves the mapping revision. Accounting users with workspace-wide access can prepare documents and download reports. A sandbox realm is permanently scoped to its organization. Contact operations for reviewed realm migrations.
5. Schedule `npm run process:accounting` for the sandbox worker. The worker uses the fixed Intuit sandbox endpoint. A production endpoint and production credential path are absent. Before any production implementation, require written merchant approval, separate credentials and environment, reconciled opening balances, exercised sandbox tests, and security and accounting review.

## Posting rules

- A workspace chooses **CSV/reporting**, **native processor connector**, or **managed sandbox synchronization**. The last option requires an explicit book-date cutover and approval of current mappings. Switch off overlapping processor bookkeeping first. Approval is invalidated by edits, company changes and disconnects.
- Stage one invoice and its captured payments from verified merchant records. Use an invoice plus linked payments for billed orders or a sales receipt for a separately identified immediate sale. Choose one approach per sale. A manual payment is unapplied. Credit memos reduce receivables independently of refunds. Post a refund receipt for the actual returned funds and avoid a second credit for the same event unless the accountant has explicitly designed the corresponding workflow.
- Customers can be bound to existing QuickBooks records by a verified owner. Otherwise the worker creates a namespaced customer. A supported sales category with an approved income account can create a category-level service item. Map existing stock or non-inventory items when appropriate. The integration does not maintain inventory quantities or historical cost of goods.
- Account categories distinguish washers, dryers, vending, wash/dry/fold, commercial laundry, delivery, repairs, replacement parts, maintenance subscriptions, residuals and marketplace commissions. Tips require an existing item that the merchant verifies posts to tips liability, or a separately reviewed journal. Discounts use the approved discount account. Taxable lines use the merchant’s QuickBooks US tax code with the source-recorded tax amount. Check tax treatment and amounts before posting. No tax rates or tax jurisdiction assignments are inferred.
- Entity and processor references retain local source IDs and QuickBooks IDs. Stable request IDs, stable accounting document numbers, tenant-bound jobs and duplicate checks limit repeated writes. Ambiguous responses stop for investigation if they cannot safely be retried. Use the recovery form to link a matching QuickBooks record after checking the reference, date and amount. Signed-off financial changes should be made as explicit adjustments, not by rewriting an earlier snapshot.
- For a supported reconciled payout, compare all gross, fees, refunds and classified adjustments with the processor and the actual bank deposit. Enter a unique bank transaction and statement reference. Queue the relevant invoice/payment/refund and fee or adjustment journal before the deposit. The deposit moves net funds from clearing to the bank. Balance entries and references must agree first. The integration does not create a second bank-feed transaction or infer unknown adjustments.
- Imported dates, drafts and dashboard balances describe local source activity. Use the QuickBooks ledger and bank statement at close. No payment is charged, no invoice is emailed, and no money is transferred by this integration.

## CSV support

| File | Intended use |
| --- | --- |
| QuickBooks Online US customer profile | Native customer-list import candidate. Review name uniqueness against the company’s existing contacts and follow its import wizard. |
| QuickBooks Online US bank upload | Three-column `Date, Description, Amount` matched-deposit file. Choose the bank account and match existing deposits. Use only when the native feed or managed connector has not already booked them. |
| Invoices, payments, daily sales, processor activity, reconciliation, journals | Reports with selectable fields, custom headings and delimiter. An edition may require Spreadsheet Sync, a specific transaction template, or a third-party import tool. These reports are not labeled as native transaction imports. |

Configured CSV files are UTF-8 with quoted fields and formula-safe text. Processor source exports currently use sandbox data. Confirm the exact QuickBooks edition and import feature before uploading.

[Intuit OAuth 2.0](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0) · [Intuit request IDs](https://static.developer.intuit.com/output_html/qbo/docs/learn/learn-basic-field-definitions.html) · [US sales tax](https://static.developer.intuit.com/output_html/qbo/docs/workflows/calculate-sales-tax/automated-sales-tax-for-us-locales.html) · [QuickBooks US import capabilities](https://quickbooks.intuit.com/learn-support/en-us/help-article/import-export-data-files/common-questions-importing-data-quickbooks-online/L4OYJRFdj_US_en_US)
