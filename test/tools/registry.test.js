// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/registry.js";

test("registry exposes the compatibility set exactly once", () => {
  const names = tools.map((tool) => tool.name);
  assert.equal(names.length, 14);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names, [
    "wp_list_pages",
    "wp_list_posts",
    "wp_get_page",
    "wp_get_post",
    "wp_update_page_content",
    "wp_update_post_content",
    "wp_list_media",
    "wp_list_shortcodes",
    "wp_replace_shortcode",
    "wp_insert_shortcode",
    "wp_elementor_get_shortcode_content",
    "wp_elementor_update_shortcode_content",
    "wp_flush_cache",
    "wp_site_info",
  ]);
});
