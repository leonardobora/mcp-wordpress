// @ts-check

import { z } from "zod";
import { PatternsResource } from "../wp/resources/patterns.js";
import { DryRun, Paging, PositiveId, PostStatus, defineTools, ok, pickDefined } from "./_shared.js";
import { formatPagination } from "./_format.js";

const fields = ["title", "content", "slug", "status"];

export const tools = defineTools([
  {
    name: "wp_list_synced_patterns", description: "List reusable synced patterns stored in wp_block.", capability: "edit_posts", schema: { search: z.string().optional(), status: PostStatus.optional(), order: z.enum(["asc", "desc"]).default("desc"), orderby: z.enum(["date", "id", "modified", "slug", "title"]).default("date"), ...Paging },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const result = await new PatternsResource(wp).listSynced({ ...args, perPage: args.per_page });
      return ok(`${result.items.map(formatSynced).join("\n") || "No synced patterns found."}\n\n${formatPagination(result)}`);
    },
  },
  {
    name: "wp_get_synced_pattern", description: "Get a synced pattern with raw Gutenberg content.", capability: "edit_post", schema: { id: PositiveId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const pattern = await new PatternsResource(wp).getSynced(id);
      return ok(`${formatSynced(pattern)}\n\n\`\`\`\n${raw(pattern.content)}\n\`\`\``);
    },
  },
  patternMutation("wp_create_synced_pattern", "Create synced pattern", { title: z.string().min(1), content: z.string().min(1), slug: z.string().optional(), status: PostStatus.default("publish"), ...DryRun }, async (_wp, args) => ({ endpoint: "/blocks", body: pickDefined(args, fields), before: {} })),
  patternMutation("wp_update_synced_pattern", "Update synced pattern", { id: PositiveId, title: z.string().min(1).optional(), content: z.string().min(1).optional(), slug: z.string().optional(), status: PostStatus.optional(), ...DryRun }, async (wp, args) => {
    const current = await new PatternsResource(wp).getSynced(args.id);
    const body = pickDefined(args, fields);
    return { endpoint: `/blocks/${args.id}`, body, before: Object.fromEntries(Object.keys(body).map((field) => [field, field === "content" || field === "title" ? raw(current[field]) : current[field]])) };
  }),
  {
    name: "wp_delete_synced_pattern", description: "Permanently delete a synced pattern.", capability: "delete_post", schema: { id: PositiveId, force: z.literal(true).default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const current = await new PatternsResource(wp).getSynced(id);
      return { summary: `Delete synced pattern #${id}`, effects: [{ verb: "DELETE", endpoint: `/blocks/${id}?force=true`, before: { id, title: raw(current.title) }, after: { state: "deleted" }, diffKind: "fields" }], success: () => `Synced pattern #${id} permanently deleted.` };
    },
  },
  {
    name: "wp_list_block_patterns", description: "List registered read-only core, theme, and plugin patterns; optionally filter client-side.", schema: { search: z.string().optional(), source: z.enum(["core", "plugin", "theme", "pattern-directory/core", "pattern-directory/theme", "pattern-directory/featured"]).optional(), category: z.string().optional() },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const patterns = await new PatternsResource(wp).listRegistered();
      const filtered = patterns.filter((/** @type {any} */ pattern) =>
        (!args.search || `${pattern.name} ${pattern.title} ${pattern.description}`.toLowerCase().includes(args.search.toLowerCase())) &&
        (!args.source || pattern.source === args.source) && (!args.category || pattern.categories?.includes(args.category)));
      return ok(filtered.map(formatRegistered).join("\n") || "No registered patterns matched.");
    },
  },
  {
    name: "wp_get_block_pattern", description: "Get one registered read-only pattern by its exact namespace/name.", schema: { name: z.string().min(1), include_content: z.boolean().default(true) },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { name, include_content }) => {
      const patterns = await new PatternsResource(wp).listRegistered();
      const pattern = patterns.find((/** @type {any} */ candidate) => candidate.name === name);
      if (!pattern) return ok("Registered pattern not found.");
      return ok(`${formatRegistered(pattern)}${include_content ? `\n\n\`\`\`\n${pattern.content}\n\`\`\`` : ""}`);
    },
  },
]);

/** @param {string} name @param {string} action @param {any} schema @param {(wp:any,args:any)=>Promise<any>} prepare */
function patternMutation(name, action, schema, prepare) {
  return { name, description: `${action}. Supports dry-run.`, capability: "edit_posts", schema, handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
    const prepared = await prepare(wp, args);
    if (!Object.keys(prepared.body).length) return ok("No fields supplied to update.");
    return { summary: action, effects: [{ verb: "POST", endpoint: prepared.endpoint, body: prepared.body, before: prepared.before, after: prepared.body, diffKind: "fields" }], success: (/** @type {any[]} */ [result]) => `${action} completed.\n${formatSynced(result)}` };
  } };
}
/** @param {any} pattern */
function formatSynced(pattern) { return `#${pattern.id}  ${raw(pattern.title)}  slug:${pattern.slug}  status:${pattern.status}  modified:${pattern.modified_gmt}`; }
/** @param {any} pattern */
function formatRegistered(pattern) { return `${pattern.name}  ${pattern.title}  source:${pattern.source}  categories:${(pattern.categories ?? []).join(",")}`; }
/** @param {any} value */
function raw(value) { return typeof value === "string" ? value : value?.raw ?? value?.rendered ?? ""; }
