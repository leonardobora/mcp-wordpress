// @ts-check

import { z } from "zod";
import { DryRun, PostStatus, PositiveId, Paging, defineTools, ok } from "./_shared.js";
import {
  formatListItem,
  formatPagination,
  stripHtml,
  title,
} from "./_format.js";

export const tools = defineTools([
  {
    name: "wp_list_pages",
    description: "List WordPress pages with ID, title, slug and status.",
    capability: "edit_pages for non-public statuses",
    schema: {
      search: z.string().optional().describe("Search term to filter pages"),
      status: PostStatus.optional().describe("Filter by status"),
      ...Paging,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { search, status, page, per_page }) => {
      const result = await wp.listPages({
        search,
        status,
        page,
        perPage: per_page,
      });
      const lines = result.items.map(formatListItem);
      return ok(
        lines.length
          ? `Found page results:\n\n${lines.join("\n")}\n\n${formatPagination(result)}`
          : `No pages found.\n\n${formatPagination(result)}`,
      );
    },
  },
  {
    name: "wp_list_posts",
    description: "List WordPress posts with ID, title, slug and status.",
    capability: "edit_posts for non-public statuses",
    schema: {
      search: z.string().optional().describe("Search term to filter posts"),
      status: PostStatus.optional().describe("Filter by status"),
      ...Paging,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { search, status, page, per_page }) => {
      const result = await wp.listPosts({
        search,
        status,
        page,
        perPage: per_page,
      });
      const lines = result.items.map(formatListItem);
      return ok(
        lines.length
          ? `Found post results:\n\n${lines.join("\n")}\n\n${formatPagination(result)}`
          : `No posts found.\n\n${formatPagination(result)}`,
      );
    },
  },
  {
    name: "wp_get_page",
    description:
      "Get full content of a WordPress page by ID or slug. Returns raw content with shortcodes visible.",
    capability: "edit_page",
    schema: {
      id: PositiveId.optional().describe("Page ID"),
      slug: z.string().min(1).optional().describe("Page slug (alternative to ID)"),
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id, slug }) => {
      const page = id ? await wp.getPage(id) : slug ? await wp.getPageBySlug(slug) : null;
      if (!page) return ok("Page not found.");
      const raw = page.content?.raw ?? page.content?.rendered ?? "";
      return ok([
        `# Page: ${title(page)}`,
        `ID: ${page.id}  |  Slug: ${page.slug}  |  Status: ${page.status}`,
        `Link: ${page.link}`,
        `Modified: ${page.modified_gmt ?? page.modified}`,
        "",
        "## Raw Content",
        "```",
        raw,
        "```",
      ].join("\n"));
    },
  },
  {
    name: "wp_get_post",
    description: "Get full content of a WordPress post by ID. Returns raw content.",
    capability: "edit_post",
    schema: { id: PositiveId.describe("Post ID") },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const post = await wp.getPost(id);
      if (!post) return ok("Post not found.");
      const raw = post.content?.raw ?? post.content?.rendered ?? "";
      return ok([
        `# Post: ${title(post)}`,
        `ID: ${post.id}  |  Slug: ${post.slug}  |  Status: ${post.status}`,
        `Link: ${post.link}`,
        `Modified: ${post.modified_gmt ?? post.modified}`,
        "",
        "## Raw Content",
        "```",
        raw,
        "```",
      ].join("\n"));
    },
  },
  {
    name: "wp_update_page_content",
    description:
      "Replace the entire raw content of a WordPress page. Read the page first and pass its full replacement content.",
    capability: "edit_page",
    schema: {
      id: PositiveId.describe("Page ID"),
      content: z.string().describe("New raw content for the full page"),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id, content }) => {
      const current = await wp.getPage(id);
      if (!current) return ok("Page not found.");
      const before = current.content?.raw ?? current.content?.rendered ?? "";
      return {
        summary: `Replace the full content of page #${id}`,
        effects: [{
          verb: "POST",
          endpoint: `/pages/${id}`,
          body: { content },
          before,
          after: content,
          diffKind: "text",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Page "${title(updated)}" (#${updated.id}) updated successfully.\nLink: ${updated.link}`,
      };
    },
  },
  {
    name: "wp_update_post_content",
    description: "Replace the entire raw content of a WordPress post.",
    capability: "edit_post",
    schema: {
      id: PositiveId.describe("Post ID"),
      content: z.string().describe("New raw content for the full post"),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id, content }) => {
      const current = await wp.getPost(id);
      if (!current) return ok("Post not found.");
      const before = current.content?.raw ?? current.content?.rendered ?? "";
      return {
        summary: `Replace the full content of post #${id}`,
        effects: [{
          verb: "POST",
          endpoint: `/posts/${id}`,
          body: { content },
          before,
          after: content,
          diffKind: "text",
        }],
        success: (/** @type {any[]} */ [updated]) =>
          `Post "${title(updated)}" (#${updated.id}) updated successfully.`,
      };
    },
  },
  {
    name: "wp_list_media",
    description: "List media files in the WordPress media library with URLs.",
    schema: {
      search: z.string().optional().describe("Search term"),
      ...Paging,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { search, per_page, page }) => {
      const result = await wp.listMedia({ search, perPage: per_page, page });
      const lines = result.items.map(
        (/** @type {any} */ item) =>
          `#${item.id}  ${stripHtml(item.title?.rendered ?? "")}\n  URL: ${item.source_url}\n  Alt: ${item.alt_text || "(none)"}`,
      );
      return ok(
        lines.length
          ? `Found media results:\n\n${lines.join("\n\n")}\n\n${formatPagination(result)}`
          : `No media found.\n\n${formatPagination(result)}`,
      );
    },
  },
]);
