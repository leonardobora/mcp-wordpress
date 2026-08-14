// @ts-check

/** @type {Record<string, string>} */
const SUGGESTIONS = {
  rest_cannot_publish:
    'Try status:"draft", or ask the site owner to grant publish_posts.',
  rest_cannot_create:
    "Check that the WordPress user has permission to create this resource.",
  rest_cannot_edit:
    "Check that the WordPress user can edit this resource.",
  rest_cannot_delete:
    "Check that the WordPress user can delete this resource.",
  rest_no_route:
    "Check the WordPress URL and whether the required plugin or endpoint is installed.",
  timeout: "The WordPress site did not respond before the request timeout.",
  network_error:
    "Check the WordPress URL, DNS, TLS certificate, and network connectivity.",
};

/** A structured, credential-safe WordPress REST API error. */
export class WpApiError extends Error {
  /**
   * @param {string} message
   * @param {{status?: number, statusText?: string, code?: string, endpoint?: string, data?: unknown, suggestion?: string, cause?: unknown}} [details]
   */
  constructor(message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "WpApiError";
    this.status = details.status ?? 0;
    this.statusText = details.statusText ?? "";
    this.code = details.code ?? "wordpress_api_error";
    this.endpoint = details.endpoint ?? "";
    this.data = details.data;
    this.suggestion =
      details.suggestion ?? SUGGESTIONS[this.code] ?? "Check the WordPress REST API response and user capabilities.";
  }
}

/**
 * Create an error from a WordPress response without retaining the request URL,
 * query string, or authorization headers.
 * @param {Response} response
 * @param {unknown} body
 * @param {{method: string, path: string}} request
 */
export function fromResponse(response, body, request) {
  /** @type {Record<string, any>} */
  const payload = isRecord(body) ? body : {};
  const message =
    typeof payload.message === "string"
      ? payload.message
      : `${response.status} ${response.statusText || "WordPress API error"}`;
  const code =
    typeof payload.code === "string" ? payload.code : "wordpress_api_error";

  return new WpApiError(message, {
    status: response.status,
    statusText: response.statusText,
    code,
    endpoint: `${request.method.toUpperCase()} ${stripQuery(request.path)}`,
    data: payload.data,
  });
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** @param {string} path */
function stripQuery(path) {
  return path.split("?", 1)[0];
}
