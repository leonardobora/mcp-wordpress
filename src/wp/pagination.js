// @ts-check

/** @param {number | undefined} value */
export function clampPerPage(value) {
  if (value === undefined) return 20;
  return Math.min(100, Math.max(1, Math.trunc(value)));
}

/**
 * @param {Record<string, string | number | boolean | Array<string | number> | null | undefined>} query
 */
export function buildQuery(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return params.toString();
}

/**
 * @param {Headers} headers
 * @param {{page: number, perPage: number, itemCount: number}} fallback
 */
export function readPageMeta(headers, fallback) {
  const total = readPositiveInt(headers.get("x-wp-total")) ?? fallback.itemCount;
  const totalPages =
    readPositiveInt(headers.get("x-wp-totalpages")) ??
    (total === 0 ? 0 : Math.ceil(total / fallback.perPage));
  return {
    total,
    totalPages,
    page: fallback.page,
    perPage: fallback.perPage,
  };
}

/** @param {string | null} value */
function readPositiveInt(value) {
  if (value === null || !/^\d+$/.test(value)) return null;
  return Number(value);
}
