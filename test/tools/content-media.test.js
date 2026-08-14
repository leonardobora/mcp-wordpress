// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/content-media.js";
import { wrap } from "../../src/tools/_shared.js";

test("wp_upload_media dry-run does not read or transmit its source", async () => {
  const definition = tools.find((tool) => tool.name === "wp_upload_media");
  assert.ok(definition);
  const result = await wrap(definition, {
    wp: { request: async () => assert.fail("dry-run must not upload") },
  })({
    source: { path: "Z:/file-that-does-not-exist.jpg" },
    filename: "news.jpg",
    alt_text: "News photo",
    dry_run: true,
  });
  assert.match(result.content[0].text, /Upload news.jpg/);
  assert.match(result.content[0].text, /News photo/);
});
