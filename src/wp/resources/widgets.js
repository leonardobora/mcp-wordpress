// @ts-check

import { buildQuery } from "../pagination.js";

export class WidgetsResource {
  /** @param {any} client */
  constructor(client) {
    this.client = client;
  }

  /** @param {string | undefined} sidebar */
  list(sidebar) {
    return this.client.request(`/widgets?${buildQuery({ context: "edit", sidebar })}`);
  }

  /** @param {string} id */
  get(id) {
    return this.client.request(`/widgets/${encodeURIComponent(id)}?context=edit`);
  }

  listSidebars() {
    return this.client.request("/sidebars?context=edit");
  }

  /** @param {string} id */
  getSidebar(id) {
    return this.client.request(`/sidebars/${encodeURIComponent(id)}?context=edit`);
  }
}
