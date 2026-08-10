// @ts-check

import { buildQuery } from "../pagination.js";

export class TermsResource {
  /** @param {any} client @param {"categories"|"tags"} type */
  constructor(client, type) {
    this.client = client;
    this.type = type;
    this.singular = type === "categories" ? "category" : "tag";
  }

  /** @param {Record<string, any>} query */
  list(query = {}) {
    return this.client.requestPaged(`/${this.type}?${buildQuery({
      context: "edit",
      _fields: "id,name,slug,description,count,parent,link",
      search: query.search,
      slug: query.slug,
      parent: query.parent,
      hide_empty: query.hideEmpty,
    })}`, { page: query.page, perPage: query.perPage });
  }

  /** @param {{name: string, slug?: string, parent?: number}} input */
  async findExisting(input) {
    const result = await this.list({
      search: input.slug ? undefined : input.name,
      slug: input.slug,
      parent: input.parent,
      page: 1,
      perPage: 100,
    });
    const normalized = input.name.trim().toLocaleLowerCase();
    return result.items.find((/** @type {any} */ term) =>
      input.slug ? term.slug === input.slug : term.name.trim().toLocaleLowerCase() === normalized,
    ) ?? null;
  }
}
