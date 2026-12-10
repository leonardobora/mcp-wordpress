// @ts-check
/**
 * Entitlement contract: valid / invalid / expired, the 24h cache, and the
 * offline grace window. Every network interaction here is a real HTTP request
 * against a real license-service instance on an ephemeral port, and the cache
 * assertions read the service's own request counter.
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { verifyLicense, POSITIVE_TTL_MS, DEFAULT_GRACE_MS } from "../../src/license/verify.js";
import { LicenseError } from "../../src/license/errors.js";
import { assertLicense, resetLicenseGuard } from "../../src/license/guard.js";
import { startLicenseService } from "./helpers.js";

const DAY = 86_400_000;
const VALIDATE = "POST /v1/license/validate";

/** @param {string} dir @param {string} url @param {Record<string, string>} [extra] */
function env(dir, url, extra = {}) {
  return {
    WP_MCP_LICENSE_API: url,
    WP_MCP_LICENSE_CACHE: dir,
    // Enforcement is opt-in since 1.4.1: tests that exercise it say so, instead
    // of inheriting a default that can flip and silently turn them into no-ops.
    WP_MCP_LICENSE_ENFORCE: "1",
    ...extra,
  };
}

/** Issue a key through the real admin endpoint (HTTP, not the store directly). @param {string} url @param {any} body */
async function issue(url, body) {
  const response = await fetch(`${url}/v1/license/issue`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer admin_test" },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  assert.equal(json.ok, true, `issue failed: ${JSON.stringify(json)}`);
  return /** @type {string} */ (json.key);
}

/** @param {() => Promise<any>} run @param {string} code */
async function expectCode(run, code) {
  try {
    const result = await run();
    assert.fail(`expected ${code}, got success: ${JSON.stringify(result)}`);
  } catch (error) {
    assert.ok(error instanceof LicenseError, `expected LicenseError, got ${error}`);
    assert.equal(/** @type {LicenseError} */ (error).code, code);
    return /** @type {LicenseError} */ (error);
  }
}

test("valid license is accepted and cached for 24h", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = await issue(service.url, { duration_days: 365, email: "a@b.c" });
  const now = Date.now();

  const first = await verifyLicense({ key, env: env(dir, service.url), now });
  assert.equal(first.ok, true);
  assert.equal(first.status, "active");
  assert.equal(first.source, "network");
  assert.equal(service.countRoute(VALIDATE), 1, "first check must hit the endpoint");

  // Second call, still inside 24h: served from disk, endpoint untouched.
  const second = await verifyLicense({ key, env: env(dir, service.url), now: now + 60_000 });
  assert.equal(second.source, "cache");
  assert.equal(second.ok, true);
  assert.equal(service.countRoute(VALIDATE), 1, "cached check must not hit the endpoint");

  // 23h later still cached, 25h later the endpoint is consulted again.
  await verifyLicense({ key, env: env(dir, service.url), now: now + 23 * 3_600_000 });
  assert.equal(service.countRoute(VALIDATE), 1, "cache must hold for 24h");
  await verifyLicense({ key, env: env(dir, service.url), now: now + POSITIVE_TTL_MS + 1 });
  assert.equal(service.countRoute(VALIDATE), 2, "cache must expire after 24h");
});

test("invalid key is rejected with LICENSE_INVALID and re-checked after 15 min", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = "MWP-0000-0000-0000-0000";
  const now = Date.now();
  const error = await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now }),
    "LICENSE_INVALID",
  );
  assert.match(error.message, /not recognised/i);
  assert.equal(service.countRoute(VALIDATE), 1);

  // Negative answers are cached briefly: no second round trip...
  await expectCode(() => verifyLicense({ key, env: env(dir, service.url), now: now + 1000 }), "LICENSE_INVALID");
  assert.equal(service.countRoute(VALIDATE), 1, "negative cache must absorb repeat checks");
  // ...but a customer who just bought a key must not be stuck for 24h.
  await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: now + 16 * 60_000 }),
    "LICENSE_INVALID",
  );
  assert.equal(service.countRoute(VALIDATE), 2, "negative cache must expire after 15 min");
});

test("expired license is rejected with LICENSE_EXPIRED", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = await issue(service.url, { duration_days: -1 });
  const error = await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: Date.now() }),
    "LICENSE_EXPIRED",
  );
  assert.match(error.message, /expired on \d{4}-\d{2}-\d{2}/);
});

test("revoked license is rejected with LICENSE_REVOKED", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = await issue(service.url, { duration_days: 30 });
  const revoke = await fetch(`${service.url}/v1/license/revoke`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer admin_test" },
    body: JSON.stringify({ key, reason: "chargeback" }),
  });
  assert.equal(revoke.status, 200);

  await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: Date.now() }),
    "LICENSE_REVOKED",
  );
});

test("offline grace: cached active license keeps working while the endpoint is down", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  const key = await issue(service.url, { duration_days: 365 });
  const now = Date.now();
  await verifyLicense({ key, env: env(dir, service.url), now });
  const endpoint = service.url;
  await service.stop();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Stale cache (26h) + dead endpoint + inside grace window -> allowed.
  const grace = await verifyLicense({ key, env: env(dir, endpoint), now: now + 26 * 3_600_000 });
  assert.equal(grace.ok, true);
  assert.equal(grace.status, "grace");
  assert.equal(grace.source, "grace");

  // Outside the 7 day grace window -> hard failure, no silent free ride.
  await expectCode(
    () => verifyLicense({ key, env: env(dir, endpoint), now: now + DEFAULT_GRACE_MS + 3_600_000 }),
    "LICENSE_UNREACHABLE",
  );
});

test("no cache and dead endpoint is LICENSE_UNREACHABLE, not a pass", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  const endpoint = service.url;
  await service.stop();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  await expectCode(
    () => verifyLicense({ key: "MWP-1111-2222-3333-4444", env: env(dir, endpoint), timeoutMs: 500 }),
    "LICENSE_UNREACHABLE",
  );
});

test("cached active license past its expiry is refused without a network call", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = await issue(service.url, { duration_days: 2 });
  const now = Date.now();
  await verifyLicense({ key, env: env(dir, service.url), now });
  assert.equal(service.countRoute(VALIDATE), 1);

  // 3 days later the cache still says "active", but the recorded expiry passed.
  await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: now + 3 * DAY }),
    "LICENSE_EXPIRED",
  );
  assert.equal(service.countRoute(VALIDATE), 1, "expiry is enforced locally, no network needed");
});

test("missing and malformed keys never touch the network", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await expectCode(() => verifyLicense({ key: "", env: env(dir, service.url) }), "LICENSE_MISSING");
  await expectCode(() => verifyLicense({ key: "not-a-key", env: env(dir, service.url) }), "LICENSE_MALFORMED");
  assert.equal(
    service.calls.length,
    0,
    `no request expected for missing/malformed keys, saw ${service.calls.join(", ")}`,
  );
});

test("keys accept the shapes humans actually paste", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const key = await issue(service.url, { duration_days: 30 });
  const sloppy = ` ${key.toLowerCase().replace(/-/g, " ")} `;
  const result = await verifyLicense({ key: sloppy, env: env(dir, service.url), now: Date.now() });
  assert.equal(result.ok, true);
});

const STRIPE_SECRET = "whsec_test";

/** @param {string} raw @param {number} timestamp */
function stripeSignature(raw, timestamp) {
  const signature = createHmac("sha256", STRIPE_SECRET).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/** @param {any} service @param {string} raw @param {number} timestamp */
async function sendStripeEvent(service, raw, timestamp) {
  const response = await fetch(`${service.url}/v1/webhook/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": stripeSignature(raw, timestamp) },
    body: raw,
  });
  return response.json();
}

/** @param {string} id @param {string} type @param {any} object */
function stripeEvent(id, type, object) {
  return JSON.stringify({ id, type, data: { object } });
}

const PRICE_INDIVIDUAL = "price_1UkuXHRr2203utFWYwdv2ywe";

/** @param {string} subscriptionId @param {string} customerId @param {number} periodEndSeconds */
function subscriptionPayload(subscriptionId, customerId, periodEndSeconds) {
  return {
    id: subscriptionId,
    object: "subscription",
    customer: customerId,
    status: "active",
    items: {
      data: [
        {
          id: `si_${subscriptionId}`,
          quantity: 1,
          current_period_end: periodEndSeconds,
          price: { id: PRICE_INDIVIDUAL, lookup_key: "mcp-wp-individual-annual" },
        },
      ],
    },
  };
}

test("guard: a pending subscription is LICENSE_PENDING, not a crash", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const now = Math.floor(Date.now() / 1000);
  const checkout = await sendStripeEvent(
    service,
    stripeEvent("evt_pending_co", "checkout.session.completed", {
      id: "cs_pending",
      object: "checkout.session",
      subscription: "sub_pending",
      customer: "cus_pending",
      payment_status: "unpaid",
      metadata: {},
    }),
    now,
  );
  assert.equal(checkout.status, "pending");
  const key = checkout.key;

  await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: Date.now() }),
    "LICENSE_PENDING",
  );

  await sendStripeEvent(
    service,
    stripeEvent("evt_pending_sub", "customer.subscription.created", subscriptionPayload("sub_pending", "cus_pending", now + 365 * 86_400)),
    now,
  );
  const active = await verifyLicense({ key, env: env(dir, service.url), now: Date.now() });
  assert.equal(active.status, "active");
});

test("guard: past_due keeps access during the Pix grace window, then LICENSE_PAST_DUE", async (t) => {
  const startMs = Date.parse("2026-12-09T12:00:00.000Z");
  /** @type {{t: number}} */
  const clock = { t: startMs };
  const service = await startLicenseService({ now: () => clock.t });
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const ts = () => Math.floor(clock.t / 1000);
  const periodEnd = ts() + 30 * 86_400;
  const dueDate = ts() + 86_400;

  const checkout = await sendStripeEvent(
    service,
    stripeEvent("evt_guard_co", "checkout.session.completed", {
      id: "cs_guard",
      object: "checkout.session",
      subscription: "sub_guard",
      customer: "cus_guard",
      payment_status: "paid",
      metadata: {},
    }),
    ts(),
  );
  const key = checkout.key;
  await sendStripeEvent(
    service,
    stripeEvent("evt_guard_sub", "customer.subscription.created", subscriptionPayload("sub_guard", "cus_guard", periodEnd)),
    ts(),
  );

  const active = await verifyLicense({ key, env: env(dir, service.url), now: clock.t });
  assert.equal(active.status, "active");
  assert.equal(service.countRoute(VALIDATE), 1);

  await sendStripeEvent(
    service,
    stripeEvent("evt_guard_failed", "invoice.payment_failed", {
      id: "in_guard",
      object: "invoice",
      subscription: "sub_guard",
      customer: "cus_guard",
      due_date: dueDate,
      lines: { data: [{ quantity: 1, period: { start: ts(), end: periodEnd }, price: { id: PRICE_INDIVIDUAL } }] },
    }),
    ts(),
  );

  // One day later, inside the grace window: allowed, flagged as past_due.
  const inGrace = await verifyLicense({ key, env: env(dir, service.url), now: clock.t + 86_400_000 });
  assert.equal(inGrace.ok, true);
  assert.equal(inGrace.status, "past_due");
  assert.equal(inGrace.source, "network");
  assert.equal(Date.parse(String(inGrace.grace_until)), (dueDate + 3 * 86_400) * 1000);
  assert.equal(inGrace.days_left, 3);
  assert.equal(service.countRoute(VALIDATE), 2);

  // Second call inside the 24h cache: no extra endpoint hit.
  const cached = await verifyLicense({ key, env: env(dir, service.url), now: clock.t + 86_400_000 + 3_600_000 });
  assert.equal(cached.status, "past_due");
  assert.equal(cached.source, "cache");
  assert.equal(service.countRoute(VALIDATE), 2, "past_due inside grace is cached like an active license");

  // After the grace window: LICENSE_PAST_DUE, with an actionable message.
  const graceUntil = (dueDate + 3 * 86_400) * 1000;
  clock.t = graceUntil + 3_600_000;
  const error = await expectCode(
    () => verifyLicense({ key, env: env(dir, service.url), now: clock.t }),
    "LICENSE_PAST_DUE",
  );
  assert.match(error.message, /past due/i);

  // The retried Pix debit lands: same key, active again.
  await sendStripeEvent(
    service,
    stripeEvent("evt_guard_paid", "invoice.paid", {
      id: "in_guard_paid",
      object: "invoice",
      subscription: "sub_guard",
      customer: "cus_guard",
      billing_reason: "subscription_cycle",
      lines: { data: [{ quantity: 1, period: { start: periodEnd, end: periodEnd + 365 * 86_400 }, price: { id: PRICE_INDIVIDUAL } }] },
    }),
    ts(),
  );
  const restored = await verifyLicense({ key, env: env(dir, service.url), now: clock.t });
  assert.equal(restored.ok, true);
  assert.equal(restored.status, "active");
  assert.equal(restored.grace_until, null);
});

test("guard: enforcement can be switched off and memoises the decision", async (t) => {
  const service = await startLicenseService();
  const dir = mkdtempSync(join(tmpdir(), "mwp-cache-"));
  t.after(async () => {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  resetLicenseGuard();
  const disabled = await assertLicense({ env: { WP_MCP_LICENSE_ENFORCE: "0" } });
  assert.equal(disabled.status, "disabled");

  const key = await issue(service.url, { duration_days: 30 });
  resetLicenseGuard();
  const env2 = env(dir, service.url);
  const first = await assertLicense({ env: env2, key });
  const second = await assertLicense({ env: env2, key });
  assert.equal(first.status, "active");
  assert.equal(second.status, "active");
  assert.equal(service.countRoute(VALIDATE), 1, "guard must verify once per process");
  resetLicenseGuard();
});
