// @ts-check

/** @param {string} html */
export function stripHtml(html) {
  return (html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** @param {any} object */
export function title(object) {
  return stripHtml(object?.title?.rendered ?? object?.title?.raw ?? "");
}

/** @param {any} item */
export function formatListItem(item) {
  return `#${item.id}  ${title(item)}  [${item.slug}]  (${item.status})  modified: ${item.modified}`;
}

/** @param {{total: number, totalPages: number, page: number, items: any[]}} result */
export function formatPagination(result) {
  const next =
    result.page < result.totalPages ? ` Next: page:${result.page + 1}` : "";
  return `Page ${result.page} of ${result.totalPages} — showing ${result.items.length} of ${result.total}.${next}`;
}
