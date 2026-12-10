// @ts-check
/**
 * On-disk license cache.
 *
 * The 24h cache is not a nicety: without it every tool call would cost a
 * round-trip to the license service, and a tool-call-heavy session (hundreds of
 * calls) would either hammer the endpoint or stall on a slow network. One file,
 * one JSON record per known key, written atomically so a crashed process can
 * never leave half a cache behind.
 *
 * Location: $WP_MCP_LICENSE_CACHE, else $XDG_CACHE_HOME/mcp-wordpress,
 * else ~/.cache/mcp-wordpress.
 */

import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const CACHE_VERSION = 1;
const MAX_RECORDS = 9;

/** @typedef {{key_id: string, key_masked: string, status: string, plan: string | null, product: string | null, expires_at: number | null, grace_until?: number | null, checked_at: number, source: string}} CacheRecord */

/** @param {NodeJS.ProcessEnv} [env] */
export function cacheDirectory(env = process.env) {
  if (env.WP_MCP_LICENSE_CACHE) return resolve(env.WP_MCP_LICENSE_CACHE);
  const base = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "mcp-wordpress");
}

/** @param {string} normalizedKey */
export function keyId(normalizedKey) {
  return createHash("sha256").update(normalizedKey, "utf8").digest("hex").slice(0, 16);
}

/** @param {string} normalizedKey @returns {string} MWP-****-****-****-ABCD */
export function maskKey(normalizedKey) {
  return `MWP-****-****-****-${normalizedKey.slice(-4)}`;
}

/**
 * @param {string} dir
 * @returns {{version: number, records: Record<string, CacheRecord>}}
 */
export function readCache(dir) {
  const file = join(dir, "license.json");
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== CACHE_VERSION || typeof parsed.records !== "object") {
      return { version: CACHE_VERSION, records: {} };
    }
    return { version: CACHE_VERSION, records: parsed.records };
  } catch {
    return { version: CACHE_VERSION, records: {} };
  }
}

/**
 * @param {string} dir
 * @param {Record<string, CacheRecord>} records
 */
export function writeCache(dir, records) {
  const entries = Object.entries(records)
    .sort((a, b) => b[1].checked_at - a[1].checked_at)
    .slice(0, MAX_RECORDS);
  const doc = { version: CACHE_VERSION, records: Object.fromEntries(entries) };
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "license.json");
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    // A read-only HOME (containers, CI) must degrade to "no cache", never to
    // "the MCP server refuses to start".
    return false;
  }
}

/** @param {string} dir @param {CacheRecord} record */
export function storeRecord(dir, record) {
  const cache = readCache(dir);
  cache.records[record.key_id] = record;
  return writeCache(dir, cache.records);
}

/** @param {string} dir @param {string} id */
export function readRecord(dir, id) {
  return readCache(dir).records[id] ?? null;
}

export { CACHE_VERSION };
