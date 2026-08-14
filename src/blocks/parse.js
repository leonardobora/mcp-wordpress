// @ts-check

import { createHash } from "node:crypto";
import { parse } from "@wordpress/block-serialization-default-parser";
import { serializeBlock, serializeBlocks } from "./serialize.js";

/** Parse serialized Gutenberg content and add non-persisted addressing metadata. */
/** @param {string} content @returns {any[]} */
export function parseBlocks(content) {
  return annotateBlocks(parse(String(content)));
}

/** Recompute paths, hashes, anchors, and metadata names for an existing tree. */
/** @param {any[]} blocks @returns {any[]} */
export function annotateBlocks(blocks) {
  blocks.forEach((/** @type {any} */ block, /** @type {number} */ index) => annotate(block, [index]));
  return blocks;
}

/** Return the normalized serialization and whether the original was canonical. */
/** @param {string} content */
export function inspectRoundTrip(content) {
  const blocks = parseBlocks(content);
  const normalized = serializeBlocks(blocks);
  return { blocks, normalized, canonical: normalized === content };
}

/** @param {any} block @param {number[]} path */
function annotate(block, path) {
  block._path = path;
  block._anchor = typeof block.attrs?.anchor === "string" ? block.attrs.anchor : undefined;
  block._name = typeof block.attrs?.metadata?.name === "string"
    ? block.attrs.metadata.name
    : undefined;
  block.innerBlocks.forEach((/** @type {any} */ child, /** @type {number} */ index) => annotate(child, [...path, index]));
  block._hash = createHash("sha256").update(serializeBlock(block)).digest("hex").slice(0, 8);
}
