// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools as menuTools } from "../../src/tools/menus.js";
import { tools as settingsTools } from "../../src/tools/settings.js";
import { wrap } from "../../src/tools/_shared.js";
import { tools as patternTools } from "../../src/tools/patterns.js";
import { MenusResource } from "../../src/wp/resources/menus.js";

test("menu location resource normalizes WordPress' slug-keyed response to an array", async () => {
  const client = {
    async request() {
      return {
        footer: { name: "footer", description: "Footer Menu", menu: 0 },
        menu_1: { name: "menu_1", description: "Header Menu", menu: 4 },
      };
    },
  };
  const locations = await new MenusResource(client).listLocations();
  assert.deepEqual(locations.map((location) => location.name), ["footer", "menu_1"]);
});

test("menu location assignment writes the menu because locations are read-only", async () => {
  const wp = classicWpStub();
  const plan = await find(menuTools, "wp_assign_menu_location").handler({ wp }, { ref: 4, location: "menu_1" });
  assert.equal(plan.effects[0].endpoint, "/menus/4");
  assert.deepEqual(plan.effects[0].body, { locations: ["footer", "menu_1"] });
});

test("custom menu item create emits the complete REST payload", async () => {
  const plan = await find(menuTools, "wp_create_menu_item").handler({ wp: classicWpStub() }, {
    title: "Notícias", type: "custom", status: "publish", menus: 4,
    url: "https://example.com/noticias", target: "", dry_run: true,
  });
  assert.deepEqual(plan.effects[0].body, {
    title: "Notícias", type: "custom", status: "publish", target: "",
    url: "https://example.com/noticias", menus: 4,
  });
});

test("settings require a valid distinct static front page", async () => {
  const definition = find(settingsTools, "wp_update_settings");
  await assert.rejects(
    definition.handler({ wp: classicWpStub() }, { show_on_front: "page", page_on_front: 0 }),
    (error) => Boolean(error && typeof error === "object" && "code" in error && error.code === "wp_mcp_front_page_required"),
  );
  const plan = await definition.handler({ wp: classicWpStub() }, { show_on_front: "page", page_on_front: 9, page_for_posts: 10 });
  assert.deepEqual(plan.effects[0].body, { show_on_front: "page", page_on_front: 9, page_for_posts: 10 });
});

test("Blocksy page layout reads protected state and supports dry-run through the companion", async () => {
  /** @type {Array<{endpoint:string,options:any}>} */
  const calls = [];
  const wp = {
    getSiteInfo: async () => ({ routes: { "/wp-mcp/v1/blocksy/page-layout": {} } }),
    request: async (/** @type {string} */ endpoint, /** @type {any} */ options) => {
      calls.push({ endpoint, options });
      return { page_id: 12, sidebar: "inherit", page_structure_type: "default" };
    },
  };
  const definition = settingsTools.find((tool) => tool.name === "wp_set_blocksy_page_layout");
  assert.ok(definition);
  const result = await wrap(definition, { wp })({ page_id: 12, sidebar: "right", dry_run: true });
  assert.match(result.content[0].text, /inherit/);
  assert.match(result.content[0].text, /right/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "/wp-mcp/v1/blocksy/page-layout?page_id=12");
});

test("registered pattern lookup is exact and read-only", async () => {
  const result = await find(patternTools, "wp_get_block_pattern").handler({ wp: classicWpStub() }, { name: "core/query-standard-posts", include_content: false });
  assert.match(result.content[0].text, /core\/query-standard-posts/);
  assert.doesNotMatch(result.content[0].text, /<!-- wp:/);
});

/** @param {any[]} definitions @param {string} name */
function find(definitions, name) {
  const definition = definitions.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

function classicWpStub() {
  return {
    /** @param {string} path */
    async request(path) {
      if (path === "/menus/4?context=edit") return { id: 4, name: "Main", slug: "main", locations: ["footer"], auto_add: false };
      if (path === "/menu-locations?context=edit") return [{ name: "menu_1", description: "Header", menu: 0 }];
      if (path === "/settings") return { title: "Site", show_on_front: "posts", page_on_front: 0, page_for_posts: 0 };
      if (path === "/block-patterns/patterns") return [{ name: "core/query-standard-posts", title: "Standard", source: "core", categories: ["posts"], content: "<!-- wp:query /-->" }];
      throw new Error(`Unexpected request: ${path}`);
    },
  };
}
