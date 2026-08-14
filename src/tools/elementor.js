// @ts-check

import { z } from "zod";
import { WpApiError } from "../wp/errors.js";
import { PositiveId, defineTools } from "./_shared.js";

function unsupported() {
  throw new WpApiError(
    "Elementor document access through protected post meta is not supported.",
    {
      status: 501,
      code: "elementor_rest_unsupported",
      endpoint: "POST /wp-mcp/v1/elementor/document",
      suggestion:
        "Use regular post_content tools until the optional v1.4 Elementor helper endpoint is installed.",
    },
  );
}

export const tools = defineTools([
  {
    name: "wp_elementor_get_shortcode_content",
    description:
      "Experimental and currently unavailable: Elementor protected meta is not exposed safely by WordPress REST.",
    capability: "edit_page plus the optional Elementor helper endpoint",
    schema: { page_id: PositiveId.describe("Page ID") },
    handler: unsupported,
  },
  {
    name: "wp_elementor_update_shortcode_content",
    description:
      "Experimental and currently unavailable: direct _elementor_data writes are silently discarded by WordPress REST.",
    capability: "edit_page plus the optional Elementor helper endpoint",
    schema: {
      page_id: PositiveId.describe("Page ID"),
      new_content: z.string().describe("Full Elementor shortcode widget content"),
    },
    handler: unsupported,
  },
]);
