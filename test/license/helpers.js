// @ts-check
/**
 * Test harness for the entitlement tests: a real license service on an ephemeral
 * port, a stub WordPress site, and a temp cache directory per test.
 *
 * Everything is real HTTP (no fetch mocking) so the cache and grace behaviour is
 * measured on the wire, not asserted from a stub's opinion.
 */

import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLicenseApp } from "../../license-service/src/app.js";

/** @param {import("node:http").Server} server */
export function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

/** @param {import("node:http").Server} server */
export function close(server) {
  return new Promise((resolve) => server.close(() => resolve(undefined)));
}

/**
 * @param {{stripeWebhookSecret?: string, webhookSecret?: string, adminToken?: string, storePath?: string, now?: () => number}} [opts]
 */
export async function startLicenseService(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mwp-license-"));
  /** @type {string[]} */
  const calls = [];
  const app = createLicenseApp({
    storePath: opts.storePath ?? join(dir, "licenses.json"),
    stripeWebhookSecret: opts.stripeWebhookSecret ?? "whsec_test",
    webhookSecret: opts.webhookSecret ?? "shared_test",
    adminToken: opts.adminToken ?? "admin_test",
    now: opts.now,
    onRequest: (route) => calls.push(route),
  });
  const url = await listen(app.server);
  return {
    url,
    dir,
    store: app.store,
    counters: app.counters,
    calls,
    /** @param {string} route */
    countRoute: (route) => calls.filter((entry) => entry === route).length,
    async stop() {
      await close(app.server);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Stub WordPress REST surface: just enough for wp_whoami. */
export async function startStubWordPress() {
  /** @type {{method?: string, url?: string, auth?: string}[]} */
  const requests = [];
  const server = createServer((/** @type {import("node:http").IncomingMessage} */ req, /** @type {import("node:http").ServerResponse} */ res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    if (req.url?.startsWith("/wp-json/wp/v2/users/me")) {
      const payload = JSON.stringify({
        id: 7,
        name: "Test Admin",
        slug: "test",
        roles: ["administrator"],
        capabilities: { edit_posts: true, manage_options: true },
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "rest_no_route", message: "no route" }));
  });
  const url = await listen(server);
  return { url, requests, stop: () => close(server) };
}
