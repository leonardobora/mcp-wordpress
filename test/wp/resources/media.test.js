// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { MediaResource } from "../../../src/wp/resources/media.js";

test("base64 upload sends binary headers then updates metadata", async () => {
  /** @type {Array<{path: string, options: any}>} */
  const calls = [];
  const client = {
    uploadTimeoutMs: 120_000,
    request: async (/** @type {string} */ requestPath, /** @type {any} */ options) => {
      calls.push({ path: requestPath, options });
      return requestPath === "/media"
        ? { id: 12 }
        : { id: 12, alt_text: "City hall" };
    },
  };
  const result = await new MediaResource(client).upload({
    source: { base64: Buffer.from("image bytes").toString("base64") },
    filename: "photo.jpg",
    metadata: { alt_text: "City hall" },
  });
  assert.equal(result.alt_text, "City hall");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers["Content-Type"], "image/jpeg");
  assert.equal(
    calls[0].options.headers["Content-Disposition"],
    'attachment; filename="photo.jpg"',
  );
  assert.ok(Buffer.isBuffer(calls[0].options.body));
  assert.equal(calls[1].path, "/media/12");
});
