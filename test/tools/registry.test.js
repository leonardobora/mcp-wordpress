// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/registry.js";

test("registry exposes compatibility and v1.1 CRUD tools exactly once", () => {
  const names = tools.map((tool) => tool.name);
  assert.equal(names.length, 80);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names, [
    "wp_list_pages",
    "wp_list_posts",
    "wp_get_page",
    "wp_get_post",
    "wp_update_page_content",
    "wp_update_post_content",
    "wp_list_media",
    "wp_create_post",
    "wp_update_post",
    "wp_delete_post",
    "wp_create_page",
    "wp_update_page",
    "wp_delete_page",
    "wp_list_categories",
    "wp_create_category",
    "wp_ensure_category",
    "wp_update_category",
    "wp_delete_category",
    "wp_list_tags",
    "wp_create_tag",
    "wp_ensure_tag",
    "wp_update_tag",
    "wp_delete_tag",
    "wp_upload_media",
    "wp_get_media",
    "wp_update_media",
    "wp_delete_media",
    "wp_set_featured_image",
    "wp_list_shortcodes",
    "wp_replace_shortcode",
    "wp_insert_shortcode",
    "wp_elementor_get_shortcode_content",
    "wp_elementor_update_shortcode_content",
    "wp_blocks_list",
    "wp_blocks_get",
    "wp_blocks_find",
    "wp_blocks_insert",
    "wp_blocks_replace",
    "wp_blocks_update",
    "wp_blocks_delete",
    "wp_blocks_move",
    "wp_list_revisions",
    "wp_get_revision",
    "wp_diff_revision",
    "wp_restore_revision",
    "wp_list_sidebars",
    "wp_list_widgets",
    "wp_get_widget",
    "wp_create_widget",
    "wp_update_widget",
    "wp_delete_widget",
    "wp_move_widget",
    "wp_list_content_blocks",
    "wp_get_content_block",
    "wp_update_content_block",
    "wp_list_menus",
    "wp_get_menu",
    "wp_create_menu",
    "wp_update_menu",
    "wp_delete_menu",
    "wp_list_menu_locations",
    "wp_assign_menu_location",
    "wp_list_menu_items",
    "wp_get_menu_item",
    "wp_create_menu_item",
    "wp_update_menu_item",
    "wp_delete_menu_item",
    "wp_get_settings",
    "wp_update_settings",
    "wp_set_blocksy_page_layout",
    "wp_list_synced_patterns",
    "wp_get_synced_pattern",
    "wp_create_synced_pattern",
    "wp_update_synced_pattern",
    "wp_delete_synced_pattern",
    "wp_list_block_patterns",
    "wp_get_block_pattern",
    "wp_whoami",
    "wp_flush_cache",
    "wp_site_info",
  ]);
});

test("README and package metadata match the runtime registry", async () => {
  const { readFile } = await import("node:fs/promises");
  const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
  const advertised = readme.match(/\*\*(\d+) tools\*\*/);
  assert.ok(advertised, "README must advertise a tool count");
  assert.equal(Number(advertised[1]), tools.length);

  const manifest = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );
  const elementorModule = await import("../../src/tools/elementor.js");
  assert.equal(elementorModule.tools.length, 2);
  assert.equal(typeof manifest.version, "string");
  for (const tool of tools) {
    assert.match(tool.name, /^wp_[a-z0-9_]+$/, `${tool.name} must stay wp_-prefixed`);
  }
});
