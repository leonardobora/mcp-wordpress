// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/site.js";
import { wrap } from "../../src/tools/_shared.js";

test("cache flush detects a missing helper route before attempting a write", async () => {
  const definition = tools.find((tool) => tool.name === "wp_flush_cache");
  assert.ok(definition);
  let writes = 0;
  const wp = {
    flushEndpoint: "wp-mcp/v1/flush-cache",
    async getSiteInfo() { return { routes: {} }; },
    async request() { writes += 1; },
  };
  const result = await wrap(definition, { wp })({ dry_run: false });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /wp_mcp_cache_endpoint_unavailable/);
  assert.equal(writes, 0);
});
