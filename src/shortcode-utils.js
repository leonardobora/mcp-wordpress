// @ts-check

// Compatibility exports for consumers of the original single-file module.
export { parseAttrs, parseShortcodes } from "./shortcodes/parse.js";
export { buildShortcode } from "./shortcodes/serialize.js";
export { insertNearShortcode, insertNearShortcodeAt, replaceShortcode, replaceShortcodeAt } from "./shortcodes/transform.js";
