// @ts-check

import { buildQuery } from "../pagination.js";

export class PatternsResource {
  /** @param {any} client */
  constructor(client) { this.client = client; }
  /** @param {any} query */
  listSynced(query = {}) {
    return this.client.requestPaged(`/blocks?${buildQuery({ context: "edit", search: query.search, status: query.status, order: query.order, orderby: query.orderby })}`, { page: query.page, perPage: query.perPage });
  }
  /** @param {number} id */
  getSynced(id) { return this.client.request(`/blocks/${id}?context=edit`); }
  listRegistered() { return this.client.request("/block-patterns/patterns"); }
}
