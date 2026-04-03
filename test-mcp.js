#!/usr/bin/env node

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["src/server.js"],
  env: {
    ...process.env,
    WP_SITE_URL: process.env.WP_SITE_URL || "https://your-site.com",
    WP_USERNAME: process.env.WP_USERNAME || "admin",
    WP_APP_PASSWORD: process.env.WP_APP_PASSWORD || "xxxx xxxx xxxx xxxx xxxx xxxx",
  },
});

const client = new Client({ name: "test-client", version: "1.0.0" });

try {
  await client.connect(transport);
  console.log("✓ Connected to MCP server!\n");

  const { tools } = await client.listTools();
  console.log(`✓ Tools available (${tools.length}):`);
  tools.forEach((t) => console.log(`  - ${t.name}`));

  // Test wp_site_info
  console.log("\n--- Testing wp_site_info ---");
  const info = await client.callTool({ name: "wp_site_info", arguments: {} });
  console.log(info.content[0].text);

  // Test wp_list_pages
  console.log("\n--- Testing wp_list_pages ---");
  const pages = await client.callTool({ name: "wp_list_pages", arguments: {} });
  console.log(pages.content[0].text);

  console.log("\n✓ All tests passed!");
  await client.close();
  process.exit(0);
} catch (e) {
  console.error("✗ Error:", e.message);
  process.exit(1);
}
