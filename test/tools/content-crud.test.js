// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/content-crud.js";
import { wrap } from "../../src/tools/_shared.js";

test("wp_create_post dry-run produces the complete REST body without writing", async () => {
  const definition = tools.find((tool) => tool.name === "wp_create_post");
  assert.ok(definition);
  const parsed = Object.fromEntries(
    Object.entries(definition.schema).map(([key, schema]) => [
      key,
      schema.parse(key === "title" ? "News" : undefined),
    ]).filter(([, value]) => value !== undefined),
  );
  let writes = 0;
  const result = await wrap(definition, {
    wp: { request: async () => { writes += 1; } },
  })({ ...parsed, dry_run: true });
  assert.equal(writes, 0);
  assert.match(result.content[0].text, /Create post "News" as draft/);
  assert.match(result.content[0].text, /\| status \| — \| draft \|/);
});

test("wp_update_post checks modified_gmt before returning its effect", async () => {
  const definition = tools.find((tool) => tool.name === "wp_update_post");
  assert.ok(definition);
  let reads = 0;
  const wp = {
    request: async () => {
      reads += 1;
      return {
        id: 4,
        title: { raw: "Old" },
        modified_gmt: "2026-08-10T12:00:00",
      };
    },
  };
  const result = await wrap(definition, { wp })({
    ref: 4,
    title: "New",
    if_unmodified_since: "2026-08-10T12:00:00Z",
    dry_run: true,
  });
  assert.equal(reads, 2);
  assert.match(result.content[0].text, /\| title \| Old \| New \|/);
});
