// @ts-check

import assert from "node:assert/strict";
import test from "node:test";

import { WPClient } from "../../src/wp-client.js";
import { WpApiError } from "../../src/wp/errors.js";

const credentials = {
  siteUrl: "https://example.test",
  username: "editor",
  appPassword: "never expose this password",
};

test("request returns null for an empty 204 response", async () => {
  const client = new WPClient({
    ...credentials,
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  assert.equal(await client.request("/posts/1"), null);
});

test("request retries one idempotent 503 response", async () => {
  let calls = 0;
  const client = new WPClient({
    ...credentials,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ code: "rest_unavailable", message: "Later" }, { status: 503 })
        : Response.json([{ id: 1 }], {
            headers: { "X-WP-Total": "1", "X-WP-TotalPages": "1" },
          });
    },
  });
  const result = await client.requestPaged("/posts", { page: 1, perPage: 20 });
  assert.equal(calls, 2);
  assert.deepEqual(result.items, [{ id: 1 }]);
  assert.equal(result.total, 1);
});

test("request does not retry a non-idempotent POST", async () => {
  let calls = 0;
  const client = new WPClient({
    ...credentials,
    fetchImpl: async () => {
      calls += 1;
      return Response.json({ code: "rest_unavailable", message: "Later" }, { status: 503 });
    },
  });

  await assert.rejects(
    client.request("/posts", { method: "POST", body: "{}" }),
    (/** @type {unknown} */ error) => error instanceof WpApiError && error.status === 503,
  );
  assert.equal(calls, 1);
});

test("network errors are structured and do not leak credentials", async () => {
  const client = new WPClient({
    ...credentials,
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });

  await assert.rejects(client.request("/posts?password=also-hidden"), (/** @type {unknown} */ error) => {
    assert.ok(error instanceof WpApiError);
    assert.equal(error.code, "network_error");
    assert.equal(error.endpoint, "GET /posts");
    assert.doesNotMatch(JSON.stringify(error), /never expose this password|also-hidden/);
    return true;
  });
});

test("Elementor document methods refuse when the companion route is absent", async () => {
  const client = new WPClient({
    ...credentials,
    fetchImpl: async () => Response.json({ routes: { "/wp/v2/posts": {} } }),
  });
  await assert.rejects(client.getPageRaw(1), { code: "elementor_rest_unsupported" });
  await assert.rejects(client.updatePageMeta(1, { shortcode: "[x]" }), {
    code: "elementor_rest_unsupported",
  });
});

test("Elementor document methods read and write through the companion route", async () => {
  /** @type {{url: string, method: string, body: string | undefined}[]} */
  const calls = [];
  const client = new WPClient({
    ...credentials,
    fetchImpl: async (/** @type {any} */ url, /** @type {any} */ options) => {
      calls.push({ url: String(url), method: options.method, body: options.body });
      if (String(url).endsWith("/wp-json")) {
        return Response.json({ routes: { "/wp-mcp/v1/elementor/document": {} } });
      }
      if (options.method === "POST") {
        return Response.json({
          success: true,
          page_id: 7,
          widget_id: "abc1234",
          previous_shortcode: "[old]",
          shortcode: "[new]",
          save_strategy: "elementor_document_api",
        });
      }
      return Response.json({
        page_id: 7,
        post_type: "page",
        element_count: 2,
        shortcode_widgets: [{ widget_id: "abc1234", shortcode: "[old]" }],
      });
    },
  });

  const document = await client.getPageRaw(7);
  assert.equal(document.shortcode_widgets[0].widget_id, "abc1234");
  assert.match(calls[1].url, /\/wp-json\/wp-mcp\/v1\/elementor\/document\?page_id=7$/);

  const written = await client.updatePageMeta(7, { widgetId: "abc1234", shortcode: "[new]" });
  assert.equal(written.shortcode, "[new]");
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(String(posts[0].body)), {
    page_id: 7,
    widget_id: "abc1234",
    shortcode: "[new]",
  });
});

test("external media downloads never receive WordPress authorization", async () => {
  /** @type {Headers | undefined} */
  let receivedHeaders;
  const client = new WPClient({
    ...credentials,
    fetchImpl: async (/** @type {any} */ _url, /** @type {any} */ options) => {
      receivedHeaders = new Headers(options.headers);
      return new Response(Buffer.from("image"), {
        headers: { "Content-Type": "image/jpeg" },
      });
    },
  });
  const result = await client.fetchExternal("https://cdn.example.test/photo.jpg");
  assert.equal(result.contentType, "image/jpeg");
  assert.equal(receivedHeaders?.has("Authorization"), false);
});
