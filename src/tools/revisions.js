// @ts-check

import { z } from "zod";
import { renderTextDiff } from "../format/markdown.js";
import { PostsResource } from "../wp/resources/posts.js";
import { RevisionsResource } from "../wp/resources/revisions.js";
import { DryRun, Guard, Paging, PositiveId, PostRef, defineTools, ok } from "./_shared.js";
import { formatPagination } from "./_format.js";

const contentRef = {
  ref: PostRef,
  post_type: z.enum(["page", "post"]).default("page"),
};

export const tools = defineTools([
  {
    name: "wp_list_revisions",
    description: "List revisions of a WordPress post or page with pagination.",
    capability: "edit_post",
    schema: { ...contentRef, ...Paging },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const loaded = await load(wp, args);
      const result = await loaded.revisions.list({ page: args.page, perPage: args.per_page });
      const lines = result.items.map((/** @type {any} */ revision) =>
        `#${revision.id}  ${revision.modified_gmt ?? revision.date_gmt}  author:${revision.author}`);
      return ok(`${lines.join("\n") || "No revisions found."}\n\n${formatPagination(result)}`);
    },
  },
  {
    name: "wp_get_revision",
    description: "Get one post/page revision, including its raw title, excerpt, and content.",
    capability: "edit_post",
    schema: { ...contentRef, revision_id: PositiveId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { revisions } = await load(wp, args);
      const revision = await revisions.get(args.revision_id);
      return ok([
        `Revision #${revision.id} of ${args.post_type} #${revision.parent}`,
        `Modified GMT: ${revision.modified_gmt ?? revision.date_gmt}`,
        `Author: ${revision.author}`,
        "",
        `Title: ${raw(revision.title)}`,
        `Excerpt: ${raw(revision.excerpt)}`,
        "",
        "```",
        raw(revision.content),
        "```",
      ].join("\n"));
    },
  },
  {
    name: "wp_diff_revision",
    description: "Compare the current raw content of a post/page with one revision.",
    capability: "edit_post",
    schema: { ...contentRef, revision_id: PositiveId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { entity, revisions } = await load(wp, args);
      const revision = await revisions.get(args.revision_id);
      return ok(`Revision #${revision.id} → current ${args.post_type} #${entity.id}\n\n${renderTextDiff(raw(revision.content), raw(entity.content))}`);
    },
  },
  {
    name: "wp_restore_revision",
    description: "Restore a revision. Prefers the optional wp-mcp companion endpoint; otherwise rewrites core REST title, excerpt, and content.",
    capability: "edit_post",
    schema: { ...contentRef, revision_id: PositiveId, ...Guard, ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const { entity, resource, revisions } = await load(wp, args);
      await resource.assertUnmodified(entity.id, args.if_unmodified_since);
      const revision = await revisions.get(args.revision_id);
      const before = {
        title: raw(entity.title), excerpt: raw(entity.excerpt), content: raw(entity.content),
      };
      const after = {
        title: raw(revision.title), excerpt: raw(revision.excerpt), content: raw(revision.content),
      };
      const companion = await hasCompanionRestore(wp);
      return {
        summary: `Restore revision #${revision.id} to ${args.post_type} #${entity.id}${companion ? " via companion" : " via core REST rewrite"}`,
        effects: companion ? [{
          verb: "POST",
          endpoint: "/wp-mcp/v1/revisions/restore",
          root: true,
          body: { post_id: entity.id, revision_id: revision.id },
          before,
          after,
          diffKind: "fields",
        }] : [{
          verb: "POST",
          endpoint: `/${resource.type}/${entity.id}`,
          body: after,
          before,
          after,
          diffKind: "fields",
        }],
        success: () => companion
          ? `Revision #${revision.id} restored with WordPress' native revision restore.`
          : `Revision #${revision.id} restored by rewriting title, excerpt, and content. Revisioned meta was not restored because core REST has no restore endpoint.`,
      };
    },
  },
]);

/** @param {any} wp @param {{post_type:"page"|"post",ref:number|string}} args */
async function load(wp, args) {
  const type = args.post_type === "post" ? "posts" : "pages";
  const resource = new PostsResource(wp, type);
  const entity = await resource.resolve(args.ref);
  if (!entity) throw new Error(`${args.post_type} not found.`);
  return {
    entity,
    resource,
    revisions: new RevisionsResource(wp, type, entity.id),
  };
}

/** @param {any} wp */
async function hasCompanionRestore(wp) {
  try {
    const index = await wp.getSiteInfo();
    return Boolean(index?.routes?.["/wp-mcp/v1/revisions/restore"]);
  } catch {
    return false;
  }
}

/** @param {any} field */
function raw(field) {
  if (typeof field === "string") return field;
  return field?.raw ?? field?.rendered ?? "";
}
