// @ts-check

import { z } from "zod";
import { PostsResource } from "../wp/resources/posts.js";
import {
  DryRun,
  Guard,
  PostRef,
  PostStatus,
  PositiveId,
  defineTools,
  ok,
  pickDefined,
} from "./_shared.js";
import { title } from "./_format.js";

const postFields = [
  "title", "content", "excerpt", "slug", "status", "categories", "tags",
  "featured_media", "sticky", "date_gmt", "author",
];
const pageFields = [
  "title", "content", "excerpt", "slug", "status", "featured_media",
  "date_gmt", "author", "parent", "menu_order", "template",
];

const commonCreate = {
  title: z.string().min(1),
  content: z.string().optional(),
  excerpt: z.string().optional(),
  slug: z.string().optional(),
  status: PostStatus.default("draft"),
  featured_media: z.number().int().min(0).optional(),
  date_gmt: z.string().optional(),
  author: PositiveId.optional(),
  ...DryRun,
};
const commonUpdate = {
  ref: PostRef,
  title: z.string().min(1).optional(),
  content: z.string().optional(),
  excerpt: z.string().optional(),
  slug: z.string().optional(),
  status: PostStatus.optional(),
  featured_media: z.number().int().min(0).optional(),
  date_gmt: z.string().optional(),
  author: PositiveId.optional(),
  ...Guard,
  ...DryRun,
};

export const tools = defineTools([
  createTool("posts", "post", {
    ...commonCreate,
    categories: z.array(PositiveId).optional(),
    tags: z.array(PositiveId).optional(),
    sticky: z.boolean().optional(),
  }, postFields),
  updateTool("posts", "post", {
    ...commonUpdate,
    categories: z.array(PositiveId).optional(),
    tags: z.array(PositiveId).optional(),
    sticky: z.boolean().optional(),
  }, postFields),
  deleteTool("posts", "post"),
  createTool("pages", "page", {
    ...commonCreate,
    parent: z.number().int().min(0).optional(),
    menu_order: z.number().int().min(0).optional(),
    template: z.string().optional(),
  }, pageFields),
  updateTool("pages", "page", {
    ...commonUpdate,
    parent: z.number().int().min(0).optional(),
    menu_order: z.number().int().min(0).optional(),
    template: z.string().optional(),
  }, pageFields),
  deleteTool("pages", "page"),
]);

/** @param {"posts"|"pages"} type @param {"post"|"page"} singular @param {any} schema @param {string[]} fields */
function createTool(type, singular, schema, fields) {
  return {
    name: `wp_create_${singular}`,
    description: `Create a WordPress ${singular}. Supports dry-run previews.`,
    capability: `edit_${type}; publish_${type} for publish, future, or private status`,
    schema,
    handler: async (/** @type {any} */ _context, /** @type {any} */ args) => {
      const body = pickDefined(args, fields);
      return {
        summary: `Create ${singular} "${args.title}" as ${args.status}`,
        effects: [{
          verb: "POST",
          endpoint: `/${type}`,
          body,
          before: {},
          after: body,
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [created]) =>
          `Created ${singular} "${title(created)}" (#${created.id}) with status ${created.status}.\nLink: ${created.link}`,
      };
    },
  };
}

/** @param {"posts"|"pages"} type @param {"post"|"page"} singular @param {any} schema @param {string[]} fields */
function updateTool(type, singular, schema, fields) {
  return {
    name: `wp_update_${singular}`,
    description: `Update selected fields on a WordPress ${singular} by ID or slug.`,
    capability: `edit_${singular}; publishing statuses may require publish_${type}`,
    schema,
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const resource = new PostsResource(wp, type);
      const current = await resource.resolve(args.ref);
      if (!current) return ok(`${capitalize(singular)} not found.`);
      await resource.assertUnmodified(current.id, args.if_unmodified_since);
      const body = pickDefined(args, fields);
      if (!Object.keys(body).length) return ok(`No ${singular} fields supplied to update.`);
      return {
        summary: `Update ${singular} #${current.id}`,
        effects: [{
          verb: "POST",
          endpoint: `/${type}/${current.id}`,
          body,
          before: extractBefore(current, Object.keys(body)),
          after: body,
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Updated ${singular} "${title(updated)}" (#${updated.id}).\nModified GMT: ${updated.modified_gmt}`,
      };
    },
  };
}

/** @param {"posts"|"pages"} type @param {"post"|"page"} singular */
function deleteTool(type, singular) {
  return {
    name: `wp_delete_${singular}`,
    description: `Trash a WordPress ${singular}, or permanently delete it with force:true.`,
    capability: `delete_${singular}; permanent deletion may require delete_published_${type}`,
    schema: {
      ref: PostRef,
      force: z.boolean().default(false),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { ref, force }) => {
      const resource = new PostsResource(wp, type);
      const current = await resource.resolve(ref);
      if (!current) return ok(`${capitalize(singular)} not found.`);
      return {
        summary: `${force ? "Permanently delete" : "Trash"} ${singular} #${current.id}`,
        effects: [{
          verb: "DELETE",
          endpoint: `/${type}/${current.id}?force=${force}`,
          before: { id: current.id, title: title(current), status: current.status },
          after: { status: force ? "deleted" : "trash" },
          diffKind: "fields",
        }],
        success: () => `${capitalize(singular)} #${current.id} ${force ? "permanently deleted" : "moved to trash"}.`,
      };
    },
  };
}

/** @param {any} current @param {string[]} fields */
function extractBefore(current, fields) {
  return Object.fromEntries(fields.map((field) => {
    const value = current[field];
    if (value && typeof value === "object" && "raw" in value) return [field, value.raw];
    return [field, value];
  }));
}

/** @param {string} value */
function capitalize(value) {
  return value[0].toUpperCase() + value.slice(1);
}
