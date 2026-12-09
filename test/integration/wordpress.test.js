// @ts-check

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MediaResource } from "../../src/wp/resources/media.js";
import { WPClient } from "../../src/wp-client.js";
import { WpApiError } from "../../src/wp/errors.js";
import { parseBlocks } from "../../src/blocks/parse.js";
import { serializeBlocks } from "../../src/blocks/serialize.js";
import { MenusResource } from "../../src/wp/resources/menus.js";
import { tools as toolDefinitions } from "../../src/registry.js";
import { wrap } from "../../src/tools/_shared.js";
import { buildNewsPortalHome, buildNewsPortalWidgets } from "../../src/portal/home.js";

const enabled = process.env.WP_MCP_IT === "1";
const directory = path.dirname(fileURLToPath(import.meta.url));
/** @type {any} */ let credentials;
/** @type {WPClient} */ let editor;
/** @type {WPClient} */ let contributor;
/** @type {number[]} */ const posts = [];
/** @type {number[]} */ const media = [];
/** @type {number[]} */ const categories = [];
/** @type {number[]} */ const pages = [];
/** @type {string[]} */ const widgets = [];
/** @type {number[]} */ const menus = [];
/** @type {number[]} */ const menuItems = [];
/** @type {number[]} */ const syncedPatterns = [];

before(async () => {
  if (!enabled) return;
  credentials = JSON.parse(await readFile(path.join(directory, ".credentials.json"), "utf8"));
  editor = new WPClient({ siteUrl: credentials.siteUrl, ...credentials.editor });
  contributor = new WPClient({ siteUrl: credentials.siteUrl, ...credentials.contributor });
});

after(async () => {
  if (!enabled) return;
  for (const id of posts) await editor.request(`/posts/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of media) await editor.request(`/media/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of categories) await editor.request(`/categories/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of pages) await editor.request(`/pages/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of widgets) await editor.request(`/widgets/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of menuItems) await editor.request(`/menu-items/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of menus) await editor.request(`/menus/${id}?force=true`, { method: "DELETE" }).catch(() => {});
  for (const id of syncedPatterns) await editor.request(`/blocks/${id}?force=true`, { method: "DELETE" }).catch(() => {});
});

test("editor authenticates and exposes capabilities", { skip: !enabled }, async () => {
  const user = await editor.request("/users/me?context=edit");
  assert.equal(user.slug, "mcpbot");
  assert.equal(user.capabilities.edit_posts, true);
  assert.equal(user.capabilities.edit_theme_options, true);
  assert.equal(user.capabilities.manage_options, true);
});

test("collection pagination returns WordPress total headers", { skip: !enabled }, async () => {
  const result = await editor.requestPaged("/posts?status=publish", { page: 1, perPage: 10 });
  assert.equal(result.items.length, 10);
  assert.ok(result.total >= 25);
  assert.ok(result.totalPages >= 3);
});

test("duplicate categories return term_exists with the existing ID", { skip: !enabled }, async () => {
  const created = await editor.request("/categories", {
    method: "POST",
    body: JSON.stringify({ name: `Integration ${Date.now()}` }),
  });
  categories.push(created.id);
  await assert.rejects(
    editor.request("/categories", {
      method: "POST",
      body: JSON.stringify({ name: created.name }),
    }),
    (error) => {
      if (!(error instanceof WpApiError) || error.code !== "term_exists") return false;
      const data = error.data;
      return Boolean(data && typeof data === "object" && "term_id" in data && data.term_id === created.id);
    },
  );
});

test("contributor cannot publish a post", { skip: !enabled }, async () => {
  await assert.rejects(
    contributor.request("/posts", {
      method: "POST",
      body: JSON.stringify({ title: "Forbidden publish", status: "publish" }),
    }),
    (error) => error instanceof WpApiError && error.status === 403 && error.code === "rest_cannot_publish",
  );
});

test("binary upload can become a post featured image", { skip: !enabled }, async () => {
  const attachment = await new MediaResource(editor).upload({
    source: { base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" },
    filename: "pixel.png",
    metadata: { alt_text: "Integration pixel" },
  });
  media.push(attachment.id);
  const post = await editor.request("/posts", {
    method: "POST",
    body: JSON.stringify({ title: "Featured image integration", status: "draft", featured_media: attachment.id }),
  });
  posts.push(post.id);
  assert.equal(post.featured_media, attachment.id);
  assert.equal(attachment.alt_text, "Integration pixel");
});

test("Gutenberg content written through the real editor REST controller round-trips byte exactly", { skip: !enabled }, async () => {
  const content = '<!-- wp:group {"metadata":{"name":"Integration"},"layout":{"type":"constrained"}} --><div class="wp-block-group"><!-- wp:heading {"anchor":"portal"} --><h2 class="wp-block-heading" id="portal">Portal</h2><!-- /wp:heading --><!-- wp:paragraph --><p>Conteúdo real.</p><!-- /wp:paragraph --></div><!-- /wp:group -->';
  const page = await editor.request("/pages", {
    method: "POST",
    body: JSON.stringify({ title: "Gutenberg integration", status: "draft", content }),
  });
  pages.push(page.id);
  const persisted = await editor.request(`/pages/${page.id}?context=edit`);
  assert.equal(persisted.content.raw, content);
  assert.equal(serializeBlocks(parseBlocks(persisted.content.raw)), content);
});

test("companion exposes scoped cache purge and restores a native revision", { skip: !enabled }, async () => {
  const index = await editor.getSiteInfo();
  assert.ok(index.routes["/wp-mcp/v1/flush-cache"]);
  assert.ok(index.routes["/wp-mcp/v1/revisions/restore"]);

  const original = "<!-- wp:paragraph --><p>Original revision content.</p><!-- /wp:paragraph -->";
  const changed = "<!-- wp:paragraph --><p>Changed revision content.</p><!-- /wp:paragraph -->";
  const current = "<!-- wp:paragraph --><p>Current revision content.</p><!-- /wp:paragraph -->";
  const page = await editor.request("/pages", {
    method: "POST", body: JSON.stringify({ title: "Revision integration", status: "draft", content: original }),
  });
  pages.push(page.id);
  await editor.request(`/pages/${page.id}`, {
    method: "POST", body: JSON.stringify({ content: changed }),
  });
  await editor.request(`/pages/${page.id}`, {
    method: "POST", body: JSON.stringify({ content: current }),
  });
  const revisions = await editor.request(`/pages/${page.id}/revisions?context=edit`);
  const revision = revisions.find((/** @type {any} */ candidate) => candidate.content?.raw === changed);
  assert.ok(revision?.id, "WordPress must retain the preceding saved content as a revision");

  const restored = await editor.request("/wp-mcp/v1/revisions/restore", {
    method: "POST", root: true, body: JSON.stringify({ post_id: page.id, revision_id: revision.id }),
  });
  assert.equal(restored.success, true);
  const persisted = await editor.request(`/pages/${page.id}?context=edit`);
  assert.equal(persisted.content.raw, changed);

  const purge = await editor.request("/wp-mcp/v1/flush-cache", {
    method: "POST", root: true, body: JSON.stringify({ page_id: page.id }),
  });
  assert.equal(purge.scope, "post");
  assert.equal(purge.page_id, page.id);
});

test("block widgets can be created, positioned, reordered, and deleted through core REST", { skip: !enabled }, async () => {
  const sidebars = await editor.request("/sidebars?context=edit");
  const target = sidebars.find((/** @type {any} */ sidebar) => sidebar.status === "active") ?? sidebars[0];
  assert.ok(target?.id, "Blocksy must register at least one sidebar");
  const content = "<!-- wp:paragraph --><p>Integration widget</p><!-- /wp:paragraph -->";
  const widget = await editor.request("/widgets", {
    method: "POST",
    body: JSON.stringify({
      id_base: "block",
      sidebar: target.id,
      instance: { raw: { content } },
    }),
  });
  widgets.push(widget.id);
  assert.equal(widget.instance.raw.content, content);
  assert.equal(widget.sidebar, target.id);

  const sidebar = await editor.request(`/sidebars/${target.id}?context=edit`);
  const ordered = [widget.id, ...sidebar.widgets.filter((/** @type {string} */ id) => id !== widget.id)];
  const reordered = await editor.request(`/sidebars/${target.id}`, {
    method: "POST",
    body: JSON.stringify({ widgets: ordered }),
  });
  assert.equal(reordered.widgets[0], widget.id);
});

test("classic menu, item, and location assignment work through their real controllers", { skip: !enabled }, async () => {
  const locations = await new MenusResource(editor).listLocations();
  assert.ok(locations.length > 0, "Blocksy must register a classic menu location");
  const menu = await editor.request("/menus", {
    method: "POST",
    body: JSON.stringify({ name: `Integration menu ${Date.now()}`, locations: [locations[0].name] }),
  });
  menus.push(menu.id);
  assert.ok(menu.locations.includes(locations[0].name));
  const item = await editor.request("/menu-items", {
    method: "POST",
    body: JSON.stringify({ title: "Integration link", type: "custom", status: "publish", url: "https://example.test/news", menus: menu.id }),
  });
  menuItems.push(item.id);
  const listed = await editor.requestPaged(`/menu-items?context=edit&menus=${menu.id}`, { page: 1, perPage: 20 });
  assert.equal(listed.items.some((/** @type {any} */ candidate) => candidate.id === item.id), true);
});

test("site settings can switch to a static page and be restored", { skip: !enabled }, async () => {
  const original = await editor.request("/settings");
  const page = await editor.request("/pages", {
    method: "POST", body: JSON.stringify({ title: "Static front integration", status: "draft" }),
  });
  pages.push(page.id);
  try {
    const updated = await editor.request("/settings", {
      method: "POST", body: JSON.stringify({ show_on_front: "page", page_on_front: page.id, page_for_posts: 0 }),
    });
    assert.equal(updated.show_on_front, "page");
    assert.equal(updated.page_on_front, page.id);
  } finally {
    await editor.request("/settings", {
      method: "POST",
      body: JSON.stringify({ show_on_front: original.show_on_front, page_on_front: original.page_on_front, page_for_posts: original.page_for_posts }),
    });
  }
});

test("synced patterns have CRUD while registered patterns remain readable", { skip: !enabled }, async () => {
  const content = "<!-- wp:paragraph --><p>Reusable integration content</p><!-- /wp:paragraph -->";
  const pattern = await editor.request("/blocks", {
    method: "POST", body: JSON.stringify({ title: "Integration synced pattern", content, status: "publish" }),
  });
  syncedPatterns.push(pattern.id);
  const fetched = await editor.request(`/blocks/${pattern.id}?context=edit`);
  assert.equal(fetched.content.raw, content);
  const registered = await editor.request("/block-patterns/patterns");
  assert.ok(Array.isArray(registered));
  assert.ok(registered.length > 0);
});

test("the portal recipe rebuilds a static C-H home through the real MCP tools", { skip: !enabled }, async () => {
  const suffix = Date.now();
  const categorySpecs = ["Geral", "Política", "Educação"].map((name, index) => ({
    name: `${name} ${suffix}`,
    slug: `portal-${index}-${suffix}`,
  }));
  for (const spec of categorySpecs) await callTool("wp_ensure_category", { ...spec, dry_run: false });
  const portalCategories = [];
  for (const spec of categorySpecs) {
    const found = await editor.request(`/categories?slug=${spec.slug}&context=edit`);
    assert.equal(found.length, 1);
    categories.push(found[0].id);
    portalCategories.push({ id: found[0].id, name: spec.name.replace(` ${suffix}`, "") });
  }

  const attachment = await new MediaResource(editor).upload({
    source: { base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" },
    filename: `portal-sponsor-${suffix}.png`,
    metadata: { alt_text: "Banner de patrocinador da integração" },
  });
  media.push(attachment.id);
  const sponsors = [1, 2, 3].map((number) => ({
    advertiser: `Patrocinador ${number}`,
    slot_key: `home-sponsor-${number}`,
    media: {
      id: attachment.id,
      source_url: attachment.source_url,
      width: attachment.media_details.width,
      height: attachment.media_details.height,
      alt_text: attachment.alt_text,
    },
    destination_url: `https://example.test/sponsor-${number}`,
  }));
  const content = buildNewsPortalHome({ categories: portalCategories, sponsors });
  const slug = `portal-home-${suffix}`;
  await callTool("wp_create_page", {
    title: "Portal Home Integration", slug, status: "publish", content, dry_run: false,
  });
  const foundPages = await editor.request(`/pages?slug=${slug}&context=edit`);
  assert.equal(foundPages.length, 1);
  const home = foundPages[0];
  pages.push(home.id);

  const originalSettings = await editor.request("/settings");
  try {
    await callTool("wp_update_settings", {
      show_on_front: "page", page_on_front: home.id, page_for_posts: 0, dry_run: false,
    });
    await callTool("wp_set_blocksy_page_layout", {
      page_id: home.id, sidebar: "right", dry_run: false,
    });

    const sidebars = await editor.request("/sidebars?context=edit");
    const sidebar = sidebars.find((/** @type {any} */ candidate) => candidate.status === "active") ?? sidebars[0];
    assert.ok(sidebar?.id);
    const portalWidgetIds = [];
    for (const widget of buildNewsPortalWidgets()) {
      const response = await callTool("wp_create_widget", {
        sidebar: sidebar.id, block_content: widget.content, auto_purge: false, dry_run: false,
      });
      const id = response.match(/^Widget (\S+) saved/m)?.[1];
      assert.ok(id, `Tool response must expose the created widget ID: ${response}`);
      widgets.push(id);
      portalWidgetIds.push(id);
    }
    for (let position = 0; position < portalWidgetIds.length; position += 1) {
      await callTool("wp_move_widget", {
        id: portalWidgetIds[position], sidebar: sidebar.id, position, dry_run: false,
      });
    }

    const settings = await editor.request("/settings");
    assert.equal(settings.show_on_front, "page");
    assert.equal(settings.page_on_front, home.id);
    const persisted = await editor.request(`/pages/${home.id}?context=edit`);
    assert.equal(persisted.content.raw, content);
    const ordered = await editor.request(`/sidebars/${sidebar.id}?context=edit`);
    assert.deepEqual(ordered.widgets.slice(0, 3), portalWidgetIds);

    const publicHtml = await (await fetch(credentials.siteUrl)).text();
    for (const marker of ["portal-breaking", "portal-category", "portal-latest", "portal-popular", "portal-sponsors", "portal-widget-popular", "portal-widget-latest", "portal-widget-categories"]) {
      assert.match(publicHtml, new RegExp(marker));
    }
  } finally {
    await editor.request("/settings", {
      method: "POST",
      body: JSON.stringify({
        show_on_front: originalSettings.show_on_front,
        page_on_front: originalSettings.page_on_front,
        page_for_posts: originalSettings.page_for_posts,
      }),
    });
  }
});

test("Elementor document route reads and rewrites one shortcode widget", { skip: !enabled }, async () => {
  const pageId = credentials.elementorPage;
  const reset = await editor.request("/wp-mcp/v1/elementor/document", {
    root: true,
    method: "POST",
    body: JSON.stringify({ page_id: pageId, shortcode: "[probe_shortcode]" }),
  });
  assert.equal(reset.success, true);

  const document = await editor.request(`/wp-mcp/v1/elementor/document?page_id=${pageId}`, { root: true });
  assert.equal(document.post_type, "page");
  assert.equal(document.shortcode_widgets.length, 1);
  const widgetId = document.shortcode_widgets[0].widget_id;
  assert.equal(document.shortcode_widgets[0].shortcode, "[probe_shortcode]");

  const replacement = '[probe_shortcode foo="bar" n=2]';
  const update = await editor.request("/wp-mcp/v1/elementor/document", {
    root: true,
    method: "POST",
    body: JSON.stringify({ page_id: pageId, widget_id: widgetId, shortcode: replacement }),
  });
  assert.equal(update.success, true);
  assert.equal(update.previous_shortcode, "[probe_shortcode]");

  const after = await editor.request(`/wp-mcp/v1/elementor/document?page_id=${pageId}`, { root: true });
  assert.equal(after.shortcode_widgets[0].shortcode, replacement);

  const meta = execFileSync("docker", [
    "compose", "-f", path.join(directory, "docker-compose.yml"), "run", "--rm", "cli",
    "wp", "post", "meta", "get", String(pageId), "_elementor_data", "--format=json",
  ], { encoding: "utf8" });
  const storedDocument = JSON.parse(JSON.parse(meta));
  assert.equal(storedDocument[0].elements[0].settings.shortcode, replacement);
  assert.match(String(update.save_strategy), /^(elementor_document_api|direct_meta_write)$/);
});

test("Elementor tools read through MCP and refuse an ambiguous document", { skip: !enabled }, async () => {
  const read = await callTool("wp_elementor_get_shortcode_content", { page_id: credentials.elementorPage });
  assert.match(read, /Shortcode widgets: 1/);
  assert.match(read, /probe_shortcode foo="bar" n=2/);

  const ambiguous = await wrap(
    toolDefinitions.find((tool) => tool.name === "wp_elementor_update_shortcode_content"),
    { wp: editor },
  )({ page_id: credentials.elementorMultiPage, new_content: "[probe_three]" });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.content[0].text, /elementor_ambiguous_widget/);

  const targeted = await callTool("wp_elementor_update_shortcode_content", {
    page_id: credentials.elementorMultiPage,
    widget_id: "w10a1b2",
    new_content: "[probe_two_updated]",
  });
  assert.match(targeted, /w10a1b2 updated/);
  const after = await editor.request(`/wp-mcp/v1/elementor/document?page_id=${credentials.elementorMultiPage}`, { root: true });
  assert.deepEqual(after.shortcode_widgets.map((/** @type {any} */ widget) => widget.shortcode), [
    "[probe_one]", "[probe_two_updated]",
  ]);
});

/** Call one registered MCP definition through the same wrapper used by the server. */
/** @param {string} name @param {any} args */
async function callTool(name, args) {
  const definition = toolDefinitions.find((candidate) => candidate.name === name);
  assert.ok(definition, `Tool ${name} must be registered`);
  const result = await wrap(definition, { wp: editor })(args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}
