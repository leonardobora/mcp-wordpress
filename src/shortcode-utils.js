// @ts-check

/**
 * Shortcode parsing and manipulation utilities.
 *
 * Handles WordPress shortcode syntax:
 *   [tag attr="value" attr2="value2"]
 *   [tag attr="value"]content[/tag]
 */

/**
 * Parse all shortcodes from HTML content.
 * Returns an array of { tag, attrs, raw, index }.
 *
 * @param {string} content
 * @param {string} [filterTag] optional: only return this tag
 * @returns {Array<{ tag: string, attrs: Record<string, string>, raw: string, index: number }>}
 */
export function parseShortcodes(content, filterTag) {
  // Match self-closing [tag ...] and paired [tag ...]...[/tag]
  const pattern =
    /\[([a-z_][a-z0-9_]*)\b([^\]]*)\](?:([\s\S]*?)\[\/\1\])?/gi;

  const results = [];
  let match;

  while ((match = pattern.exec(content)) !== null) {
    const tag = match[1];
    if (filterTag && tag !== filterTag) continue;

    results.push({
      tag,
      attrs: parseAttrs(match[2]),
      innerContent: match[3] ?? null,
      raw: match[0],
      index: match.index,
    });
  }

  return results;
}

/**
 * Parse shortcode attribute string into key-value pairs.
 * Handles: attr="value", attr='value', attr=value, bare attr
 *
 * @param {string} attrString
 * @returns {Record<string, string>}
 */
export function parseAttrs(attrString) {
  /** @type {Record<string, string>} */
  const attrs = {};
  if (!attrString) return attrs;

  const pattern = /(\w+)\s*=\s*"([^"]*?)"|(\w+)\s*=\s*'([^']*?)'|(\w+)\s*=\s*(\S+)|(\w+)/g;
  let m;

  while ((m = pattern.exec(attrString)) !== null) {
    if (m[1]) attrs[m[1]] = m[2];
    else if (m[3]) attrs[m[3]] = m[4];
    else if (m[5]) attrs[m[5]] = m[6];
    else if (m[7]) attrs[m[7]] = "";
  }

  return attrs;
}

/**
 * Build a shortcode string from tag + attrs.
 *
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @param {string|null} [innerContent]
 * @returns {string}
 */
export function buildShortcode(tag, attrs, innerContent = null) {
  const parts = Object.entries(attrs)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");

  const opening = parts ? `[${tag} ${parts}]` : `[${tag}]`;

  if (innerContent !== null) {
    return `${opening}${innerContent}[/${tag}]`;
  }

  return opening;
}

/**
 * Replace a specific shortcode occurrence in content.
 *
 * @param {string} content
 * @param {string} oldRaw — the exact raw shortcode string to replace
 * @param {string} newRaw — the replacement shortcode string
 * @returns {string}
 */
export function replaceShortcode(content, oldRaw, newRaw) {
  const idx = content.indexOf(oldRaw);
  if (idx === -1) return content;
  return content.slice(0, idx) + newRaw + content.slice(idx + oldRaw.length);
}

/**
 * Insert content at a specific position (before/after a shortcode).
 *
 * @param {string} content
 * @param {string} anchor — raw shortcode to position relative to
 * @param {string} insert — content to insert
 * @param {"before" | "after"} position
 * @returns {string}
 */
export function insertNearShortcode(content, anchor, insert, position = "after") {
  const idx = content.indexOf(anchor);
  if (idx === -1) return content;

  if (position === "before") {
    return content.slice(0, idx) + insert + "\n\n" + content.slice(idx);
  }

  const end = idx + anchor.length;
  return content.slice(0, end) + "\n\n" + insert + content.slice(end);
}
