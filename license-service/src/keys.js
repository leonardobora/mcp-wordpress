// @ts-check
/**
 * License key generation and hashing.
 *
 * Keys are never stored in clear text: the store only keeps `sha256(key)`.
 * Alphabet is Crockford base32 (no I, L, O, U) so keys survive being read
 * aloud, typed from paper or copied out of an email.
 */

import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS = 4;
const GROUP_SIZE = 4;
export const KEY_PREFIX = "MWP";
export const KEY_PATTERN = new RegExp(
  `^${KEY_PREFIX}(-[${ALPHABET}]{${GROUP_SIZE}}){${GROUPS}}$`,
);

/** @returns {string} a fresh key, e.g. MWP-7K2M-9QF4-XB3H-2WTR */
export function generateKey() {
  const bytes = randomBytes(GROUPS * GROUP_SIZE);
  const charset = Buffer.from(ALPHABET, "utf8");
  const groups = [];
  for (let g = 0; g < GROUPS; g += 1) {
    let group = "";
    for (let i = 0; i < GROUP_SIZE; i += 1) {
      const offset = g * GROUP_SIZE + i;
      group += String.fromCharCode(charset[bytes[offset] % ALPHABET.length]);
    }
    groups.push(group);
  }
  return `${KEY_PREFIX}-${groups.join("-")}`;
}

/**
 * Normalise user input before hashing: strip spaces/dashes, uppercase.
 * Customers paste keys with stray spaces or lowercase; that must not turn a
 * paid license into "unknown".
 * @param {string} raw
 */
export function normalizeKey(raw) {
  const compact = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "")
    .replace(/[^0-9A-Z-]/g, "");
  if (!compact) return "";
  const body = compact.startsWith(`${KEY_PREFIX}-`)
    ? compact.slice(KEY_PREFIX.length + 1)
    : compact.replace(new RegExp(`^${KEY_PREFIX}`), "");
  const digits = body.replace(/-/g, "");
  if (digits.length !== GROUPS * GROUP_SIZE) return "";
  const groups = [];
  for (let i = 0; i < digits.length; i += GROUP_SIZE) {
    groups.push(digits.slice(i, i + GROUP_SIZE));
  }
  return `${KEY_PREFIX}-${groups.join("-")}`;
}

/** @param {string} raw */
export function isWellFormedKey(raw) {
  return KEY_PATTERN.test(raw);
}

/** @param {string} key normalised key */
export function hashKey(key) {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** @param {string} key normalised key @returns {string} MWP-****-****-****-2WTR */
export function maskKey(key) {
  const tail = key.slice(-4);
  return `${KEY_PREFIX}-****-****-****-${tail}`;
}
