// @ts-check
/**
 * Online license verification, with a 24h cache and an offline grace window.
 *
 * Decision table (this is the whole contract):
 *
 *   key missing                -> DENY  LICENSE_MISSING
 *   key malformed              -> DENY  LICENSE_MALFORMED            (no network)
 *   fresh cache, active        -> ALLOW (source: cache)              (no network)
 *   fresh cache, invalid/expired/revoked/pending -> DENY (source: cache)
 *   fresh cache, past_due in grace -> ALLOW (source: cache)          (no network)
 *   stale cache, endpoint OK   -> use network answer, refresh cache
 *   stale cache, endpoint down, cached active, within grace -> ALLOW (source: grace)
 *   stale cache, endpoint down, cached past_due inside grace -> ALLOW (source: grace)
 *   stale cache, endpoint down, past_due outside grace or no cache -> DENY
 *   cached active but past expires_at                       -> DENY  LICENSE_EXPIRED
 *   past_due outside the grace window                       -> DENY  LICENSE_PAST_DUE
 *   subscription not active yet                             -> DENY  LICENSE_PENDING
 *
 * Defaults: positive cache 24h, negative cache 15min (a customer who just paid
 * must not wait a day), offline grace 7 days.
 */

import { cacheDirectory, maskKey, keyId, readRecord, storeRecord } from "./cache.js";
import { LicenseError } from "./errors.js";

/**
 * Deployed license service. Override with WP_MCP_LICENSE_API when self-hosting
 * or when testing against a local instance.
 */
export const DEFAULT_LICENSE_API = "https://license.leonardobora.dev";

const HOUR = 3_600_000;
const DAY = 86_400_000;
export const POSITIVE_TTL_MS = 24 * HOUR;
export const NEGATIVE_TTL_MS = 15 * 60_000;
export const DEFAULT_GRACE_MS = 7 * DAY;
const DEFAULT_TIMEOUT_MS = 4_000;
const KEY_SHAPE = /^MWP(-[0-9A-HJKMNP-TV-Z]{4}){4}$/;

/** @typedef {{ok: boolean, status: string, source: "network"|"cache"|"grace", code?: string, message?: string, plan?: string | null, expires_at?: string | null, grace_until?: string | null, days_left?: number | null, key_masked: string}} LicenseResult */

/** @param {string} raw */
export function normalizeKey(raw) {
  const compact = String(raw ?? "").trim().toUpperCase().replace(/[\s_]+/g, "");
  if (!compact) return "";
  const body = compact.replace(/^MWP-?/, "").replace(/-/g, "");
  if (body.length !== 16) return "";
  return `MWP-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}`;
}

/** @param {string} raw */
export function isWellFormedKey(raw) {
  return KEY_SHAPE.test(normalizeKey(raw));
}

/** @param {unknown} expiresAt @param {number} now */
function expiryState(expiresAt, now) {
  if (expiresAt === null || expiresAt === undefined) return "none";
  return now > Number(expiresAt) ? "past" : "future";
}

/** @param {CacheRecordLike} record @param {number} ttlMs @param {number} now */
function isFresh(record, ttlMs, now) {
  return now - record.checked_at < ttlMs;
}

/** @typedef {{key_id: string, key_masked: string, status: string, plan: string | null, product: string | null, expires_at: number | null, grace_until?: number | null, checked_at: number, source: string}} CacheRecordLike */

/** @param {unknown} value @returns {number | null} */
function toEpoch(value) {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

/** @param {number | null} epoch @returns {string | null} */
function toIso(epoch) {
  return epoch === null ? null : new Date(epoch).toISOString();
}

/**
 * @param {{status: string, plan?: string | null, expires_at?: string | null, grace_until?: string | null, days_left?: number | null}} body
 */
function denyFromStatus(body) {
  const expires = body.expires_at ? new Date(body.expires_at).toISOString() : null;
  if (body.status === "expired") {
    return new LicenseError(
      "LICENSE_EXPIRED",
      `License expired${expires ? ` on ${expires.slice(0, 10)}` : ""}.`,
      ["Renew at https://license.leonardobora.dev and update WP_MCP_LICENSE_KEY."].concat(
        "Unlicensed mode: set WP_MCP_LICENSE_ENFORCE=0 and restart the MCP server.",
      ),
    );
  }
  if (body.status === "past_due") {
    const grace = body.grace_until ? new Date(body.grace_until).toISOString() : null;
    return new LicenseError(
      "LICENSE_PAST_DUE",
      `Subscription payment is past due and the ${grace ? `${grace.slice(0, 10)} ` : ""}grace window has ended.`,
      [
        "Settle the open invoice (Pix/boleto) or update the card, then restart the MCP server.",
        "Access comes back automatically after the next successful payment — the key stays the same.",
        "Support: support@leonardobora.dev",
      ],
    );
  }
  if (body.status === "pending") {
    return new LicenseError("LICENSE_PENDING", "Subscription exists but is not active yet.", [
      "Payment may still be settling (Pix automatic debit can take a few minutes).",
      "Restart the MCP server after Stripe confirms the subscription; no new key is needed.",
      "If it stays pending for over an hour, contact support@leonardobora.dev.",
    ]);
  }
  if (body.status === "revoked") {
    return new LicenseError("LICENSE_REVOKED", "License was revoked (refund, chargeback or abuse report).", [
      "Contact support@leonardobora.dev with the key you were issued.",
    ]);
  }
  return new LicenseError("LICENSE_INVALID", `License key is not recognised (status: ${body.status}).`, [
    "Check for a typo — keys look like MWP-7K2M-9QF4-XB3H-2WTR.",
    "Get a key at https://license.leonardobora.dev.",
  ]);
}

/**
 * @param {CacheRecordLike} record
 * @param {number} now
 * @param {"network"|"cache"|"grace"} source
 * @returns {LicenseResult}
 */
function pastDueResult(record, now, source) {
  const graceUntil = record.grace_until ?? null;
  return {
    ok: true,
    status: "past_due",
    source,
    plan: record.plan,
    expires_at: toIso(record.expires_at),
    grace_until: toIso(graceUntil),
    days_left: graceUntil === null ? null : Math.max(0, Math.ceil((graceUntil - now) / DAY)),
    key_masked: record.key_masked,
    message:
      "Subscription payment is past due; access continues during the Pix grace window. Settle the invoice to avoid interruption.",
  };
}

/**
 * @param {{key: string, env?: NodeJS.ProcessEnv, now?: number, fetchImpl?: typeof fetch, cacheDir?: string, apiUrl?: string, timeoutMs?: number}} options
 * @returns {Promise<LicenseResult>}
 */
export async function verifyLicense(options) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const timeoutMs = options.timeoutMs ?? Number(env.WP_MCP_LICENSE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const positiveTtl = Number(env.WP_MCP_LICENSE_TTL_MS ?? POSITIVE_TTL_MS);
  const negativeTtl = Number(env.WP_MCP_LICENSE_NEGATIVE_TTL_MS ?? NEGATIVE_TTL_MS);
  const graceMs = Number(env.WP_MCP_LICENSE_GRACE_DAYS ?? DEFAULT_GRACE_MS / DAY) * DAY;
  const apiUrl = (options.apiUrl ?? env.WP_MCP_LICENSE_API ?? DEFAULT_LICENSE_API).replace(/\/+$/, "");
  const dir = options.cacheDir ?? cacheDirectory(env);

  const raw = String(options.key ?? "").trim();
  if (!raw) {
    throw new LicenseError("LICENSE_MISSING", "No license key configured for this MCP server.", [
      "Set WP_MCP_LICENSE_KEY in the env block of your MCP config, then restart the server.",
      "Get a key at https://license.leonardobora.dev.",
      "Unlicensed mode: set WP_MCP_LICENSE_ENFORCE=0 and restart the MCP server.",
    ]);
  }
  const key = normalizeKey(raw);
  if (!isWellFormedKey(key)) {
    throw new LicenseError("LICENSE_MALFORMED", "WP_MCP_LICENSE_KEY does not look like a license key.", [
      "Keys look like MWP-7K2M-9QF4-XB3H-2WTR (16 characters, four groups).",
      "Copy the key exactly as it was emailed to you.",
    ]);
  }

  const id = keyId(key);
  const cached = /** @type {CacheRecordLike | null} */ (readRecord(dir, id));
  const sameKey = cached && cached.key_id === id ? cached : null;
  const cachedPastDueInGrace =
    sameKey !== null &&
    sameKey.status === "past_due" &&
    sameKey.grace_until !== null &&
    sameKey.grace_until !== undefined &&
    Number(sameKey.grace_until) > now;

  // A cached "active" record past its expiry is never honoured, cache or grace.
  if (sameKey && sameKey.status === "active" && expiryState(sameKey.expires_at, now) === "past") {
    throw new LicenseError(
      "LICENSE_EXPIRED",
      `License expired on ${new Date(Number(sameKey.expires_at)).toISOString().slice(0, 10)}.`,
      ["Renew at https://license.leonardobora.dev and update WP_MCP_LICENSE_KEY."],
    );
  }
  if (sameKey && sameKey.status === "active" && isFresh(sameKey, positiveTtl, now)) {
    return {
      ok: true,
      status: "active",
      source: "cache",
      plan: sameKey.plan,
      expires_at: toIso(sameKey.expires_at),
      grace_until: null,
      days_left: sameKey.expires_at ? Math.max(0, Math.ceil((Number(sameKey.expires_at) - now) / DAY)) : null,
      key_masked: maskKey(key),
    };
  }
  if (sameKey && cachedPastDueInGrace && isFresh(sameKey, positiveTtl, now)) {
    return pastDueResult(/** @type {CacheRecordLike} */ (sameKey), now, "cache");
  }
  // Transient states (pending, past_due) are not negative-cached: activation and
  // a retried Pix debit must restore access on the very next check, not after
  // 15 minutes. Only terminal answers (invalid/expired/revoked) are cached.
  const terminalNegative = sameKey !== null && !["active", "past_due", "pending"].includes(sameKey.status);
  if (terminalNegative && sameKey && isFresh(sameKey, negativeTtl, now)) {
    throw denyFromStatus({
      status: sameKey.status,
      plan: sameKey.plan,
      expires_at: toIso(sameKey.expires_at),
      grace_until: toIso(sameKey.grace_until ?? null),
    });
  }

  // Endpoint call.
  const fetchImpl = options.fetchImpl ?? fetch;
  /** @type {any} */
  let body = null;
  let networkError = null;
  try {
    const response = await fetchImpl(`${apiUrl}/v1/license/validate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, product: "mcp-wordpress" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      networkError = `HTTP ${response.status}`;
    } else {
      body = await response.json();
    }
  } catch (error) {
    networkError = error instanceof Error ? error.message : String(error);
  }

  if (body && typeof body.status === "string") {
    const graceUntil = toEpoch(body.grace_until);
    /** @type {CacheRecordLike} */
    const record = {
      key_id: id,
      key_masked: maskKey(key),
      status: body.status,
      plan: body.plan ?? null,
      product: body.product ?? null,
      expires_at: toEpoch(body.expires_at),
      grace_until: graceUntil,
      checked_at: now,
      source: "network",
    };
    storeRecord(dir, record);

    if (body.status === "active") {
      return {
        ok: true,
        status: "active",
        source: "network",
        plan: body.plan ?? null,
        expires_at: body.expires_at ?? null,
        grace_until: null,
        days_left: body.days_left ?? null,
        key_masked: maskKey(key),
      };
    }
    if (body.status === "past_due" && graceUntil !== null && graceUntil > now) {
      return pastDueResult(record, now, "network");
    }
    throw denyFromStatus(body);
  }

  // Endpoint unreachable: last known good answer inside the grace window.
  const graceEligible =
    sameKey &&
    ((sameKey.status === "active" && expiryState(sameKey.expires_at, now) !== "past") ||
      (sameKey.status === "past_due" &&
        sameKey.grace_until !== null &&
        sameKey.grace_until !== undefined &&
        Number(sameKey.grace_until) > now)) &&
    now - sameKey.checked_at <= graceMs;
  if (graceEligible && sameKey) {
    if (sameKey.status === "past_due") {
      const result = pastDueResult(sameKey, now, "grace");
      result.message = `License service unreachable (${networkError}); ${result.message}`;
      return result;
    }
    return {
      ok: true,
      status: "grace",
      source: "grace",
      plan: sameKey.plan,
      expires_at: toIso(sameKey.expires_at),
      grace_until: null,
      days_left: sameKey.expires_at ? Math.max(0, Math.ceil((Number(sameKey.expires_at) - now) / DAY)) : null,
      key_masked: maskKey(key),
      message: `License service unreachable (${networkError}); using last successful check from ${new Date(
        sameKey.checked_at,
      ).toISOString()}.`,
    };
  }
  if (sameKey && sameKey.status === "past_due") {
    throw denyFromStatus({
      status: "past_due",
      plan: sameKey.plan,
      expires_at: toIso(sameKey.expires_at),
      grace_until: toIso(sameKey.grace_until ?? null),
    });
  }

  throw new LicenseError("LICENSE_UNREACHABLE", `Could not verify the license: ${networkError}`, [
    `Endpoint: ${apiUrl}/v1/license/validate`,
    "Check network/proxy access, or set WP_MCP_LICENSE_API if you self-host the license service.",
  ]);
}
