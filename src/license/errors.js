// @ts-check
/**
 * License failures are their own error type so `wrap()` can render them as a
 * readable tool result instead of a stack trace. The code is the stable part:
 * users grep for it, support replies with it.
 */

/** @typedef {"LICENSE_MISSING" | "LICENSE_MALFORMED" | "LICENSE_INVALID" | "LICENSE_EXPIRED" | "LICENSE_REVOKED" | "LICENSE_UNREACHABLE" | "LICENSE_STALE" | "LICENSE_PAST_DUE" | "LICENSE_PENDING"} LicenseCode */

export class LicenseError extends Error {
  /**
   * @param {LicenseCode} code
   * @param {string} message
   * @param {string[]} [hints]
   */
  constructor(code, message, hints = []) {
    super(message);
    this.name = "LicenseError";
    this.code = code;
    this.hints = hints;
  }
}

const DEFAULT_HINTS = [
  "Get a key at https://license.leonardobora.dev and set WP_MCP_LICENSE_KEY.",
  "Unlicensed mode: set WP_MCP_LICENSE_ENFORCE=0 and restart the MCP server.",
];

/**
 * Render a license failure the way every other tool error in this server looks:
 * a headline, then two-space padded fields.
 * @param {LicenseError} error
 */
export function formatLicenseError(error) {
  const hints = error.hints.length > 0 ? error.hints : DEFAULT_HINTS;
  const lines = [
    "License check failed — tool call blocked",
    `  Code     ${error.code}`,
    `  Message  ${error.message}`,
    ...hints.map((hint, index) => `  ${index === 0 ? "Fix     " : "        "} ${hint}`),
  ];
  return lines.join("\n");
}
