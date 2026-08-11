// @ts-check

/** @param {string} tag @param {Record<string,string>} attrs @param {string|null} [innerContent] */
export function buildShortcode(tag, attrs, innerContent = null) {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(tag)) throw new Error("Invalid shortcode tag.");
  const encoded = Object.entries(attrs).map(([key, value]) => `${key}="${escapeValue(value)}"`).join(" ");
  const opening = encoded ? `[${tag} ${encoded}]` : `[${tag}]`;
  return innerContent === null ? opening : `${opening}${innerContent}[/${tag}]`;
}

/** @param {string} value */
function escapeValue(value) { return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;"); }
