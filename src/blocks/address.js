// @ts-check

import { serializeBlock } from "./serialize.js";

export class BlockAddressError extends Error {
  /** @param {string} code @param {string} message @param {Record<string, any>} [data] */
  constructor(code, message, data = {}) {
    super(message);
    this.name = "BlockAddressError";
    this.code = code;
    this.data = data;
  }
}

/** Return every addressable block matching a query, in document order. */
/** @param {any[]} blocks @param {any} [query] @returns {any[]} */
export function findBlocks(blocks, query = {}) {
  return walkBlocks(blocks).filter((block) => matchesQuery(block, query));
}

/** Resolve exactly one block reference, failing loudly on absence or ambiguity. */
/** @param {any[]} blocks @param {any} ref @returns {any} */
export function resolveBlock(blocks, ref) {
  let matches;
  if (ref?.by === "path") {
    matches = walkBlocks(blocks).filter((block) => block._path.join(".") === ref.path);
  } else if (ref?.by === "hash") {
    matches = walkBlocks(blocks).filter((block) => block._hash === ref.hash);
  } else if (ref?.by === "anchor") {
    matches = walkBlocks(blocks).filter((block) => block._anchor === ref.anchor);
  } else if (ref?.by === "name") {
    matches = walkBlocks(blocks).filter((block) => block._name === ref.name);
  } else if (ref?.by === "query") {
    const all = findBlocks(blocks, ref);
    if (ref.nth !== undefined) {
      if (ref.nth >= all.length) {
        throw new BlockAddressError(
          "BLOCK_INDEX_OUT_OF_RANGE",
          `Block query index ${ref.nth} is outside ${all.length} match(es).`,
          { nth: ref.nth, count: all.length, candidates: all.map(blockCandidate) },
        );
      }
      matches = [all[ref.nth]];
    } else {
      matches = all;
    }
  } else {
    throw new BlockAddressError("BLOCK_INVALID_REF", "Unknown or missing block reference.");
  }

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new BlockAddressError(
      "BLOCK_AMBIGUOUS",
      `Block reference matched ${matches.length} blocks; use hash, path, anchor, name, or query.nth.`,
      { candidates: matches.map(blockCandidate) },
    );
  }
  const candidates = walkBlocks(blocks).slice(0, 10).map(blockCandidate);
  throw new BlockAddressError("BLOCK_NOT_FOUND", "No block matched the supplied reference.", {
    candidates,
  });
}

/** Flatten addressable blocks. Whitespace-only freeform nodes remain serialized but hidden. */
/** @param {any[]} blocks @returns {any[]} */
export function walkBlocks(blocks) {
  /** @type {any[]} */
  const result = [];
  /** @param {any} block */
  const visit = (block) => {
    const whitespace = block.blockName === null && block.innerContent.join("").trim() === "";
    if (!whitespace) result.push(block);
    block.innerBlocks.forEach(visit);
  };
  blocks.forEach(visit);
  return result;
}

/** Compact, stable payload used in errors and read tools. */
/** @param {any} block */
export function blockCandidate(block) {
  const preview = stripMarkup(block.innerContent.filter((/** @type {any} */ part) => part !== null).join(""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return {
    path: block._path.join("."),
    hash: block._hash,
    blockName: block.blockName,
    preview,
  };
}

/** @param {any} block @param {any} query */
function matchesQuery(block, query) {
  if (query.block !== undefined && block.blockName !== normalizeName(query.block)) return false;
  if (query.contains !== undefined && !serializeBlock(block).includes(query.contains)) return false;
  if (query.attrs_match !== undefined && !objectContains(block.attrs ?? {}, query.attrs_match)) return false;
  return true;
}

/** @param {string} name */
function normalizeName(name) {
  if (name === "freeform" || name === "core/freeform") return null;
  return name.includes("/") ? name : `core/${name}`;
}

/** @param {any} actual @param {any} expected @returns {boolean} */
function objectContains(actual, expected) {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length &&
      expected.every((value, index) => objectContains(actual[index], value));
  }
  return actual && typeof actual === "object" &&
    Object.entries(expected).every(([key, value]) => objectContains(actual[key], value));
}

/** @param {string} html */
function stripMarkup(html) {
  return html.replace(/<[^>]*>/g, "");
}
