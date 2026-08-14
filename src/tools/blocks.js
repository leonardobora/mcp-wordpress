// @ts-check

import { z } from "zod";
import { findBlocks, resolveBlock } from "../blocks/address.js";
import { inspectRoundTrip } from "../blocks/parse.js";
import { serializeBlocks } from "../blocks/serialize.js";
import { summarizeBlock, summarizeBlocks } from "../blocks/summarize.js";
import {
  deleteBlock,
  insertBlock,
  moveBlock,
  replaceBlock,
  updateBlock,
} from "../blocks/transform.js";
import { PostsResource } from "../wp/resources/posts.js";
import { DryRun, Guard, PostRef, defineTools, ok } from "./_shared.js";

const Query = z.object({
  block: z.string().optional(),
  contains: z.string().optional(),
  attrs_match: z.record(z.any()).optional(),
  nth: z.number().int().min(0).optional(),
});

export const BlockRef = z.union([
  z.object({ by: z.literal("path"), path: z.string().regex(/^\d+(\.\d+)*$/) }),
  z.object({ by: z.literal("hash"), hash: z.string().regex(/^[a-f0-9]{8}$/) }),
  z.object({ by: z.literal("anchor"), anchor: z.string().min(1) }),
  z.object({ by: z.literal("name"), name: z.string().min(1) }),
  z.object({ by: z.literal("query"), ...Query.shape }),
]);

/** @type {z.ZodType<any>} */
const BlockSpec = z.lazy(() => z.union([
  z.object({
    name: z.string().min(1),
    attrs: z.record(z.any()).optional(),
    innerHTML: z.string().optional(),
    innerBlocks: z.array(BlockSpec).optional(),
  }),
  z.object({ raw_html: z.string().min(1) }),
]));

const contentRef = {
  ref: PostRef.describe("Post or page ID/slug"),
  post_type: z.enum(["page", "post"]).default("page"),
};
const mutation = {
  ...contentRef,
  ...Guard,
  allow_normalization: z.boolean().default(false)
    .describe("Allow saving when parse/serialize normalizes the original content"),
  ...DryRun,
};

export const tools = defineTools([
  {
    name: "wp_blocks_list",
    description: "List a post/page Gutenberg outline. Use paths to read and hashes to edit.",
    capability: "edit_post",
    schema: {
      ...contentRef,
      depth: z.number().int().min(1).max(20).default(2),
      filter: z.string().optional().describe("Block name, for example core/query"),
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { entity, blocks, canonical } = await loadContent(wp, args);
      const outline = summarizeBlocks(blocks, { depth: args.depth, filter: args.filter });
      return ok([
        `${args.post_type} #${entity.id} Gutenberg outline`,
        `Modified GMT: ${entity.modified_gmt}`,
        `Round-trip: ${canonical ? "canonical" : "normalization required before write"}`,
        "",
        outline || "No matching addressable blocks.",
      ].join("\n"));
    },
  },
  {
    name: "wp_blocks_get",
    description: "Get one Gutenberg block by path, hash, anchor, metadata name, or unambiguous query.",
    capability: "edit_post",
    schema: { ...contentRef, at: BlockRef, include_html: z.boolean().default(false) },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { blocks } = await loadContent(wp, args);
      return ok(summarizeBlock(resolveBlock(blocks, args.at), args.include_html));
    },
  },
  {
    name: "wp_blocks_find",
    description: "Find all matching Gutenberg blocks and return paths and hashes for safe follow-up edits.",
    capability: "edit_post",
    schema: { ...contentRef, query: Query.omit({ nth: true }), include_html: z.boolean().default(false) },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { blocks } = await loadContent(wp, args);
      const matches = findBlocks(blocks, args.query);
      return ok(matches.length
        ? matches.map((/** @type {any} */ block) => summarizeBlock(block, args.include_html)).join("\n\n---\n\n")
        : "No Gutenberg blocks matched the query.");
    },
  },
  mutationTool("wp_blocks_insert", "Insert Gutenberg block(s)", {
    ...mutation,
    at: BlockRef,
    position: z.enum(["before", "after", "firstChild", "lastChild"]),
    block: BlockSpec,
  }, (blocks, args) => insertBlock(blocks, args)),
  mutationTool("wp_blocks_replace", "Replace one Gutenberg block with zero or more blocks", {
    ...mutation,
    at: BlockRef,
    blocks: z.array(BlockSpec),
  }, (blocks, args) => replaceBlock(blocks, args)),
  mutationTool("wp_blocks_update", "Update Gutenberg block attributes or inner HTML", {
    ...mutation,
    at: BlockRef,
    attrs: z.record(z.any()).optional(),
    attrs_mode: z.enum(["merge", "replace"]).default("merge"),
    innerHTML: z.string().optional(),
  }, (blocks, args) => updateBlock(blocks, args)),
  mutationTool("wp_blocks_delete", "Delete one Gutenberg block", {
    ...mutation,
    at: BlockRef,
  }, (blocks, args) => deleteBlock(blocks, args)),
  mutationTool("wp_blocks_move", "Move one Gutenberg block relative to another", {
    ...mutation,
    from: BlockRef,
    to: BlockRef,
    position: z.enum(["before", "after", "firstChild", "lastChild"]),
  }, (blocks, args) => moveBlock(blocks, args)),
]);

/** @param {string} name @param {string} action @param {any} schema @param {(blocks:any[], args:any)=>any[]} transform */
function mutationTool(name, action, schema, transform) {
  return {
    name,
    description: `${action}. Hash references prevent overwriting a block changed since it was read. Supports dry-run.`,
    capability: "edit_post",
    schema,
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const loaded = await loadContent(wp, args);
      await loaded.resource.assertUnmodified(loaded.entity.id, args.if_unmodified_since);
      const after = transform(loaded.blocks, args);
      const serialized = serializeBlocks(after);
      const preview = args.dry_run === true || process.env.WP_MCP_DRY_RUN === "1";
      if (!loaded.canonical && !args.allow_normalization && !preview) {
        const error = new Error("The original content is non-canonical. Preview the normalization, then retry with allow_normalization:true.");
        error.name = "BlockNormalizationError";
        // @ts-ignore domain error fields are intentionally attached for wrap()
        error.code = "BLOCK_NORMALIZATION_REQUIRED";
        // @ts-ignore
        error.data = { originalLength: loaded.original.length, normalizedLength: loaded.normalized.length };
        throw error;
      }
      return {
        summary: `${action} in ${args.post_type} #${loaded.entity.id}`,
        normalization: loaded.canonical ? undefined : { before: loaded.original, after: loaded.normalized },
        effects: [{
          verb: "POST",
          endpoint: `/${loaded.resource.type}/${loaded.entity.id}`,
          body: { content: serialized },
          before: loaded.blocks,
          after,
          diffKind: "blocks",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `${action} completed in ${args.post_type} #${updated.id}.\nModified GMT: ${updated.modified_gmt}`,
      };
    },
  };
}

/** @param {any} wp @param {{post_type:"post"|"page",ref:number|string}} args */
async function loadContent(wp, args) {
  const type = args.post_type === "post" ? "posts" : "pages";
  const resource = new PostsResource(wp, type);
  const entity = await resource.resolve(args.ref);
  if (!entity) {
    const error = new Error(`${args.post_type} not found.`);
    // @ts-ignore
    error.code = "BLOCK_CONTENT_NOT_FOUND";
    throw error;
  }
  const original = entity.content?.raw ?? entity.content?.rendered ?? "";
  return { entity, resource, original, ...inspectRoundTrip(original) };
}
