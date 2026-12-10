// @ts-check
/**
 * License store: a single JSON document, loaded into memory and rewritten
 * atomically (tmp file + rename) on every mutation.
 *
 * Why not SQLite: this service is expected to hold tens to low-thousands of
 * licenses and run as a single process. A JSON snapshot keeps the deploy story
 * to "one file + one service unit", which is what we can actually operate on a
 * home box or a free-tier runtime. Swap this module for a SQLite/Postgres
 * implementation behind the same methods if volume ever justifies it.
 *
 * The same document also keeps the `processed_events` map: webhook idempotency
 * needs `event.id` dedupe on top of the subscription upsert, because Stripe
 * retries and reorders deliveries.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { generateKey, hashKey, isWellFormedKey, maskKey, normalizeKey } from "./keys.js";

/**
 * @typedef {{key_hash: string, key_masked: string, product: string, plan: string, email: string | null, issued_at: number, expires_at: number | null, revoked_at: number | null, revoked_reason: string | null, external_id: string | null, first_seen_at: number | null, last_seen_at: number | null, notes: string | null, state: "active" | "pending", seats: number | null, price_id: string | null, customer_id: string | null, order_id: string | null, subscription_id: string | null, past_due_since: number | null, grace_until: number | null, event_ts: number | null}} License
 */

const DEFAULT_PRODUCT = "mcp-wordpress";
const DAY = 86_400_000;
const MAX_EVENTS = 10_000;

/** @param {any} value @returns {number | null} */
function timestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** @param {string} path @param {{now?: () => number}} [opts] */
export function openStore(path, opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const file = resolve(path);
  mkdirSync(dirname(file), { recursive: true });

  /** @type {{version: number, licenses: Record<string, License>, processed_events: Record<string, {type: string, at: number}>}} */
  let doc = load();

  function load() {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || !parsed.licenses) {
        return { version: 2, licenses: {}, processed_events: {} };
      }
      return { version: 2, licenses: parsed.licenses, processed_events: parsed.processed_events ?? {} };
    } catch (error) {
      if (/** @type {any} */ (error).code === "ENOENT") return { version: 2, licenses: {}, processed_events: {} };
      throw error;
    }
  }

  function flush() {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }

  /**
   * Subscription state wins over timestamps: a past-due license is usable until
   * `grace_until`, even if the paid period already ended.
   * @param {License} license @param {number} at
   */
  function statusOf(license, at) {
    if (license.revoked_at !== null && license.revoked_at !== undefined) return "revoked";
    if (license.state === "pending") return "pending";
    if (license.past_due_since !== null && license.past_due_since !== undefined) {
      return "past_due";
    }
    if (license.expires_at !== null && license.expires_at !== undefined && at > license.expires_at) {
      return "expired";
    }
    return "active";
  }

  /** @param {License} license @param {number} at */
  function allowsAccess(license, at) {
    const status = statusOf(license, at);
    if (status === "active") return true;
    if (status === "past_due") return license.grace_until !== null && at <= license.grace_until;
    return false;
  }

  /** @param {string | null | undefined} externalId @returns {License | null} */
  function findByExternalId(externalId) {
    if (!externalId) return null;
    return Object.values(doc.licenses).find((license) => license.external_id === externalId) ?? null;
  }

  /**
   * @param {any} input
   * @param {string} key
   * @returns {License}
   */
  function newLicense(input, key) {
    const durationDays = input.durationDays;
    const expiresAt = Number.isFinite(input.expiresAt)
      ? Number(input.expiresAt)
      : durationDays === Infinity
        ? null
        : durationDays
          ? now() + durationDays * DAY
          : null;
    const status = input.status ?? "active";
    const fallbackPlan =
      expiresAt === null
        ? status === "pending"
          ? "pending"
          : "lifetime"
        : `${durationDays ?? Math.round((expiresAt - now()) / DAY)}d`;
    return {
      key_hash: hashKey(key),
      key_masked: maskKey(key),
      product: input.product ?? DEFAULT_PRODUCT,
      plan: input.plan ?? fallbackPlan,
      email: input.email ?? null,
      issued_at: now(),
      expires_at: expiresAt,
      revoked_at: null,
      revoked_reason: null,
      external_id: input.externalId ?? null,
      first_seen_at: null,
      last_seen_at: null,
      notes: input.notes ?? null,
      state: status === "pending" ? "pending" : "active",
      seats: Number.isFinite(input.seats) ? Number(input.seats) : null,
      price_id: input.priceId ?? null,
      customer_id: input.customerId ?? null,
      order_id: input.orderId ?? null,
      subscription_id: input.subscriptionId ?? null,
      past_due_since: status === "past_due" ? now() : null,
      grace_until: status === "past_due" ? (Number.isFinite(input.graceUntil) ? Number(input.graceUntil) : now() + 3 * DAY) : null,
      event_ts: timestamp(input.eventTs),
    };
  }

  /**
   * Mutate an existing license in place. Only fields present in the patch are
   * touched, so out-of-order events can each contribute their piece without
   * erasing what a previous event wrote.
   *
   * Ordering guard: Stripe does not guarantee delivery order, and `event.id`
   * dedupe only stops replays — a *distinct* event can still arrive late (e.g.
   * a stale `subscription.updated` after an upgrade or a renewal). Every record
   * keeps `event_ts`, the highest `event.created` already applied; a patch older
   * than that is refused so a paid license cannot be regressed to an older plan,
   * seat count or period end. Revocation is exempt: revoking always wins.
   * @param {License} license @param {any} patch
   * @returns {boolean} whether the patch was applied
   */
  function applyPatch(license, patch) {
    const eventTs = timestamp(patch.eventTs);
    const watermark = timestamp(license.event_ts);
    const revoking = patch.revoke === true || patch.status === "revoked";
    if (!revoking && eventTs !== null && watermark !== null && eventTs < watermark) {
      return false;
    }

    if (typeof patch.plan === "string" && patch.plan.length > 0) license.plan = patch.plan;
    if (typeof patch.email === "string" && patch.email.length > 0) license.email = patch.email;
    if (Number.isFinite(patch.expiresAt) && Number(patch.expiresAt) > 0) license.expires_at = Number(patch.expiresAt);
    if (Number.isFinite(patch.seats) && Number(patch.seats) > 0) license.seats = Number(patch.seats);
    if (typeof patch.priceId === "string" && patch.priceId.length > 0) license.price_id = patch.priceId;
    if (typeof patch.customerId === "string" && patch.customerId.length > 0) license.customer_id = patch.customerId;
    if (typeof patch.orderId === "string" && patch.orderId.length > 0) license.order_id = patch.orderId;
    if (typeof patch.subscriptionId === "string" && patch.subscriptionId.length > 0) {
      license.subscription_id = patch.subscriptionId;
    }
    if (typeof patch.notes === "string") license.notes = patch.notes;

    if (patch.clearPastDue) {
      license.past_due_since = null;
      license.grace_until = null;
    }

    if (patch.status === "active") {
      license.state = "active";
      license.past_due_since = null;
      license.grace_until = null;
    } else if (patch.status === "past_due") {
      if (license.state === "pending") license.state = "active";
      license.past_due_since ??= now();
      if (Number.isFinite(patch.graceUntil)) {
        license.grace_until = Number(patch.graceUntil);
      } else if (license.grace_until === null) {
        license.grace_until = now() + 3 * DAY;
      }
    } else if (patch.status === "pending") {
      // Never downgrade an already-active subscription: a checkout event may
      // arrive after invoice.paid in an out-of-order delivery.
      if (!license.expires_at && license.past_due_since === null) license.state = "pending";
    } else if (patch.status === "revoked") {
      license.revoked_at = now();
      license.revoked_reason = patch.reason ?? "revoked";
    }

    if (patch.revoke) {
      license.revoked_at = now();
      license.revoked_reason = patch.reason ?? "revoked";
    }

    if (eventTs !== null && (watermark === null || eventTs > watermark)) license.event_ts = eventTs;
    return true;
  }

  /**
   * @param {License} license
   * @returns {{license: License, key: string, created: boolean}}
   */
  function created(license) {
    return { license, key: "", created: false };
  }

  return {
    file,
    statusOf,
    allowsAccess,

    /**
     * Issue a fixed-term license. Idempotent on `external_id`: replaying the
     * same webhook returns the existing record instead of minting a second key.
     * @param {{durationDays?: number, plan?: string, product?: string, email?: string | null, externalId?: string | null, notes?: string | null, key?: string}} input
     * @returns {{license: License, key: string, created: boolean}}
     */
    issue(input = {}) {
      const externalId = input.externalId ?? null;
      const existing = findByExternalId(externalId);
      if (existing) return created(existing);
      const key = input.key ? normalizeKey(input.key) : generateKey();
      if (!isWellFormedKey(key)) throw new Error(`Refusing to issue malformed key: ${input.key}`);
      const license = newLicense({ ...input, status: "active" }, key);
      doc.licenses[license.key_hash] = license;
      flush();
      return { license, key, created: true };
    },

    /**
     * Create or reconcile a subscription-backed license. The external id is
     * `stripe:sub_<id>`, so checkout, subscription, invoice and mandate events
     * all land on the same record (and keep the same key).
     * @param {any} input
     * @returns {{license: License, key: string, created: boolean, applied: boolean}}
     */
    upsert(input = {}) {
      const existing = findByExternalId(input.externalId);
      if (existing) {
        const applied = applyPatch(existing, input);
        if (applied) flush();
        return { license: existing, key: "", created: false, applied };
      }
      const key = input.key ? normalizeKey(input.key) : generateKey();
      if (!isWellFormedKey(key)) throw new Error(`Refusing to issue malformed key: ${input.key}`);
      const license = newLicense(input, key);
      doc.licenses[license.key_hash] = license;
      flush();
      return { license, key, created: true, applied: true };
    },

    /** @param {string | null | undefined} externalId */
    findByExternalId,

    /** @param {string} customerId @returns {License[]} */
    findByCustomer(customerId) {
      if (!customerId) return [];
      return Object.values(doc.licenses).filter((license) => license.customer_id === customerId);
    },

    /**
     * @param {string | null | undefined} externalId
     * @param {string} reason
     * @returns {License | null}
     */
    revokeExternal(externalId, reason) {
      const license = findByExternalId(externalId);
      if (!license) return null;
      license.revoked_at = now();
      license.revoked_reason = reason;
      flush();
      return license;
    },

    /** @param {string} customerId @param {string} reason @returns {License[]} */
    revokeCustomer(customerId, reason) {
      const licenses = Object.values(doc.licenses).filter((license) => license.customer_id === customerId);
      for (const license of licenses) {
        license.revoked_at = now();
        license.revoked_reason = reason;
      }
      if (licenses.length > 0) flush();
      return licenses;
    },

    /**
     * @param {string} rawKey
     * @returns {{status: string, license: License | null}}
     */
    check(/** @type {string} */ rawKey) {
      const key = normalizeKey(rawKey);
      if (!key) return { status: "unknown", license: null };
      const license = doc.licenses[hashKey(key)];
      if (!license) return { status: "unknown", license: null };
      return { status: statusOf(license, now()), license };
    },

    /** Record that a client just used the key (support: "is this installed?"). @param {string} rawKey */
    touch(rawKey) {
      const key = normalizeKey(rawKey);
      if (!key) return null;
      const license = doc.licenses[hashKey(key)];
      if (!license) return null;
      const at = now();
      license.first_seen_at ??= at;
      license.last_seen_at = at;
      flush();
      return license;
    },

    /** @param {string} rawKey @param {string} [reason] */
    revoke(rawKey, reason = "manual") {
      const key = normalizeKey(rawKey);
      const license = key ? doc.licenses[hashKey(key)] : null;
      if (!license) return null;
      license.revoked_at = now();
      license.revoked_reason = reason;
      flush();
      return license;
    },

    /** @param {string} eventId */
    hasEvent(eventId) {
      return Boolean(eventId) && Object.prototype.hasOwnProperty.call(doc.processed_events, eventId);
    },

    /** @param {string} eventId @param {string} type */
    recordEvent(eventId, type) {
      if (!eventId) return false;
      doc.processed_events[eventId] = { type, at: now() };
      const entries = Object.entries(doc.processed_events);
      if (entries.length > MAX_EVENTS) {
        entries
          .sort((a, b) => a[1].at - b[1].at)
          .slice(0, entries.length - MAX_EVENTS)
          .forEach(([id]) => delete doc.processed_events[id]);
      }
      flush();
      return true;
    },

    list() {
      return Object.values(doc.licenses);
    },

    reload() {
      doc = load();
      return this;
    },
  };
}

/** @typedef {ReturnType<typeof openStore>} Store */
export { DAY, DEFAULT_PRODUCT };
