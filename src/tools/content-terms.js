// @ts-check

import { z } from "zod";
import { TermsResource } from "../wp/resources/terms.js";
import { DryRun, Paging, PositiveId, defineTools, ok, pickDefined } from "./_shared.js";
import { formatPagination } from "./_format.js";

export const tools = defineTools([
  ...termTools("categories", "category", true),
  ...termTools("tags", "tag", false),
]);

/** @param {"categories"|"tags"} type @param {"category"|"tag"} singular @param {boolean} hierarchical */
function termTools(type, singular, hierarchical) {
  const capability = hierarchical ? "manage_categories" : "manage_post_tags";
  const createCapability = hierarchical ? capability : "edit_posts";
  const parentSchema = hierarchical
    ? { parent: z.number().int().min(0).optional() }
    : {};
  return [
    {
      name: `wp_list_${type}`,
      description: `List WordPress ${type} with IDs, slugs, and usage counts.`,
      schema: {
        search: z.string().optional(),
        hide_empty: z.boolean().default(false),
        ...parentSchema,
        ...Paging,
      },
      handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
        const result = await new TermsResource(wp, type).list({
          search: args.search,
          parent: args.parent,
          hideEmpty: args.hide_empty,
          page: args.page,
          perPage: args.per_page,
        });
        const lines = result.items.map((/** @type {any} */ term) =>
          `#${term.id}  ${term.name}  [${term.slug}]  count: ${term.count}${hierarchical ? `  parent: ${term.parent}` : ""}`,
        );
        return ok(lines.length
          ? `${lines.join("\n")}\n\n${formatPagination(result)}`
          : `No ${type} found.\n\n${formatPagination(result)}`);
      },
    },
    mutationTool("create", type, singular, createCapability, {
      name: z.string().min(1),
      slug: z.string().optional(),
      description: z.string().optional(),
      ...parentSchema,
      ...DryRun,
    }),
    {
      name: `wp_ensure_${singular}`,
      description: `Return an existing ${singular}, or create it. Safe to call repeatedly.`,
      capability: `${createCapability} only when creation is needed`,
      schema: {
        name: z.string().min(1),
        slug: z.string().optional(),
        ...parentSchema,
        ...DryRun,
      },
      handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
        const existing = await new TermsResource(wp, type).findExisting(args);
        if (existing) return ok(`${capitalize(singular)} already exists: #${existing.id} ${existing.name} [${existing.slug}]`);
        return createPlan(type, singular, args);
      },
    },
    mutationTool("update", type, singular, capability, {
      id: PositiveId,
      name: z.string().min(1).optional(),
      slug: z.string().optional(),
      description: z.string().optional(),
      ...parentSchema,
      ...DryRun,
    }),
    {
      name: `wp_delete_${singular}`,
      description: `Permanently delete a WordPress ${singular}.`,
      capability,
      schema: { id: PositiveId, force: z.literal(true).default(true), ...DryRun },
      handler: async (/** @type {any} */ _context, /** @type {any} */ { id }) => ({
        summary: `Delete ${singular} #${id}`,
        effects: [{
          verb: "DELETE",
          endpoint: `/${type}/${id}?force=true`,
          before: { id, status: "existing" },
          after: { status: "deleted" },
          diffKind: "fields",
        }],
        success: () => `${capitalize(singular)} #${id} deleted.`,
      }),
    },
  ];
}

/** @param {"create"|"update"} action @param {"categories"|"tags"} type @param {string} singular @param {string} capability @param {any} schema */
function mutationTool(action, type, singular, capability, schema) {
  return {
    name: `wp_${action}_${singular}`,
    description: `${capitalize(action)} a WordPress ${singular}.`,
    capability,
    schema,
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      if (action === "create") return createPlan(type, singular, args);
      const current = await wp.request(`/${type}/${args.id}?context=edit`);
      const body = pickDefined(args, ["name", "slug", "description", "parent"]);
      if (!Object.keys(body).length) return ok(`No ${singular} fields supplied to update.`);
      return {
        summary: `Update ${singular} #${args.id}`,
        effects: [{
          verb: "POST",
          endpoint: `/${type}/${args.id}`,
          body,
          before: pickDefined(current, Object.keys(body)),
          after: body,
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Updated ${singular} #${updated.id} ${updated.name} [${updated.slug}].`,
      };
    },
  };
}

/** @param {string} type @param {string} singular @param {any} args */
function createPlan(type, singular, args) {
  const body = pickDefined(args, ["name", "slug", "description", "parent"]);
  return {
    summary: `Create ${singular} "${args.name}"`,
    effects: [{ verb: "POST", endpoint: `/${type}`, body, before: {}, after: body, diffKind: "fields" }],
    success: (/** @type {any[]} */ [created]) =>
      `Created ${singular} #${created.id} ${created.name} [${created.slug}].`,
  };
}

/** @param {string} value */
function capitalize(value) {
  return value[0].toUpperCase() + value.slice(1);
}
