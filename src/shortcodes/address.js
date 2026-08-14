// @ts-check

export class ShortcodeAddressError extends Error {
  /** @param {string} code @param {string} message @param {Record<string,any>} [data] */
  constructor(code, message, data = {}) { super(message); this.name = "ShortcodeAddressError"; this.code = code; this.data = data; }
}

/** Resolve exactly one parsed shortcode and never fall back to the first match. */
/**
 * @param {any[]} shortcodes
 * @param {{match_attr?: string, match_value?: string, occurrence?: number}} [options]
 */
export function resolveShortcode(shortcodes, { match_attr, match_value, occurrence } = {}) {
  if ((match_attr === undefined) !== (match_value === undefined)) {
    throw new ShortcodeAddressError("SHORTCODE_INVALID_MATCH", "match_attr and match_value must be supplied together.");
  }
  const matches = match_attr === undefined ? shortcodes : shortcodes.filter((/** @type {any} */ shortcode) => shortcode.attrs[match_attr]?.includes(match_value));
  if (occurrence !== undefined) {
    if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= matches.length) {
      throw new ShortcodeAddressError("SHORTCODE_INDEX_OUT_OF_RANGE", `Occurrence ${occurrence} is outside ${matches.length} match(es).`, { count: matches.length, occurrence, candidates: matches.map(candidate) });
    }
    return matches[occurrence];
  }
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new ShortcodeAddressError("SHORTCODE_NOT_FOUND", "No shortcode matched the supplied tag/attribute criteria.", { candidates: shortcodes.map(candidate) });
  throw new ShortcodeAddressError("SHORTCODE_AMBIGUOUS", `The criteria matched ${matches.length} shortcodes; supply occurrence.`, { candidates: matches.map(candidate) });
}

/** @param {any} shortcode */
function candidate(shortcode) { return { index: shortcode.index, tag: shortcode.tag, attrs: shortcode.attrs, preview: shortcode.raw.slice(0, 100) }; }
