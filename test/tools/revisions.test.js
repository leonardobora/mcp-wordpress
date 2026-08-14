// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/revisions.js";

test("revision list uses the nested REST controller and reports pagination", async () => {
  const wp = revisionWpStub();
  const result = await findTool("wp_list_revisions").handler({ wp }, {
    ref: 7, post_type: "page", page: 1, per_page: 20,
  });
  assert.match(result.content[0].text, /#31/);
  assert.match(result.content[0].text, /Page 1 of 1/);
  assert.match(wp.pagedPath, /\/pages\/7\/revisions\?/);
});

test("revision restore falls back to an honest core rewrite", async () => {
  const wp = revisionWpStub();
  const plan = await findTool("wp_restore_revision").handler({ wp }, {
    ref: 7, post_type: "page", revision_id: 31,
  });
  assert.equal(plan.effects[0].endpoint, "/pages/7");
  assert.deepEqual(plan.effects[0].body, { title: "Old", excerpt: "Old excerpt", content: "Old content" });
  assert.match(plan.summary, /core REST rewrite/);
});

/** @param {string} name */
function findTool(name) {
  const definition = tools.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

function revisionWpStub() {
  return {
    pagedPath: "",
    async getSiteInfo() { return { routes: {} }; },
    /** @param {string} path */
    async request(path) {
      if (path === "/pages/7?context=edit") {
        return { id: 7, title: { raw: "Now" }, excerpt: { raw: "Now excerpt" }, content: { raw: "Now content" }, modified_gmt: "2026-08-11T10:00:00" };
      }
      if (path === "/pages/7/revisions/31?context=edit") {
        return { id: 31, parent: 7, author: 1, title: { raw: "Old" }, excerpt: { raw: "Old excerpt" }, content: { raw: "Old content" }, modified_gmt: "2026-08-10T10:00:00" };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
    /** @param {string} path */
    async requestPaged(path) {
      this.pagedPath = path;
      return { items: [{ id: 31, author: 1, modified_gmt: "2026-08-10T10:00:00" }], total: 1, totalPages: 1, page: 1, perPage: 20 };
    },
  };
}
