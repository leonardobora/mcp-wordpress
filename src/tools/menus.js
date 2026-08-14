// @ts-check

import { z } from "zod";
import { WpApiError } from "../wp/errors.js";
import { MenusResource } from "../wp/resources/menus.js";
import { DryRun, Paging, PositiveId, PostRef, PostStatus, defineTools, ok, pickDefined } from "./_shared.js";
import { formatPagination } from "./_format.js";

const MenuRef = PostRef;
const Location = z.string().min(1);
const menuFields = ["name", "description", "slug", "locations", "auto_add"];
const itemFields = ["title", "type", "status", "parent", "attr_title", "classes", "description", "menu_order", "object", "object_id", "target", "url", "xfn", "menus"];
const itemShape = {
  title: z.string().min(1).optional(),
  type: z.enum(["taxonomy", "post_type", "post_type_archive", "custom"]).optional(),
  status: PostStatus.optional(),
  parent: z.number().int().min(0).optional(),
  attr_title: z.string().optional(),
  classes: z.array(z.string()).optional(),
  description: z.string().optional(),
  menu_order: z.number().int().min(1).optional(),
  object: z.string().optional(),
  object_id: PositiveId.optional(),
  target: z.enum(["", "_blank"]).optional(),
  url: z.string().url().optional(),
  xfn: z.array(z.string()).optional(),
  menus: PositiveId.optional(),
};

export const tools = defineTools([
  {
    name: "wp_list_menus", description: "List classic navigation menus and assigned theme locations.", capability: "edit_theme_options",
    schema: { search: z.string().optional(), order: z.enum(["asc", "desc"]).default("asc"), orderby: z.enum(["id", "name", "slug", "description", "count"]).default("name"), ...Paging },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const result = await new MenusResource(wp).list({ ...args, perPage: args.per_page });
      return ok(`${result.items.map(formatMenu).join("\n") || "No menus found."}\n\n${formatPagination(result)}`);
    },
  },
  {
    name: "wp_get_menu", description: "Get a classic menu by ID or slug.", capability: "edit_theme_options", schema: { ref: MenuRef },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { ref }) => {
      const menu = await new MenusResource(wp).resolve(ref);
      return ok(menu ? formatMenu(menu) : "Menu not found.");
    },
  },
  menuMutation("wp_create_menu", "Create classic menu", {
    name: z.string().min(1), description: z.string().optional(), slug: z.string().optional(), locations: z.array(Location).optional(), auto_add: z.boolean().optional(), ...DryRun,
  }, async (_wp, args) => ({ endpoint: "/menus", body: pickDefined(args, menuFields), before: {} })),
  menuMutation("wp_update_menu", "Update classic menu", {
    ref: MenuRef, name: z.string().min(1).optional(), description: z.string().optional(), slug: z.string().optional(), locations: z.array(Location).optional(), auto_add: z.boolean().optional(), ...DryRun,
  }, async (wp, args) => {
    const current = await new MenusResource(wp).resolve(args.ref);
    if (!current) throw notFound("menu", String(args.ref));
    const body = pickDefined(args, menuFields);
    return { endpoint: `/menus/${current.id}`, body, before: select(current, Object.keys(body)) };
  }),
  {
    name: "wp_delete_menu", description: "Permanently delete a classic menu; WordPress requires force:true.", capability: "edit_theme_options",
    schema: { ref: MenuRef, force: z.literal(true).default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { ref }) => {
      const current = await new MenusResource(wp).resolve(ref);
      if (!current) return ok("Menu not found.");
      return { summary: `Delete menu #${current.id} (${current.name})`, effects: [{ verb: "DELETE", endpoint: `/menus/${current.id}?force=true`, before: current, after: { state: "deleted" }, diffKind: "fields" }], success: () => `Menu #${current.id} permanently deleted.` };
    },
  },
  {
    name: "wp_list_menu_locations", description: "List read-only theme menu locations and their assigned menu IDs.", capability: "edit_theme_options", schema: {},
    handler: async (/** @type {any} */ { wp }) => {
      const locations = await new MenusResource(wp).listLocations();
      return ok(locations.map((/** @type {any} */ location) => `${location.name}  menu:${location.menu || "(unassigned)"}  ${location.description}`).join("\n") || "No menu locations registered.");
    },
  },
  {
    name: "wp_assign_menu_location", description: "Assign a location through the menu's writable locations field. The menu-locations endpoint itself is read-only.", capability: "edit_theme_options",
    schema: { ref: MenuRef, location: Location, ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { ref, location }) => {
      const resource = new MenusResource(wp);
      const [menu, locations] = await Promise.all([resource.resolve(ref), resource.listLocations()]);
      if (!menu) return ok("Menu not found.");
      if (!locations.some((/** @type {any} */ candidate) => candidate.name === location)) {
        throw new WpApiError(`Theme location ${location} is not registered.`, { status: 400, code: "wp_mcp_menu_location_not_found", endpoint: "POST /wp/v2/menus" });
      }
      const assigned = [...new Set([...(menu.locations ?? []), location])];
      return { summary: `Assign menu #${menu.id} to ${location}`, effects: [{ verb: "POST", endpoint: `/menus/${menu.id}`, body: { locations: assigned }, before: { locations: menu.locations ?? [] }, after: { locations: assigned }, diffKind: "fields" }], success: () => `Menu #${menu.id} assigned to ${location}.` };
    },
  },
  {
    name: "wp_list_menu_items", description: "List classic menu items in menu order.", capability: "edit_theme_options",
    schema: { menu: PositiveId.optional(), search: z.string().optional(), status: PostStatus.optional(), order: z.enum(["asc", "desc"]).default("asc"), orderby: z.enum(["menu_order", "id", "title", "date", "modified"]).default("menu_order"), ...Paging },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const result = await new MenusResource(wp).listItems({ ...args, perPage: args.per_page });
      return ok(`${result.items.map(formatItem).join("\n") || "No menu items found."}\n\n${formatPagination(result)}`);
    },
  },
  {
    name: "wp_get_menu_item", description: "Get one classic menu item.", capability: "edit_theme_options", schema: { id: PositiveId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => ok(formatItem(await new MenusResource(wp).getItem(id))),
  },
  itemMutation("wp_create_menu_item", "Create classic menu item", { ...itemShape, title: z.string().min(1), menus: PositiveId, type: z.enum(["taxonomy", "post_type", "post_type_archive", "custom"]).default("custom"), status: PostStatus.default("publish"), ...DryRun }, async (_wp, args) => ({ endpoint: "/menu-items", body: pickDefined(args, itemFields), before: {} })),
  itemMutation("wp_update_menu_item", "Update classic menu item", { id: PositiveId, ...itemShape, ...DryRun }, async (wp, args) => {
    const current = await new MenusResource(wp).getItem(args.id);
    const body = pickDefined(args, itemFields);
    return { endpoint: `/menu-items/${args.id}`, body, before: select(current, Object.keys(body)) };
  }),
  {
    name: "wp_delete_menu_item", description: "Permanently delete a classic menu item.", capability: "edit_theme_options", schema: { id: PositiveId, force: z.literal(true).default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const current = await new MenusResource(wp).getItem(id);
      return { summary: `Delete menu item #${id}`, effects: [{ verb: "DELETE", endpoint: `/menu-items/${id}?force=true`, before: current, after: { state: "deleted" }, diffKind: "fields" }], success: () => `Menu item #${id} permanently deleted.` };
    },
  },
]);

/** @param {string} name @param {string} action @param {any} schema @param {(wp:any,args:any)=>Promise<any>} prepare */
function menuMutation(name, action, schema, prepare) { return mutation(name, action, schema, prepare, formatMenu); }
/** @param {string} name @param {string} action @param {any} schema @param {(wp:any,args:any)=>Promise<any>} prepare */
function itemMutation(name, action, schema, prepare) { return mutation(name, action, schema, prepare, formatItem); }
/** @param {string} name @param {string} action @param {any} schema @param {(wp:any,args:any)=>Promise<any>} prepare @param {(value:any)=>string} format */
function mutation(name, action, schema, prepare, format) {
  return { name, description: `${action}. Supports dry-run.`, capability: "edit_theme_options", schema, handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
    const prepared = await prepare(wp, args);
    if (!Object.keys(prepared.body).length) return ok("No fields supplied to update.");
    return { summary: action, effects: [{ verb: "POST", endpoint: prepared.endpoint, body: prepared.body, before: prepared.before, after: prepared.body, diffKind: "fields" }], success: (/** @type {any[]} */ [result]) => `${action} completed.\n${format(result)}` };
  } };
}

/** @param {any} menu */
function formatMenu(menu) { return `#${menu.id}  ${menu.name}  slug:${menu.slug}  locations:${(menu.locations ?? []).join(",") || "(none)"}  auto_add:${Boolean(menu.auto_add)}`; }
/** @param {any} item */
function formatItem(item) { return `#${item.id}  order:${item.menu_order}  ${item.title?.raw ?? item.title?.rendered ?? item.title}  type:${item.type}/${item.object ?? ""}  parent:${item.parent || 0}  menu:${item.menus}  url:${item.url ?? ""}`; }
/** @param {any} source @param {string[]} fields */
function select(source, fields) { return Object.fromEntries(fields.map((field) => [field, source[field]])); }
/** @param {string} type @param {string} ref */
function notFound(type, ref) { return new WpApiError(`${type} ${ref} not found.`, { status: 404, code: `wp_mcp_${type}_not_found` }); }
