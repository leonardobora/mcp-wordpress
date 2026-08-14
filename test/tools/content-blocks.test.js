// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/content-blocks.js";
import { wrap } from "../../src/tools/_shared.js";

test("Content Block inventory exposes slug and never offers orphan creation", async () => {
  assert.equal(tools.some((tool) => tool.name === "wp_create_content_block"), false);
  const wp = contentBlockWpStub();
  const result = await findTool("wp_list_content_blocks").handler({ wp }, {
    page: 1, per_page: 20,
  });
  assert.match(result.content[0].text, /#3264\s+slug:hook-dynamic_sidebar/);
});

test("Content Block ad update verifies REST persistence and warns that public positioning is unproven", async () => {
  const wp = contentBlockWpStub();
  const result = await wrap(findTool("wp_update_content_block"), { wp })({
    ref: 3264,
    ad_creative: {
      advertiser: "Padaria Central", slot_key: "hook_sidebar_1", media_id: 91,
      destination_url: "https://padaria.example/oferta", target: "_blank", loading: "lazy",
    },
    auto_purge: true,
    dry_run: false,
  });
  assert.equal(wp.writes, 1);
  assert.match(result.content[0].text, /saved and verified through REST/);
  assert.match(result.content[0].text, /Positioning\/rendering is not proven/);
  assert.match(result.content[0].text, /Cache: not_available/);
});

/** @param {string} name */
function findTool(name) {
  const definition = tools.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

function contentBlockWpStub() {
  return {
    flushEndpoint: "wp-mcp/v1/flush-cache",
    writes: 0,
    async getSiteInfo() { return { routes: {} }; },
    /** @param {string} path @param {any} [options] */
    async request(path, options = {}) {
      if (path === "/ct_content_block/3264?context=edit") {
        return { id: 3264, slug: "hook-dynamic_sidebar", status: "publish", modified_gmt: "2026-08-11T00:00:00", title: { raw: "Hook" }, content: { raw: "" } };
      }
      if (path === "/media/91?context=edit") {
        return { id: 91, source_url: "https://example.com/ad.jpg", alt_text: "Oferta da Padaria Central", media_details: { width: 1200, height: 300 } };
      }
      if (path === "/ct_content_block/3264" && options.method === "POST") {
        this.writes += 1;
        const body = JSON.parse(options.body);
        return { id: 3264, slug: "hook-dynamic_sidebar", content: { raw: body.content } };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
    async requestPaged() {
      return {
        items: [{ id: 3264, slug: "hook-dynamic_sidebar", status: "publish", modified_gmt: "2026-08-11T00:00:00", title: { raw: "Hook" }, content: { raw: "" } }],
        total: 1, totalPages: 1, page: 1, perPage: 20,
      };
    },
  };
}
