// @ts-check

/** Replace the exact parsed occurrence by its source index, not by raw-text lookup. */
/** @param {string} content @param {any} target @param {string} replacement */
export function replaceShortcodeAt(content, target, replacement) {
  assertRange(content, target);
  return content.slice(0, target.index) + replacement + content.slice(target.end);
}

/** Insert relative to the exact parsed occurrence. */
/** @param {string} content @param {any} target @param {string} insertion @param {"before"|"after"} [position] */
export function insertNearShortcodeAt(content, target, insertion, position = "after") {
  assertRange(content, target);
  if (position === "before") return content.slice(0, target.index) + insertion + "\n\n" + content.slice(target.index);
  return content.slice(0, target.end) + "\n\n" + insertion + content.slice(target.end);
}

/** Compatibility wrapper; prefer replaceShortcodeAt with a parsed target. */
/** @param {string} content @param {string} oldRaw @param {string} newRaw @param {number} [index] */
export function replaceShortcode(content, oldRaw, newRaw, index = content.indexOf(oldRaw)) {
  if (index < 0 || content.slice(index, index + oldRaw.length) !== oldRaw) return content;
  return content.slice(0, index) + newRaw + content.slice(index + oldRaw.length);
}

/** Compatibility wrapper; prefer insertNearShortcodeAt with a parsed target. */
/** @param {string} content @param {string} anchor @param {string} insert @param {"before"|"after"} [position] @param {number} [index] */
export function insertNearShortcode(content, anchor, insert, position = "after", index = content.indexOf(anchor)) {
  if (index < 0 || content.slice(index, index + anchor.length) !== anchor) return content;
  return insertNearShortcodeAt(content, { index, end: index + anchor.length, raw: anchor }, insert, position);
}

/** @param {string} content @param {any} target */
function assertRange(content, target) {
  if (!Number.isInteger(target?.index) || !Number.isInteger(target?.end) || target.index < 0 || target.end < target.index || content.slice(target.index, target.end) !== target.raw) {
    throw new Error("Shortcode source range no longer matches the document.");
  }
}
