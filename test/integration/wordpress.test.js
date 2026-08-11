// @ts-check

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MediaResource } from "../../src/wp/resources/media.js";
import { WPClient } from "../../src/wp-client.js";
import { WpApiError } from "../../src/wp/errors.js";

const enabled = process.env.WP_MCP_IT === "1";
const directory = path.dirname(fileURLToPath(import.meta.url));
/** @type {any} */ let credentials;
/** @type {WPClient} */ let editor;
/** @type {WPClient} */ let contributor;
/** @type {number[]} */ const posts = [];
/** @type {number[]} */ const media = [];
/** @type {number[]} */ const categories = [];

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
});

test("editor authenticates and exposes capabilities", { skip: !enabled }, async () => {
  const user = await editor.request("/users/me?context=edit");
  assert.equal(user.slug, "mcpbot");
  assert.equal(user.capabilities.edit_posts, true);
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
