// @ts-check

import { DryRun, PositiveId, defineTools, ok } from "./_shared.js";
import { WpApiError } from "../wp/errors.js";

export const tools = defineTools([
  {
    name: "wp_whoami",
    description:
      "Show the authenticated WordPress user and granted capabilities. Useful for diagnosing 403 errors.",
    capability: "authenticated WordPress user",
    schema: {},
    handler: async (/** @type {any} */ { wp }) => {
      const user = await wp.request("/users/me?context=edit");
      const capabilities = Object.entries(user.capabilities || {})
        .filter(([, granted]) => granted === true)
        .map(([name]) => name)
        .sort();
      return ok([
        `User: ${user.name} (@${user.slug})`,
        `ID: ${user.id}`,
        `Roles: ${(user.roles || []).join(", ") || "(none)"}`,
        "",
        `Capabilities (${capabilities.length}):`,
        capabilities.join(", ") || "(none reported)",
      ].join("\n"));
    },
  },
  {
    name: "wp_flush_cache",
    description:
      "Flush WordPress, Elementor, and page caches. Requires the optional cache helper mu-plugin.",
    capability: "edit_post for page_id; edit_pages otherwise",
    schema: {
      page_id: PositiveId.optional().describe("Specific page ID to clear"),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { page_id }) => {
      const index = await wp.getSiteInfo();
      if (!index?.routes?.[`/${wp.flushEndpoint}`]) {
        throw new WpApiError("The configured cache helper route is not installed on this WordPress site.", {
          status: 501,
          code: "wp_mcp_cache_endpoint_unavailable",
          endpoint: `POST /${wp.flushEndpoint}`,
          suggestion: "Install the optional wp-mcp companion/MU-plugin, then confirm the route appears in /wp-json/.",
        });
      }
      return {
        summary: page_id ? `Flush caches for page #${page_id}` : "Flush site caches",
        effects: [{
          verb: "POST",
          endpoint: `/${wp.flushEndpoint}`,
          root: true,
          body: page_id ? { page_id } : {},
          before: { cache: "populated" },
          after: { cache: "flushed" },
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [result]) =>
          `Cache flushed:\n${(result.actions || []).join("\n")}`,
      };
    },
  },
  {
    name: "wp_site_info",
    description: "Get basic WordPress site information.",
    schema: {},
    handler: async (/** @type {any} */ { wp }) => {
      const info = await wp.getSiteInfo();
      return ok([
        `Name: ${info.name}`,
        `Description: ${info.description}`,
        `URL: ${info.url}`,
        `Home: ${info.home}`,
        `Namespaces: ${(info.namespaces || []).join(", ")}`,
      ].join("\n"));
    },
  },
]);
