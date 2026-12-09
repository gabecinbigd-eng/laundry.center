# LaundroCat

LaundroCat is a commercial laundry catalog and workspace. It runs on Node 24.22.2, Express and MariaDB 10.11 or later. The catalog serves HTML with canonical URLs, product markup and a sitemap. Customers can register equipment, track basic work orders, and save rebuild kits from documented parts. The private Q&A uses published catalog evidence. The MCP endpoint exposes published catalog records and accepts catalog edits from an authorized Admin connection.

## Local setup

1. Create an empty MariaDB database and a dedicated database user.
2. Copy `.env.example` to `.env` and set the database connection. Use Node from `.nvmrc`.
3. Run the following commands.

   ```sh
   npm ci --ignore-scripts
   npm test
   npm run build
   npm run migrate
   npm run import:catalog -- data/starter-catalog.json
   npm run import:catalog -- data/additional-models.json
   npm run import:directory
   npm run import:series
   npm start
   ```

4. Open http://localhost:3000. For an initial organization account, supply `INITIAL_PASSWORD` in your private shell environment and run `npm run provision -- owner@example.test 'Example Laundry' owner`. Use a generated password. Unset the environment variable when done.

The public plans page saves access requests for a deployment operator to review. Review `access_requests` through the database console. The CLI provisions a new organization and its first account. Password reset, MFA, self-service invitations and subscription checkout are future work. Organization roles are intentionally limited in this release. Users sign in to their first organization membership.

## Location onboarding

An organization owner adds and edits locations in the workspace. A location stores its business type, address and office phone, standard laundry services, amenities, and optional custom offerings. Equipment registration requires a saved location in the same organization. If an asset already has a free-text location, the owner can assign it to a saved location from the equipment fleet.

## Equipment lookup

Select a brand, series, and model. Serial suggestions start after five digits and use documented ranges when available. The three starter models also carry the explicitly labeled demo range SNR123000000–SNR123700000. A demo match does not establish the equipment's identity or parts compatibility. A typed identifier stays in the current browser tab while navigating to the selected model.

The brand directory includes current equipment, aftermarket service references, and historical equipment names. Sources show the evidence available for each entry. The directory is expandable and its brand coverage is broader than its verified series and model coverage. Register unlisted models privately from the nameplate, using a saved location and a serial number or other unique equipment identifier.

### Series references

The series import records the source for each named series, manufacturer product line, or legacy equipment group. The catalog can display a sourced series before individual model numbers have been reviewed. Use the series reference or register the machine privately from the equipment nameplate.

The first series collection covers 69 of the 71 directory brands. Maidaid Halcyon and Stanbridge remain in the directory for reference. Their available [Maidaid product manuals](https://www.maidaid.co.uk/support/user-manuals/) and [Stanbridge manufacturer's catalog](https://www.stanbridge.co.uk/wp-content/uploads/2025/05/STANBRIDGE-BROCHURE-May-25.pdf#page=3) document warewashing and medical utensil washer-disinfectors, respectively.

## Catalog operations

Review the evidence before running the import. The seed includes equipment from [Dexter Laundry](https://www.dexter.com/product-finder/?industry=on-premise&model=145&product=hardmount-washer&q=&questions=&style=6-cycle) and [Girbau](https://www.girbau.com/en-gb/commercial-washing-machines/hs-commercial-washers/). The Dexter T-600 starter kit components are documented inlet accessories scoped to the six-cycle on-premise model. Verify the equipment nameplate, configuration and documentation revision before ordering. The seed includes no price, stock, aftermarket-equivalence or reliability claims.

Use the starter JSON as an import template. Imports publish reviewed data in a transaction. Model records, sources, parts, and exact fitment scopes are updated in place. Omitting a previously published record does not retire it. Keep a stable model slug. Give fitments an exact serial or a same-width numeric range when the source imposes one. Review serial syntax before import. Other serial ranges require an explicit comparator design before publication.

### Device and parts research

Use the `$get-device-parts` skill to resume one brand or manual at a time. Its progress file is `data/device-research/progress.json`. Each brand has a reviewed import packet. Import a packet with `npm run import:catalog -- data/device-research/<brand>.json`.

Model pages display OEM image links, model attributes, technical documents and parts grouped by system. Part rows keep the OEM SKU, part type, and page-level table and diagram references. A quantity is displayed only when sourced and unambiguous. Unreviewed kit fitment stays outside the kit selector even when the catalog lists the part. Individual part photographs require their own source and approval before a local copy can be published.

## AI and MCP

Set `OPENAI_API_KEY` and `OPENAI_MODEL` to enable signed-in Q&A. Users can choose a model from its model page or include an exact model number in a question. The provider receives the question and public catalog evidence. Questions should exclude private data. Document links identify available documents. The app does not fetch or index manufacturer documents. The Q&A limit is ten questions per user per hour.

The stateless Streamable HTTP server is at `/mcp`. The existing `MCP_TOKEN` grants read access. In **Catalog → MCP access**, an Admin can create or revoke a 30-day editor token for a bearer-token client. For ChatGPT, create a custom MCP plugin with OAuth, register a client in the LaundroCat MCP access page using the prefilled stable ChatGPT callback URL, and enter the generated client ID and secret in the plugin settings. Follow the browser sign-in to authorize the individual connection. OAuth access expires after 30 days and can be reauthorized. The server publishes OAuth discovery, uses PKCE, and restricts editing credentials to current Admin accounts. See the [OpenAI custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server).

- `catalog_usage` gives the tool workflow and equipment category IDs.
- `catalog_brands`, `catalog_series`, `catalog_models`, and `catalog_model_parts` return published data. For exhaustive lists, pass the result’s `next_after_id` as the next request’s `after_id` until it is null. Unresearched images and manufacturer fields may be null.
- `add_edit_brand`, `add_edit_series`, `add_edit_model`, and `add_edit_part` create when no record ID is supplied and patch existing records when an ID is supplied. Resolve the parent IDs from the catalog first. A new model needs a model number, name, slug, and HTTPS source. A new part needs an OEM number, name, type, HTTPS source, and fitment evidence for its specified model. Specify `published: true` and `fitment.verified: true` only when appropriate.
- `add_kit_vendor` adds a supplier to the private Kit vendors directory. Supply the vendor name and at least one capability. Use `dry_run: true` to validate without saving.
- `bulk_submit_models` takes up to 25 models and `bulk_submit_parts` takes up to 100 parts per request. One failed row rolls back the batch. Use `dry_run: true` to validate first. Requests may be up to 256 KiB. The tool schemas describe the fields and related records allowed for each edit.

For bearer-token API clients, set `server_url` to the LaundroCat MCP URL and provide the editor token in the client’s authorization setting. Keep the token out of chat messages and source control. See the [OpenAI Responses API MCP guide](https://developers.openai.com/api/docs/guides/tools-connectors-mcp).

## cPanel deployment

Target hostname is `laundrocat.4dfw.biz`. Use a dedicated cPanel app root such as `~/apps/LaundroCat` and a separate subdomain document root such as `~/public_html/LaundroCat`. Keep source, database credentials, and private files outside the public document root. Use the current [cPanel Node application guide](https://docs.cpanel.net/knowledge-base/web-services/how-to-install-a-node.js-application/) to confirm the account supports Passenger and Node 24.

1. Create the subdomain, confirm DNS, and enable HTTPS. Create a new cPanel MariaDB database and scoped user for LaundroCat.
2. Install the selected source revision into the private app root. Set `NODE_ENV=production`, `PUBLIC_URL=https://laundrocat.4dfw.biz`, and the DB environment in the app environment or a private mode-600 `.env`. Remove the local `PORT` setting when using Passenger.
3. Run `npm ci --ignore-scripts`, `npm test`, `npm run build`, `npm run migrate`, and import the reviewed starter data. Provision the first organization account.
4. Register the app at the subdomain root with `passenger.cjs` as its startup file. Restart using the app manager.
5. Verify `/healthz`, `/catalog`, a model page, and `/sitemap.xml` over HTTPS. Verify sign-in, a kit, a service order, and Q&A with a test organization. Verify MCP with a configured client. Record the exact Git revision and health response.

## Release boundaries

This first release includes a source-backed brand directory and equipment listings, parts for one documented configuration, a private fleet workspace, basic work orders, access-request capture, a Q&A integration, and a public-catalog MCP interface. Full maintenance scheduling, supplier inventory, procurement, paid SaaS subscriptions and commerce, broad manufacturer research and document indexing, and connected-machine telemetry are future work.

## Supplier drop-ship

Catalog admins manage supplier profiles, warehouse evidence, offers, freight quotes, and quote requests at `/catalog/suppliers`. The pilot seed creates an unpublished Alliance 70372702P record with reference-only offers. The sandbox order on that page uses a local fixture and never contacts a supplier.

For scheduled feeds, run `node scripts/import-supplier-feed.mjs VENDOR_ID /private/feed.json` with the vendor's normalized feed file. Use the same importer for EDI after translation to the input contract in `supplier-import.mjs`. Store feed files and authentication material outside the app's document root and Git. Keep marketing fields and customer sale prices under catalog admin control.

The Encompass REST adapter targets its documented sandbox. After secure provisioning, run `node scripts/check-encompass-sandbox.mjs SECRET_REFERENCE 70372702P` to verify read access. The check does not order parts. Vendor-specific feed mappings and account capabilities must be verified before relying on their data. Production order dispatch is disabled.

## Self-service accounts and billing

Apply the schema migration before starting the new code. Existing workspaces keep their prior access until they choose Stripe billing. The legacy `accountant` role is migrated to `accounting`.

Set a verified Resend sender and API key for verification, reset, and workspace invitation emails. Owners can copy a one-time invitation link if email delivery is unavailable. Set a stable, private 32-byte hex `ACCOUNT_TOTP_KEY` for authenticator enrollment and login. Password reset revokes sessions and keeps an enrolled authenticator in effect. Losing the authenticator requires a verified support recovery process.

Create three Stripe prices in USD: $100 one-time setup, $72 monthly owner, and $2.50 monthly staff. Configure a Stripe customer portal for invoice history, payment methods, and cancellation. Disable subscription changes in that portal so staff quantities are managed in LaundroCat, where they are checked against current memberships. Free accounting seats do not appear on invoices. Staff increases are prorated and Stripe may charge immediately.

Configure Stripe to deliver `checkout.session.completed` and `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted` to `/billing/stripe/webhook` on the app host. Set the signing secret for that destination. Use the server environment or a deployment secret store for all keys. Verify signup, email delivery, Checkout, seat changes, cancellation, and retry behavior with Stripe test credentials before enabling live billing.

## Machine QR support

Use **QR label and downtime** from the fleet to download a registered machine's QR label. Reports and refund requests enter Service history as work orders, with refund decisions handled by the store. LaundroCat uses the configured account-email sender to notify workspace owners. Schedule `node scripts/retry-machine-notifications.mjs` every five minutes in the application's private working directory to retry unsuccessful deliveries.

Uptime is based on operator-recorded out-of-service intervals against the last 30 days of tracked time. Tracking starts at registration, or at migration for existing machines. Record when the machine is out of service and when it returns to service. Behind a reverse proxy, configure `TRUSTED_PROXY_CIDRS` for the actual trusted proxy network so customer rate limits use the correct client addresses.

## Location financials

Owners and accounting members can open **Financials** from a location. Import settled payment activity using a stable source key and one unique ID per sale or refund. The generic mapper accepts UTF-8 CSV or TSV, signed amounts, local transaction dates, and optional machine, currency, and turn columns. A source machine identifier can be mapped to a registered machine or matched by its unique serial. Empty machine identifiers remain store-level revenue. The original export is not retained.

Add additional export adapters to the registry in `payment-connectors.mjs`. An adapter supplies an ID, display label, accepted file types, and a `normalize(bytes, options, locationCurrency)` method returning transaction ID, machine identifier, local date, signed amount in minor units, completed turns, and source line number. The shared importer handles machine attribution, transaction deduplication, and atomic writes. Use the location's reporting currency and exclude top-ups or other records that duplicate settled sales.

## Financing partners

Catalog admins can maintain the lender and platform directory at `/catalog/financing`. After applying the schema migration, run `node scripts/seed-financing-directory.mjs` once to add the researched starting list. Running it again preserves admin edits. Provider documentation, public compensation programs, and LaundroCat's own approval are recorded separately.

Use a provider-hosted or tracked referral flow as the starting integration. Confirm eligibility for commercial laundry, state coverage, fee terms, funnel attribution and access to funding-status events before onboarding. For an API integration, use test credentials in the deployment secret store and validate referral attribution plus status events with synthetic applications. Keep borrower and guarantor data with the provider during the hosted flow.

## Equipment financing workflow

After applying the schema and seeding financing partners, open **Equipment financing** from a workspace or location. The calculator uses the rate entered by the owner. Drafts can be assigned to any listed lender. The PDF packet combines the saved purchase scenario with the location, registered fleet, and saved business valuation available at download time.

Owners record an external submission reference. The operator uses **Catalog administration → Financing pipeline** to record lender approval, physical supplier purchase order, delivery, funding, and fees. Link an existing workspace supplier quote for dropship purchases. The supplier dashboard shows the linked application and fulfillment references. Direct API submissions, live supplier ordering, and fee collection require separate integrations. See [launch decisions](docs/equipment-financing-compliance.md) before enabling them.

## Location Services

Owners can enable the public order page and set wash-and-fold and dry-cleaning templates per location. Orders retain the price, minimum, pickup and delivery charges, cleaner, and commission terms in use at intake. Staff confirm actual pounds or item counts before accepting an order. Dry-cleaning commission applies to the service charge. Pickup and delivery fees stay with the store.

Create dated routes with local time windows in the Services desk, then schedule numbered pickup and delivery stops from each order. Record partner handoff and return on outsourced orders. The profitability calculator estimates contribution after cleaner payout and entered operating costs. Customer status emails use the configured account-email sender. Schedule `node scripts/retry-service-notifications.mjs` in the app's private working directory to retry deliveries.

## Group purchasing and document vault

In the supplier admin, enable a published dropship item and offer to make it available for group purchasing. The operator can open a campaign with a minimum pooled quantity. Workspace owners pledge for their own locations. After the deadline, release an eligible campaign using a supplier-confirmed unit price and approval reference. Release creates individual supplier quote requests for destination freight and delivered totals. It does not submit supplier orders or collect payment.

The workspace document vault is available to paid owners and platform admins in the active workspace. Set \`DOCUMENT_VAULT_KEY\` to a stable, securely backed-up 32-byte hexadecimal key before uploading documents. The files are encrypted using AES-256-GCM. Archives preserve downloads and stop reminders. The vault and workspace flag upcoming or overdue renewals. With the account email sender configured, schedule \`node scripts/send-vault-reminders.mjs\` daily in the private app directory to email each workspace owner once per document and renewal date.

## Location access and invitations

In **Users and permissions**, open a person to review each workspace and the locations they can access. Platform admins can grant or revoke the global Admin permission from user details. A change to platform permissions signs the affected account out.

Workspace owners can invite staff, accountants, location admins, or co-owners by name and email. Grant selected locations or choose all current locations. Invitations expire after seven days and require the invited account to verify its email. An accountant can join multiple workspaces and use **Switch workspace**. Users can edit their display name from **Profile**.

Existing location admins, staff, and accountants keep access to locations present at migration. New locations grant access only to the explicitly selected team members. The workspace creator retains all workspace locations and manages workspace-wide billing and purchasing. Invited co-owners manage their assigned locations and can grant access within them. Platform Admin is a separate system-wide permission.

Admins can review all workspace subscriptions and change an individual user's status from **Users and permissions**. Demo accounts can sign in and preview the catalog. Inactive accounts cannot sign in. Active accounts use their normal workspace subscription and location assignments. Changes revoke the affected user's sessions and are recorded for audit. Stripe continues to manage workspace plan status.

## Payment partnerships

Run `npm run migrate` and `npm run seed:payment-research` against the target MariaDB instance.
Open **Catalog administration → Payment partnerships** as a site admin. The seed preserves existing provider edits and follow-ups.

Record partner responses, certificate references and quotes as dated evidence. Use restricted document URLs for confidential schedules and agreements. The app stores terms and references. Use the vendor’s secure process for credentials and retain signed documents in approved storage.

The cost comparison covers one US payment channel and card class per run. Use the same ticket sizes, volumes, hardware count and event counts across quotes. Record a sourced zero for a waived or inapplicable charge after confirming it with the provider. Close a superseded rate with a source before entering its replacement. An unpublished start stays blank for a public reference. Cost calculations apply the monthly minimum to the processing, interchange and network components as a group. If a plan uses different minimums, complex tiers, refund treatment or volume discounts, capture the applicable schedule for the scenario before comparing.

Public examples appear as known charges. The financial rank requires a complete dated fee schedule and a recorded, executed recurring payout applicable to the plan. Margin-based residuals remain unknown until the contractual eligible margin can be established. Qualification and queue edits stay internal. Recording an agreement does not send an inquiry, execute a contract or activate processing.

## Payment savings calculator

The public calculator is at `/payment-savings`. Its **Embed this calculator** control provides an iframe for partner sites. The embed exposes calculator inputs, published fee records and PDF estimates. The rate request and statement upload open on the LaundroCat site.

Run `npm run migrate` and ensure the payment research seed is present before enabling the feature. The public calculator reads effective US public-rate records. Internal quotes and contract records stay in the admin module. Use the proposal fields to enter customer-specific terms. Benchmark gaps stay out of savings and payback comparisons.

Rate requests appear under **Catalog administration → Payment partnerships → Review rate requests**. To enable uploads, set `PAYMENT_STATEMENT_KEY` in the server secret configuration to a separate 32-byte hex encryption key. Keep the key private. Schedule `npm run purge:payment-statements` daily to remove expired encrypted uploads. The app blocks downloads after 30 days and deletes the attachment when an admin closes a request or selects **Delete statement**. Statement review is manual.

## Merchant payments

The sandbox uses a separate Stripe Connect adapter, signed webhook endpoint, leased worker, and merchant dashboard under **Workspace → Merchant payments**. See [Merchant payments sandbox](docs/merchant-payments.md) for setup, supported capabilities and deployment gates.

## Laundry services marketplace

Public discovery is at `/laundry-services`. Each participating location has a **Marketplace desk** under **Location Services** for quotes, commercial contracts, bag custody, dispatch and customer recovery. See [the single-location pilot guide](docs/laundry-marketplace.md) for insurance review, carrier evaluation and payment boundaries.

## Accounting

Open **Workspace → Accounting** for the QuickBooks Online sandbox connection, posting ownership, chart mapping, CSV exports and processor clearing reconciliation. See [Accounting integration](docs/accounting-integration.md) for setup and accounting assumptions.

## Workspace and customer MCP tools

Use **Workspace → Workspace MCP tools** for scoped research, operations and finance credentials. Customers can authorize tools from private quote, tracking or invoice pages. See [the tool and permission matrix](docs/workspace-mcp-tools.md).
