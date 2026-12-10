// @ts-check
/**
 * Process-level license gate.
 *
 * `wrap()` calls `assertLicense()` before every tool handler, but the actual
 * verification runs at most once per process: the decision is memoised, and the
 * 24h disk cache keeps a fresh server from touching the endpoint at all. A user
 * who fixes WP_MCP_LICENSE_KEY has to restart the MCP server anyway, because the
 * key arrives through the environment.
 *
 * WP_MCP_LICENSE_ENFORCE=0 turns the gate off (unlicensed/self-hosted mode).
 */

import { formatLicenseError, LicenseError } from "./errors.js";
import { verifyLicense } from "./verify.js";

/** @typedef {{ok: boolean, status: string, source: string, plan?: string | null, expires_at?: string | null, grace_until?: string | null, days_left?: number | null, key_masked?: string, message?: string}} LicenseDecision */

/** @type {{ok: true, result: LicenseDecision} | {ok: false, error: LicenseError} | null} */
let decision = null;
/** @type {Promise<LicenseDecision> | null} */
let inFlight = null;

/** @param {NodeJS.ProcessEnv} [env] */
export function enforcementDisabled(env = process.env) {
  const flag = String(env.WP_MCP_LICENSE_ENFORCE ?? "0").trim().toLowerCase();
  // Opt-in: enforcement only when explicitly enabled. Defaulting to "on" bricked
  // every install the moment the licence API was unreachable — a paywall whose
  // only fix instruction is a dead URL is worse than no paywall.
  return !(flag === "1" || flag === "true" || flag === "yes" || flag === "on");
}

/**
 * Resolve the licence state, or throw a LicenseError with a user-facing message.
 * @param {{env?: NodeJS.ProcessEnv, key?: string, apiUrl?: string, now?: number, fetchImpl?: typeof fetch, cacheDir?: string, timeoutMs?: number}} [options]
 * @returns {Promise<LicenseDecision>}
 */
export async function assertLicense(options = {}) {
  const env = options.env ?? process.env;
  if (enforcementDisabled(env)) {
    return { ok: true, status: "disabled", source: "none" };
  }
  if (decision) {
    if (decision.ok) return decision.result;
    throw decision.error;
  }
  if (!inFlight) {
    inFlight = verifyLicense({
      key: options.key ?? env.WP_MCP_LICENSE_KEY ?? "",
      apiUrl: options.apiUrl,
      now: options.now,
      fetchImpl: options.fetchImpl,
      cacheDir: options.cacheDir,
      timeoutMs: options.timeoutMs,
      env,
    })
      .then((result) => {
        decision = { ok: true, result };
        return /** @type {LicenseDecision} */ (result);
      })
      .catch((error) => {
        const licenseError =
          error instanceof LicenseError
            ? error
            : new LicenseError("LICENSE_UNREACHABLE", error instanceof Error ? error.message : String(error));
        decision = { ok: false, error: licenseError };
        throw licenseError;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/**
 * Non-throwing form used at startup, so `server.js` can print one line to stderr
 * without killing the process (a dead process is a worse error message than a
 * tool result explaining what is wrong).
 * @param {{env?: NodeJS.ProcessEnv}} [options]
 * @returns {Promise<{ok: true, result: LicenseDecision} | {ok: false, error: LicenseError}>}
 */
export async function licenseHealth(options = {}) {
  try {
    const result = await assertLicense(options);
    return { ok: true, result };
  } catch (error) {
    const licenseError =
      error instanceof LicenseError ? error : new LicenseError("LICENSE_UNREACHABLE", String(error));
    return { ok: false, error: licenseError };
  }
}

/** Render one startup line: safe to log, never contains the key itself. @param {{ok: true, result: LicenseDecision} | {ok: false, error: LicenseError}} health */
export function describeLicense(health) {
  if (health.ok) {
    const result = health.result;
    const plan = result.plan ? ` plan=${result.plan}` : "";
    const expires = result.expires_at ? ` expires=${String(result.expires_at).slice(0, 10)}` : "";
    return `mcp-wordpress license: ${result.status} (${result.source})${plan}${expires} key=${result.key_masked ?? "-"}`;
  }
  return formatLicenseError(health.error);
}

/** Tests only. */
export function resetLicenseGuard() {
  decision = null;
  inFlight = null;
}
