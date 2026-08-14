// @ts-check

import { z } from "zod";
import { inspectAdBlock } from "../blocks/ad.js";
import { WpApiError } from "../wp/errors.js";
import { ContentBlocksResource } from "../wp/resources/content-blocks.js";
import { DryRun, Paging, PostRef, PostStatus, defineTools, ok } from "./_shared.js";
import { formatPagination } from "./_format.js";
import { AdCreative, cacheAvailability, prepareCreative } from "./widgets.js";

export const tools = defineTools([
  {
    name: "wp_list_content_blocks",
    description: "List existing Blocksy Content Blocks, including slug/hook clues and structured advertisement inventory. Does not create positioning slots.",
    capability: "edit_posts; Blocksy may require edit_theme_options",
    schema: {
      search: z.string().optional(),
      status: PostStatus.optional(),
      ...Paging,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const result = await new ContentBlocksResource(wp).list({
        search: args.search, status: args.status, page: args.page, perPage: args.per_page,
      });
      const lines = result.items.map(formatContentBlock);
      return ok(`${lines.join("\n\n") || "No Content Blocks found."}\n\n${formatPagination(result)}`);
    },
  },
  {
    name: "wp_get_content_block",
    description: "Get one existing Blocksy Content Block by ID or slug with raw content and ad inventory metadata.",
    capability: "edit_post",
    schema: { ref: PostRef },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { ref }) => {
      const block = await new ContentBlocksResource(wp).resolve(ref);
      if (!block) return ok("Content Block not found.");
      return ok(formatContentBlock(block, true));
    },
  },
  {
    name: "wp_update_content_block",
    description: "Update an existing positioned Blocksy Content Block. Supply exactly one of content or structured ad_creative. Never creates orphan slots.",
    capability: "edit_post; Blocksy may require edit_theme_options",
    schema: {
      ref: PostRef,
      content: z.string().min(1).optional(),
      ad_creative: AdCreative.optional(),
      auto_purge: z.boolean().default(true),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const resource = new ContentBlocksResource(wp);
      const current = await resource.resolve(args.ref);
      if (!current) return ok("Content Block not found.");
      const prepared = await prepareCreative(wp, {
        block_content: args.content,
        ad_creative: args.ad_creative,
      }, true);
      if (!prepared) throw new Error("Creative preparation unexpectedly returned empty content.");
      const cache = args.auto_purge ? await cacheAvailability(wp) : { available: false, state: "disabled" };
      /** @type {any[]} */
      const effects = [{
        verb: "POST",
        endpoint: `/ct_content_block/${current.id}`,
        body: { content: prepared.content },
        before: rawContent(current),
        after: prepared.content,
        diffKind: "text",
      }];
      if (cache.available) {
        effects.push({
          verb: "POST", endpoint: `/${wp.flushEndpoint}`, root: true, body: {},
          before: { cache: "populated" }, after: { cache: "purged" }, diffKind: "fields",
        });
      }
      return {
        summary: `Update existing Content Block #${current.id} (${current.slug})${cache.available ? " and purge cache" : ` — cache:${cache.state}`}`,
        effects,
        success: (/** @type {any[]} */ responses) => {
          const updated = responses[0];
          if (rawContent(updated) !== prepared.content) {
            throw new WpApiError("WordPress returned success but Content Block content did not round-trip exactly.", {
              status: 500,
              code: "wp_mcp_content_block_verification_failed",
              endpoint: `POST /wp/v2/ct_content_block/${current.id}`,
            });
          }
          const state = cache.available ? "purged" : cache.state;
          return [
            `Content Block #${updated.id} (${updated.slug}) saved and verified through REST.`,
            "Positioning/rendering is not proven by the REST response; verify the public URL before delivery.",
            `Cache: ${state}`,
            state === "not_available" ? "WARNING: cache helper unavailable." : null,
          ].filter(Boolean).join("\n");
        },
      };
    },
  },
]);

/** @param {any} block @param {boolean} [verbose] */
function formatContentBlock(block, verbose = false) {
  const content = rawContent(block);
  const ad = inspectAdBlock(content);
  return [
    `#${block.id}  slug:${block.slug}  status:${block.status}  modified:${block.modified_gmt}`,
    `  Title: ${block.title?.raw ?? block.title?.rendered ?? "(untitled)"}`,
    ad ? `  Ad: ${ad.advertiser} | slot:${ad.slot_key} | media:${ad.media_id} | ${ad.destination_url}` : null,
    verbose ? `\nRaw content:\n\`\`\`\n${content}\n\`\`\`` : null,
  ].filter(Boolean).join("\n");
}

/** @param {any} block */
function rawContent(block) {
  return block?.content?.raw ?? block?.content?.rendered ?? "";
}
