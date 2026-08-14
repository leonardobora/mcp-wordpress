// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { PostsResource } from "../../../src/wp/resources/posts.js";
import { WpApiError } from "../../../src/wp/errors.js";

test("PostsResource resolves slugs with edit context", async () => {
  /** @type {string[]} */
  const paths = [];
  const resource = new PostsResource({
    request: async (/** @type {string} */ path) => {
      paths.push(path);
      return [{ id: 9, slug: "hello" }];
    },
  }, "posts");
  assert.equal((await resource.resolve("hello")).id, 9);
  assert.match(paths[0], /^\/posts\?/);
  assert.match(paths[0], /slug=hello/);
  assert.match(paths[0], /context=edit/);
});

test("concurrency guard accepts WordPress and ISO timestamp forms", async () => {
  const resource = new PostsResource({
    request: async () => ({ modified_gmt: "2026-08-10T12:00:00" }),
  }, "posts");
  await resource.assertUnmodified(3, "2026-08-10T12:00:00Z");
});

test("concurrency guard raises a structured 409 conflict", async () => {
  const resource = new PostsResource({
    request: async () => ({ modified_gmt: "2026-08-10T12:01:00" }),
  }, "pages");
  await assert.rejects(
    resource.assertUnmodified(3, "2026-08-10T12:00:00"),
    (/** @type {unknown} */ error) => {
      assert.ok(error instanceof WpApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, "wp_mcp_conflict");
      return true;
    },
  );
});
