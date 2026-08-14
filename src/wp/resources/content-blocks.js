// @ts-check

import { buildQuery } from "../pagination.js";

export class ContentBlocksResource {
  /** @param {any} client */
  constructor(client) {
    this.client = client;
    this.type = "ct_content_block";
  }

  /** @param {{page?:number,perPage?:number,search?:string,status?:string}} query */
  list(query = {}) {
    const path = `/${this.type}?${buildQuery({
      context: "edit",
      _fields: "id,slug,status,title,content,modified_gmt,link",
      search: query.search,
      status: query.status,
    })}`;
    return this.client.requestPaged(path, { page: query.page, perPage: query.perPage });
  }

  /** @param {number|string} ref */
  async resolve(ref) {
    if (typeof ref === "number") return this.get(ref);
    const items = await this.client.request(`/${this.type}?${buildQuery({
      context: "edit", slug: ref, status: "publish,future,draft,pending,private",
    })}`);
    return items?.[0] ?? null;
  }

  /** @param {number} id */
  get(id) {
    return this.client.request(`/${this.type}/${id}?context=edit`);
  }
}
