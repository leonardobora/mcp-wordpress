// @ts-check

import { z } from "zod";
import { WpApiError } from "../wp/errors.js";
import { DryRun, PositiveId, defineTools, ok } from "./_shared.js";

export const tools = defineTools([
  {
    name: "wp_elementor_get_shortcode_content",
    description:
      "Read an Elementor document through the optional companion route and list its shortcode widgets. Requires the wp-mcp companion mu-plugin (>= 1.2.0): core REST cannot read protected _elementor_data.",
    capability: "edit_post plus the companion wp-mcp/v1/elementor/document route",
    schema: {
      page_id: PositiveId.describe("Page or post ID built with Elementor"),
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { page_id }) => {
      const document = await wp.getPageRaw(page_id);
      const widgets = document?.shortcode_widgets ?? [];
      const header = [
        `# Elementor document — ${document?.post_type ?? "post"} #${document?.page_id ?? page_id}`,
        `Built with Elementor: ${document?.built_with_elementor ? "yes" : "no"}`,
        `Elementor version: ${document?.elementor_version || "(not recorded)"}`,
        `Elements: ${document?.element_count ?? 0}`,
        `Shortcode widgets: ${widgets.length}`,
      ].join("\n");
      if (!widgets.length) {
        return ok(`${header}\n\nNo shortcode widgets in this document.`);
      }
      const sections = widgets.map(
        (/** @type {any} */ widget, /** @type {number} */ index) =>
          `### ${index + 1}. widget_id ${widget.widget_id}\n${widget.shortcode || "(empty shortcode)"}`,
      );
      return ok(`${header}\n\n${sections.join("\n\n")}`);
    },
  },
  {
    name: "wp_elementor_update_shortcode_content",
    description:
      "Replace the shortcode of one shortcode widget inside an Elementor document through the optional companion route. Refuses to guess when the document holds several shortcode widgets — pass widget_id from wp_elementor_get_shortcode_content.",
    capability: "edit_post plus the companion wp-mcp/v1/elementor/document route",
    schema: {
      page_id: PositiveId.describe("Page or post ID built with Elementor"),
      new_content: z.string().min(1).describe("Full replacement shortcode string"),
      widget_id: z
        .string()
        .min(1)
        .optional()
        .describe("Target shortcode widget id; required when the document has more than one"),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const document = await wp.getPageRaw(args.page_id);
      const widgets = document?.shortcode_widgets ?? [];
      if (!widgets.length) {
        throw new WpApiError(
          `The Elementor document of #${args.page_id} has no shortcode widget to update.`,
          {
            status: 409,
            code: "elementor_no_shortcode_widget",
            endpoint: `GET /wp-mcp/v1/elementor/document?page_id=${args.page_id}`,
            suggestion:
              "Add a Shortcode widget in Elementor first, or use wp_update_page_content for classic content.",
          },
        );
      }

      const known = widgets.map((/** @type {any} */ widget) => widget.widget_id).join(", ");
      let target;
      if (args.widget_id) {
        target = widgets.find((/** @type {any} */ widget) => widget.widget_id === args.widget_id);
        if (!target) {
          throw new WpApiError(
            `No shortcode widget with id ${args.widget_id} exists in this document.`,
            {
              status: 404,
              code: "elementor_widget_not_found",
              endpoint: `GET /wp-mcp/v1/elementor/document?page_id=${args.page_id}`,
              suggestion: `Known widget ids: ${known}`,
            },
          );
        }
      } else if (widgets.length === 1) {
        target = widgets[0];
      } else {
        throw new WpApiError(
          `This document has ${widgets.length} shortcode widgets; refusing to guess which one to rewrite.`,
          {
            status: 409,
            code: "elementor_ambiguous_widget",
            endpoint: "POST /wp-mcp/v1/elementor/document",
            suggestion: `Pass widget_id: ${known}`,
          },
        );
      }

      const widgetId = target.widget_id;
      const previous = target.shortcode;
      return {
        summary: `Replace shortcode widget ${widgetId} in Elementor document #${args.page_id}`,
        effects: [{
          verb: "POST",
          endpoint: "/wp-mcp/v1/elementor/document",
          root: true,
          body: { page_id: args.page_id, widget_id: widgetId, shortcode: args.new_content },
          before: { widget_id: widgetId, shortcode: previous },
          after: { widget_id: widgetId, shortcode: args.new_content },
          diffKind: "fields",
          execute: async (/** @type {any} */ { wp: client }) =>
            client.updatePageMeta(args.page_id, { widgetId, shortcode: args.new_content }),
        }],
        success: (/** @type {any[]} */ responses) => {
          const result = responses[0] ?? {};
          return [
            `Shortcode widget ${result.widget_id ?? widgetId} updated on #${args.page_id}.`,
            `  Previous ${previous || "(empty)"}`,
            `  Now      ${result.shortcode ?? args.new_content}`,
            `  Saved by ${result.save_strategy ?? "companion route"}`,
          ].join("\n");
        },
      };
    },
  },
]);
