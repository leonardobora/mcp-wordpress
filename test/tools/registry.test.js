// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/registry.js";

test("registry exposes compatibility and v1.1 CRUD tools exactly once", () => {
  const names = tools.map((tool) => tool.name);
  assert.equal(names.length, 36);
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
    "wp_whoami",
    "wp_flush_cache",
    "wp_site_info",
  ]);
});
