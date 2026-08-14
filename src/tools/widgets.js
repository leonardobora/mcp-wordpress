// @ts-check

import { z } from "zod";
import { buildAdBlock, inspectAdBlock } from "../blocks/ad.js";
import { WpApiError } from "../wp/errors.js";
import { WidgetsResource } from "../wp/resources/widgets.js";
import { DryRun, PositiveId, defineTools, ok } from "./_shared.js";

const WidgetId = z.string().min(1);
const SidebarId = z.string().min(1);
export const AdCreative = z.object({
  advertiser: z.string().min(1),
  slot_key: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  media_id: PositiveId,
  destination_url: z.string().url(),
  target: z.enum(["_self", "_blank"]).default("_blank"),
  loading: z.enum(["lazy", "eager"]).default("lazy"),
  full_width: z.boolean().default(false),
});
const CreativeFields = {
  block_content: z.string().min(1).optional(),
  ad_creative: AdCreative.optional(),
};

export const tools = defineTools([
  {
    name: "wp_list_sidebars",
    description: "List registered classic-theme sidebars and their ordered widget IDs.",
    capability: "edit_theme_options",
    schema: {},
    handler: async (/** @type {any} */ { wp }) => {
      const sidebars = await new WidgetsResource(wp).listSidebars();
      return ok(sidebars.length ? sidebars.map(formatSidebar).join("\n\n") : "No sidebars registered.");
    },
  },
  {
    name: "wp_list_widgets",
    description: "List widgets, optionally by sidebar, including structured advertisement inventory metadata.",
    capability: "edit_theme_options",
    schema: { sidebar: SidebarId.optional() },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { sidebar }) => {
      const widgets = await new WidgetsResource(wp).list(sidebar);
      return ok(widgets.length ? widgets.map(formatWidget).join("\n\n") : "No widgets found.");
    },
  },
  {
    name: "wp_get_widget",
    description: "Get a widget with rendered output, raw instance, sidebar, and advertisement metadata.",
    capability: "edit_theme_options",
    schema: { id: WidgetId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) =>
      ok(formatWidget(await new WidgetsResource(wp).get(id), true)),
  },
  {
    name: "wp_create_widget",
    description: "Create a block widget. Supply exactly one of block_content or structured ad_creative. Supports dry-run and automatic cache purge when available.",
    capability: "edit_theme_options",
    schema: { sidebar: SidebarId, ...CreativeFields, auto_purge: z.boolean().default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const prepared = await prepareCreative(wp, args, true);
      if (!prepared) throw new Error("Creative preparation unexpectedly returned empty content.");
      const cache = args.auto_purge ? await cacheAvailability(wp) : { available: false, state: "disabled" };
      return widgetPlan({
        wp,
        summary: `Create block widget in sidebar ${args.sidebar}`,
        endpoint: "/widgets",
        before: {},
        body: { id_base: "block", sidebar: args.sidebar, instance: { raw: { content: prepared.content } } },
        prepared,
        cache,
      });
    },
  },
  {
    name: "wp_update_widget",
    description: "Update widget content and/or move it to another sidebar. Supply at most one of block_content or ad_creative. Supports dry-run.",
    capability: "edit_theme_options",
    schema: { id: WidgetId, sidebar: SidebarId.optional(), ...CreativeFields, auto_purge: z.boolean().default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const resource = new WidgetsResource(wp);
      const current = await resource.get(args.id);
      const hasCreative = args.block_content !== undefined || args.ad_creative !== undefined;
      const prepared = hasCreative ? await prepareCreative(wp, args, false) : null;
      const body = {
        ...(args.sidebar !== undefined ? { sidebar: args.sidebar } : {}),
        ...(prepared ? { instance: { raw: { content: prepared.content } } } : {}),
      };
      if (!Object.keys(body).length) return ok("No widget fields supplied to update.");
      const cache = args.auto_purge && prepared ? await cacheAvailability(wp) : { available: false, state: "disabled" };
      return widgetPlan({
        wp,
        summary: `Update widget ${args.id}`,
        endpoint: `/widgets/${encodeURIComponent(args.id)}`,
        before: widgetSnapshot(current),
        body,
        prepared,
        cache,
      });
    },
  },
  {
    name: "wp_delete_widget",
    description: "Remove a widget. force:false moves it to wp_inactive_widgets; force:true permanently deletes it.",
    capability: "edit_theme_options",
    schema: { id: WidgetId, force: z.boolean().default(false), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id, force }) => {
      const current = await new WidgetsResource(wp).get(id);
      return {
        summary: force ? `Permanently delete widget ${id}` : `Move widget ${id} to inactive widgets`,
        effects: [{
          verb: "DELETE",
          endpoint: `/widgets/${encodeURIComponent(id)}?force=${force}`,
          before: widgetSnapshot(current),
          after: force ? { state: "deleted" } : { sidebar: "wp_inactive_widgets" },
          diffKind: "fields",
        }],
        success: () => force ? `Widget ${id} permanently deleted.` : `Widget ${id} moved to wp_inactive_widgets.`,
      };
    },
  },
  {
    name: "wp_move_widget",
    description: "Move and precisely order a widget in a sidebar. position is a zero-based final index.",
    capability: "edit_theme_options",
    schema: { id: WidgetId, sidebar: SidebarId, position: z.number().int().min(0), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const resource = new WidgetsResource(wp);
      const [widget, target] = await Promise.all([resource.get(args.id), resource.getSidebar(args.sidebar)]);
      const without = (target.widgets ?? []).filter((/** @type {string} */ id) => id !== args.id);
      if (args.position > without.length) {
        throw new WpApiError(`Position ${args.position} is outside sidebar ${args.sidebar} (${without.length + 1} possible positions).`, {
          status: 400,
          code: "wp_mcp_widget_position_out_of_range",
          endpoint: `POST /wp/v2/sidebars/${args.sidebar}`,
        });
      }
      const ordered = [...without];
      ordered.splice(args.position, 0, args.id);
      const effects = [];
      if (widget.sidebar !== args.sidebar) {
        effects.push({
          verb: "POST", endpoint: `/widgets/${encodeURIComponent(args.id)}`,
          body: { sidebar: args.sidebar }, before: { sidebar: widget.sidebar }, after: { sidebar: args.sidebar }, diffKind: "fields",
        });
      }
      effects.push({
        verb: "POST", endpoint: `/sidebars/${encodeURIComponent(args.sidebar)}`,
        body: { widgets: ordered }, before: { widgets: target.widgets ?? [] }, after: { widgets: ordered }, diffKind: "fields",
      });
      return {
        summary: `Move widget ${args.id} to ${args.sidebar} at position ${args.position}`,
        effects,
        success: () => `Widget ${args.id} is position ${args.position} in sidebar ${args.sidebar}.`,
      };
    },
  },
]);

/** @param {any} wp @param {any} args @param {boolean} required */
export async function prepareCreative(wp, args, required) {
  const supplied = Number(args.block_content !== undefined) + Number(args.ad_creative !== undefined);
  if (supplied > 1 || (required && supplied !== 1)) {
    throw new WpApiError("Supply exactly one of block_content or ad_creative.", { status: 400, code: "wp_mcp_invalid_widget_creative" });
  }
  if (!supplied) return null;
  if (args.block_content !== undefined) return { content: args.block_content, ad: null };
  const media = await wp.request(`/media/${args.ad_creative.media_id}?context=edit`);
  const width = media.media_details?.width;
  const height = media.media_details?.height;
  const content = buildAdBlock({
    advertiser: args.ad_creative.advertiser,
    slot_key: args.ad_creative.slot_key,
    media: { id: media.id, source_url: media.source_url, width, height, alt_text: media.alt_text },
    destination_url: args.ad_creative.destination_url,
    target: args.ad_creative.target,
    loading: args.ad_creative.loading,
    full_width: args.ad_creative.full_width,
  });
  return { content, ad: inspectAdBlock(content) };
}

/** @param {{wp:any,summary:string,endpoint:string,before:any,body:any,prepared:any,cache:any}} options */
function widgetPlan({ wp, summary, endpoint, before, body, prepared, cache }) {
  /** @type {any[]} */
  const effects = [{ verb: "POST", endpoint, body, before, after: body, diffKind: "fields" }];
  if (cache.available) {
    effects.push({
      verb: "POST", endpoint: `/${wp.flushEndpoint}`, root: true, body: {},
      before: { cache: "populated" }, after: { cache: "purged" }, diffKind: "fields",
    });
  }
  return {
    summary: `${summary}${cache.available ? " and purge cache" : ` — cache:${cache.state}`}`,
    effects,
    success: (/** @type {any[]} */ responses) => {
      const widget = responses[0];
      if (prepared) verifyPersistedCreative(widget, prepared);
      const cacheState = cache.available ? "purged" : cache.state;
      return [
        `Widget ${widget.id} saved in sidebar ${widget.sidebar}.`,
        prepared?.ad ? `Ad: ${prepared.ad.advertiser} | slot:${prepared.ad.slot_key} | media:${prepared.ad.media_id} | ${prepared.ad.destination_url}` : null,
        `Cache: ${cacheState}`,
        cacheState === "not_available" ? "WARNING: the cache helper route is unavailable; verify the public page before considering this ad delivered." : null,
      ].filter(Boolean).join("\n");
    },
  };
}

/** @param {any} widget @param {any} prepared */
function verifyPersistedCreative(widget, prepared) {
  const persisted = widget?.instance?.raw?.content;
  if (persisted !== prepared.content) {
    throw new WpApiError("WordPress returned success but the widget creative did not round-trip exactly.", {
      status: 500,
      code: "wp_mcp_widget_verification_failed",
      endpoint: `POST /wp/v2/widgets/${widget?.id ?? "unknown"}`,
      suggestion: "Read the widget and inspect its raw instance before exposing it publicly.",
    });
  }
}

/** @param {any} wp */
export async function cacheAvailability(wp) {
  try {
    const index = await wp.getSiteInfo();
    return index?.routes?.[`/${wp.flushEndpoint}`]
      ? { available: true, state: "available" }
      : { available: false, state: "not_available" };
  } catch {
    return { available: false, state: "failed" };
  }
}

/** @param {any} sidebar */
function formatSidebar(sidebar) {
  return `${sidebar.id}  ${sidebar.name}  status:${sidebar.status}\n  Widgets: ${(sidebar.widgets ?? []).join(", ") || "(none)"}`;
}

/** @param {any} widget @param {boolean} [verbose] */
function formatWidget(widget, verbose = false) {
  const content = widget.instance?.raw?.content ?? "";
  const ad = inspectAdBlock(content);
  return [
    `${widget.id}  type:${widget.id_base}  sidebar:${widget.sidebar}`,
    ad ? `  Ad: ${ad.advertiser} | slot:${ad.slot_key} | media:${ad.media_id} | ${ad.destination_url}` : null,
    verbose ? `  Raw instance: ${JSON.stringify(widget.instance?.raw ?? {})}` : null,
    verbose ? `  Rendered: ${widget.rendered || "(empty)"}` : null,
  ].filter(Boolean).join("\n");
}

/** @param {any} widget */
function widgetSnapshot(widget) {
  return { id: widget.id, sidebar: widget.sidebar, instance: widget.instance?.raw ?? null };
}
