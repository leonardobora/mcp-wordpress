// @ts-check
/**
 * Inbound webhook verification and interpretation.
 *
 * Two providers are supported on purpose:
 *  - `stripe`: signature scheme `Stripe-Signature: t=<unix>,v1=<hmac-sha256>`.
 *    The live product is an annual subscription (card or Pix automatic debit),
 *    so license state is driven by subscription/invoice/mandate events, not by
 *    the checkout session. A session-only purchase still works through the
 *    legacy fixed-term path, which is what the generic route also covers.
 *  - `generic`: `X-MWP-Signature: sha256=<hmac-sha256 hex>` over the raw body,
 *    shared secret. Escape hatch for a manual Pix / Mercado Pago / whatever
 *    gateway: anything that can POST JSON with an HMAC can issue a license.
 *
 * Both handlers work on the RAW request body: re-serialising JSON before
 * hashing silently breaks every signature.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const STRIPE_TOLERANCE_SECONDS = 300;
const DAY = 86_400_000;
/** Pix automatic debit settles on the due date + 3 working days (pre-notice). */
export const PAST_DUE_GRACE_MS = 3 * DAY;

/** @param {string} a @param {string} b */
function safeEqual(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * @param {string} rawBody
 * @param {string} headerValue
 * @param {string} secret
 * @param {{now?: number, toleranceSeconds?: number}} [opts]
 * @returns {{ok: boolean, reason?: string}}
 */
export function verifyStripeSignature(rawBody, headerValue, secret, opts = {}) {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? STRIPE_TOLERANCE_SECONDS;
  if (!secret) return { ok: false, reason: "webhook secret not configured" };
  if (!headerValue) return { ok: false, reason: "missing Stripe-Signature header" };

  /** @type {Record<string, string[]>} */
  const parts = {};
  for (const chunk of headerValue.split(",")) {
    const [k, v] = chunk.split("=", 2);
    if (!k || !v) continue;
    (parts[k.trim()] ??= []).push(v.trim());
  }
  const timestamp = Number(parts.t?.[0]);
  if (!Number.isFinite(timestamp)) return { ok: false, reason: "malformed signature timestamp" };
  if (Math.abs(now - timestamp) > tolerance) return { ok: false, reason: "signature timestamp outside tolerance" };

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const candidates = parts.v1 ?? [];
  if (candidates.length === 0) return { ok: false, reason: "no v1 signature present" };
  const matched = candidates.some((candidate) => safeEqual(expected, candidate));
  return matched ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

/**
 * @param {string} rawBody
 * @param {string | undefined} headerValue `sha256=<hex>` or bare hex
 * @param {string} secret
 * @returns {{ok: boolean, reason?: string}}
 */
export function verifyGenericSignature(rawBody, headerValue, secret) {
  if (!secret) return { ok: false, reason: "shared secret not configured" };
  if (!headerValue) return { ok: false, reason: "missing X-MWP-Signature header" };
  const provided = headerValue.replace(/^sha256=/i, "").trim().toLowerCase();
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqual(expected, provided) ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

/**
 * Turn a "months" term into days. A 12-month plan is a calendar year, so it gets
 * 365 days instead of twelve 30-day months (360) — the customer would otherwise
 * lose five days of paid access on the flagship annual plan. Subscriptions do
 * NOT use this: their expiry is the Stripe period end (epoch, exact).
 * @param {number} months
 * @returns {number}
 */
export function monthsToDays(months) {
  const value = Number(months);
  if (!Number.isFinite(value) || value <= 0) return 365;
  return Math.round((value / 12) * 365);
}

/**
 * Measured in the Stripe sandbox on 2026-12-09 (product prod_VmTUmLXW0NzoxW).
 * One annual price per plan; `quantity` on the subscription item is the number
 * of seats (the team price is NOT priced per seat).
 * @type {Record<string, {plan: string, seats: number, lookup_key?: string}>}
 */
export const STRIPE_PRICE_PLANS = {
  price_1UkuXHRr2203utFWYwdv2ywe: { plan: "individual-annual", seats: 1, lookup_key: "mcp-wp-individual-annual" },
  price_1UkuXJRr2203utFW2UpnzHbg: { plan: "team-annual", seats: 5 },
};

/**
 * @param {any} price a Stripe price object (or `{id, lookup_key}`)
 * @param {string | null} [hint] plan label from metadata
 * @returns {{plan: string, seats: number | null}}
 */
export function planFromPrice(price, hint = null) {
  const id = String(price?.id ?? "");
  if (STRIPE_PRICE_PLANS[id]) {
    return { plan: STRIPE_PRICE_PLANS[id].plan, seats: STRIPE_PRICE_PLANS[id].seats };
  }
  const lookup = String(price?.lookup_key ?? "");
  if (/team/i.test(lookup)) return { plan: "team-annual", seats: 5 };
  if (/individual/i.test(lookup)) return { plan: "individual-annual", seats: 1 };
  const label = String(hint ?? price?.nickname ?? "");
  return { plan: label || "subscription", seats: null };
}

/**
 * Stripe subscription ids already carry the `sub_` prefix. The stored contract
 * is `stripe:sub_<id>`, so prefixing blindly produced `stripe:sub_sub_<id>` —
 * harmless for dedupe (all paths agreed) but wrong for manual reconciliation of
 * `licenses.json`. Normalise once here.
 * @param {string | null | undefined} id
 * @returns {string | null}
 */
export function subscriptionExternalId(id) {
  const raw = String(id ?? "");
  if (!raw) return null;
  return raw.startsWith("sub_") ? `stripe:${raw}` : `stripe:sub_${raw}`;
}

/**
 * Seats come from `items.data[0].quantity`. The measured team price, however,
 * ships quantity=1 with `metadata.seats=5`; trusting quantity alone would sell
 * a five-seat plan as a single seat, so metadata wins when quantity is 1.
 * @param {any} subscription
 * @param {number | null} planSeats
 * @returns {number | null}
 */
export function seatsFromSubscription(subscription, planSeats = null) {
  const item = subscription?.items?.data?.[0] ?? {};
  const quantity = Number(item.quantity);
  const metadataSeats = Number(subscription?.metadata?.seats ?? item?.metadata?.seats);
  if (Number.isFinite(metadataSeats) && metadataSeats > 0 && (!Number.isFinite(quantity) || quantity <= 1)) {
    return metadataSeats;
  }
  if (Number.isFinite(quantity) && quantity > 0) return quantity;
  return planSeats;
}

/**
 * Seats on an invoice line. `quantity` is the honest seat count for a
 * seat-priced subscription, but the measured team product ships a single price
 * with quantity=1 and `metadata.seats=5`. A renewal (or a retried Pix invoice)
 * therefore must not shrink a plan the price table already knows to be bigger.
 * @param {any} line
 * @param {{seats: number | null}} mapping
 * @returns {number | null}
 */
export function seatsFromInvoice(line, mapping) {
  const quantity = Number(line?.quantity);
  const qty = Number.isFinite(quantity) && quantity > 0 ? quantity : null;
  const knownRaw = Number(mapping?.seats);
  const known = Number.isFinite(knownRaw) && knownRaw > 0 ? knownRaw : null;
  if (qty === null) return known;
  return known === null ? qty : Math.max(qty, known);
}

/**
 * `current_period_end` does not exist at the top level of a Subscription in the
 * measured API version. It lives on the subscription item. Returns epoch ms.
 * @param {any} subscription
 * @returns {number | null}
 */
export function subscriptionPeriodEndMs(subscription) {
  const item = subscription?.items?.data?.[0] ?? {};
  const seconds = Number(item.current_period_end ?? subscription?.current_period_end);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * Invoice period end, epoch ms. Invoices carry it on each line (`period.end`);
 * `period_end` at the top level is accepted as a fallback for older payloads.
 * @param {any} invoice
 * @returns {number | null}
 */
export function invoicePeriodEndMs(invoice) {
  const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines.data : [];
  const ends = lines
    .map((/** @type {any} */ line) => Number(line?.period?.end))
    .filter((/** @type {any} */ value) => Number.isFinite(value) && value > 0);
  const seconds = ends.length > 0 ? Math.max(...ends) : Number(invoice?.period_end);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/** @param {any} invoice */
function invoiceLine(invoice) {
  const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines.data : [];
  return lines[0] ?? {};
}

/**
 * @param {any} invoice
 * @returns {string | null}
 */
function invoiceSubscriptionId(invoice) {
  const nested = invoice?.subscription_details?.subscription;
  const id = invoice?.subscription ?? nested?.id ?? nested ?? null;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Map a Stripe subscription status to the license state we store.
 * `past_due` is tolerated for three days (Pix pre-notice), then it denies.
 * @param {string | undefined} rawStatus
 * @param {number} now
 * @returns {{status: string, graceUntil?: number, reason?: string}}
 */
export function mapSubscriptionStatus(rawStatus, now) {
  switch (String(rawStatus ?? "active")) {
    case "trialing":
    case "active":
      return { status: "active" };
    case "past_due":
    case "unpaid":
      return { status: "past_due", graceUntil: now + PAST_DUE_GRACE_MS };
    case "canceled":
    case "incomplete_expired":
      return { status: "revoked", reason: `subscription.${rawStatus}` };
    case "incomplete":
    case "paused":
      return { status: "pending" };
    default:
      return { status: "active" };
  }
}

/**
 * Map a Stripe event to the action the store must take. Stripe delivers out of
 * order and retries, so this function is pure: it only describes the intent,
 * and `app.js` stores/dedupes by `event.id`.
 * @param {any} event
 * @param {{now?: number}} [opts]
 * @returns {StripeIntent}
 */
export function interpretStripeEvent(event, opts = {}) {
  const now = opts.now ?? Date.now();
  const type = String(event?.type ?? "");
  const object = event?.data?.object ?? {};

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    return interpretCheckout(object, type, now);
  }
  if (type === "customer.subscription.created" || type === "customer.subscription.updated") {
    return interpretSubscription(object, now);
  }
  if (type === "customer.subscription.deleted") {
    return { kind: "revoke", externalId: subscriptionExternalId(object?.id), reason: "subscription.deleted" };
  }
  if (type === "invoice.paid" || type === "invoice.payment_succeeded") {
    return interpretInvoicePaid(object);
  }
  if (type === "invoice.payment_failed") {
    return interpretInvoiceFailed(object, now);
  }
  if (type === "mandate.updated") {
    return interpretMandate(object);
  }
  return { kind: "ignore" };
}

/**
 * @param {any} session
 * @param {string} type
 * @param {number} now
 * @returns {StripeIntent}
 */
function interpretCheckout(session, type, now) {
  const subscriptionId = typeof session?.subscription === "string" ? session.subscription : null;
  if (subscriptionId) {
    // The binding is created here; customer.subscription.created/updated fills
    // plan, seats and the exact current_period_end. Pix automatic debit can
    // complete the session with payment_status=unpaid and confirm later.
    return {
      kind: "license",
      mode: "subscription",
      externalId: subscriptionExternalId(subscriptionId),
      subscriptionId,
      customerId: session.customer ?? null,
      orderId: session.client_reference_id ?? session.metadata?.order_id ?? null,
      email: session.customer_details?.email ?? session.customer_email ?? null,
      plan: session.metadata?.plan ?? null,
      seats: Number.isFinite(Number(session.metadata?.seats)) ? Number(session.metadata.seats) : null,
      priceId: typeof session.metadata?.price_id === "string" ? session.metadata.price_id : null,
      status: "pending",
      amountTotal: session.amount_total ?? null,
      currency: session.currency ?? null,
      reason: type === "checkout.session.async_payment_succeeded" ? "checkout.async_paid" : "checkout.completed",
    };
  }

  // Legacy fixed-term purchase (no subscription in the session).
  if (session?.payment_status && session.payment_status !== "paid") return { kind: "ignore" };
  const months = Number(session?.metadata?.months ?? 12);
  return {
    kind: "license",
    mode: "fixed",
    externalId: `stripe:${session.id ?? `unknown_${now}`}`,
    email: session?.customer_details?.email ?? session?.customer_email ?? null,
    plan: session?.metadata?.plan ?? `${months}m`,
    months: Number.isFinite(months) && months > 0 ? months : 12,
    status: "active",
    amountTotal: session?.amount_total ?? null,
    currency: session?.currency ?? null,
  };
}

/**
 * @param {any} subscription
 * @param {number} now
 * @returns {StripeIntent}
 */
function interpretSubscription(subscription, now) {
  const item = subscription?.items?.data?.[0] ?? {};
  const mapping = planFromPrice(item.price, subscription?.metadata?.plan ?? null);
  const state = mapSubscriptionStatus(subscription?.status, now);
  return {
    kind: "license",
    mode: "subscription",
    externalId: subscriptionExternalId(subscription.id),
    subscriptionId: subscription.id,
    customerId: subscription.customer ?? null,
    orderId: subscription.metadata?.order_id ?? subscription.client_reference_id ?? null,
    email: subscription.metadata?.email ?? null,
    plan: mapping.plan,
    priceId: item.price?.id ?? null,
    seats: seatsFromSubscription(subscription, mapping.seats),
    expiresAt: subscriptionPeriodEndMs(subscription),
    status: /** @type {any} */ (state.status),
    graceUntil: state.graceUntil ?? null,
    reason: state.reason ?? null,
  };
}

/**
 * @param {any} invoice
 * @returns {StripeIntent}
 */
function interpretInvoicePaid(invoice) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return { kind: "ignore" };
  const line = invoiceLine(invoice);
  const mapping = planFromPrice(line.price ?? line.plan, null);
  return {
    kind: "license",
    mode: "subscription",
    externalId: subscriptionExternalId(subscriptionId),
    subscriptionId,
    customerId: invoice.customer ?? null,
    email: invoice.customer_email ?? null,
    plan: line.price?.id || line.plan?.id ? mapping.plan : null,
    priceId: line.price?.id ?? null,
    seats: seatsFromInvoice(line, mapping),
    expiresAt: invoicePeriodEndMs(invoice),
    status: "active",
    clearPastDue: true,
    amountTotal: invoice.amount_total ?? null,
    currency: invoice.currency ?? null,
    billingReason: invoice.billing_reason ?? null,
  };
}

/**
 * @param {any} invoice
 * @param {number} now
 * @returns {StripeIntent}
 */
function interpretInvoiceFailed(invoice, now) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return { kind: "ignore" };
  const dueDateMs = Number(invoice.due_date) > 0 ? Number(invoice.due_date) * 1000 : now;
  // Published rule: grace_until = due_date + 3 days (Pix lands on due date + 3
  // working days because pre-notice is mandatory). Only when that deadline is
  // already behind us — a late webhook delivery — grant 3 days from now instead.
  // Replays are deduped by event.id, so this cannot extend the window forever.
  const nominalGrace = dueDateMs + PAST_DUE_GRACE_MS;
  const graceUntil = nominalGrace > now ? nominalGrace : now + PAST_DUE_GRACE_MS;
  const line = invoiceLine(invoice);
  const mapping = planFromPrice(line.price ?? line.plan, null);
  return {
    kind: "license",
    mode: "subscription",
    externalId: subscriptionExternalId(subscriptionId),
    subscriptionId,
    customerId: invoice.customer ?? null,
    email: invoice.customer_email ?? null,
    plan: line.price?.id || line.plan?.id ? mapping.plan : null,
    priceId: line.price?.id ?? null,
    seats: seatsFromInvoice(line, mapping),
    expiresAt: invoicePeriodEndMs(invoice),
    status: "past_due",
    graceUntil,
    amountTotal: invoice.amount_total ?? null,
    currency: invoice.currency ?? null,
    reason: "invoice.payment_failed",
  };
}

/**
 * Best effort: a mandate revocation means the customer killed the Pix
 * authorization. Stripe sends `mandate.updated` with `status != "active"`.
 * Finding the license by customer is the only link the mandate carries.
 * @param {any} mandate
 * @returns {StripeIntent}
 */
function interpretMandate(mandate) {
  const status = String(mandate?.status ?? "");
  if (status === "active") return { kind: "ignore" };
  const customerId = typeof mandate?.customer === "string" ? mandate.customer : null;
  if (!customerId) return { kind: "ignore" };
  return { kind: "revoke", customerId, reason: `mandate.${status || "inactive"}` };
}

/**
 * Map a generic purchase webhook to store input. Anything with a paid-looking
 * event name is accepted; the HMAC is what proves authenticity.
 * @param {any} payload
 * @returns {{kind: "issue" | "ignore", externalId?: string | null, email?: string | null, plan?: string | null, durationDays?: number, amountCents?: number | null, currency?: string | null, notes?: string | null}}
 */
export function interpretGenericEvent(payload) {
  const event = String(payload?.event ?? payload?.type ?? "");
  if (!/^(purchase[._]paid|payment[._]succeeded|order[._]paid|checkout[._]completed)$/i.test(event)) {
    return { kind: "ignore" };
  }
  const durationDays = Number(payload?.duration_days ?? 365);
  return {
    kind: "issue",
    externalId: payload?.external_id ? `generic:${payload.external_id}` : null,
    email: payload?.email ?? null,
    plan: payload?.plan ?? null,
    durationDays: Number.isFinite(durationDays) && durationDays > 0 ? durationDays : 365,
    amountCents: payload?.amount_cents ?? null,
    currency: payload?.currency ?? null,
    notes: payload?.notes ?? null,
  };
}

/**
 * @typedef {{kind: "ignore"}
 *   | {kind: "revoke", externalId?: string | null, customerId?: string | null, reason: string}
 *   | {kind: "license", mode: "fixed" | "subscription", externalId: string | null, email?: string | null, plan?: string | null, months?: number | null, durationDays?: number, seats?: number | null, priceId?: string | null, customerId?: string | null, orderId?: string | null, subscriptionId?: string | null, expiresAt?: number | null, status?: "active" | "pending" | "past_due" | "revoked", graceUntil?: number | null, clearPastDue?: boolean, reason?: string | null, amountTotal?: number | null, amountCents?: number | null, currency?: string | null, notes?: string | null, billingReason?: string | null}} StripeIntent
 */
