// @ts-check

import { buildQuery } from "../pagination.js";

export class RevisionsResource {
  /** @param {any} client @param {"posts"|"pages"} type @param {number} parentId */
  constructor(client, type, parentId) {
    this.client = client;
    this.type = type;
    this.parentId = parentId;
  }

  /** @param {{page?:number, perPage?:number}} [query] */
  list(query = {}) {
    const path = `/${this.type}/${this.parentId}/revisions?${buildQuery({
      context: "edit",
      _fields: "id,parent,author,date,date_gmt,modified,modified_gmt,title,excerpt,content",
    })}`;
    return this.client.requestPaged(path, { page: query.page, perPage: query.perPage });
  }

  /** @param {number} revisionId */
  get(revisionId) {
    return this.client.request(
      `/${this.type}/${this.parentId}/revisions/${revisionId}?context=edit`,
    );
  }
}
