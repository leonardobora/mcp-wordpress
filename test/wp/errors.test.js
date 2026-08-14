// @ts-check

import assert from "node:assert/strict";
import test from "node:test";

import { fromResponse } from "../../src/wp/errors.js";

test("fromResponse maps WordPress JSON to a structured, safe error", () => {
  const response = new Response("", { status: 403, statusText: "Forbidden" });
  const error = fromResponse(
    response,
    {
      code: "rest_cannot_publish",
      message: "Sorry, you are not allowed to publish posts.",
      data: { status: 403 },
    },
    { method: "POST", path: "/posts?context=edit&secret=nope" },
  );

  assert.equal(error.status, 403);
  assert.equal(error.code, "rest_cannot_publish");
  assert.equal(error.endpoint, "POST /posts");
  assert.match(error.suggestion, /status:"draft"/);
  assert.doesNotMatch(JSON.stringify(error), /secret=nope/);
});
