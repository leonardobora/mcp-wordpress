#!/usr/bin/env node
// @ts-check

import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["src/server.js"],
  env: {
    ...process.env,
    WP_SITE_URL: "https://offline-smoke.invalid",
    WP_USERNAME: "smoke",
    WP_APP_PASSWORD: "smoke-only",
    // The smoke test exercises tool registration and error shaping offline, so
    // the entitlement gate is off for this spawned server only.
    WP_MCP_LICENSE_ENFORCE: "0",
  },
});

const client = new Client({ name: "test-client", version: "1.0.0" });

try {
  await client.connect(transport);
  const result = await client.listTools();
  assert.equal(result.tools.length, 80);
  for (const tool of result.tools) {
    assert.ok(tool.name, "Every tool must have a name");
    assert.ok(tool.description, `${tool.name} must have a description`);
    assert.equal(tool.inputSchema.type, "object", `${tool.name} must have an object schema`);
    assert.ok(tool.inputSchema.properties, `${tool.name} must expose schema properties`);
  }
  const elementor = await client.callTool({
    name: "wp_elementor_get_shortcode_content",
    arguments: { page_id: 1 },
  });
  assert.equal(elementor.isError, true);
  assert.match(String(elementor.content[0].text), /elementor_rest_unsupported/);
  assert.match(String(elementor.content[0].text), /Needs/);
  console.log(
    `Smoke test passed: ${result.tools.length} tools have descriptions and schemas; wrapped errors are structured.`,
  );
} finally {
  await client.close();
}
