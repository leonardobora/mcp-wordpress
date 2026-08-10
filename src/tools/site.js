// @ts-check

import { DryRun, PositiveId, defineTools, ok } from "./_shared.js";

export const tools = defineTools([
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
