// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { renderFieldsDiff, renderTextDiff } from "../../src/format/markdown.js";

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
