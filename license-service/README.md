# mcp-wordpress license service

Turns a payment into a license key, and answers the one question the MCP server
asks: *is this key good?*

Zero dependencies (`node:http` + `node:crypto`), one JSON data file, runs behind
any reverse proxy. Nothing here talks to WordPress.

```
gateway webhook ──► /v1/webhook/stripe    ─┐
                    /v1/webhook/generic   ─┴─► issue/upsert key ──► licenses.json
                                                                    ▲
mcp-wordpress ──────► /v1/license/validate ──────────────────────────┘   (cache 24h, grace 7d)
```

The live product is an **annual subscription** (individual R$149/yr, team
R$499/yr), paid by card or Pix automatic debit. The entitlement is driven by the
subscription lifecycle, not by the checkout session: renewal extends the same
key, an upgrade changes plan/seats on the same key, a failed Pix debit keeps
access for three days.

## Run it

```bash
cd license-service
npm test                      # 16 tests, ephemeral ports, no network
MWP_ADMIN_TOKEN=$(openssl rand -hex 24) \
MWP_STRIPE_WEBHOOK_SECRET=whsec_... \
MWP_WEBHOOK_SECRET=$(openssl rand -hex 24) \
MWP_LICENSE_PORT=8787 \
npm start
```

Environment:

| Variable | Default | Purpose |
|---|---|---|
| `MWP_LICENSE_PORT` | `8787` | listen port |
| `MWP_LICENSE_HOST` | `127.0.0.1` | bind address — keep it loopback and put a TLS proxy in front |
| `MWP_LICENSE_DATA` | `./data/licenses.json` | license store (mode 0600, atomic writes) |
| `MWP_STRIPE_WEBHOOK_SECRET` | — | Stripe endpoint signing secret (`whsec_...`) |
| `MWP_WEBHOOK_SECRET` | — | shared HMAC for `/v1/webhook/generic` |
| `MWP_ADMIN_TOKEN` | — | bearer for `/v1/license/issue` and `/v1/license/revoke` |
| `MWP_LICENSE_LOG` | unset | set to `1` to log one JSON line per request |

A missing secret disables that route with a 400 — the service never accepts an
unsigned webhook just because a variable was forgotten.

## Endpoints

### `POST /v1/license/validate`

```json
// request
{ "key": "MWP-7K2M-9QF4-XB3H-2WTR", "product": "mcp-wordpress" }
// 200
{ "ok": true, "status": "active", "plan": "individual-annual", "seats": 1,
  "key_masked": "MWP-****-****-****-2WTR",
  "issued_at": "2026-12-09T22:10:00.000Z", "expires_at": "2027-12-09T22:10:00.000Z",
  "grace_until": null, "days_left": 365, "server_time": "2026-12-09T22:11:02.000Z" }
```

`status` is `active`, `past_due`, `pending`, `expired`, `revoked` or `unknown`.

- `past_due` — the subscription's invoice failed. `ok` stays `true` while
  `grace_until` is in the future (`days_left` counts the grace window), and turns
  `false` after it. The MCP server keeps working inside the window and denies
  with `LICENSE_PAST_DUE` outside it.
- `pending` — checkout exists but the subscription is not active yet. No access.
- `expired` / `revoked` / `unknown` — no access.

The endpoint answers 200 for every well-formed request (the body carries the
verdict) and 400 only when the request itself is broken — that keeps client code
from branching on HTTP codes.

### `POST /v1/webhook/stripe`

Verifies `Stripe-Signature` (`t=<unix>,v1=<hmac-sha256>`, 300s tolerance,
constant-time compare) over the **raw** body, then dispatches on `event.type`.
Contract measured in the Stripe sandbox on 2026-12-09 (product
`prod_VmTUmLXW0NzoxW`):

| Event | Effect |
|---|---|
| `checkout.session.completed` (with `subscription`) | Creates/reconciles the license binding: `external_id = stripe:sub_<id>`, `customer`, `client_reference_id` (order id). State `pending` until a subscription/invoice event lands. |
| `checkout.session.async_payment_succeeded` | Same as `completed` for Pix; only relevant for a session without a subscription (legacy fixed-term). |
| `customer.subscription.created` / `.updated` | Upserts plan (from `items.data[0].price`), seats (`items.data[0].quantity`), `expires_at = items.data[0].current_period_end`, status from `subscription.status`. Upgrades/downgrades arrive here and keep the same key. |
| `invoice.paid` / `invoice.payment_succeeded` | Renewal: `expires_at` = invoice line `period.end`, clears `past_due`, keeps the same key. Also creates the license if it arrives before checkout (Stripe reorders). |
| `invoice.payment_failed` | Marks `past_due` with `grace_until = due_date + 3 days` (see below). Does not revoke. |
| `customer.subscription.deleted` | Revokes with reason `subscription.deleted`. |
| `mandate.updated` (status != `active`) | Best-effort revoke by `customer` with reason `mandate.<status>`. |
| anything else | `{"ignored": true}` so Stripe stops retrying. |

**Plan mapping.** One annual price per plan; `quantity` is the number of seats
(the team price is *not* priced per seat):

| `price.id` | plan | default seats |
|---|---|---|
| `price_1UkuXHRr2203utFWYwdv2ywe` | `individual-annual` | 1 (`lookup_key: mcp-wp-individual-annual`) |
| `price_1UkuXJRr2203utFW2UpnzHbg` | `team-annual` | 5 (`metadata.seats = 5` on the measured product) |

Seats are `items.data[0].quantity`; when quantity is 1 and `metadata.seats`
carries a bigger number (the measured team product), metadata wins. Invoice
lines for that product also carry `quantity: 1`, so the invoice routes apply the
same floor: a renewal (or a retried Pix invoice) never shrinks a plan the price
table knows to be larger — `seats = max(line.quantity, mapping.seats)`.

**`current_period_end` lives on the item.** In the measured API version it does
not exist at the top level of the Subscription; it is
`subscription.items.data[0].current_period_end` (epoch seconds), and that is the
license's `expires_at` (stored and returned as epoch ms). For invoices the period
is `invoice.lines.data[*].period.end` (max).

**Pix: past_due + 3 days.** Pix automatic debit lands on the due date + 3 days
because Brazilian rules require pre-notice. `invoice.payment_failed` therefore
grants `grace_until = due_date + 3 days`. One fallback: if that deadline is
already in the past when the webhook arrives (late delivery), the window becomes
`now + 3 days` instead of an already-expired grace. Replays are deduped by
`event.id`, so this cannot extend forever. Inside the window `validate` returns
`ok: true, status: "past_due"`; outside it returns `ok: false, status: "past_due"`.
A later `invoice.paid` restores `active` on the same key.

**Idempotency and ordering.** Three layers: `event.id` is stored in the
`processed_events` map and a replay returns `{"duplicate": true}` without touching
state; the license itself is keyed by `stripe:sub_<id>`, so different events for
the same subscription upsert one record and one key; and every license keeps
`event_ts`, the highest `event.created` already applied. Stripe does not
guarantee order and `event.id` dedupe only stops replays, not a *distinct* event
that arrives late, so a subscription/invoice patch older than `event_ts` is
acknowledged (`{"ok":true,"applied":false}`) and refused: a paid license can
never be regressed to an older plan, seat count or `expires_at`. **Revocation is
exempt** — `customer.subscription.deleted`, `status: "revoked"` and mandate
revocations always apply, whatever their timestamp. The watermark is stored in
`licenses.json`, so it survives a restart. The Stripe id already carries the
`sub_` prefix, so the stored `external_id` is `stripe:sub_1xY…`, never
`stripe:sub_sub_…`. Out-of-order delivery is covered in the other direction too:
`invoice.paid` before `checkout.session.completed` creates the license with the
correct period end, and the late checkout/subscription events reconcile instead
of minting a second key.

```
$ node probe-ordering.mjs   # measured sequence, real HTTP + HMAC
1 sub.created individual (created t+100)  -> plan individual-annual, expires 2027-12-09, applied:true
2 sub.updated team seats=5 (created t+200) -> plan team-annual, seats 5, expires 2028-12-08, applied:true
3 STALE sub.updated individual (t+150)     -> plan team-annual, seats 5, applied:false
4 sub.updated period end +1y (t+300)       -> expires 2029-12-08, applied:true
5 STALE sub.updated older end (t+250)      -> expires 2029-12-08, applied:false
6 replay evt_o4 (same event.id)            -> {"duplicate":true}
9 subscription.deleted (created t+50, OLDER)-> revoked:1, validate -> revoked
```


**Tax.** Prices use `tax_behavior = unspecified`; Stripe Tax does not cover
Brazil and `inclusive`/`exclusive` are not reversible. This service does not
calculate tax — `amount_total` on an invoice may exclude tax. Do not derive the
charged price from it.

**Checkout creation.** Sessions are created outside this repo (dashboard or a
separate script). `payment_method_types` was removed from `PostCheckoutSessions`
in the measured API version; the replacement fields are
`allowed_payment_method_types` / `excluded_payment_method_types`.

**Not verified by execution:** creating the Pix mandate post-payment requires the
customer's banking app, so `mandate.updated` is implemented from a synthetic
fixture only. Treat the mandate revocation path as best effort until it is seen
in production.

### Legacy one-time purchase (still supported)

A `checkout.session.completed` **without** `subscription` and with
`payment_status: "paid"` issues a fixed-term key from `metadata.months` (default
12; calendar months: 12 = 365 days) and `metadata.plan`. This is what the
`/v1/webhook/generic` route also does, and it is the escape hatch if a one-off
sale is ever needed. Pix confirmations arrive on
`checkout.session.async_payment_succeeded` with `payment_status: "paid"` (or
absent); the earlier `completed` event is `unpaid` and mints nothing.

### `POST /v1/webhook/generic`

`X-MWP-Signature: sha256=<hmac-sha256 hex of the raw body>`, shared secret. This
is the gateway-independent path: manual Pix, Mercado Pago, a spreadsheet-driven
script, whatever is decided later. Purchase events (`purchase.paid`,
`payment.succeeded`, `order.paid`, `checkout.completed`) issue a key;
`external_id` makes retries idempotent.

```bash
body='{"event":"purchase.paid","external_id":"pix-0001","email":"x@y.z","duration_days":365}'
sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$MWP_WEBHOOK_SECRET" -r | cut -d' ' -f1)
curl -s localhost:8787/v1/webhook/generic -H "content-type: application/json" \
  -H "x-mwp-signature: sha256=$sig" -d "$body"
```

### `POST /v1/license/issue` and `/v1/license/revoke`

Admin only (`authorization: Bearer $MWP_ADMIN_TOKEN`). Issuing by hand is the
normal fallback for a Pix transfer confirmed in a chat; revoking is the reply to a
refund or a chargeback. The plaintext key is returned **once**, at creation —
afterwards only the masked form (`MWP-****-…-2WTR`) exists in the API.

```bash
curl -s localhost:8787/v1/license/issue \
  -H "authorization: Bearer $MWP_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"duration_days":365,"email":"buyer@example.com"}'
```

### `GET /health`

`{"ok":true,"version":"0.1.0","licenses":12,"counters":{...}}` — liveness plus the
counters used to prove the client cache in tests.

## Data and durability

`licenses.json` holds one record per key, **hashed** (`sha256(key)`); keys are never
stored in clear text, so a leaked backup does not leak licenses. Each record keeps
the subscription binding (`external_id`, `customer_id`, `order_id`,
`subscription_id`), `plan`, `seats`, `expires_at`, `past_due_since`,
`grace_until` and `event_ts` (the ordering watermark). The same file keeps the
`processed_events` map used for webhook dedupe. Files are written to a temp file and renamed, so a crash mid-write cannot
truncate the store. Keep the file on the same box, back it up with the rest of
`/srv`, and treat a lost file as "every customer needs their key re-issued" — that
is the whole failure mode of this design, and it is why the file is small and easy
to copy.

## Deploy (systemd, loopback + proxy)

```bash
sudo install -m 0644 license-service/deploy/mcp-license.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now mcp-license
curl -s localhost:8787/health
```

Put TLS in front (Caddy/nginx). The MCP client only needs
`WP_MCP_LICENSE_API=https://<host>`.

## Known limits (deliberate)

- Single process, single writer: the JSON store is rewritten on every mutation. Fine
  for thousands of licenses, not for concurrent writers — move to SQLite behind
  `src/store.js` if that changes.
- No Stripe API client: the service trusts webhook payloads (signature verified)
  and never calls back to Stripe. A lost webhook is a support ticket, not an
  automatic reconciliation.
- Redeeming/publishing the key to the customer (email, success page) is outside
  this service; the webhook response carries the key only on creation.
- No rate limiting on `/v1/license/validate`. Add it at the proxy when the endpoint is
  public.
- No customer portal. Yes, that means "I lost my key" is a human reading `licenses.json`
  by `key_masked`. Acceptable at this volume; say so in the sales page.
