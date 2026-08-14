// @ts-check

import { buildQuery } from "../pagination.js";

export class MenusResource {
  /** @param {any} client */
  constructor(client) { this.client = client; }

  /** @param {any} query */
  list(query = {}) {
    return this.client.requestPaged(`/menus?${buildQuery({ context: "edit", search: query.search, order: query.order, orderby: query.orderby })}`, {
      page: query.page, perPage: query.perPage,
    });
  }

  /** @param {number|string} ref */
  async resolve(ref) {
    if (typeof ref === "number") return this.client.request(`/menus/${ref}?context=edit`);
    const items = await this.client.request(`/menus?${buildQuery({ context: "edit", slug: ref })}`);
    return items?.[0] ?? null;
  }

  async listLocations() {
    const response = await this.client.request("/menu-locations?context=edit");
    return Array.isArray(response) ? response : Object.values(response ?? {});
  }

  /** @param {any} query */
  listItems(query = {}) {
    return this.client.requestPaged(`/menu-items?${buildQuery({
      context: "edit", menus: query.menu, search: query.search, order: query.order, orderby: query.orderby, status: query.status,
    })}`, { page: query.page, perPage: query.perPage });
  }

  /** @param {number} id */
  getItem(id) { return this.client.request(`/menu-items/${id}?context=edit`); }
}
