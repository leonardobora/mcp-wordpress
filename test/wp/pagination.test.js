// @ts-check

import assert from "node:assert/strict";
import test from "node:test";

import { buildQuery, clampPerPage, readPageMeta } from "../../src/wp/pagination.js";

test("clampPerPage applies the REST API bounds", () => {
  assert.equal(clampPerPage(undefined), 20);
  assert.equal(clampPerPage(0), 1);
  assert.equal(clampPerPage(42.9), 42);
  assert.equal(clampPerPage(101), 100);
});

test("buildQuery omits empty values and joins arrays", () => {
  assert.equal(
    buildQuery({ search: "news", categories: [2, 7], status: undefined }),
    "search=news&categories=2%2C7",
  );
});

test("readPageMeta reads WordPress pagination headers", () => {
  const headers = new Headers({ "X-WP-Total": "134", "X-WP-TotalPages": "7" });
  assert.deepEqual(
    readPageMeta(headers, { page: 2, perPage: 20, itemCount: 20 }),
    { total: 134, totalPages: 7, page: 2, perPage: 20 },
  );
});

test("readPageMeta has useful fallbacks when headers are absent", () => {
  assert.deepEqual(
    readPageMeta(new Headers(), { page: 1, perPage: 20, itemCount: 3 }),
    { total: 3, totalPages: 1, page: 1, perPage: 20 },
  );
});
