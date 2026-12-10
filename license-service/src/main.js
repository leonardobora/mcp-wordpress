#!/usr/bin/env node
// @ts-check
/**
 * Entry point. Everything is env-driven so the service can be dropped into a
 * systemd unit, a container or a free-tier runtime without code changes:
 *
 *   MWP_LICENSE_PORT           default 8787
 *   MWP_LICENSE_HOST           default 127.0.0.1
 *   MWP_LICENSE_DATA           default ./data/licenses.json
 *   MWP_STRIPE_WEBHOOK_SECRET  whsec_... (Stripe endpoint signing secret)
 *   MWP_WEBHOOK_SECRET         shared HMAC for /v1/webhook/generic
 *   MWP_ADMIN_TOKEN            bearer for /v1/license/issue and /revoke
 */

import { createLicenseApp } from "./app.js";

const port = Number(process.env.MWP_LICENSE_PORT ?? 8787);
const host = process.env.MWP_LICENSE_HOST ?? "127.0.0.1";
const storePath = process.env.MWP_LICENSE_DATA ?? "./data/licenses.json";

const { server, counters } = createLicenseApp({
  storePath,
  stripeWebhookSecret: process.env.MWP_STRIPE_WEBHOOK_SECRET ?? "",
  webhookSecret: process.env.MWP_WEBHOOK_SECRET ?? "",
  adminToken: process.env.MWP_ADMIN_TOKEN ?? "",
  version: "0.1.0",
  onRequest: (route) => {
    if (!process.env.MWP_LICENSE_LOG) return;
    console.error(JSON.stringify({ at: new Date().toISOString(), route }));
  },
});

server.listen(port, host, () => {
  console.error(
    JSON.stringify({
      event: "listening",
      host,
      port,
      storePath,
      stripe: Boolean(process.env.MWP_STRIPE_WEBHOOK_SECRET),
      generic: Boolean(process.env.MWP_WEBHOOK_SECRET),
      admin: Boolean(process.env.MWP_ADMIN_TOKEN),
    }),
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    console.error(JSON.stringify({ event: "shutdown", signal, counters }));
    server.close(() => process.exit(0));
  });
}
