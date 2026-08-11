// @ts-check

import { z } from "zod";
import { WpApiError } from "../wp/errors.js";
import { DryRun, PositiveId, defineTools, ok, pickDefined } from "./_shared.js";

const settingFields = [
  "title", "description", "email", "timezone", "date_format", "time_format",
  "start_of_week", "language", "use_smilies", "default_category",
  "default_post_format", "posts_per_page", "show_on_front", "page_on_front",
  "page_for_posts", "default_ping_status", "default_comment_status", "site_logo", "site_icon",
];
const settingsShape = {
  title: z.string().optional(), description: z.string().optional(), email: z.string().email().optional(),
  timezone: z.string().optional(), date_format: z.string().optional(), time_format: z.string().optional(),
  start_of_week: z.number().int().min(0).max(6).optional(), language: z.string().optional(), use_smilies: z.boolean().optional(),
  default_category: PositiveId.optional(), default_post_format: z.string().optional(), posts_per_page: PositiveId.optional(),
  show_on_front: z.enum(["posts", "page"]).optional(), page_on_front: z.number().int().min(0).optional(), page_for_posts: z.number().int().min(0).optional(),
  default_ping_status: z.enum(["open", "closed"]).optional(), default_comment_status: z.enum(["open", "closed"]).optional(),
  site_logo: z.number().int().min(0).optional(), site_icon: z.number().int().min(0).optional(),
};

export const tools = defineTools([
  {
    name: "wp_get_settings", description: "Read WordPress site settings, including static-front-page configuration.", capability: "manage_options", schema: {},
    handler: async (/** @type {any} */ { wp }) => ok(formatSettings(await wp.request("/settings"))),
  },
  {
    name: "wp_update_settings", description: "Update WordPress settings. Changing the front page is site-wide and supports dry-run.", capability: "manage_options",
    schema: { ...settingsShape, ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const current = await wp.request("/settings");
      const body = pickDefined(args, settingFields);
      if (!Object.keys(body).length) return ok("No settings supplied to update.");
      const next = { ...current, ...body };
      if (next.show_on_front === "page" && (!Number.isInteger(next.page_on_front) || next.page_on_front <= 0)) {
        throw new WpApiError("show_on_front:'page' requires a positive page_on_front ID.", { status: 400, code: "wp_mcp_front_page_required", endpoint: "POST /wp/v2/settings" });
      }
      if (next.page_on_front > 0 && next.page_on_front === next.page_for_posts) {
        throw new WpApiError("page_on_front and page_for_posts must be different pages.", { status: 400, code: "wp_mcp_front_posts_page_conflict", endpoint: "POST /wp/v2/settings" });
      }
      return {
        summary: body.show_on_front !== undefined || body.page_on_front !== undefined
          ? "Change the site-wide front-page configuration"
          : "Update WordPress site settings",
        effects: [{ verb: "POST", endpoint: "/settings", body, before: pick(current, Object.keys(body)), after: body, diffKind: "fields" }],
        success: (/** @type {any[]} */ [updated]) => `Settings updated.\n${formatSettings(updated)}`,
      };
    },
  },
  {
    name: "wp_set_blocksy_page_layout",
    description: "Set a Blocksy page to a right sidebar, left sidebar, or no sidebar through the optional companion. Reads the current protected page option and supports dry-run.",
    capability: "edit_post for page_id",
    schema: { page_id: PositiveId, sidebar: z.enum(["right", "left", "none"]), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { page_id, sidebar }) => {
      const endpoint = "/wp-mcp/v1/blocksy/page-layout";
      const index = await wp.getSiteInfo();
      if (!index?.routes?.[endpoint]) {
        throw new WpApiError("The Blocksy page-layout companion route is not installed.", {
          status: 501, code: "wp_mcp_blocksy_layout_unavailable", endpoint: `POST ${endpoint}`,
          suggestion: "Install the optional MCP WordPress Companion MU-plugin.",
        });
      }
      const current = await wp.request(`${endpoint}?page_id=${page_id}`, { root: true });
      return {
        summary: `Set Blocksy page #${page_id} sidebar to ${sidebar}`,
        effects: [{
          verb: "POST", endpoint, root: true, body: { page_id, sidebar },
          before: { sidebar: current.sidebar, page_structure_type: current.page_structure_type },
          after: { sidebar }, diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [updated]) => {
          if (updated?.sidebar !== sidebar) throw new Error("Blocksy page layout did not persist the requested sidebar.");
          return `Blocksy page #${page_id} now uses the ${sidebar} sidebar layout.`;
        },
      };
    },
  },
]);

/** @param {any} settings */
function formatSettings(settings) {
  return [
    `Title: ${settings.title}`, `Tagline: ${settings.description}`, `Timezone: ${settings.timezone}`,
    `Posts per page: ${settings.posts_per_page}`, `Front: ${settings.show_on_front}`,
    `Page on front: ${settings.page_on_front}`, `Page for posts: ${settings.page_for_posts}`,
    `Site logo: ${settings.site_logo || "(none)"}`, `Site icon: ${settings.site_icon || "(none)"}`,
  ].join("\n");
}
/** @param {any} source @param {string[]} fields */
function pick(source, fields) { return Object.fromEntries(fields.map((field) => [field, source[field]])); }
