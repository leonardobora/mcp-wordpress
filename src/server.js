#!/usr/bin/env node

/**
 * MCP Server for WordPress REST API.
 *
 * Provides tools to list, read, and edit WordPress pages/posts and their
 * shortcode content directly from Claude Code.
 *
 * Environment variables:
 *   WP_SITE_URL        — e.g. https://your-site.com
 *   WP_USERNAME        — WordPress username with Editor/Admin role
 *   WP_APP_PASSWORD    — Application Password (Users > Profile > Application Passwords)
 *   WP_FLUSH_ENDPOINT  — (optional) Custom REST namespace for cache flush (default: wp-mcp/v1/flush-cache)
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { WPClient } from "./wp-client.js";
import {
  parseShortcodes,
  buildShortcode,
  replaceShortcode,
  insertNearShortcode,
} from "./shortcode-utils.js";

// ------------------------------------------------------------------ boot

const { WP_SITE_URL, WP_USERNAME, WP_APP_PASSWORD, WP_FLUSH_ENDPOINT } = process.env;

if (!WP_SITE_URL || !WP_USERNAME || !WP_APP_PASSWORD) {
  console.error(
    "Missing env vars. Required: WP_SITE_URL, WP_USERNAME, WP_APP_PASSWORD"
  );
  process.exit(1);
}

const wp = new WPClient({
  siteUrl: WP_SITE_URL,
  username: WP_USERNAME,
  appPassword: WP_APP_PASSWORD,
  flushEndpoint: WP_FLUSH_ENDPOINT || "wp-mcp/v1/flush-cache",
});

const server = new McpServer({
  name: "mcp-wordpress",
  version: "1.0.0",
});

// ================================================================== helpers

/** Strip HTML tags for cleaner reading. */
function stripHtml(html) {
  return (html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** Extract rendered title from WP response. */
function title(obj) {
  return stripHtml(obj?.title?.rendered ?? obj?.title?.raw ?? "");
}

/** Format a page/post list item. */
function fmtListItem(item) {
  return `#${item.id}  ${title(item)}  [${item.slug}]  (${item.status})  modified: ${item.modified}`;
}

// ==================================================== tools: listing

server.tool(
  "wp_list_pages",
  "List WordPress pages with ID, title, slug and status.",
  {
    search: z.string().optional().describe("Search term to filter pages"),
    status: z
      .string()
      .optional()
      .describe("Filter by status: publish, draft, private (default: all)"),
  },
  async ({ search, status }) => {
    const pages = await wp.listPages({ search, status });
    const lines = pages.map(fmtListItem);
    return {
      content: [
        {
          type: "text",
          text: lines.length
            ? `Found ${lines.length} page(s):\n\n${lines.join("\n")}`
            : "No pages found.",
        },
      ],
    };
  }
);

server.tool(
  "wp_list_posts",
  "List WordPress posts with ID, title, slug and status.",
  {
    search: z.string().optional().describe("Search term to filter posts"),
    status: z.string().optional().describe("Filter by status"),
  },
  async ({ search, status }) => {
    const posts = await wp.listPosts({ search, status });
    const lines = posts.map(fmtListItem);
    return {
      content: [
        {
          type: "text",
          text: lines.length
            ? `Found ${lines.length} post(s):\n\n${lines.join("\n")}`
            : "No posts found.",
        },
      ],
    };
  }
);

// ==================================================== tools: reading

server.tool(
  "wp_get_page",
  "Get full content of a WordPress page by ID or slug. Returns raw content with shortcodes visible.",
  {
    id: z.number().optional().describe("Page ID"),
    slug: z.string().optional().describe("Page slug (alternative to ID)"),
  },
  async ({ id, slug }) => {
    let page;
    if (id) {
      page = await wp.getPage(id);
    } else if (slug) {
      page = await wp.getPageBySlug(slug);
    }

    if (!page) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const raw = page.content?.raw ?? page.content?.rendered ?? "";
    const info = [
      `# Page: ${title(page)}`,
      `ID: ${page.id}  |  Slug: ${page.slug}  |  Status: ${page.status}`,
      `Link: ${page.link}`,
      `Modified: ${page.modified}`,
      "",
      "## Raw Content",
      "```",
      raw,
      "```",
    ].join("\n");

    return { content: [{ type: "text", text: info }] };
  }
);

server.tool(
  "wp_get_post",
  "Get full content of a WordPress post by ID. Returns raw content.",
  {
    id: z.number().describe("Post ID"),
  },
  async ({ id }) => {
    const post = await wp.getPost(id);
    if (!post) {
      return { content: [{ type: "text", text: "Post not found." }] };
    }

    const raw = post.content?.raw ?? post.content?.rendered ?? "";
    const info = [
      `# Post: ${title(post)}`,
      `ID: ${post.id}  |  Slug: ${post.slug}  |  Status: ${post.status}`,
      `Link: ${post.link}`,
      "",
      "## Raw Content",
      "```",
      raw,
      "```",
    ].join("\n");

    return { content: [{ type: "text", text: info }] };
  }
);

// ==================================================== tools: shortcode analysis

server.tool(
  "wp_list_shortcodes",
  "Parse and list all shortcodes found in a page's content. Useful for understanding page structure.",
  {
    page_id: z.number().optional().describe("Page ID"),
    page_slug: z.string().optional().describe("Page slug (alternative to ID)"),
    filter_tag: z
      .string()
      .optional()
      .describe("Only list shortcodes with this tag name"),
  },
  async ({ page_id, page_slug, filter_tag }) => {
    let page;
    if (page_id) {
      page = await wp.getPage(page_id);
    } else if (page_slug) {
      page = await wp.getPageBySlug(page_slug);
    }

    if (!page) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const raw = page.content?.raw ?? page.content?.rendered ?? "";
    const shortcodes = parseShortcodes(raw, filter_tag);

    if (!shortcodes.length) {
      return {
        content: [
          {
            type: "text",
            text: `No shortcodes${filter_tag ? ` matching [${filter_tag}]` : ""} found in page "${title(page)}" (#${page.id}).`,
          },
        ],
      };
    }

    const lines = shortcodes.map((sc, i) => {
      const attrStr = Object.entries(sc.attrs)
        .map(([k, v]) => `  ${k}="${v}"`)
        .join("\n");
      return `### ${i + 1}. [${sc.tag}]\n${attrStr || "  (no attributes)"}\n`;
    });

    return {
      content: [
        {
          type: "text",
          text: `# Shortcodes in "${title(page)}" (#${page.id})\n\nTotal: ${shortcodes.length}\n\n${lines.join("\n")}`,
        },
      ],
    };
  }
);

// ==================================================== tools: editing

server.tool(
  "wp_update_page_content",
  "Replace the entire raw content of a WordPress page. Use wp_get_page first to read current content, modify it, then pass the full new content here.",
  {
    id: z.number().describe("Page ID"),
    content: z.string().describe("New raw content for the page (full replacement)"),
  },
  async ({ id, content }) => {
    const updated = await wp.updatePage(id, { content });
    return {
      content: [
        {
          type: "text",
          text: `Page "${title(updated)}" (#${updated.id}) updated successfully.\nLink: ${updated.link}`,
        },
      ],
    };
  }
);

server.tool(
  "wp_update_post_content",
  "Replace the entire raw content of a WordPress post.",
  {
    id: z.number().describe("Post ID"),
    content: z.string().describe("New raw content (full replacement)"),
  },
  async ({ id, content }) => {
    const updated = await wp.updatePost(id, { content });
    return {
      content: [
        {
          type: "text",
          text: `Post "${title(updated)}" (#${updated.id}) updated successfully.`,
        },
      ],
    };
  }
);

server.tool(
  "wp_replace_shortcode",
  "Find a specific shortcode in a page and replace it with new content. Identifies the shortcode by tag name and optionally by an attribute value for disambiguation.",
  {
    page_id: z.number().describe("Page ID"),
    tag: z.string().describe("Shortcode tag to find (e.g. ccc_page_hero)"),
    match_attr: z
      .string()
      .optional()
      .describe('Attribute name to match for disambiguation (e.g. "title")'),
    match_value: z
      .string()
      .optional()
      .describe("Value the match_attr must contain"),
    new_shortcode: z
      .string()
      .describe("Full replacement shortcode string (e.g. [ccc_page_hero title=\"New\"])"),
  },
  async ({ page_id, tag, match_attr, match_value, new_shortcode }) => {
    const page = await wp.getPage(page_id);
    if (!page) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const raw = page.content?.raw ?? "";
    const shortcodes = parseShortcodes(raw, tag);

    if (!shortcodes.length) {
      return {
        content: [
          { type: "text", text: `No [${tag}] shortcode found in page #${page_id}.` },
        ],
      };
    }

    // Find the right one
    let target = shortcodes[0];
    if (match_attr && match_value) {
      target =
        shortcodes.find(
          (sc) =>
            sc.attrs[match_attr] &&
            sc.attrs[match_attr].includes(match_value)
        ) ?? shortcodes[0];
    }

    const newContent = replaceShortcode(raw, target.raw, new_shortcode);
    const updated = await wp.updatePage(page_id, { content: newContent });

    return {
      content: [
        {
          type: "text",
          text: `Replaced [${tag}] in "${title(updated)}" (#${updated.id}).\n\nOld:\n${target.raw}\n\nNew:\n${new_shortcode}`,
        },
      ],
    };
  }
);

server.tool(
  "wp_insert_shortcode",
  "Insert a new shortcode into a page, positioned before or after an existing shortcode.",
  {
    page_id: z.number().describe("Page ID"),
    anchor_tag: z
      .string()
      .describe("Shortcode tag to position relative to (e.g. ccc_feature_cards)"),
    anchor_match_attr: z.string().optional().describe("Attribute to disambiguate anchor"),
    anchor_match_value: z.string().optional().describe("Value for disambiguation"),
    position: z
      .enum(["before", "after"])
      .describe("Insert before or after the anchor shortcode"),
    new_content: z
      .string()
      .describe("Content to insert (shortcode string or any HTML)"),
  },
  async ({
    page_id,
    anchor_tag,
    anchor_match_attr,
    anchor_match_value,
    position,
    new_content,
  }) => {
    const page = await wp.getPage(page_id);
    if (!page) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const raw = page.content?.raw ?? "";
    const shortcodes = parseShortcodes(raw, anchor_tag);

    if (!shortcodes.length) {
      return {
        content: [
          {
            type: "text",
            text: `No [${anchor_tag}] shortcode found in page #${page_id}.`,
          },
        ],
      };
    }

    let anchor = shortcodes[0];
    if (anchor_match_attr && anchor_match_value) {
      anchor =
        shortcodes.find(
          (sc) =>
            sc.attrs[anchor_match_attr] &&
            sc.attrs[anchor_match_attr].includes(anchor_match_value)
        ) ?? shortcodes[0];
    }

    const newRaw = insertNearShortcode(raw, anchor.raw, new_content, position);
    const updated = await wp.updatePage(page_id, { content: newRaw });

    return {
      content: [
        {
          type: "text",
          text: `Inserted content ${position} [${anchor_tag}] in "${title(updated)}" (#${updated.id}).`,
        },
      ],
    };
  }
);

// ==================================================== tools: media

server.tool(
  "wp_list_media",
  "List media files (images) in the WordPress media library with URLs.",
  {
    search: z.string().optional().describe("Search term"),
    per_page: z.number().optional().describe("Results per page (default 20)"),
  },
  async ({ search, per_page }) => {
    const media = await wp.listMedia({ search, perPage: per_page });
    const lines = media.map((m) => {
      const t = stripHtml(m.title?.rendered ?? "");
      return `#${m.id}  ${t}\n  URL: ${m.source_url}\n  Alt: ${m.alt_text || "(none)"}`;
    });

    return {
      content: [
        {
          type: "text",
          text: lines.length
            ? `Found ${lines.length} media item(s):\n\n${lines.join("\n\n")}`
            : "No media found.",
        },
      ],
    };
  }
);

// ==================================================== tools: Elementor

server.tool(
  "wp_elementor_get_shortcode_content",
  "Get the shortcode content from an Elementor page's widget. Elementor stores all shortcodes inside _elementor_data, not in post_content. Use this to read what's actually rendered.",
  {
    page_id: z.number().describe("Page ID"),
  },
  async ({ page_id }) => {
    const data = await wp.getPageRaw(page_id);
    if (!data) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const elData = data.meta?._elementor_data;
    if (!elData) {
      return { content: [{ type: "text", text: "No Elementor data found. Page may use post_content directly." }] };
    }

    const parsed = typeof elData === "string" ? JSON.parse(elData) : elData;

    // Walk tree to find shortcode widgets
    function extractShortcodes(nodes) {
      let result = "";
      for (const node of nodes) {
        if (node.widgetType === "shortcode") {
          result += (node.settings?.shortcode || "") + "\n";
        } else if (node.widgetType === "text-editor") {
          result += (node.settings?.editor || "") + "\n";
        }
        if (node.elements?.length) result += extractShortcodes(node.elements);
      }
      return result;
    }

    const scContent = extractShortcodes(parsed);
    const shortcodes = parseShortcodes(scContent);
    const listing = shortcodes.map((sc, i) => `${i + 1}. [${sc.tag}]`).join("\n");

    return {
      content: [
        {
          type: "text",
          text: `# Elementor content for page #${page_id}\n\nShortcodes found:\n${listing}\n\n## Raw content\n\`\`\`\n${scContent}\n\`\`\``,
        },
      ],
    };
  }
);

server.tool(
  "wp_elementor_update_shortcode_content",
  "Update the shortcode content inside an Elementor page widget. This modifies _elementor_data directly. IMPORTANT: After updating, call wp_flush_cache to clear Elementor and page caches.",
  {
    page_id: z.number().describe("Page ID"),
    new_content: z
      .string()
      .describe("Full shortcode content to replace the widget's shortcode field"),
  },
  async ({ page_id, new_content }) => {
    const data = await wp.getPageRaw(page_id);
    if (!data) {
      return { content: [{ type: "text", text: "Page not found." }] };
    }

    const elData = data.meta?._elementor_data;
    if (!elData) {
      return { content: [{ type: "text", text: "No Elementor data found." }] };
    }

    const parsed = typeof elData === "string" ? JSON.parse(elData) : elData;

    // Find and update the first shortcode widget
    function updateFirstShortcode(nodes) {
      for (const node of nodes) {
        if (node.widgetType === "shortcode") {
          node.settings.shortcode = new_content;
          return true;
        }
        if (node.elements?.length && updateFirstShortcode(node.elements)) {
          return true;
        }
      }
      return false;
    }

    if (!updateFirstShortcode(parsed)) {
      return { content: [{ type: "text", text: "No shortcode widget found in Elementor data." }] };
    }

    await wp.updatePageMeta(page_id, {
      _elementor_data: JSON.stringify(parsed),
    });

    const shortcodes = parseShortcodes(new_content);
    const listing = shortcodes.map((sc, i) => `${i + 1}. [${sc.tag}]`).join("\n");

    return {
      content: [
        {
          type: "text",
          text: `Elementor data updated for page #${page_id}.\n\nNew structure:\n${listing}\n\nIMPORTANT: Call wp_flush_cache to clear caches.`,
        },
      ],
    };
  }
);

// ==================================================== tools: cache

server.tool(
  "wp_flush_cache",
  "Flush WordPress, Elementor, and page caches. Requires the mcp-wordpress-flush-cache mu-plugin on the server (see examples/).",
  {
    page_id: z
      .number()
      .optional()
      .describe("Specific page ID to clear Elementor CSS for"),
  },
  async ({ page_id }) => {
    try {
      const result = await wp.flushCache(page_id);
      return {
        content: [
          {
            type: "text",
            text: `Cache flushed:\n${result.actions.join("\n")}`,
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: "text",
            text: `Cache flush failed: ${err.message}\nMake sure mcp-wordpress-flush-cache.php is in wp-content/mu-plugins/ (see examples/ in the repo).`,
          },
        ],
      };
    }
  }
);

// ==================================================== tools: site info

server.tool(
  "wp_site_info",
  "Get basic WordPress site information (name, URL, description).",
  {},
  async () => {
    const info = await wp.getSiteInfo();
    const text = [
      `Name: ${info.name}`,
      `Description: ${info.description}`,
      `URL: ${info.url}`,
      `Home: ${info.home}`,
      `Namespaces: ${(info.namespaces || []).join(", ")}`,
    ].join("\n");

    return { content: [{ type: "text", text }] };
  }
);

// ================================================================== start

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MCP WordPress server error:", err);
  process.exit(1);
});
