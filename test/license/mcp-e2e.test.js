// @ts-check
/**
 * End-to-end proof that the entitlement is enforced *inside the MCP server*:
 * the server is spawned as a real child process and driven over the MCP stdio
 * protocol, exactly like Claude Code does.
 *
 * Covered here:
 *   - no licence  -> tool result isError with a readable LICENSE_MISSING message
 *   - valid key   -> the tool actually reaches WordPress
 *   - cache       -> a second server process does not touch the endpoint (24h)
 *   - invalid / expired keys -> distinct, readable failures
 *   - WP_MCP_LICENSE_ENFORCE=0 -> unlicensed mode still works
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { startLicenseService, startStubWordPress } from "./helpers.js";

const SERVER = join(import.meta.dirname, "..", "..", "src", "server.js");
const VALIDATE = "POST /v1/license/validate";

/**
 * @param {{env: Record<string, string>}} options
 * @returns {Promise<{callTool: (name: string, args?: any) => Promise<any>, stderr: () => string, close: () => Promise<void>}>}
 */
async function spawnMcp({ env }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env,
    stderr: "pipe",
  });
  let stderrText = "";
  transport.stderr?.on("data", (chunk) => {
    stderrText += String(chunk);
  });
  const client = new Client({ name: "mwp-license-e2e", version: "0.0.0" });
  await client.connect(transport);
  return {
    callTool: (name, args = {}) => client.callTool({ name, arguments: args }),
    stderr: () => stderrText,
    close: async () => {
      await client.close();
    },
  };
}

/** @param {string} wpUrl @param {string} url @param {string} cache @param {Record<string, string>} [extra] */
function baseEnv(wpUrl, url, cache, extra = {}) {
  return {
    WP_SITE_URL: wpUrl,
    WP_USERNAME: "claude",
    WP_APP_PASSWORD: "abcd efgh ijkl mnop",
    WP_MCP_LICENSE_API: url,
    WP_MCP_LICENSE_CACHE: cache,
    WP_MCP_LICENSE_TIMEOUT_MS: "2000",
    // Enforcement is opt-in since 1.4.1, so every licence test states it
    // explicitly instead of inheriting a default that can flip under it.
    WP_MCP_LICENSE_ENFORCE: "1",
    ...extra,
  };
}

/** @param {string} url @param {any} body */
async function issue(url, body) {
  const response = await fetch(`${url}/v1/license/issue`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer admin_test" },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  assert.equal(json.ok, true, `issue failed: ${JSON.stringify(json)}`);
  return /** @type {string} */ (json.key);
}

test("MCP tool call without a license fails with a readable message", async (t) => {
  const service = await startLicenseService();
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await service.stop();
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });

  const mcp = await spawnMcp({ env: baseEnv(wp.url, service.url, cache) });
  t.after(() => mcp.close());

  const result = await mcp.callTool("wp_whoami");
  assert.equal(result.isError, true, "unlicensed call must be an error result");
  const text = result.content?.[0]?.text ?? "";
  assert.match(text, /License check failed — tool call blocked/);
  assert.match(text, /LICENSE_MISSING/);
  assert.match(text, /WP_MCP_LICENSE_KEY/);
  assert.equal(wp.requests.length, 0, "no WordPress traffic without a license");
  assert.match(mcp.stderr(), /LICENSE_MISSING/, "startup log must explain the block");
});

test("MCP tool call with a valid license reaches WordPress and is cached across processes", async (t) => {
  const service = await startLicenseService();
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await service.stop();
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });
  const key = await issue(service.url, { duration_days: 365, email: "buyer@example.com" });

  const first = await spawnMcp({ env: baseEnv(wp.url, service.url, cache, { WP_MCP_LICENSE_KEY: key }) });
  const result = await first.callTool("wp_whoami");
  assert.notEqual(result.isError, true, `unexpected error: ${result.content?.[0]?.text}`);
  assert.match(result.content?.[0]?.text ?? "", /User: Test Admin \(@test\)/);
  assert.equal(service.countRoute(VALIDATE), 1, "first process validates online");
  assert.match(first.stderr(), /license: active \(network\)/);
  await first.close();

  // Second process, same cache dir: no second round trip.
  const second = await spawnMcp({ env: baseEnv(wp.url, service.url, cache, { WP_MCP_LICENSE_KEY: key }) });
  const again = await second.callTool("wp_whoami");
  assert.notEqual(again.isError, true);
  assert.equal(service.countRoute(VALIDATE), 1, "second process must be served from the 24h cache");
  assert.match(second.stderr(), /license: active \(cache\)/);
  await second.close();
});

test("MCP tool call with an invalid license fails with LICENSE_INVALID", async (t) => {
  const service = await startLicenseService();
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await service.stop();
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });

  const mcp = await spawnMcp({
    env: baseEnv(wp.url, service.url, cache, { WP_MCP_LICENSE_KEY: "MWP-2222-3333-4444-5555" }),
  });
  t.after(() => mcp.close());

  const result = await mcp.callTool("wp_whoami");
  assert.equal(result.isError, true);
  assert.match(result.content?.[0]?.text ?? "", /LICENSE_INVALID/);
  assert.equal(wp.requests.length, 0);
});

test("MCP tool call with an expired license fails with LICENSE_EXPIRED", async (t) => {
  const service = await startLicenseService();
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await service.stop();
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });
  const key = await issue(service.url, { duration_days: -1 });

  const mcp = await spawnMcp({ env: baseEnv(wp.url, service.url, cache, { WP_MCP_LICENSE_KEY: key }) });
  t.after(() => mcp.close());

  const result = await mcp.callTool("wp_whoami");
  assert.equal(result.isError, true);
  assert.match(result.content?.[0]?.text ?? "", /LICENSE_EXPIRED/);
  assert.match(result.content?.[0]?.text ?? "", /Renew at/);
});

test("license service down with a warm cache keeps working (offline grace)", async (t) => {
  const service = await startLicenseService();
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });
  const key = await issue(service.url, { duration_days: 365 });
  const endpoint = service.url;

  const warm = await spawnMcp({ env: baseEnv(wp.url, endpoint, cache, { WP_MCP_LICENSE_KEY: key }) });
  await warm.callTool("wp_whoami");
  await warm.close();
  await service.stop();

  // Cache is fresh (just written), so the second process would not even call out;
  // force a stale cache by back-dating the stored check to 30h ago.
  const { readCache, writeCache } = await import("../../src/license/cache.js");
  const records = readCache(cache).records;
  for (const record of Object.values(records)) {
    record.checked_at -= 30 * 3_600_000;
  }
  writeCache(cache, records);

  const offline = await spawnMcp({ env: baseEnv(wp.url, endpoint, cache, { WP_MCP_LICENSE_KEY: key }) });
  const result = await offline.callTool("wp_whoami");
  assert.notEqual(result.isError, true, `grace must allow the call: ${result.content?.[0]?.text}`);
  assert.match(offline.stderr(), /license: grace \(grace\)/);
  await offline.close();
});

test("WP_MCP_LICENSE_ENFORCE=0 keeps unlicensed mode working", async (t) => {
  const wp = await startStubWordPress();
  const cache = mkdtempSync(join(tmpdir(), "mwp-mcp-cache-"));
  t.after(async () => {
    await wp.stop();
    rmSync(cache, { recursive: true, force: true });
  });

  const mcp = await spawnMcp({
    env: baseEnv(wp.url, "http://127.0.0.1:1", cache, { WP_MCP_LICENSE_ENFORCE: "0" }),
  });
  t.after(() => mcp.close());

  const result = await mcp.callTool("wp_whoami");
  assert.notEqual(result.isError, true, `unexpected error: ${result.content?.[0]?.text}`);
  assert.match(result.content?.[0]?.text ?? "", /User: Test Admin/);
  assert.match(mcp.stderr(), /license: disabled/);
});
