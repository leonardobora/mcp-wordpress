// @ts-check

import { z } from "zod";
import {
  insertNearShortcodeAt,
  parseShortcodes,
  replaceShortcodeAt,
} from "../shortcode-utils.js";
import { resolveShortcode } from "../shortcodes/address.js";
import { DryRun, PositiveId, defineTools, ok } from "./_shared.js";
import { title } from "./_format.js";

export const tools = defineTools([
  {
    name: "wp_list_shortcodes",
    description:
      "Parse and list all shortcodes found in a page's content. Useful for understanding page structure.",
    capability: "edit_page",
    schema: {
      page_id: PositiveId.optional().describe("Page ID"),
      page_slug: z.string().min(1).optional().describe("Page slug"),
      filter_tag: z.string().optional().describe("Only list this shortcode tag"),
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { page_id, page_slug, filter_tag }) => {
      const page = page_id
        ? await wp.getPage(page_id)
        : page_slug
          ? await wp.getPageBySlug(page_slug)
          : null;
      if (!page) return ok("Page not found.");

      const raw = page.content?.raw ?? page.content?.rendered ?? "";
      const shortcodes = parseShortcodes(raw, filter_tag);
      if (!shortcodes.length) {
        return ok(
          `No shortcodes${filter_tag ? ` matching [${filter_tag}]` : ""} found in page "${title(page)}" (#${page.id}).`,
        );
      }
      const lines = shortcodes.map((shortcode, index) => {
        const attrs = Object.entries(shortcode.attrs)
          .map(([key, value]) => `  ${key}="${value}"`)
          .join("\n");
        return `### ${index + 1}. [${shortcode.tag}] @${shortcode.index}${shortcode.enclosing ? " enclosing" : shortcode.selfClosing ? " self-closing" : " standalone"}\n${attrs || "  (no attributes)"}\n`;
      });
      return ok(
        `# Shortcodes in "${title(page)}" (#${page.id})\n\nTotal: ${shortcodes.length}\n\n${lines.join("\n")}`,
      );
    },
  },
  {
    name: "wp_replace_shortcode",
    description:
      "Find a specific shortcode in a page and replace it with new content. Optionally match an attribute value.",
    capability: "edit_page",
    schema: {
      page_id: PositiveId.describe("Page ID"),
      tag: z.string().min(1).describe("Shortcode tag to find"),
      match_attr: z.string().optional().describe("Attribute used to disambiguate"),
      match_value: z.string().optional().describe("Required substring in the attribute"),
      occurrence: z.number().int().min(0).optional().describe("Zero-based occurrence after tag/attribute filtering"),
      new_shortcode: z.string().describe("Full replacement shortcode string"),
      ...DryRun,
    },
    handler: async (
      /** @type {any} */ { wp },
      /** @type {any} */ { page_id, tag, match_attr, match_value, occurrence, new_shortcode },
    ) => {
      const page = await wp.getPage(page_id);
      if (!page) return ok("Page not found.");
      const raw = page.content?.raw ?? "";
      const shortcodes = parseShortcodes(raw, tag);
      if (!shortcodes.length) {
        return ok(`No [${tag}] shortcode found in page #${page_id}.`);
      }
      const target = resolveShortcode(shortcodes, { match_attr, match_value, occurrence });
      const newContent = replaceShortcodeAt(raw, target, new_shortcode);
      return {
        summary: `Replace [${tag}] in page #${page_id}`,
        effects: [{
          verb: "POST",
          endpoint: `/pages/${page_id}`,
          body: { content: newContent },
          before: raw,
          after: newContent,
          diffKind: "text",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Replaced [${tag}] in "${title(updated)}" (#${updated.id}).\n\nOld:\n${target.raw}\n\nNew:\n${new_shortcode}`,
      };
    },
  },
  {
    name: "wp_insert_shortcode",
    description:
      "Insert new content before or after an existing shortcode in a page.",
    capability: "edit_page",
    schema: {
      page_id: PositiveId.describe("Page ID"),
      anchor_tag: z.string().min(1).describe("Anchor shortcode tag"),
      anchor_match_attr: z.string().optional().describe("Attribute used to disambiguate"),
      anchor_match_value: z.string().optional().describe("Required attribute substring"),
      occurrence: z.number().int().min(0).optional().describe("Zero-based occurrence after anchor filtering"),
      position: z.enum(["before", "after"]),
      new_content: z.string().describe("Shortcode or HTML to insert"),
      ...DryRun,
    },
    handler: async (
      /** @type {any} */ { wp },
      /** @type {any} */ {
        page_id,
        anchor_tag,
        anchor_match_attr,
        anchor_match_value,
        occurrence,
        position,
        new_content,
      },
    ) => {
      const page = await wp.getPage(page_id);
      if (!page) return ok("Page not found.");
      const raw = page.content?.raw ?? "";
      const shortcodes = parseShortcodes(raw, anchor_tag);
      if (!shortcodes.length) {
        return ok(`No [${anchor_tag}] shortcode found in page #${page_id}.`);
      }
      const anchor = resolveShortcode(shortcodes, {
        match_attr: anchor_match_attr,
        match_value: anchor_match_value,
        occurrence,
      });
      const newRaw = insertNearShortcodeAt(raw, anchor, new_content, position);
      return {
        summary: `Insert content ${position} [${anchor_tag}] in page #${page_id}`,
        effects: [{
          verb: "POST",
          endpoint: `/pages/${page_id}`,
          body: { content: newRaw },
          before: raw,
          after: newRaw,
          diffKind: "text",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Inserted content ${position} [${anchor_tag}] in "${title(updated)}" (#${updated.id}).`,
      };
    },
  },
]);
