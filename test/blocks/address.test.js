// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { BlockAddressError, findBlocks, resolveBlock } from "../../src/blocks/address.js";
import { parseBlocks } from "../../src/blocks/parse.js";

const content = [
  '<!-- wp:heading {"anchor":"topo","metadata":{"name":"Principal"}} --><h2>Notícias</h2><!-- /wp:heading -->',
  "\n",
  "<!-- wp:paragraph --><p>Mesmo texto</p><!-- /wp:paragraph -->",
  "\n",
  "<!-- wp:paragraph --><p>Mesmo texto</p><!-- /wp:paragraph -->",
].join("");

test("path, hash, anchor, name, and query resolve stable block identities", () => {
  const tree = parseBlocks(content);
  const heading = resolveBlock(tree, { by: "anchor", anchor: "topo" });
  assert.equal(resolveBlock(tree, { by: "name", name: "Principal" }), heading);
  assert.equal(resolveBlock(tree, { by: "path", path: heading._path.join(".") }), heading);
  assert.equal(resolveBlock(tree, { by: "hash", hash: heading._hash }), heading);
  assert.equal(heading._hash, parseBlocks(content)[0]._hash);
  assert.equal(findBlocks(tree, { block: "paragraph", contains: "Mesmo" }).length, 2);
});

test("ambiguous, absent, and out-of-range references expose actionable candidates", () => {
  const tree = parseBlocks(content);
  assert.throws(
    () => resolveBlock(tree, { by: "query", block: "core/paragraph" }),
    (error) => assertAddressError(error, "BLOCK_AMBIGUOUS", 2),
  );
  assert.throws(
    () => resolveBlock(tree, { by: "query", block: "core/paragraph", nth: 3 }),
    (error) => assertAddressError(error, "BLOCK_INDEX_OUT_OF_RANGE", 2),
  );
  assert.throws(
    () => resolveBlock(tree, { by: "anchor", anchor: "ausente" }),
    (error) => assertAddressError(error, "BLOCK_NOT_FOUND", undefined),
  );
});

/** @param {any} error @param {string} code @param {number | undefined} count */
function assertAddressError(error, code, count) {
  assert.ok(error instanceof BlockAddressError);
  assert.equal(error.code, code);
  assert.ok(Array.isArray(error.data.candidates));
  if (count !== undefined) assert.equal(error.data.candidates.length, count);
  for (const candidate of error.data.candidates) {
    assert.equal(typeof candidate.path, "string");
    assert.match(candidate.hash, /^[a-f0-9]{8}$/);
    assert.ok("preview" in candidate);
  }
  return true;
}
