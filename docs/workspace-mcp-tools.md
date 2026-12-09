# Workspace and customer MCP tools

Use the existing `/mcp` endpoint. A verified workspace member can create or rotate a 30-day scoped Bearer credential in **Workspace → Workspace MCP tools**. Each request rechecks active membership, workspace eligibility, role and location grants. A location-scoped finance credential can read only permitted invoices and payments. Accounting summaries and exports require workspace-wide finance access. Existing catalog and marketplace credentials retain their original scopes.

| Tool | Authorization and behavior |
| --- | --- |
| `compare_payment_processors` | Workspace credentials. Compares sourced, effective public US provider rates. |
| `calculate_processing_savings` | Workspace credentials. Calculates estimates from submitted assumptions and identifies missing published charges. |
| `request_merchant_quote` | Verified workspace-wide owner with a Workspace MCP key and explicit consent. Records a request for review. |
| `find_laundry_services` | Existing marketplace credentials and Workspace MCP credentials. Finds public provider listings. |
| `get_laundry_quote` | Workspace credentials can calculate published estimates. A customer quote credential can read only its assigned formal quote. |
| `create_laundry_order` | Customer quote key with authorization recorded on that exact one-time quote. Uses existing capacity, date and eligibility checks. Repeating acceptance returns the same order. |
| `get_customer_balance` | Workspace finance or customer invoice credential. Uses captured gross payments for the outstanding balance and reports refunds separately. |
| `create_payment_link` | Workspace-wide verified owner’s finance credential or the assigned customer invoice credential. Requires explicit confirmation, amount in minor units and an idempotency key. Prepares a sandbox hosted payment checkout. |
| `get_payment_status` | Workspace finance or customer invoice credential. Reports the state recorded from the payment provider. |
| `schedule_laundry_pickup` | Workspace operations credential with access to the order’s location and explicit confirmation. Records internal or already arranged manual dispatch. Windows use UTC. |
| `get_delivery_quote` | Workspace credentials. Compares published listing pickup, delivery and store handoff prices. Live carrier quotes remain unavailable. |
| `track_laundry_order` | Workspace operations or assigned customer order/quote credential. Returns custody-stage and shipment status without contact or proof details. |
| `get_accounting_status` | Workspace-wide finance credential. Reports recent local records, reconciliation differences and sync exceptions. |
| `export_accounting_csv` | Workspace-wide finance credential. Generates a file using the accounting module’s existing scoping, QuickBooks checks and reporting rules. |

Customers open **Use this record with MCP** on their private quote, tracking, or invoice page. A 24-hour credential grants access to that record. Rotating the record key invalidates its previous key. Treat private record URLs and credentials as secrets. A quote key can book a one-time order only if the customer separately checks the authorization for that exact quote on the site. Accept recurring terms directly on the quote page.

The tool prepares checkout in LaundroCat’s existing sandbox payment workflow. A Stripe-hosted test checkout is still required to initiate payment. The MCP surface has no capture, refund, paid carrier dispatch, or production payment tool. Never put raw card numbers, credentials, or merchant documents in tool parameters. Use the corresponding secure workspace or customer page.

Apply the schema migration before using the new workspace and customer credentials.
