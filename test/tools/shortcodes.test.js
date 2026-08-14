// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/shortcodes.js";
import { wrap } from "../../src/tools/_shared.js";

test("shortcode tool refuses ambiguous edits instead of falling back to the first", async () => {
  const wp = pageStub('[cta id="same" /] x [cta id="same" /]');
  const result = await wrap(findTool("wp_replace_shortcode"), { wp })({
    page_id: 7, tag: "cta", new_shortcode: '[cta id="new" /]', dry_run: true,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /SHORTCODE_AMBIGUOUS/);
});

test("shortcode tool replaces the selected identical occurrence by source index", async () => {
  const content = '[cta id="same" /] x [cta id="same" /]';
  const wp = pageStub(content);
  const result = await wrap(findTool("wp_replace_shortcode"), { wp })({
    page_id: 7, tag: "cta", occurrence: 1,
    new_shortcode: '[cta id="new" /]', dry_run: true,
  });
  assert.match(result.content[0].text, /-\[cta id="same" \/\] x \[cta id="same" \/\]/);
  assert.match(result.content[0].text, /\+\[cta id="same" \/\] x \[cta id="new" \/\]/);
});

/** @param {string} name */
function findTool(name) {
  const definition = tools.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

/** @param {string} content */
function pageStub(content) {
  return { async getPage() { return { id: 7, title: { rendered: "Home" }, content: { raw: content } }; } };
}
