#!/usr/bin/env node
// @ts-check

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAll } from "./registry.js";
import { WPClient } from "./wp-client.js";
import { describeLicense, licenseHealth } from "./license/guard.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const { WP_SITE_URL, WP_USERNAME, WP_APP_PASSWORD, WP_FLUSH_ENDPOINT } =
  process.env;

if (!WP_SITE_URL || !WP_USERNAME || !WP_APP_PASSWORD) {
  console.error(
    "Missing env vars. Required: WP_SITE_URL, WP_USERNAME, WP_APP_PASSWORD",
  );
  process.exit(1);
}

const wp = new WPClient({
  siteUrl: WP_SITE_URL,
  username: WP_USERNAME,
  appPassword: WP_APP_PASSWORD,
  flushEndpoint: WP_FLUSH_ENDPOINT || "wp-mcp/v1/flush-cache",
});

const server = new McpServer({ name: "mcp-wordpress", version });
registerAll(server, { wp });

async function main() {
  // Verify once at startup so the stderr log tells a human immediately why tool
  // calls are being refused. A failed check does not exit: the process stays up
  // and every tool call returns the readable license error instead.
  const health = await licenseHealth();
  console.error(describeLicense(health));
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error("MCP WordPress server error:", error);
  process.exit(1);
});
