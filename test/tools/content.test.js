// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/content.js";
import { wrap } from "../../src/tools/_shared.js";

test("wp_update_page_content dry-run reads current state but performs no write", async () => {
  const definition = tools.find((tool) => tool.name === "wp_update_page_content");
  assert.ok(definition);
  let writes = 0;
  const wp = {
    getPage: async () => ({
      id: 7,
      title: { raw: "Home" },
      content: { raw: "old content" },
    }),
    request: async () => {
      writes += 1;
      return {};
    },
  };
  const result = await wrap(definition, { wp })({
    id: 7,
    content: "new content",
    dry_run: true,
  });
  assert.equal(writes, 0);
  assert.match(result.content[0].text, /Replace the full content of page #7/);
  assert.match(result.content[0].text, /-old content/);
  assert.match(result.content[0].text, /\+new content/);
});
