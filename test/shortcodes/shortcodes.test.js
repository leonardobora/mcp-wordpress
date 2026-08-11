// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { ShortcodeAddressError, resolveShortcode } from "../../src/shortcodes/address.js";
import { parseAttrs, parseShortcodes } from "../../src/shortcodes/parse.js";
import { buildShortcode } from "../../src/shortcodes/serialize.js";
import { replaceShortcodeAt } from "../../src/shortcodes/transform.js";

test("nested shortcodes are all visible and paired without greedy overreach", () => {
  const content = '[section][cta id="1"]Um[/cta][cta id="2"]Dois[/cta][/section]';
  const parsed = parseShortcodes(content);
  assert.deepEqual(parsed.map((item) => item.tag), ["section", "cta", "cta"]);
  assert.equal(parsed[0].raw, content);
  assert.equal(parsed[1].innerContent, "Um");
  assert.equal(parsed[2].innerContent, "Dois");
});

test("escaped shortcodes are ignored and quoted ] remains inside the attribute", () => {
  const parsed = parseShortcodes('[[cta id="escaped"]] [cta label="a]b" data-id="5" /]');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].attrs.label, "a]b");
  assert.equal(parsed[0].attrs["data-id"], "5");
  assert.equal(parsed[0].selfClosing, true);
});

test("self-closing, standalone, and enclosing forms stay distinct", () => {
  const parsed = parseShortcodes("[one /] [two] [three]body[/three]");
  assert.deepEqual(parsed.map((item) => [item.tag, item.selfClosing, item.enclosing]), [
    ["one", true, false], ["two", false, false], ["three", false, true],
  ]);
});

test("replacement uses the parsed source index so identical second occurrence is updated", () => {
  const content = '[cta id="same" /] x [cta id="same" /]';
  const matches = parseShortcodes(content, "cta");
  const target = resolveShortcode(matches, { occurrence: 1 });
  assert.equal(replaceShortcodeAt(content, target, "[cta id=\"new\" /]"), '[cta id="same" /] x [cta id="new" /]');
});

test("ambiguous and mistyped attribute matches fail loudly", () => {
  const parsed = parseShortcodes('[cta id="a" /][cta id="b" /]', "cta");
  assert.throws(() => resolveShortcode(parsed), (error) => hasCode(error, "SHORTCODE_AMBIGUOUS"));
  assert.throws(() => resolveShortcode(parsed, { match_attr: "id", match_value: "typo" }), (error) => hasCode(error, "SHORTCODE_NOT_FOUND"));
  assert.throws(() => resolveShortcode(parsed, { occurrence: 9 }), (error) => hasCode(error, "SHORTCODE_INDEX_OUT_OF_RANGE"));
});

test("attribute parsing and serialization support hyphens and escape quotes", () => {
  assert.deepEqual(parseAttrs('data-id="5" bare title="a]b"'), { "data-id": "5", bare: "", title: "a]b" });
  assert.equal(buildShortcode("cta", { title: 'Ele disse "oi"' }), '[cta title="Ele disse &quot;oi&quot;"]');
});

/** @param {unknown} error @param {string} code */
function hasCode(error, code) { return error instanceof ShortcodeAddressError && error.code === code; }
