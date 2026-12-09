// @ts-check

import { WpApiError, fromResponse } from "./wp/errors.js";
import { buildQuery, clampPerPage, readPageMeta } from "./wp/pagination.js";

const RETRYABLE_STATUSES = new Set([502, 503, 504]);
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class WPClient {
  /**
   * @param {{siteUrl: string, username: string, appPassword: string, flushEndpoint?: string, fetchImpl?: typeof fetch, timeoutMs?: number, uploadTimeoutMs?: number}} opts
   */
  constructor({
    siteUrl,
    username,
    appPassword,
    flushEndpoint,
    fetchImpl = fetch,
    timeoutMs = 30_000,
    uploadTimeoutMs = 120_000,
  }) {
    const siteRoot = siteUrl.replace(/\/+$/, "");
    this.baseUrl = `${siteRoot}/wp-json/wp/v2`;
    this.rootUrl = `${siteRoot}/wp-json`;
    this.flushEndpoint = flushEndpoint || "wp-mcp/v1/flush-cache";
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.uploadTimeoutMs = uploadTimeoutMs;
    this.auth =
      "Basic " + Buffer.from(`${username}:${appPassword}`).toString("base64");
  }

  /**
   * @param {string} path
   * @param {RequestInit & {root?: boolean, timeoutMs?: number}} [opts]
   * @returns {Promise<any>}
   */
  async request(path, opts = {}) {
    const { data } = await this.requestWithMeta(path, opts);
    return data;
  }

  /**
   * @param {string} path
   * @param {RequestInit & {root?: boolean, timeoutMs?: number}} [opts]
   */
  async requestWithMeta(path, opts = {}) {
    const method = (opts.method || "GET").toUpperCase();
    const root = opts.root ? this.rootUrl : this.baseUrl;
    const url = `${root}${path}`;
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const headers = new Headers(opts.headers);
    headers.set("Authorization", this.auth);
    if (opts.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const requestInit = { ...opts, method, headers };
    delete requestInit.root;
    delete requestInit.timeoutMs;

    const attempts = IDEMPOTENT_METHODS.has(method) ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const signal = opts.signal ?? AbortSignal.timeout(timeoutMs);
        const response = await this.fetchImpl(url, { ...requestInit, signal });
        const text = await response.text();
        const body = parseBody(text, response.headers.get("content-type"));

        if (!response.ok) {
          if (
            attempt + 1 < attempts &&
            RETRYABLE_STATUSES.has(response.status)
          ) {
            await retryDelay(attempt);
            continue;
          }
          throw fromResponse(response, body, { method, path });
        }

        return { data: body, headers: response.headers, status: response.status };
      } catch (error) {
        if (error instanceof WpApiError) throw error;
        const aborted = isAbortError(error);
        if (!aborted && attempt + 1 < attempts) {
          await retryDelay(attempt);
          continue;
        }
        throw new WpApiError(
          aborted ? "WordPress request timed out." : "WordPress network request failed.",
          {
            status: aborted ? -1 : 0,
            code: aborted ? "timeout" : "network_error",
            endpoint: `${method} ${path.split("?", 1)[0]}`,
            cause: error,
          },
        );
      }
    }
    throw new Error("Unreachable request state");
  }

  /**
   * @param {string} path
   * @param {{page?: number, perPage?: number}} [paging]
   */
  async requestPaged(path, paging = {}) {
    const page = Math.max(1, Math.trunc(paging.page ?? 1));
    const perPage = clampPerPage(paging.perPage);
    const separator = path.includes("?") ? "&" : "?";
    const result = await this.requestWithMeta(
      `${path}${separator}${buildQuery({ page, per_page: perPage })}`,
    );
    const items = Array.isArray(result.data) ? result.data : [];
    return {
      items,
      ...readPageMeta(result.headers, { page, perPage, itemCount: items.length }),
    };
  }

  /**
   * Fetch an external upload source without forwarding WordPress credentials.
   * @param {string} url
   * @returns {Promise<{bytes: Buffer, contentType: string | null}>}
   */
  async fetchExternal(url) {
    let response;
    try {
      response = await this.fetchImpl(url, {
        signal: AbortSignal.timeout(this.uploadTimeoutMs),
      });
    } catch (error) {
      throw new WpApiError("External media download failed.", {
        status: isAbortError(error) ? -1 : 0,
        code: isAbortError(error) ? "timeout" : "network_error",
        endpoint: "GET external-media-source",
        cause: error,
      });
    }
    if (!response.ok) {
      throw new WpApiError(`External media source returned HTTP ${response.status}.`, {
        status: response.status,
        statusText: response.statusText,
        code: "media_source_error",
        endpoint: "GET external-media-source",
      });
    }
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get("content-type"),
    };
  }

  /** @param {{perPage?: number, page?: number, search?: string, status?: string}} [q] */
  async listPages(q = {}) {
    const query = buildQuery({
      _fields: "id,title,slug,status,link,modified,modified_gmt",
      search: q.search,
      status: q.status,
    });
    return this.requestPaged(`/pages?${query}`, q);
  }

  /** @param {number} id */
  async getPage(id) {
    return this.request(`/pages/${id}?context=edit`);
  }

  /** @param {string} slug */
  async getPageBySlug(slug) {
    const query = buildQuery({
      slug,
      status: "publish,future,draft,pending,private",
      context: "edit",
    });
    const pages = await this.request(`/pages?${query}`);
    return pages?.[0] ?? null;
  }

  /** @param {number} id @param {{content?: string, title?: string, status?: string}} data */
  async updatePage(id, data) {
    return this.request(`/pages/${id}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  /** @param {{perPage?: number, page?: number, search?: string, status?: string}} [q] */
  async listPosts(q = {}) {
    const query = buildQuery({
      _fields: "id,title,slug,status,link,modified,modified_gmt",
      search: q.search,
      status: q.status,
    });
    return this.requestPaged(`/posts?${query}`, q);
  }

  /** @param {number} id */
  async getPost(id) {
    return this.request(`/posts/${id}?context=edit`);
  }

  /** @param {number} id @param {{content?: string, title?: string, status?: string}} data */
  async updatePost(id, data) {
    return this.request(`/posts/${id}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  /** @param {{perPage?: number, page?: number, search?: string, mediaType?: string, mimeType?: string}} [q] */
  async listMedia(q = {}) {
    const query = buildQuery({
      _fields: "id,title,source_url,alt_text,media_details,modified_gmt",
      search: q.search,
      media_type: q.mediaType,
      mime_type: q.mimeType,
    });
    return this.requestPaged(`/media?${query}`, q);
  }

  /** @param {number} [pageId] */
  async flushCache(pageId) {
    return this.request(`/${this.flushEndpoint}`, {
      root: true,
      method: "POST",
      body: JSON.stringify(pageId ? { page_id: pageId } : {}),
    });
  }

  /**
   * Elementor stores its document in protected post meta that WordPress core
   * does not expose through the posts REST controller, so element reads and
   * writes go through the optional wp-mcp companion route.
   */
  /** @param {number} id @returns {Promise<any>} */
  async getPageRaw(id) {
    await this.assertElementorDocumentRoute();
    return this.request(`/wp-mcp/v1/elementor/document?page_id=${id}`, {
      root: true,
    });
  }

  /**
   * @param {number} id
   * @param {{widgetId?: string, shortcode: string}} document
   * @returns {Promise<any>}
   */
  async updatePageMeta(id, document) {
    await this.assertElementorDocumentRoute();
    return this.request("/wp-mcp/v1/elementor/document", {
      method: "POST",
      root: true,
      body: JSON.stringify({
        page_id: id,
        widget_id: document.widgetId,
        shortcode: document.shortcode,
      }),
    });
  }

  /** @returns {Promise<boolean>} */
  async hasElementorDocumentRoute() {
    try {
      const index = await this.getSiteInfo();
      return Boolean(index?.routes?.["/wp-mcp/v1/elementor/document"]);
    } catch {
      return false;
    }
  }

  async assertElementorDocumentRoute() {
    if (await this.hasElementorDocumentRoute()) return;
    throw new WpApiError(
      "Elementor document access needs the optional wp-mcp companion route.",
      {
        status: 501,
        code: "elementor_rest_unsupported",
        endpoint: "GET /wp-mcp/v1/elementor/document",
        suggestion:
          "Install examples/mcp-wordpress-flush-cache.php (companion >= 1.2.0) in wp-content/mu-plugins/, then confirm the route appears in /wp-json/. Core REST silently discards _elementor_data writes.",
      },
    );
  }

  async getSiteInfo() {
    return this.request("", { root: true });
  }
}

/** @param {string} text @param {string | null} contentType */
function parseBody(text, contentType) {
  if (!text) return null;
  if (contentType?.includes("json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** @param {unknown} error */
function isAbortError(error) {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

/** @param {number} attempt */
function retryDelay(attempt) {
  const milliseconds = 50 * 2 ** attempt + Math.floor(Math.random() * 50);
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
