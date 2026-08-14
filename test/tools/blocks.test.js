// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/blocks.js";
import { wrap } from "../../src/tools/_shared.js";

const canonical = [
  '<!-- wp:heading {"anchor":"top"} --><h2>Topo</h2><!-- /wp:heading -->',
  "\n",
  "<!-- wp:paragraph --><p>Notícia</p><!-- /wp:paragraph -->",
].join("");

test("block read tools return outlines and safe edit hashes without raw serialization", async () => {
  const wp = wpStub(canonical);
  const list = findTool("wp_blocks_list");
  const result = await list.handler({ wp }, { ref: 7, post_type: "page", depth: 2 });
  const text = result.content[0].text;
  assert.match(text, /core\/heading\s+#\w{8}/);
  assert.match(text, /Round-trip: canonical/);
  assert.doesNotMatch(text, /<!-- wp:/);
});

test("block mutation plan serializes the transformed tree and produces structural diff", async () => {
  const wp = wpStub(canonical);
  const list = findTool("wp_blocks_list");
  const listed = await list.handler({ wp }, { ref: 7, post_type: "page", depth: 2 });
  const hash = listed.content[0].text.match(/core\/heading\s+#([a-f0-9]{8})/)[1];
  const definition = findTool("wp_blocks_insert");
  const handler = wrap(definition, { wp });
  const result = await handler({
    ref: 7,
    post_type: "page",
    at: { by: "hash", hash },
    position: "after",
    block: { name: "paragraph", innerHTML: "<p>Nova seção</p>" },
    allow_normalization: false,
    dry_run: true,
  });
  assert.equal(wp.writes, 0);
  assert.match(result.content[0].text, /Dry run — no changes made/);
  assert.match(result.content[0].text, /\+ .*core\/paragraph.*Nova seção/);
});

test("non-canonical content previews normalization but blocks an unapproved write", async () => {
  const wp = wpStub("<!-- wp:core/paragraph --><p>x</p><!-- /wp:core/paragraph -->");
  const definition = findTool("wp_blocks_update");
  const read = findTool("wp_blocks_list");
  const listed = await read.handler({ wp }, { ref: 7, post_type: "page", depth: 2 });
  const hash = listed.content[0].text.match(/core\/paragraph\s+#([a-f0-9]{8})/)[1];
  const args = {
    ref: 7,
    post_type: "page",
    at: { by: "hash", hash },
    attrs: { align: "wide" },
    attrs_mode: "merge",
    allow_normalization: false,
  };
  const dryRun = await wrap(definition, { wp })({ ...args, dry_run: true });
  assert.match(dryRun.content[0].text, /Normalization required/);
  const write = await wrap(definition, { wp })({ ...args, dry_run: false });
  assert.equal(write.isError, true);
  assert.match(write.content[0].text, /BLOCK_NORMALIZATION_REQUIRED/);
  assert.equal(wp.writes, 0);
});

/** @param {string} name */
function findTool(name) {
  const definition = tools.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

/** @param {string} content */
function wpStub(content) {
  return {
    writes: 0,
    /** @param {string} path @param {any} [options] */
    async request(path, options = {}) {
      if (options.method === "POST") {
        this.writes += 1;
        return { id: 7, modified_gmt: "2026-08-11T12:00:01" };
      }
      assert.equal(path, "/pages/7?context=edit");
      return {
        id: 7,
        modified_gmt: "2026-08-11T12:00:00",
        content: { raw: content },
      };
    },
  };
}
