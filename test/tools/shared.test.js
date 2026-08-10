// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { WpApiError } from "../../src/wp/errors.js";
import { PostStatus, PositiveId, renderWpApiError, wrap } from "../../src/tools/_shared.js";

test("shared schemas reject unsafe IDs and unknown statuses", () => {
  assert.equal(PositiveId.safeParse(1).success, true);
  assert.equal(PositiveId.safeParse(1.5).success, false);
  assert.equal(PositiveId.safeParse(0).success, false);
  assert.equal(PostStatus.safeParse("published").success, false);
});

test("renderWpApiError includes endpoint, capability, and suggestion", () => {
  const text = renderWpApiError(
    new WpApiError("Cannot publish", {
      status: 403,
      statusText: "Forbidden",
      code: "rest_cannot_publish",
      endpoint: "POST /wp/v2/posts",
    }),
    "publish_posts",
  );
  assert.match(text, /HTTP {5}403 Forbidden/);
  assert.match(text, /Needs {4}publish_posts/);
  assert.match(text, /status:"draft"/);
});

test("wrap converts structured exceptions to MCP tool errors", async () => {
  const handler = wrap(
    {
      capability: "edit_posts",
      handler: async () => {
        throw new WpApiError("Denied", {
          status: 403,
          code: "rest_cannot_edit",
          endpoint: "POST /wp/v2/posts/2",
        });
      },
    },
    {},
  );
  const result = await handler({});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /rest_cannot_edit/);
});

test("wrap renders dry runs without executing effects", async () => {
  let writes = 0;
  const context = {
    wp: {
      request: async () => {
        writes += 1;
      },
    },
  };
  const handler = wrap(
    {
      handler: async () => ({
        summary: "Update post #2",
        effects: [{
          verb: "POST",
          endpoint: "/posts/2",
          body: { title: "New" },
          before: { title: "Old" },
          after: { title: "New" },
          diffKind: "fields",
        }],
      }),
    },
    context,
  );
  const result = await handler({ dry_run: true });
  assert.equal(writes, 0);
  assert.match(result.content[0].text, /Dry run — no changes made/);
  assert.match(result.content[0].text, /\| title \| Old \| New \|/);
});

test("wrap executes the same effect plan when dry_run is false", async () => {
  /** @type {any[]} */
  const calls = [];
  const handler = wrap(
    {
      handler: async () => ({
        summary: "Update post #2",
        effects: [{
          verb: "POST",
          endpoint: "/posts/2",
          body: { title: "New" },
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [response]) => `Updated #${response.id}`,
      }),
    },
    {
      wp: {
        request: async (/** @type {string} */ endpoint, /** @type {any} */ options) => {
          calls.push({ endpoint, options });
          return { id: 2 };
        },
      },
    },
  );
  const result = await handler({ dry_run: false });
  assert.equal(result.content[0].text, "Updated #2");
  assert.deepEqual(calls, [{
    endpoint: "/posts/2",
    options: {
      method: "POST",
      root: undefined,
      body: JSON.stringify({ title: "New" }),
    },
  }]);
});

test("WP_MCP_DRY_RUN forces preview mode", async () => {
  const previous = process.env.WP_MCP_DRY_RUN;
  process.env.WP_MCP_DRY_RUN = "1";
  try {
    const handler = wrap(
      {
        handler: async () => ({
          summary: "Forced preview",
          effects: [{ verb: "POST", endpoint: "/posts/2" }],
        }),
      },
      { wp: { request: async () => assert.fail("must not write") } },
    );
    const result = await handler({ dry_run: false });
    assert.match(result.content[0].text, /Forced preview/);
  } finally {
    if (previous === undefined) delete process.env.WP_MCP_DRY_RUN;
    else process.env.WP_MCP_DRY_RUN = previous;
  }
});
