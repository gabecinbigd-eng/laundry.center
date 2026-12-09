# Merchant payments sandbox

LaundroCat subscription billing and merchant payments use separate credentials, endpoints and records. Merchant payments use Stripe Connect Standard accounts and direct charges. Checkout and refunds run in the connected account context. LaundroCat creates no transfers, destination charges or platform application fees. Captured amounts and settlement records belong to the connected merchant.

## Configure a sandbox

- Use a dedicated Stripe Connect sandbox and restricted credentials where the required API permissions are available. Set the HTTPS `PUBLIC_URL`, `MERCHANT_STRIPE_TEST_SECRET_KEY` and `MERCHANT_STRIPE_TEST_WEBHOOK_SECRET` in server-side secret configuration. The merchant adapter accepts only test keys.
- Run `npm run migrate` on a sandbox MariaDB database. The migration requires permission to create payment tables and the two append-only audit triggers.
- Configure a Stripe endpoint that receives **events on connected accounts** at `/payments/webhooks/stripe-connect/sandbox`. Subscribe to account updates, Checkout completion and expiration, PaymentIntent success, cancellation and failure, charge refunds and disputes, refund status changes, and payout updates, including payout reconciliation completion.
- Schedule `npm run process:merchant-payments` in the sandbox. The job worker processes up to 100 jobs per run. It leases jobs, retries with backoff, and records exceptions. Never invent a replacement provider key for an uncertain mutation. Check the provider record and audit trail before clearing a reserved balance.
- Use **Workspace → Merchant payments** with a verified owner in the selected workspace. Create a sandbox merchant, complete provider-hosted onboarding, then reconcile before enabling checkout. Sandbox machine links and QR images create a fixed-price order without an account. They do not activate any equipment.
- Use a priced USD service order to test an invoice. Pay it with more than one checkout to exercise split tender. Each payment belongs to one merchant. The workflow does not split funds among merchants. The order balance uses the captured amount. Refunds and chargebacks are reported separately. Use sample provider test payment methods and never enter real card data.

## Provider coverage

| Provider | Current implementation and evaluation |
| --- | --- |
| Stripe Connect | Hosted onboarding, hosted card checkout with automatic authorization/capture, customer API adapter, partial refunds, canonical transaction status, signed connected-account events, transaction/refund and dispute history, charge fee snapshots and merchant payout reporting. |
| Payroc | Evaluate unattended processing terminals and devices. Obtain a written device/firmware, acquirer and LAN/serial or controller compatibility matrix, plus certified SDK/API access, test hardware and key provisioning. |
| NMI | Evaluate Direct Connect and its EMV sandbox. Confirm partner access, processor-by-processor EMV certification, supported hardware, and the installation and key-injection process. |

Dedicated authorization/capture, voids, embedded checkout, standalone tokenization, ACH, recurring billing and terminal operations are capability-gated and unavailable in this sandbox. Checkout collects card data on Stripe. Webhook intake stores event IDs, types and object references, then workers retrieve the current provider state. The dashboard captures reported charges and refunds and shows payout snapshots. When Stripe reports a completed automatic payout, the worker imports balance entries and compares their net total with the payout. Known charge references link back to LaundroCat payments. Manual payouts and provider-delayed breakdowns show their reconciliation status.

[Stripe direct charges](https://docs.stripe.com/connect/direct-charges.md?platform=web&ui=stripe-hosted) · [Stripe hosted onboarding](https://docs.stripe.com/connect/hosted-onboarding) · [Stripe connected-account events](https://docs.stripe.com/connect/webhooks) · [Payroc API](https://docs.payroc.com/api) · [NMI Direct Connect](https://docs.nmi.com/docs/direct-connect)

## Production gates

The application has no live merchant adapter or live webhook route. A production rollout requires a separate deployment, database namespace or instance, provider credentials, webhook secret and merchant enrollment. Before authorizing such a rollout, verify merchant agreements and provider approval, independently test the security and operational controls, complete the applicable compliance reviews, and validate payout reconciliation and refund/dispute operations. Test any unattended machine commands separately with approved equipment and verified payment/activation correlation.
