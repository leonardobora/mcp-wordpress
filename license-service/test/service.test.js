// @ts-check
/**
 * License service contract: issuing keys from gateway webhooks and answering
 * validation requests. Runs the real server on an ephemeral port.
 *
 * Stripe payloads follow the shape measured in the sandbox on 2026-12-09:
 * annual subscription, `current_period_end` on `items.data[0]`, invoice period
 * on `lines.data[0].period.end`, only `event.id` is unique across retries.
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createLicenseApp } from "../src/app.js";
import { normalizeKey } from "../src/keys.js";

/** @param {import("node:http").Server} server */
function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

/** @param {import("node:http").Server} server */
function close(server) {
  return new Promise((resolve) => server.close(() => resolve(undefined)));
}

const STRIPE_SECRET = "whsec_test";
const SHARED_SECRET = "shared_test";
const ADMIN = "admin_test";

const PRICE_INDIVIDUAL = "price_1UkuXHRr2203utFWYwdv2ywe";
const PRICE_TEAM = "price_1UkuXJRr2203utFW2UpnzHbg";

/** @param {(() => number)} [now] */
async function start(now) {
  const dir = mkdtempSync(join(tmpdir(), "mwp-service-"));
  const app = createLicenseApp({
    storePath: join(dir, "licenses.json"),
    stripeWebhookSecret: STRIPE_SECRET,
    webhookSecret: SHARED_SECRET,
    adminToken: ADMIN,
    now,
  });
  const url = await listen(app.server);
  return {
    url,
    store: app.store,
    counters: app.counters,
    async stop() {
      await close(app.server);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** @param {string} url @param {string} path @param {any} body @param {Record<string, string>} [headers] */
async function post(url, path, body, headers = {}) {
  const response = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/** @param {string} raw @param {string} secret @param {number} [timestamp] */
function stripeSignature(raw, secret = STRIPE_SECRET, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/** @param {string} raw @param {string} secret */
function genericSignature(raw, secret = SHARED_SECRET) {
  return `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
}

/** Stripe always sends `created`; a fixed base keeps default fixtures unordered-neutral. */
const EVENT_CREATED = 1_784_000_000;

/** @param {string} id @param {string} type @param {any} object @param {number} [created] */
function event(id, type, object, created = EVENT_CREATED) {
  return JSON.stringify({ id, type, created, data: { object } });
}

/**
 * @param {any} url
 * @param {string} raw
 * @param {number} [timestamp]
 */
async function sendStripe(url, raw, timestamp) {
  return post(url, "/v1/webhook/stripe", raw, { "stripe-signature": stripeSignature(raw, STRIPE_SECRET, timestamp) });
}

/** Measured subscription payload: current_period_end lives on the item. */
function subscriptionObject(overrides = {}) {
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    metadata: { order_id: "ord_1" },
    items: {
      data: [
        {
          id: "si_1",
          quantity: 1,
          current_period_end: 1_800_000_000,
          price: { id: PRICE_INDIVIDUAL, lookup_key: "mcp-wp-individual-annual" },
        },
      ],
    },
    ...overrides,
  };
}

function checkoutObject(overrides = {}) {
  return {
    id: "cs_sub_1",
    object: "checkout.session",
    mode: "subscription",
    payment_status: "paid",
    subscription: "sub_1",
    customer: "cus_1",
    client_reference_id: "ord_1",
    amount_total: 14900,
    currency: "brl",
    customer_details: { email: "buyer@example.com" },
    metadata: { order_id: "ord_1" },
    ...overrides,
  };
}

function invoiceObject(overrides = {}) {
  return {
    id: "in_1",
    object: "invoice",
    subscription: "sub_1",
    customer: "cus_1",
    billing_reason: "subscription_cycle",
    amount_total: 14900,
    currency: "brl",
    lines: {
      data: [
        {
          quantity: 1,
          period: { start: 1_769_000_000, end: 1_800_000_000 },
          price: { id: PRICE_INDIVIDUAL },
        },
      ],
    },
    ...overrides,
  };
}

test("validates an issued license over HTTP", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const issued = await post(service.url, "/v1/license/issue", { duration_days: 90, email: "buyer@example.com" }, { authorization: `Bearer ${ADMIN}` });
  assert.equal(issued.status, 200);
  assert.equal(issued.body.ok, true);
  const key = issued.body.key;
  assert.match(key, /^MWP(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);

  const active = await post(service.url, "/v1/license/validate", { key });
  assert.equal(active.status, 200);
  assert.equal(active.body.ok, true);
  assert.equal(active.body.status, "active");
  assert.equal(active.body.key_masked, `MWP-****-****-****-${key.slice(-4)}`);
  assert.equal(active.body.days_left, 90);

  // The store keeps hashes only: a leaked data file must not leak keys.
  const stored = /** @type {any} */ (service.store).list()[0];
  assert.equal(stored.key, undefined);
  assert.equal(String(stored.key_hash).length, 64);

  const unknown = await post(service.url, "/v1/license/validate", { key: "MWP-1111-1111-1111-1111" });
  assert.equal(unknown.body.ok, false);
  assert.equal(unknown.body.status, "unknown");
});

test("admin endpoints require the bearer token", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const denied = await post(service.url, "/v1/license/issue", { duration_days: 30 });
  assert.equal(denied.status, 401);
  const wrong = await post(service.url, "/v1/license/issue", { duration_days: 30 }, { authorization: "Bearer nope" });
  assert.equal(wrong.status, 401);
});

test("stripe one-time checkout issues a license exactly once per session", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const raw = event("evt_1", "checkout.session.completed", {
    id: "cs_test_123",
    payment_status: "paid",
    amount_total: 14900,
    currency: "brl",
    customer_details: { email: "buyer@example.com" },
    metadata: { months: "12", plan: "annual" },
  });

  const first = await sendStripe(service.url, raw);
  assert.equal(first.status, 200);
  assert.equal(first.body.created, true);
  assert.match(first.body.key, /^MWP-/);

  const check = await post(service.url, "/v1/license/validate", { key: first.body.key });
  assert.equal(check.body.status, "active");
  assert.equal(check.body.plan, "annual");

  // Stripe retries webhooks. A replay must not mint a second key.
  const replay = await sendStripe(service.url, raw);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.created, false);
  assert.equal(replay.body.duplicate, true);
  assert.equal(service.store.list().length, 1);

  // "12 months" is a calendar year: 365 days, not twelve 30-day months.
  const termDays = Math.round((Date.parse(first.body.expires_at) - Date.now()) / 86_400_000);
  assert.equal(termDays, 365);
});

test("stripe Pix one-time sequence: unpaid completion then async_payment_succeeded issues exactly one license", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const session = {
    id: "cs_test_pix_777",
    payment_status: "unpaid",
    amount_total: 9700,
    currency: "brl",
    customer_details: { email: "pix@example.com" },
    metadata: { months: "12", plan: "annual" },
  };
  const completed = event("evt_pix_1", "checkout.session.completed", session);
  const paid = event("evt_pix_2", "checkout.session.async_payment_succeeded", { ...session, payment_status: "paid" });
  const failed = event("evt_pix_3", "checkout.session.async_payment_failed", session);

  // (a) session completed, funds not available yet -> acknowledged, no key
  const completion = await sendStripe(service.url, completed);
  assert.equal(completion.status, 200);
  assert.equal(completion.body.ignored, true);
  assert.equal(service.store.list().length, 0, "an unpaid Pix session must not mint a key");

  // (b) the Pix transfer lands -> the license is issued here
  const issued = await sendStripe(service.url, paid);
  assert.equal(issued.status, 200);
  assert.equal(issued.body.created, true);
  assert.match(issued.body.key, /^MWP-/);
  assert.equal(service.store.list().length, 1);

  const check = await post(service.url, "/v1/license/validate", { key: issued.body.key });
  assert.equal(check.body.status, "active");
  assert.equal(check.body.plan, "annual");
  assert.equal(check.body.days_left, 365);

  // (c) Stripe retries both events: same event id and same session, still one license
  const replayCompletion = await sendStripe(service.url, completed);
  assert.equal(replayCompletion.body.duplicate, true);
  const replayPaid = await sendStripe(service.url, paid);
  assert.equal(replayPaid.body.created, false);
  assert.equal(service.store.list().length, 1, "a replayed Pix confirmation must not mint a second key");

  // (d) a later failure for that session is ignored and does not revoke access
  const failure = await sendStripe(service.url, failed);
  assert.equal(failure.status, 200);
  assert.equal(failure.body.ignored, true);
  assert.equal(service.store.list().length, 1);
  assert.equal(service.store.list()[0].revoked_at, null);

  // (e) async_payment_succeeded without payment_status still counts as paid
  const paidNoStatus = event("evt_pix_4", "checkout.session.async_payment_succeeded", {
    ...session,
    id: "cs_test_pix_778",
    payment_status: undefined,
  });
  const noStatus = await sendStripe(service.url, paidNoStatus);
  assert.equal(noStatus.body.created, true);
  assert.equal(service.store.list().length, 2);
});

test("subscription lifecycle: checkout, created, upgrade and renewal keep one key and an exact epoch", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const periodEnd1 = 1_800_000_000;
  const periodEnd2 = 1_820_000_000;
  const periodEnd3 = 1_831_536_000;

  // 1. Checkout binds the subscription; it does not grant access on its own.
  const checkout = await sendStripe(service.url, event("evt_co_1", "checkout.session.completed", checkoutObject()));
  assert.equal(checkout.body.created, true);
  assert.equal(checkout.body.status, "pending");
  const key = checkout.body.key;
  assert.match(key, /^MWP-/);

  // 2. subscription.created fills plan, seats and the measured period end.
  const created = await sendStripe(
    service.url,
    event("evt_sub_1", "customer.subscription.created", subscriptionObject()),
  );
  assert.equal(created.body.created, false, "subscription.created must reconcile the checkout record");
  assert.equal(created.body.status, "active");
  assert.equal(created.body.plan, "individual-annual");
  assert.equal(created.body.seats, 1);
  assert.equal(Date.parse(created.body.expires_at), periodEnd1 * 1000, "epoch must match items[0].current_period_end exactly");
  assert.equal(service.store.list().length, 1);
  // Contract id: `stripe:sub_<id>` — the Stripe id already carries `sub_`, so no
  // `stripe:sub_sub_<id>` (that polluted manual reconciliation of licenses.json).
  assert.equal(service.store.list()[0].external_id, "stripe:sub_1");
  assert.equal(service.store.list()[0].subscription_id, "sub_1");

  let check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.status, "active");
  assert.equal(check.body.plan, "individual-annual");
  assert.equal(Date.parse(check.body.expires_at), periodEnd1 * 1000);
  assert.equal(check.body.key_masked, created.body.key_masked);

  // 3. Upgrade individual -> team (quantity 5) arrives on subscription.updated.
  const upgraded = await sendStripe(
    service.url,
    event(
      "evt_sub_2",
      "customer.subscription.updated",
      subscriptionObject({
        items: {
          data: [
            {
              id: "si_1",
              quantity: 5,
              current_period_end: periodEnd2,
              price: { id: PRICE_TEAM },
            },
          ],
        },
      }),
    ),
  );
  assert.equal(upgraded.body.created, false);
  assert.equal(upgraded.body.key_masked, created.body.key_masked, "upgrade keeps the same key");
  assert.equal(upgraded.body.plan, "team-annual");
  assert.equal(upgraded.body.seats, 5);
  assert.equal(Date.parse(upgraded.body.expires_at), periodEnd2 * 1000);
  assert.equal(service.store.list().length, 1);

  // 4. Renewal: invoice.paid/subscription_cycle extends to the new period end.
  const renewed = await sendStripe(
    service.url,
    event(
      "evt_inv_1",
      "invoice.paid",
      invoiceObject({
        lines: {
          data: [{ quantity: 5, period: { start: periodEnd2, end: periodEnd3 }, price: { id: PRICE_TEAM } }],
        },
      }),
    ),
  );
  assert.equal(renewed.body.created, false);
  assert.equal(renewed.body.status, "active");
  assert.equal(renewed.body.plan, "team-annual");
  assert.equal(renewed.body.seats, 5);
  assert.equal(Date.parse(renewed.body.expires_at), periodEnd3 * 1000, "renewal epoch must be the invoice line period end");

  check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.status, "active");
  assert.equal(Date.parse(check.body.expires_at), periodEnd3 * 1000);
  assert.equal(check.body.grace_until, null);

  // 5. Replaying any event changes nothing: one license, same key.
  const replay = await sendStripe(
    service.url,
    event(
      "evt_inv_1",
      "invoice.paid",
      invoiceObject({
        lines: {
          data: [{ quantity: 5, period: { start: periodEnd2, end: periodEnd3 }, price: { id: PRICE_TEAM } }],
        },
      }),
    ),
  );
  assert.equal(replay.body.duplicate, true);
  assert.equal(service.store.list().length, 1);
  assert.equal(service.store.list()[0].key_masked, created.body.key_masked);
});

test("team renewal with quantity 1 keeps the five seats the plan ships with", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const periodEnd1 = 1_800_000_000;
  const periodEnd2 = 1_831_536_000;

  // Measured team product: one price, quantity 1, metadata.seats = 5.
  const teamSubscription = (overrides = {}) =>
    subscriptionObject({
      id: "sub_team",
      customer: "cus_team",
      metadata: { order_id: "ord_team", seats: 5 },
      items: {
        data: [{ id: "si_team", quantity: 1, current_period_end: periodEnd1, price: { id: PRICE_TEAM } }],
      },
      ...overrides,
    });

  const checkout = await sendStripe(
    service.url,
    event(
      "evt_team_co",
      "checkout.session.completed",
      checkoutObject({ id: "cs_sub_team", subscription: "sub_team", customer: "cus_team" }),
    ),
  );
  const key = checkout.body.key;
  assert.equal(service.store.list()[0].external_id, "stripe:sub_team");

  const created = await sendStripe(service.url, event("evt_team_sub", "customer.subscription.created", teamSubscription()));
  assert.equal(created.body.plan, "team-annual");
  assert.equal(created.body.seats, 5, "metadata.seats wins over quantity 1 on the measured team product");
  assert.equal(service.store.list()[0].external_id, "stripe:sub_team");

  // Renewal invoice: the same shape the measured API sends (quantity 1 on the line).
  const renewed = await sendStripe(
    service.url,
    event(
      "evt_team_inv",
      "invoice.paid",
      invoiceObject({
        subscription: "sub_team",
        customer: "cus_team",
        lines: { data: [{ quantity: 1, period: { start: periodEnd1, end: periodEnd2 }, price: { id: PRICE_TEAM } }] },
      }),
    ),
  );
  assert.equal(renewed.body.created, false);
  assert.equal(renewed.body.key_masked, created.body.key_masked, "renewal keeps the same key");
  assert.equal(renewed.body.plan, "team-annual");
  assert.equal(renewed.body.seats, 5, "a quantity-1 renewal must not downgrade the team plan to one seat");
  assert.equal(Date.parse(renewed.body.expires_at), periodEnd2 * 1000);
  assert.equal(service.store.list().length, 1);
  assert.equal(service.store.list()[0].external_id, "stripe:sub_team");

  // A failed Pix invoice carries the same line: seats stay 5 there too.
  const failed = await sendStripe(
    service.url,
    event(
      "evt_team_failed",
      "invoice.payment_failed",
      invoiceObject({
        subscription: "sub_team",
        customer: "cus_team",
        due_date: Math.floor(Date.now() / 1000) + 86_400,
        lines: { data: [{ quantity: 1, period: { start: periodEnd2, end: periodEnd2 + 31_536_000 }, price: { id: PRICE_TEAM } }] },
      }),
    ),
  );
  assert.equal(failed.body.status, "past_due");
  assert.equal(failed.body.seats, 5);

  // A genuine multi-seat change still raises the number.
  const upgraded = await sendStripe(
    service.url,
    event(
      "evt_team_upg",
      "customer.subscription.updated",
      teamSubscription({
        metadata: { order_id: "ord_team" },
        items: { data: [{ id: "si_team", quantity: 12, current_period_end: periodEnd2, price: { id: PRICE_TEAM } }] },
      }),
    ),
  );
  assert.equal(upgraded.body.seats, 12);
  assert.equal(service.store.list().length, 1);
  const check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.seats, 12);
});

test("past_due grace is due_date + 3 days; only a late webhook gets now + 3 days", async (t) => {
  const startMs = Date.parse("2026-12-09T12:00:00.000Z");

  /** @param {number} dueDateOffsetDays days relative to startMs */
  async function pastDueAfter(dueDateOffsetDays) {
    /** @type {{t: number}} */
    const clock = { t: startMs };
    const service = await start(() => clock.t);
    const periodEnd = Math.floor(startMs / 1000) + 30 * 86_400;
    const ts = () => Math.floor(clock.t / 1000);

    const checkout = await sendStripe(
      service.url,
      event("evt_g_co", "checkout.session.completed", checkoutObject({ subscription: "sub_g", customer: "cus_g" })),
      ts(),
    );
    await sendStripe(
      service.url,
      event(
        "evt_g_sub",
        "customer.subscription.created",
        subscriptionObject({
          id: "sub_g",
          customer: "cus_g",
          items: { data: [{ id: "si_g", quantity: 1, current_period_end: periodEnd, price: { id: PRICE_INDIVIDUAL } }] },
        }),
      ),
      ts(),
    );
    const failed = await sendStripe(
      service.url,
      event(
        "evt_g_failed",
        "invoice.payment_failed",
        invoiceObject({
          subscription: "sub_g",
          customer: "cus_g",
          due_date: Math.floor(startMs / 1000) + dueDateOffsetDays * 86_400,
          lines: { data: [{ quantity: 1, period: { start: 1_770_000_000, end: periodEnd }, price: { id: PRICE_INDIVIDUAL } }] },
        }),
      ),
      ts(),
    );
    const check = await post(service.url, "/v1/license/validate", { key: checkout.body.key });
    return { service, failed, check };
  }

  // due_date one day ago: the nominal deadline (due_date + 3d) is still ahead,
  // so that is the window — not "three days from now".
  const recent = await pastDueAfter(-1);
  t.after(() => recent.service.stop());
  assert.equal(recent.failed.body.status, "past_due");
  assert.equal(Date.parse(recent.failed.body.grace_until), startMs + 2 * 86_400_000);
  assert.equal(recent.check.body.ok, true);
  assert.equal(recent.check.body.days_left, 2);

  // due_date ten days ago: the nominal deadline is in the past (webhook arrived
  // late), so the fallback grants three days from now.
  const lateWebhook = await pastDueAfter(-10);
  t.after(() => lateWebhook.service.stop());
  assert.equal(Date.parse(lateWebhook.failed.body.grace_until), startMs + 3 * 86_400_000);
  assert.equal(lateWebhook.check.body.ok, true);
  assert.equal(lateWebhook.check.body.days_left, 3);
});

test("out of order: invoice.paid before checkout yields one license with the exact period end", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const periodEnd = 1_850_000_000;
  const invoice = invoiceObject({
    subscription: "sub_9",
    customer: "cus_9",
    billing_reason: "subscription_create",
    lines: {
      data: [{ quantity: 1, period: { start: 1_820_000_000, end: periodEnd }, price: { id: PRICE_INDIVIDUAL } }],
    },
  });

  // Stripe can deliver invoice.paid before the checkout/subscription events.
  const paidFirst = await sendStripe(service.url, event("evt_ooo_1", "invoice.paid", invoice));
  assert.equal(paidFirst.body.created, true);
  assert.equal(paidFirst.body.status, "active");
  assert.equal(paidFirst.body.plan, "individual-annual");
  assert.equal(Date.parse(paidFirst.body.expires_at), periodEnd * 1000);
  const key = paidFirst.body.key;
  assert.match(key, /^MWP-/);
  assert.equal(service.store.list().length, 1);

  // The late checkout must reconcile, not mint a second key.
  const checkout = await sendStripe(
    service.url,
    event(
      "evt_ooo_2",
      "checkout.session.completed",
      checkoutObject({ subscription: "sub_9", customer: "cus_9", id: "cs_sub_9" }),
    ),
  );
  assert.equal(checkout.body.created, false);
  assert.equal(checkout.body.status, "active", "a late checkout must not downgrade an active license");
  assert.equal(checkout.body.key_masked, paidFirst.body.key_masked);

  // The late subscription.created must also reconcile and keep the epoch.
  const subscription = await sendStripe(
    service.url,
    event(
      "evt_ooo_3",
      "customer.subscription.created",
      subscriptionObject({
        id: "sub_9",
        customer: "cus_9",
        items: {
          data: [
            {
              id: "si_9",
              quantity: 1,
              current_period_end: periodEnd,
              price: { id: PRICE_INDIVIDUAL, lookup_key: "mcp-wp-individual-annual" },
            },
          ],
        },
      }),
    ),
  );
  assert.equal(subscription.body.created, false);
  assert.equal(subscription.body.key_masked, paidFirst.body.key_masked);
  assert.equal(Date.parse(subscription.body.expires_at), periodEnd * 1000);
  assert.equal(service.store.list().length, 1);

  // Replay of the first event is a transport duplicate: state unchanged.
  const replay = await sendStripe(service.url, event("evt_ooo_1", "invoice.paid", invoice));
  assert.equal(replay.body.duplicate, true);
  assert.equal(service.store.list().length, 1);

  const check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.status, "active");
  assert.equal(Date.parse(check.body.expires_at), periodEnd * 1000);
});

test("a stale subscription event delivered late cannot regress plan, seats or period end", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const periodEndOld = 1_800_000_000;
  const periodEndNew = 1_850_000_000;
  const periodEndRenewed = periodEndNew + 31_536_000;
  const at = (/** @type {number} */ seconds) => EVENT_CREATED + seconds;

  const sub = (/** @type {any} */ overrides = {}) =>
    subscriptionObject({ id: "sub_order", customer: "cus_order", ...overrides });
  const teamItem = (/** @type {number} */ periodEnd) => ({
    data: [{ id: "si_o", quantity: 1, current_period_end: periodEnd, price: { id: PRICE_TEAM } }],
  });
  const individualItem = {
    data: [
      {
        id: "si_o",
        quantity: 1,
        current_period_end: periodEndOld,
        price: { id: PRICE_INDIVIDUAL, lookup_key: "mcp-wp-individual-annual" },
      },
    ],
  };

  // t+100: the subscription starts as individual on the older period end.
  const created = await sendStripe(
    service.url,
    event("evt_ord_1", "customer.subscription.created", sub({ items: individualItem }), at(100)),
  );
  assert.equal(created.body.created, true);
  assert.equal(created.body.plan, "individual-annual");
  assert.equal(Date.parse(created.body.expires_at), periodEndOld * 1000);
  const key = created.body.key;

  // t+200: upgrade to team (quantity 1 + metadata.seats 5, as measured).
  const upgrade = await sendStripe(
    service.url,
    event(
      "evt_ord_2",
      "customer.subscription.updated",
      sub({ status: "active", metadata: { order_id: "ord_1", seats: "5" }, items: teamItem(periodEndNew) }),
      at(200),
    ),
  );
  assert.equal(upgrade.body.applied, true);
  assert.equal(upgrade.body.plan, "team-annual");
  assert.equal(upgrade.body.seats, 5);
  assert.equal(Date.parse(upgrade.body.expires_at), periodEndNew * 1000);

  // t+150 arrives LAST: an older, distinct event. It must not undo the upgrade.
  const staleUpdate = await sendStripe(
    service.url,
    event(
      "evt_ord_3",
      "customer.subscription.updated",
      sub({ status: "active", items: individualItem }),
      at(150),
    ),
  );
  assert.equal(staleUpdate.body.ok, true, "a stale event is acknowledged, not rejected");
  assert.equal(staleUpdate.body.applied, false, "an event older than the watermark must not rewrite the license");
  assert.equal(staleUpdate.body.plan, "team-annual");
  assert.equal(staleUpdate.body.seats, 5);
  assert.equal(Date.parse(staleUpdate.body.expires_at), periodEndNew * 1000);
  assert.equal(staleUpdate.body.key_masked, created.body.key_masked);

  // Scenario (a) on its own: a newer period end, then a stale older one.
  const renewed = await sendStripe(
    service.url,
    event(
      "evt_ord_4",
      "customer.subscription.updated",
      sub({ status: "active", metadata: { order_id: "ord_1", seats: "5" }, items: teamItem(periodEndRenewed) }),
      at(300),
    ),
  );
  assert.equal(Date.parse(renewed.body.expires_at), periodEndRenewed * 1000);
  const staleRenewal = await sendStripe(
    service.url,
    event(
      "evt_ord_5",
      "customer.subscription.updated",
      sub({ status: "active", metadata: { order_id: "ord_1", seats: "5" }, items: teamItem(periodEndNew) }),
      at(250),
    ),
  );
  assert.equal(staleRenewal.body.applied, false);
  assert.equal(Date.parse(staleRenewal.body.expires_at), periodEndRenewed * 1000, "expires_at must not move backwards");

  // Still one license, one key, still valid, watermark persisted for restarts.
  assert.equal(service.store.list().length, 1);
  const stored = service.store.list()[0];
  assert.equal(stored.key_masked, created.body.key_masked);
  assert.equal(stored.external_id, "stripe:sub_order");
  assert.equal(stored.event_ts, at(300) * 1000);
  let check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.ok, true);
  assert.equal(check.body.status, "active");

  // Revocation is exempt from the watermark: an older deletion still wins.
  const revoked = await sendStripe(
    service.url,
    event("evt_ord_6", "customer.subscription.deleted", { id: "sub_order" }, at(50)),
  );
  assert.equal(revoked.body.revoked, 1);
  check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.ok, false);
  assert.equal(check.body.status, "revoked");
});

test("invoice.payment_failed: past_due is usable for 3 days, then blocked; renewal restores access", async (t) => {
  const startMs = Date.parse("2026-12-09T12:00:00.000Z");
  /** @type {{t: number}} */
  const clock = { t: startMs };
  const service = await start(() => clock.t);
  t.after(() => service.stop());

  const periodEnd = Math.floor(startMs / 1000) + 30 * 86_400;
  const dueDate = Math.floor(startMs / 1000) + 86_400;
  const ts = () => Math.floor(clock.t / 1000);

  const checkoutRaw = event("evt_pd_co", "checkout.session.completed", checkoutObject({ subscription: "sub_pd", customer: "cus_pd" }));
  const checkout = await sendStripe(service.url, checkoutRaw, ts());
  const key = checkout.body.key;
  assert.match(String(key), /^MWP-/);
  const createdRaw = event(
    "evt_pd_sub",
    "customer.subscription.created",
    subscriptionObject({
      id: "sub_pd",
      customer: "cus_pd",
      items: {
        data: [
          { id: "si_pd", quantity: 1, current_period_end: periodEnd, price: { id: PRICE_INDIVIDUAL } },
        ],
      },
    }),
  );
  const created = await sendStripe(service.url, createdRaw, ts());
  assert.equal(created.body.status, "active");

  // Invoice fails; Pix auto-debit has until due_date + 3 days to land.
  const failedRaw = event(
    "evt_pd_failed",
    "invoice.payment_failed",
    invoiceObject({
      subscription: "sub_pd",
      customer: "cus_pd",
      due_date: dueDate,
      lines: { data: [{ quantity: 1, period: { start: 1_770_000_000, end: periodEnd }, price: { id: PRICE_INDIVIDUAL } }] },
    }),
  );
  const failed = await sendStripe(service.url, failedRaw, ts());
  const graceUntil = (dueDate + 3 * 86_400) * 1000;
  assert.equal(failed.body.status, "past_due");
  assert.equal(Date.parse(failed.body.grace_until), graceUntil);

  const during = await post(service.url, "/v1/license/validate", { key });
  assert.equal(during.body.ok, true, "past_due inside the grace window must keep access");
  assert.equal(during.body.status, "past_due");
  assert.equal(Date.parse(during.body.grace_until), graceUntil);
  assert.equal(during.body.days_left, 4);

  // Two days later (the debit is late, still inside pre-notice): still allowed.
  clock.t = startMs + 2 * 86_400_000;
  const late = await post(service.url, "/v1/license/validate", { key });
  assert.equal(late.body.ok, true);
  assert.equal(late.body.status, "past_due");
  assert.equal(late.body.days_left, 2);

  // One hour after grace_until: blocked, with a past-due verdict.
  clock.t = graceUntil + 3_600_000;
  const blocked = await post(service.url, "/v1/license/validate", { key });
  assert.equal(blocked.body.ok, false);
  assert.equal(blocked.body.status, "past_due");

  // The retried payment lands: same key, active again, new period end.
  const renewalRaw = event(
    "evt_pd_paid",
    "invoice.paid",
    invoiceObject({
      subscription: "sub_pd",
      customer: "cus_pd",
      billing_reason: "subscription_cycle",
      lines: { data: [{ quantity: 1, period: { start: periodEnd, end: periodEnd + 365 * 86_400 }, price: { id: PRICE_INDIVIDUAL } }] },
    }),
  );
  const renewal = await sendStripe(service.url, renewalRaw, ts());
  assert.equal(renewal.body.status, "active");
  assert.equal(renewal.body.key_masked, created.body.key_masked);
  assert.equal(Date.parse(renewal.body.expires_at), (periodEnd + 365 * 86_400) * 1000);
  assert.equal(service.store.list().length, 1);

  const restored = await post(service.url, "/v1/license/validate", { key });
  assert.equal(restored.body.ok, true);
  assert.equal(restored.body.status, "active");
  assert.equal(restored.body.grace_until, null);

  // A replayed failure event cannot re-flag a renewed license.
  const replayFailed = await sendStripe(service.url, failedRaw, ts());
  assert.equal(replayFailed.body.duplicate, true);
  const afterReplay = await post(service.url, "/v1/license/validate", { key });
  assert.equal(afterReplay.body.status, "active");
});

test("subscription.deleted and a revoked Pix mandate revoke access", async (t) => {
  const deletedService = await start();
  const mandateService = await start();
  t.after(async () => {
    await deletedService.stop();
    await mandateService.stop();
  });

  // Subscription cancellation -> revoked with the reason recorded.
  const deletedCheckout = await sendStripe(
    deletedService.url,
    event("evt_del_co", "checkout.session.completed", checkoutObject({ subscription: "sub_del", customer: "cus_del" })),
  );
  const deletedKey = deletedCheckout.body.key;
  await sendStripe(
    deletedService.url,
    event(
      "evt_del_sub",
      "customer.subscription.created",
      subscriptionObject({
        id: "sub_del",
        customer: "cus_del",
        items: { data: [{ id: "si_del", quantity: 1, current_period_end: 1_800_000_000, price: { id: PRICE_INDIVIDUAL } }] },
      }),
    ),
  );
  const deleted = await sendStripe(
    deletedService.url,
    event("evt_del", "customer.subscription.deleted", { id: "sub_del", object: "subscription", customer: "cus_del" }),
  );
  assert.equal(deleted.body.revoked, 1);
  assert.equal(deletedService.store.list().length, 1);
  assert.equal(deletedService.store.list()[0].revoked_reason, "subscription.deleted");
  const revokedCheck = await post(deletedService.url, "/v1/license/validate", { key: deletedKey });
  assert.equal(revokedCheck.body.status, "revoked");
  assert.equal(revokedCheck.body.ok, false);

  // Pix mandate revoked by the customer -> best effort revoke by customer id.
  const mandateCheckout = await sendStripe(
    mandateService.url,
    event("evt_man_co", "checkout.session.completed", checkoutObject({ subscription: "sub_man", customer: "cus_man" })),
  );
  const mandateKey = mandateCheckout.body.key;
  const mandateLicense = await sendStripe(
    mandateService.url,
    event(
      "evt_man_sub",
      "customer.subscription.created",
      subscriptionObject({
        id: "sub_man",
        customer: "cus_man",
        items: { data: [{ id: "si_man", quantity: 1, current_period_end: 1_800_000_000, price: { id: PRICE_INDIVIDUAL } }] },
      }),
    ),
  );
  assert.equal(mandateLicense.body.status, "active");

  // An active mandate is not a revocation.
  const stillActive = await sendStripe(
    mandateService.url,
    event("evt_man_ok", "mandate.updated", { id: "mandate_1", customer: "cus_man", status: "active" }),
  );
  assert.equal(stillActive.body.ignored, true);
  const beforeRevoke = await post(mandateService.url, "/v1/license/validate", { key: mandateKey });
  assert.equal(beforeRevoke.body.status, "active");

  const mandateRevoked = await sendStripe(
    mandateService.url,
    event("evt_man_bad", "mandate.updated", { id: "mandate_1", customer: "cus_man", status: "inactive" }),
  );
  assert.equal(mandateRevoked.body.revoked, 1);
  assert.match(String(mandateService.store.list()[0].revoked_reason), /^mandate\./);
  const afterMandate = await post(mandateService.url, "/v1/license/validate", { key: mandateKey });
  assert.equal(afterMandate.body.status, "revoked");
});

test("stripe webhook rejects bad or stale signatures", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const raw = event("evt_2", "checkout.session.completed", { id: "cs_2" });
  const tampered = await post(service.url, "/v1/webhook/stripe", raw, {
    "stripe-signature": stripeSignature(raw, "whsec_wrong"),
  });
  assert.equal(tampered.status, 400);
  assert.match(tampered.body.error, /signature mismatch/);

  const stale = await post(service.url, "/v1/webhook/stripe", raw, {
    "stripe-signature": stripeSignature(raw, STRIPE_SECRET, Math.floor(Date.now() / 1000) - 3600),
  });
  assert.equal(stale.status, 400);
  assert.match(stale.body.error, /tolerance/);

  assert.equal(service.store.list().length, 0);
});

test("stripe events other than a paid checkout are acknowledged and ignored", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const refund = event("evt_3", "charge.refunded", { id: "ch_1" });
  const result = await sendStripe(service.url, refund);
  assert.equal(result.status, 200);
  assert.equal(result.body.ignored, true);
  assert.equal(service.store.list().length, 0);

  const unpaid = event("evt_4", "checkout.session.completed", { id: "cs_unpaid", payment_status: "unpaid" });
  const ignored = await sendStripe(service.url, unpaid);
  assert.equal(ignored.body.ignored, true);
  assert.equal(service.store.list().length, 0, "an unpaid one-time checkout must not produce a key");
});

test("generic (Pix / other gateway) webhook issues a license with a valid HMAC", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const payload = JSON.stringify({
    event: "purchase.paid",
    external_id: "pix-e2e-0001",
    email: "pix@example.com",
    duration_days: 365,
    amount_cents: 14900,
    currency: "BRL",
  });

  const rejected = await post(service.url, "/v1/webhook/generic", payload, { "x-mwp-signature": "sha256=deadbeef" });
  assert.equal(rejected.status, 400);

  const accepted = await post(service.url, "/v1/webhook/generic", payload, {
    "x-mwp-signature": genericSignature(payload),
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.created, true);
  const key = accepted.body.key;
  assert.equal(normalizeKey(key), key, "issued keys must already be normalised");

  const replay = await post(service.url, "/v1/webhook/generic", payload, {
    "x-mwp-signature": genericSignature(payload),
  });
  assert.equal(replay.body.created, false);
  assert.equal(service.store.list().length, 1);

  const check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.status, "active");
  assert.equal(check.body.days_left, 365);
});

test("revoked keys stop validating and refunds are traceable", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const issued = await post(service.url, "/v1/license/issue", { duration_days: 30 }, { authorization: `Bearer ${ADMIN}` });
  const key = issued.body.key;
  const revoked = await post(service.url, "/v1/license/revoke", { key, reason: "chargeback" }, { authorization: `Bearer ${ADMIN}` });
  assert.equal(revoked.status, 200);

  const check = await post(service.url, "/v1/license/validate", { key });
  assert.equal(check.body.ok, false);
  assert.equal(check.body.status, "revoked");
});

test("health reports liveness and counters", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  await post(service.url, "/v1/license/validate", { key: "MWP-1111-1111-1111-1111" });
  const response = await fetch(`${service.url}/health`);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.counters.validate, 1);
});

test("malformed bodies and unknown routes fail loudly, never silently", async (t) => {
  const service = await start();
  t.after(() => service.stop());

  const bad = await post(service.url, "/v1/license/validate", "{not json", {});
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /invalid JSON/);

  const missing = await post(service.url, "/v1/license/validate", {});
  assert.equal(missing.status, 400);

  const unknown = await post(service.url, "/v1/nope", {});
  assert.equal(unknown.status, 404);

  assert.equal(service.counters.validate, 2);
});
