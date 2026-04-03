/**
 * WordPress REST API client.
 *
 * Requires:
 *   - WP_SITE_URL      (e.g. https://your-site.com)
 *   - WP_USERNAME       (WordPress username with Editor/Admin role)
 *   - WP_APP_PASSWORD   (Application Password — generate in Users > Profile > Application Passwords)
 *   - WP_FLUSH_ENDPOINT (optional — REST namespace for cache flush, default: wp-mcp/v1/flush-cache)
 */

export class WPClient {
  /** @param {{ siteUrl: string, username: string, appPassword: string, flushEndpoint?: string }} opts */
  constructor({ siteUrl, username, appPassword, flushEndpoint }) {
    // Normalise: strip trailing slash
    this.baseUrl = siteUrl.replace(/\/+$/, "") + "/wp-json/wp/v2";
    this.rootUrl = siteUrl.replace(/\/+$/, "") + "/wp-json";
    this.flushEndpoint = flushEndpoint || "wp-mcp/v1/flush-cache";
    this.auth =
      "Basic " + Buffer.from(`${username}:${appPassword}`).toString("base64");
  }

  // ------------------------------------------------------------------ fetch
  /**
   * @param {string} path   e.g. "/pages" or "/pages/123"
   * @param {object} [opts] fetch options override
   * @returns {Promise<any>}
   */
  async request(path, opts = {}) {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, {
      ...opts,
      headers: {
        Authorization: this.auth,
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`WP API ${res.status} ${res.statusText}: ${body}`);
    }

    // Some endpoints return 204 with no body
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  // -------------------------------------------------------------- pages
  /**
   * List pages (up to `perPage`).
   * @param {{ perPage?: number, page?: number, search?: string, status?: string }} [q]
   */
  async listPages(q = {}) {
    const params = new URLSearchParams();
    params.set("per_page", String(q.perPage ?? 100));
    params.set("page", String(q.page ?? 1));
    params.set("_fields", "id,title,slug,status,link,modified");
    if (q.search) params.set("search", q.search);
    if (q.status) params.set("status", q.status);
    return this.request(`/pages?${params}`);
  }

  /**
   * Get a single page by ID.
   * @param {number} id
   */
  async getPage(id) {
    return this.request(`/pages/${id}?context=edit`);
  }

  /**
   * Get page by slug.
   * @param {string} slug
   */
  async getPageBySlug(slug) {
    const pages = await this.request(
      `/pages?slug=${encodeURIComponent(slug)}&status=publish,draft,private&context=edit`
    );
    return pages?.[0] ?? null;
  }

  /**
   * Update page content.
   * @param {number} id
   * @param {{ content?: string, title?: string, status?: string }} data
   */
  async updatePage(id, data) {
    return this.request(`/pages/${id}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  // -------------------------------------------------------------- posts
  /**
   * @param {{ perPage?: number, page?: number, search?: string, status?: string }} [q]
   */
  async listPosts(q = {}) {
    const params = new URLSearchParams();
    params.set("per_page", String(q.perPage ?? 100));
    params.set("page", String(q.page ?? 1));
    params.set("_fields", "id,title,slug,status,link,modified");
    if (q.search) params.set("search", q.search);
    if (q.status) params.set("status", q.status);
    return this.request(`/posts?${params}`);
  }

  /** @param {number} id */
  async getPost(id) {
    return this.request(`/posts/${id}?context=edit`);
  }

  /**
   * @param {number} id
   * @param {{ content?: string, title?: string, status?: string }} data
   */
  async updatePost(id, data) {
    return this.request(`/posts/${id}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  // -------------------------------------------------------------- media
  /**
   * @param {{ perPage?: number, page?: number, search?: string }} [q]
   */
  async listMedia(q = {}) {
    const params = new URLSearchParams();
    params.set("per_page", String(q.perPage ?? 20));
    params.set("page", String(q.page ?? 1));
    params.set("_fields", "id,title,source_url,alt_text,media_details");
    if (q.search) params.set("search", q.search);
    return this.request(`/media?${params}`);
  }

  // -------------------------------------------------------------- cache
  /**
   * Flush caches via the mu-plugin endpoint (see examples/mcp-wordpress-flush-cache.php).
   * @param {number} [pageId]
   */
  async flushCache(pageId) {
    const res = await fetch(`${this.rootUrl}/${this.flushEndpoint}`, {
      method: "POST",
      headers: {
        Authorization: this.auth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(pageId ? { page_id: pageId } : {}),
    });
    if (!res.ok) throw new Error(`Cache flush failed: ${res.status}`);
    return res.json();
  }

  // -------------------------------------------------------------- Elementor meta
  /**
   * Get raw page data including meta (for Elementor _elementor_data).
   * @param {number} id
   */
  async getPageRaw(id) {
    return this.request(`/pages/${id}?context=edit`);
  }

  /**
   * Update page meta fields (e.g. _elementor_data).
   * @param {number} id
   * @param {Record<string, any>} meta
   */
  async updatePageMeta(id, meta) {
    return this.request(`/pages/${id}`, {
      method: "POST",
      body: JSON.stringify({ meta }),
    });
  }

  // -------------------------------------------------------------- site info
  async getSiteInfo() {
    const res = await fetch(this.rootUrl, {
      headers: { Authorization: this.auth },
    });
    if (!res.ok) throw new Error(`WP API ${res.status}`);
    return res.json();
  }
}
