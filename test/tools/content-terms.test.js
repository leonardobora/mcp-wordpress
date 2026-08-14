// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/content-terms.js";
import { wrap } from "../../src/tools/_shared.js";

test("wp_ensure_category returns an existing exact match without writing", async () => {
  const definition = tools.find((tool) => tool.name === "wp_ensure_category");
  assert.ok(definition);
  let writes = 0;
  const result = await wrap(definition, {
    wp: {
      requestPaged: async () => ({
        items: [{ id: 7, name: "Local News", slug: "local-news", parent: 0 }],
        total: 1,
        totalPages: 1,
        page: 1,
        perPage: 100,
      }),
      request: async () => { writes += 1; },
    },
  })({ name: "Local News", dry_run: false });
  assert.equal(writes, 0);
  assert.match(result.content[0].text, /already exists: #7/);
});

test("wp_ensure_tag dry-run previews creation when absent", async () => {
  const definition = tools.find((tool) => tool.name === "wp_ensure_tag");
  assert.ok(definition);
  const result = await wrap(definition, {
    wp: {
      requestPaged: async () => ({ items: [], total: 0, totalPages: 0, page: 1, perPage: 100 }),
      request: async () => assert.fail("dry-run must not create"),
    },
  })({ name: "Economy", slug: "economy", dry_run: true });
  assert.match(result.content[0].text, /Create tag "Economy"/);
  assert.match(result.content[0].text, /\| slug \| — \| economy \|/);
});
