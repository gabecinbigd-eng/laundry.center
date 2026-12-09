# Laundry services marketplace pilot

The pilot covers one fulfillment location and one merchant on each order. Businesses can list each participating location separately. An owner can request capacity from another listed provider in the outsourcing desk. No automatic matching, reassignment, consolidation or multi-merchant carts are enabled.

## Configure one location

1. Run the MariaDB migration in a test environment. The database user needs create-trigger permission for the append-only custody log.
2. In Location Services, set up active USD service templates. Configure minimum order, per-pound or per-item fees, and pickup or delivery starting prices.
3. In the Marketplace desk for that location, save coverage, available equipment, daily and available capacity, turnaround, certifications, inspection criteria, and a private insurance evidence reference. A platform admin reviews evidence in **Catalog administration → Marketplace insurance**. Publish after approval. Expired or revoked insurance removes the public listing and prevents new order acceptance.
4. Share the public listing or its iframe. The widget opens the provider’s full quote form on LaundroCat so customer details are submitted directly to LaundroCat. Private customer links show the quote, expected dates, and fulfillment status without names, phone numbers, delivery addresses, proof references or bag codes.
5. Quote a request with service, delivery, tax, internal processing and delivery cost, turnaround and terms. Commercial contracts record consent and cadence. Generate each next occurrence from the desk within the contractual window. Each occurrence has an independent service order.
6. Print the opaque Code 128 bag labels and record custody as bags move. Verify measured weight, complete inspection, and confirm packaging before outbound delivery. Drivers see only active stops assigned to them at authorized locations. Independent couriers and third-party bookings are recorded manually, with insurance details and a handoff reference.
7. Record any complaint, approved rework or refund request. A refund request does not transfer funds. Use the merchant’s authorized dashboard for actual refunds and record the reference in the resolution.

Order acceptance freezes the customer quote. Weigh-in changes never silently reprice an order. Carrier expenses and marketplace commission are internal reporting assumptions. This pilot retains the existing merchant-direct payment model. A marketplace order links to an existing service order, which can be invoiced through the sandbox merchant dashboard. LaundroCat does not collect or redistribute merchant funds. Any future multi-provider arrangement requires provider approval and applicable compliance review.

The pilot serves ordinary laundry only, including ordinary linens for medical offices. Exclude infectious, contaminated or regulated materials. Do not enter medical, card or credential data. Keep proof references private and use the merchant’s authorized storage for photos or signatures. Treat customer and tracking URLs as bearer links.

## Carrier evaluation

| Provider | Documented capabilities | Remaining checks |
| --- | --- | --- |
| DoorDash Drive | Serviceability and pricing quote, quote acceptance, status retrieval, cancellation and delivery verification fields. The sandbox adapter is available for fixture testing. | Secure sandbox provisioning, production access, laundry eligibility, bag and weight limits, return trips, approved proof, insurance and claims coverage. |
| Uber Direct | Address quote, scheduling, status, cancellation and pickup or delivery verification. | Confirm regional account availability, partner terms, eligibility and conditions for soiled ordinary laundry, size and weight, custody events, return processes, fees and claims. |
| Onfleet | Pickup/drop-off task pairs, driver execution, tracking events, photo/signature proof and configurable barcode requirements. | Fleet dispatch software for the operator’s own drivers or authorized fleet. Confirm plan features, pricing, retention and privacy. Courier sourcing is a separate agreement. |
| Roadie | Sender-scheduled delivery with tracking and optional signature. | Obtain official merchant API and test credentials, coverage and service limits. Validate return and claims procedures. |

No external provider calls are wired into the public or workspace booking UI. Run DoorDash simulator calls only with authorized sandbox credentials and synthetic stop data. Production dispatch needs explicit provider approval, written goods eligibility, approved credentials, privacy, insurance and claims review, and end-to-end fallback testing.

[DoorDash sandbox](https://developer.doordash.com/en-US/docs/drive/tutorials/get_started/) · [DoorDash quotes](https://developer.doordash.com/en-US/docs/drive/how_to/quote_deliveries/) · [DoorDash production requirements](https://developer.doordash.com/en-US/docs/drive/overview/integration_requirements/) · [Uber Direct sandbox and quotes](https://developer.uber.com/docs/deliveries/get-started) · [Uber Direct proof](https://developer.uber.com/docs/deliveries/guides/proof-of-delivery) · [Onfleet pickup and drop-off](https://docs.onfleet.com/reference/create-order) · [Onfleet proof](https://docs.onfleet.com/reference/proof-of-delivery-retrieval) · [Roadie tracking and signature](https://support.roadie.com/support/s/article/Recipient-Understanding-your-Roadie-delivery)

## MCP

Verified workspace owners can create or revoke a 30-day marketplace bearer key in **Workspace → Marketplace MCP**. Use the existing `/mcp` endpoint. The key lists public providers and service options and submits a quote inquiry under the owner’s organization. It cannot administer the catalog, book a service, make payments or query other customers’ orders.
