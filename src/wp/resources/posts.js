// @ts-check

import { WpApiError } from "../errors.js";
import { buildQuery } from "../pagination.js";

export class PostsResource {
  /** @param {any} client @param {"posts" | "pages"} type */
  constructor(client, type) {
    this.client = client;
    this.type = type;
    this.singular = type === "posts" ? "post" : "page";
  }

  /** @param {Record<string, any>} query */
  list(query = {}) {
    const path = `/${this.type}?${buildQuery({
      context: "edit",
      _fields: "id,title,slug,status,link,modified,modified_gmt,author,parent,menu_order,template,categories,tags,featured_media,sticky,date_gmt,excerpt,content",
      search: query.search,
      status: query.status,
      categories: query.categories,
      tags: query.tags,
      author: query.author,
      orderby: query.orderby,
      order: query.order,
      parent: query.parent,
    })}`;
    return this.client.requestPaged(path, {
      page: query.page,
      perPage: query.perPage,
    });
  }

  /** @param {number | string} ref */
  async resolve(ref) {
    if (typeof ref === "number") return this.get(ref);
    const items = await this.client.request(
      `/${this.type}?${buildQuery({ slug: ref, context: "edit", status: "publish,future,draft,pending,private" })}`,
    );
    return items?.[0] ?? null;
  }

  /** @param {number} id */
  get(id) {
    return this.client.request(`/${this.type}/${id}?context=edit`);
  }

  /** @param {number} id @param {string | undefined} expected */
  async assertUnmodified(id, expected) {
    if (!expected) return;
    const current = await this.get(id);
    const actual = current?.modified_gmt;
    if (!sameWpTimestamp(actual, expected)) {
      throw new WpApiError(
        `${this.singular} #${id} changed since it was read (expected ${expected}, current ${actual ?? "unknown"}).`,
        {
          status: 409,
          code: "wp_mcp_conflict",
          endpoint: `POST /wp/v2/${this.type}/${id}`,
          data: { expected, actual },
          suggestion: `Read the ${this.singular} again, merge the newer changes, and retry with its modified_gmt value.`,
        },
      );
    }
  }
}

/** @param {unknown} actual @param {string} expected */
function sameWpTimestamp(actual, expected) {
  if (typeof actual !== "string") return false;
  const normalize = (/** @type {string} */ value) =>
    value.replace(/\.\d{3}Z$/, "").replace(/Z$/, "");
  return normalize(actual) === normalize(expected);
}
