// @ts-check

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { parseBlocks } from "../../src/blocks/parse.js";
import { BlockTreeError, serializeBlocks } from "../../src/blocks/serialize.js";
import {
  assertInnerContentInvariant,
  deleteBlock,
  insertBlock,
  moveBlock,
  replaceBlock,
  updateBlock,
} from "../../src/blocks/transform.js";

const fixtureDirectory = new URL("../fixtures/blocks/", import.meta.url);

test("golden Gutenberg corpus round-trips byte for byte", async () => {
  const files = (await readdir(fixtureDirectory)).filter((file) => file.endsWith(".html"));
  assert.ok(files.length >= 9);
  for (const file of files) {
    const content = await readFile(new URL(file, fixtureDirectory), "utf8");
    assert.equal(serializeBlocks(parseBlocks(content)), content, file);
  }
});

test("serializer rejects a corrupt child-marker invariant", () => {
  const corrupt = [{
    blockName: "core/group",
    attrs: {},
    innerHTML: "<div></div>",
    innerBlocks: [{ blockName: "core/paragraph", attrs: {}, innerHTML: "", innerBlocks: [], innerContent: [""] }],
    innerContent: ["<div></div>"],
  }];
  assert.throws(() => serializeBlocks(corrupt), (error) => {
    assert.ok(error instanceof BlockTreeError);
    assert.equal(error.code, "BLOCK_TREE_CORRUPT");
    return true;
  });
});

test("random trees survive serialize/parse and every structural transform preserves markers", () => {
  const random = mulberry32(0x51a7b10c);
  for (let run = 0; run < 75; run += 1) {
    const source = Array.from({ length: 1 + Math.floor(random() * 4) }, () => randomBlock(random, 0));
    const canonical = serializeBlocks(source);
    let tree = parseBlocks(canonical);
    assert.equal(serializeBlocks(tree), canonical);
    assertInnerContentInvariant(tree);

    const first = tree.find((/** @type {any} */ block) => block.blockName !== null);
    assert.ok(first);
    tree = insertBlock(tree, {
      at: { by: "hash", hash: first._hash },
      position: "after",
      block: { name: "paragraph", innerHTML: "<p>novo</p>" },
    });
    assertInnerContentInvariant(tree);
    serializeBlocks(tree);

    const inserted = tree.find((/** @type {any} */ block) => block.innerHTML === "<p>novo</p>");
    tree = updateBlock(tree, {
      at: { by: "hash", hash: inserted._hash },
      attrs: { align: "wide" },
      innerHTML: "<p>alterado</p>",
    });
    assertInnerContentInvariant(tree);

    const updated = tree.find((/** @type {any} */ block) => block.innerHTML === "<p>alterado</p>");
    tree = replaceBlock(tree, {
      at: { by: "hash", hash: updated._hash },
      blocks: [
        { name: "heading", innerHTML: "<h2>A</h2>" },
        { name: "paragraph", innerHTML: "<p>B</p>" },
      ],
    });
    assertInnerContentInvariant(tree);

    const heading = tree.find((/** @type {any} */ block) => block.blockName === "core/heading" && block.innerHTML === "<h2>A</h2>");
    const paragraph = tree.find((/** @type {any} */ block) => block.blockName === "core/paragraph" && block.innerHTML === "<p>B</p>");
    tree = moveBlock(tree, {
      from: { by: "hash", hash: paragraph._hash },
      to: { by: "hash", hash: heading._hash },
      position: "before",
    });
    assertInnerContentInvariant(tree);

    const moved = tree.find((/** @type {any} */ block) => block.blockName === "core/paragraph" && block.innerHTML === "<p>B</p>");
    tree = deleteBlock(tree, { at: { by: "hash", hash: moved._hash } });
    assertInnerContentInvariant(tree);
    serializeBlocks(tree);
  }
});

/** @param {() => number} random @param {number} depth @returns {any} */
function randomBlock(random, depth) {
  const leaf = depth >= 2 || random() < 0.65;
  const id = Math.floor(random() * 1_000_000);
  if (leaf) {
    const html = `<p>item ${id} — açaí</p>`;
    return { blockName: "core/paragraph", attrs: { id }, innerBlocks: [], innerHTML: html, innerContent: [html] };
  }
  /** @type {any[]} */
  const children = Array.from({ length: 1 + Math.floor(random() * 3) }, () => randomBlock(random, depth + 1));
  return {
    blockName: "core/group",
    attrs: { id },
    innerBlocks: children,
    innerHTML: '<div class="wp-block-group"></div>',
    innerContent: ['<div class="wp-block-group">', ...children.map(() => null), "</div>"],
  };
}

/** @param {number} seed */
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = seed + 0x6d2b79f5 | 0;
    let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}
