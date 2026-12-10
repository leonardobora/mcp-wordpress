// @ts-check
/**
 * HTTP surface of the license service.
 *
 *   GET  /health                      liveness + counters
 *   POST /v1/license/validate         {key} -> status for a client (MCP server)
 *   POST /v1/webhook/stripe           Stripe Checkout (card or one-time Pix)
 *   POST /v1/webhook/generic          HMAC-signed purchase from any other gateway
 *   POST /v1/license/issue            admin: mint a key by hand (Pix sold over DM)
 *   POST /v1/license/revoke           admin: revoke (refund, chargeback, abuse)
 *
 * The service is deliberately dependency-free (node:http + node:crypto) so it
 * can run behind whatever reverse proxy the host offers with no build step.
 */

import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { openStore } from "./store.js";
import { interpretGenericEvent, interpretStripeEvent, monthsToDays, verifyGenericSignature, verifyStripeSignature } from "./webhooks.js";

const MAX_BODY_BYTES = 1_000_000;
const DAY = 86_400_000;

/** @param {string} a @param {string} b */
function safeEqual(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Public view of a license. `past_due` is admitted while `grace_until` is in the
 * future: Pix auto-debit settles up to three days after the due date, and a
 * paying customer must not lose the product over that window.
 * @param {any} license
 * @param {number} now
 */
export function publicStatus(license, now) {
  if (!license) return { ok: false, status: "unknown" };
  const revoked = license.revoked_at !== null && license.revoked_at !== undefined;
  const pastDue = license.past_due_since !== null && license.past_due_since !== undefined;
  const status = revoked
    ? "revoked"
    : license.state === "pending"
      ? "pending"
      : pastDue
        ? "past_due"
        : license.expires_at !== null && license.expires_at !== undefined && now > license.expires_at
          ? "expired"
          : "active";
  const accessEnd = status === "past_due" ? license.grace_until : license.expires_at;
  const inGrace = status === "past_due" && license.grace_until !== null && license.grace_until !== undefined && now <= license.grace_until;
  return {
    ok: status === "active" || inGrace,
    status,
    plan: license.plan,
    product: license.product,
    seats: license.seats ?? null,
    key_masked: license.key_masked,
    issued_at: new Date(license.issued_at).toISOString(),
    expires_at: license.expires_at === null || license.expires_at === undefined ? null : new Date(license.expires_at).toISOString(),
    grace_until:
      license.grace_until === null || license.grace_until === undefined ? null : new Date(license.grace_until).toISOString(),
    days_left:
      accessEnd === null || accessEnd === undefined ? null : Math.max(0, Math.ceil((accessEnd - now) / DAY)),
    server_time: new Date(now).toISOString(),
  };
}

/**
 * @param {{storePath?: string, stripeWebhookSecret?: string, webhookSecret?: string, adminToken?: string, now?: () => number, onRequest?: (route: string) => void, store?: any, version?: string}} [opts]
 */
export function createLicenseApp(opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const store = opts.store ?? openStore(opts.storePath ?? "./data/licenses.json", { now });
  const counters = { validate: 0, issue: 0, stripe: 0, generic: 0, rejected: 0 };

  /** @param {import("node:http").ServerResponse} res @param {number} code @param {any} body */
  function json(res, code, body) {
    const payload = JSON.stringify(body);
    res.writeHead(code, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(payload),
      "cache-control": "no-store",
    });
    res.end(payload);
  }

  /** @param {import("node:http").IncomingMessage} req @returns {Promise<string>} */
  function readRaw(req) {
    return new Promise((resolve, reject) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error("payload too large"), { statusCode: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  /** @param {string} raw */
  function parseJson(raw) {
    if (!raw.trim()) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw Object.assign(new Error("invalid JSON body"), { statusCode: 400 });
    }
  }

  /** @param {import("node:http").IncomingMessage} req */
  function isAdmin(req) {
    if (!opts.adminToken) return false;
    const header = String(req.headers.authorization ?? "");
    const match = /^Bearer\s+(.+)$/i.exec(header);
    return match ? safeEqual(match[1].trim(), opts.adminToken) : false;
  }

  /** @param {any} input @param {string} source */
  function issueLicense(input, source) {
    const result = store.issue({
      durationDays: input.durationDays ?? monthsToDays(input.months ?? 12),
      plan: input.plan ?? undefined,
      email: input.email ?? null,
      externalId: input.externalId ?? null,
      notes: input.notes ?? `${source}:${input.amountTotal ?? input.amountCents ?? "-"}`,
    });
    return result;
  }

  /** @param {{key: string, created: boolean, license: any}} result */
  function licenseResponse({ key, created, license }) {
    const at = now();
    return {
      ok: true,
      created,
      key: created ? key : undefined,
      key_masked: license.key_masked,
      status: store.statusOf(license, at),
      plan: license.plan,
      seats: license.seats ?? null,
      expires_at: license.expires_at === null || license.expires_at === undefined ? null : new Date(license.expires_at).toISOString(),
      grace_until:
        license.grace_until === null || license.grace_until === undefined ? null : new Date(license.grace_until).toISOString(),
    };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const route = `${req.method} ${url.pathname}`;
    try {
      opts.onRequest?.(route);

      if (route === "GET /health") {
        return json(res, 200, {
          ok: true,
          version: opts.version ?? "0.1.0",
          licenses: store.list().length,
          counters,
        });
      }

      if (route === "POST /v1/license/validate") {
        counters.validate += 1;
        const body = parseJson(await readRaw(req));
        const key = String(body.key ?? "");
        if (!key) return json(res, 400, { ok: false, status: "unknown", error: "missing key" });
        const { license } = store.check(key);
        if (license) store.touch(key);
        return json(res, 200, publicStatus(license, now()));
      }

      if (route === "POST /v1/webhook/stripe") {
        counters.stripe += 1;
        const raw = await readRaw(req);
        const verdict = verifyStripeSignature(
          raw,
          String(req.headers["stripe-signature"] ?? ""),
          opts.stripeWebhookSecret ?? "",
          { now: Math.floor(now() / 1000) },
        );
        if (!verdict.ok) {
          counters.rejected += 1;
          return json(res, 400, { ok: false, error: `stripe signature rejected: ${verdict.reason}` });
        }
        const event = parseJson(raw);
        const eventId = typeof event?.id === "string" && event.id.length > 0 ? event.id : null;
        // `event.created` (epoch seconds) orders the deliveries: Stripe does not
        // guarantee order, so the store refuses a patch older than the last one
        // already applied to that license.
        const eventTs = Number(event?.created) > 0 ? Number(event.created) * 1000 : null;

        // Stripe retries and reorders: event.id is the transport-level dedupe,
        // the stripe:sub_<id> upsert is the state-level one.
        if (eventId && store.hasEvent(eventId)) {
          return json(res, 200, { ok: true, duplicate: true, created: false, event_id: eventId });
        }

        const intent = interpretStripeEvent(event, { now: now() });
        /** @type {any} */
        let body;
        if (intent.kind === "ignore") {
          body = { ok: true, ignored: true };
        } else if (intent.kind === "revoke") {
          const revoked = intent.externalId
            ? [store.revokeExternal(intent.externalId, intent.reason)].filter(Boolean)
            : store.revokeCustomer(intent.customerId ?? "", intent.reason);
          body = { ok: true, revoked: revoked.length, reason: intent.reason };
        } else if (intent.mode === "fixed") {
          const { key, created, license } = issueLicense(
            {
              durationDays: monthsToDays(intent.months ?? 12),
              plan: intent.plan ?? undefined,
              email: intent.email ?? null,
              externalId: intent.externalId ?? null,
              amountTotal: intent.amountTotal ?? null,
            },
            "stripe",
          );
          body = licenseResponse({ key, created, license });
        } else {
          const { key, created, license, applied } = store.upsert({
            externalId: intent.externalId,
            subscriptionId: intent.subscriptionId ?? null,
            customerId: intent.customerId ?? null,
            orderId: intent.orderId ?? null,
            email: intent.email ?? null,
            plan: intent.plan ?? null,
            priceId: intent.priceId ?? null,
            seats: intent.seats ?? null,
            expiresAt: intent.expiresAt ?? null,
            status: intent.status ?? "active",
            graceUntil: intent.graceUntil ?? null,
            clearPastDue: intent.clearPastDue ?? false,
            reason: intent.reason ?? null,
            eventTs,
            notes: `stripe:${intent.subscriptionId ?? intent.externalId ?? "-"}`,
          });
          body = licenseResponse({ key, created, license });
          // `applied: false` means the event was older than the state already
          // stored (late delivery); it is acknowledged, not replayed.
          body.applied = applied !== false;
          if (intent.billingReason) body.billing_reason = intent.billingReason;
        }

        if (eventId) store.recordEvent(eventId, event.type);
        return json(res, 200, body);
      }

      if (route === "POST /v1/webhook/generic") {
        counters.generic += 1;
        const raw = await readRaw(req);
        const verdict = verifyGenericSignature(
          raw,
          /** @type {any} */ (req.headers["x-mwp-signature"]),
          opts.webhookSecret ?? "",
        );
        if (!verdict.ok) {
          counters.rejected += 1;
          return json(res, 400, { ok: false, error: `signature rejected: ${verdict.reason}` });
        }
        const mapped = interpretGenericEvent(parseJson(raw));
        if (mapped.kind === "ignore") return json(res, 200, { ok: true, ignored: true });
        const { key, created, license } = issueLicense(
          {
            durationDays: mapped.durationDays ?? 365,
            plan: mapped.plan ?? undefined,
            email: mapped.email ?? null,
            externalId: mapped.externalId ?? null,
            amountCents: mapped.amountCents ?? null,
            notes: mapped.notes ?? null,
          },
          "generic",
        );
        return json(res, 200, {
          ok: true,
          created,
          key: created ? key : undefined,
          key_masked: license.key_masked,
          expires_at: license.expires_at === null ? null : new Date(license.expires_at).toISOString(),
        });
      }

      if (route === "POST /v1/license/issue" || route === "POST /v1/license/revoke") {
        counters.issue += 1;
        if (!isAdmin(req)) {
          counters.rejected += 1;
          return json(res, 401, { ok: false, error: "admin token required" });
        }
        const body = parseJson(await readRaw(req));
        if (route.endsWith("/revoke")) {
          const license = store.revoke(String(body.key ?? ""), String(body.reason ?? "manual"));
          if (!license) return json(res, 404, { ok: false, error: "unknown key" });
          return json(res, 200, { ok: true, status: "revoked", key_masked: license.key_masked });
        }
        const { key, license, created } = store.issue({
          key: body.key ?? undefined,
          durationDays: body.duration_days ?? 365,
          plan: body.plan ?? undefined,
          email: body.email ?? null,
          externalId: body.external_id ?? null,
          notes: body.notes ?? null,
        });
        return json(res, 200, {
          ok: true,
          created,
          key: created ? key : undefined,
          key_masked: license.key_masked,
          expires_at: license.expires_at === null ? null : new Date(license.expires_at).toISOString(),
        });
      }

      return json(res, 404, { ok: false, error: `no route for ${route}` });
    } catch (error) {
      const statusCode = /** @type {any} */ (error).statusCode ?? 500;
      counters.rejected += 1;
      return json(res, statusCode, {
        ok: false,
        error: statusCode === 500 ? "internal error" : /** @type {Error} */ (error).message,
        ...(statusCode === 500 ? { detail: String(/** @type {Error} */ (error).message) } : {}),
      });
    }
  });

  return { server, store, counters };
}
