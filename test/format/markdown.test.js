// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { renderFieldsDiff, renderTextDiff } from "../../src/format/markdown.js";
import { parseBlocks } from "../../src/blocks/parse.js";
import { renderBlocksDiff } from "../../src/blocks/summarize.js";

test("field diff only renders changed values", () => {
  const output = renderFieldsDiff(
    { title: "Old", status: "draft", unchanged: 1 },
    { title: "New", status: "publish", unchanged: 1 },
  );
  assert.match(output, /\| title \| Old \| New \|/);
  assert.match(output, /\| status \| draft \| publish \|/);
  assert.doesNotMatch(output, /unchanged/);
});

test("text diff shows removals, additions, and context", () => {
  const output = renderTextDiff("one\ntwo\nthree", "one\nchanged\nthree");
  assert.match(output, /-two/);
  assert.match(output, /\+changed/);
  assert.match(output, / three/);
});

test("block diff reports structural additions without raw comments", () => {
  const before = parseBlocks("<!-- wp:paragraph --><p>A</p><!-- /wp:paragraph -->");
  const after = parseBlocks("<!-- wp:paragraph --><p>A</p><!-- /wp:paragraph --><!-- wp:heading --><h2>B</h2><!-- /wp:heading -->");
  const diff = renderBlocksDiff(before, after);
  assert.match(diff, /\+ 1 core\/heading/);
  assert.doesNotMatch(diff, /<!-- wp:/);
});
