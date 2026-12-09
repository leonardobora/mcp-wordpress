// @ts-check

import assert from "node:assert/strict";
import test from "node:test";

import { tools } from "../../src/tools/elementor.js";
import { wrap } from "../../src/tools/_shared.js";

/** @param {string} name */
const definition = (name) => {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
};

/** @param {any[]} widgets */
const documentWith = (widgets) => ({
  page_id: 12,
  post_type: "page",
  built_with_elementor: true,
  elementor_version: "4.4.3",
  element_count: widgets.length + 1,
  shortcode_widgets: widgets,
});

test("elementor get lists shortcode widgets from the companion document", async () => {
  const wp = { getPageRaw: async () => documentWith([{ widget_id: "abc1234", shortcode: "[contact]" }]) };
  const response = await wrap(definition("wp_elementor_get_shortcode_content"), { wp })({ page_id: 12 });
  assert.equal(response.isError, undefined);
  assert.match(response.content[0].text, /Shortcode widgets: 1/);
  assert.match(response.content[0].text, /widget_id abc1234/);
  assert.match(response.content[0].text, /\[contact\]/);
});

test("elementor get reports a document without shortcode widgets", async () => {
  const wp = { getPageRaw: async () => documentWith([]) };
  const response = await wrap(definition("wp_elementor_get_shortcode_content"), { wp })({ page_id: 12 });
  assert.match(response.content[0].text, /No shortcode widgets in this document/);
});

test("elementor update refuses to guess between two shortcode widgets", async () => {
  const wp = {
    getPageRaw: async () => documentWith([
      { widget_id: "aaa1111", shortcode: "[one]" },
      { widget_id: "bbb2222", shortcode: "[two]" },
    ]),
    updatePageMeta: async () => assert.fail("ambiguous call must not write"),
  };
  const response = await wrap(definition("wp_elementor_update_shortcode_content"), { wp })({
    page_id: 12,
    new_content: "[three]",
  });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /elementor_ambiguous_widget/);
  assert.match(response.content[0].text, /aaa1111, bbb2222/);
});

test("elementor update rejects an unknown widget id before writing", async () => {
  const wp = {
    getPageRaw: async () => documentWith([{ widget_id: "abc1234", shortcode: "[contact]" }]),
    updatePageMeta: async () => assert.fail("unknown widget must not write"),
  };
  const response = await wrap(definition("wp_elementor_update_shortcode_content"), { wp })({
    page_id: 12,
    new_content: "[new]",
    widget_id: "zzz9999",
  });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /elementor_widget_not_found/);
});

test("elementor update previews a single-widget rewrite without writing", async () => {
  const wp = {
    getPageRaw: async () => documentWith([{ widget_id: "abc1234", shortcode: "[contact]" }]),
    updatePageMeta: async () => assert.fail("dry-run must not write"),
  };
  const response = await wrap(definition("wp_elementor_update_shortcode_content"), { wp })({
    page_id: 12,
    new_content: "[contact form=2]",
    dry_run: true,
  });
  assert.match(response.content[0].text, /Dry run/);
  assert.match(response.content[0].text, /\[contact form=2\]/);
});

test("elementor update writes the selected widget through the companion route", async () => {
  /** @type {{id: number, payload: any}[]} */
  const written = [];
  const wp = {
    getPageRaw: async () => documentWith([
      { widget_id: "aaa1111", shortcode: "[one]" },
      { widget_id: "bbb2222", shortcode: "[two]" },
    ]),
    updatePageMeta: async (/** @type {number} */ id, /** @type {any} */ payload) => {
      written.push({ id, payload });
      return {
        success: true,
        page_id: id,
        widget_id: payload.widgetId,
        previous_shortcode: "[two]",
        shortcode: payload.shortcode,
        save_strategy: "elementor_document_api",
      };
    },
  };
  const response = await wrap(definition("wp_elementor_update_shortcode_content"), { wp })({
    page_id: 12,
    new_content: "[two updated]",
    widget_id: "bbb2222",
  });
  assert.deepEqual(written, [{ id: 12, payload: { widgetId: "bbb2222", shortcode: "[two updated]" } }]);
  assert.match(response.content[0].text, /updated on #12/);
  assert.match(response.content[0].text, /Saved by elementor_document_api/);
});

test("elementor tools surface a missing companion route as a structured error", async () => {
  const { WpApiError } = await import("../../src/wp/errors.js");
  const wp = {
    getPageRaw: async () => {
      throw new WpApiError("Elementor document access needs the optional wp-mcp companion route.", {
        status: 501,
        code: "elementor_rest_unsupported",
        endpoint: "GET /wp-mcp/v1/elementor/document",
        suggestion: "Install the companion mu-plugin.",
      });
    },
  };
  const response = await wrap(definition("wp_elementor_get_shortcode_content"), { wp })({ page_id: 12 });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /elementor_rest_unsupported/);
  assert.match(response.content[0].text, /companion mu-plugin/);
});
