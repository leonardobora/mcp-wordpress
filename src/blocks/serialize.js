// @ts-check

/** Error raised before malformed Gutenberg content can be persisted. */
export class BlockTreeError extends Error {
  /** @param {string} message @param {Record<string, any>} [data] */
  constructor(message, data = {}) {
    super(message);
    this.name = "BlockTreeError";
    this.code = "BLOCK_TREE_CORRUPT";
    this.data = data;
  }
}

/**
 * Serialize a Gutenberg block tree using WordPress' serialize_block algorithm.
 * Derived fields prefixed with `_` are never persisted.
 * @param {any[]} blocks
 */
export function serializeBlocks(blocks) {
  if (!Array.isArray(blocks)) {
    throw new BlockTreeError("The block tree root must be an array.");
  }
  return blocks.map((block, index) => serializeBlock(block, [index])).join("");
}

/** @param {any} block @param {number[]} [path] */
export function serializeBlock(block, path = []) {
  assertBlock(block, path);
  let childIndex = 0;
  const content = block.innerContent
    .map((/** @type {string|null} */ chunk) => {
      if (chunk !== null) return chunk;
      return serializeBlock(block.innerBlocks[childIndex++], [...path, childIndex - 1]);
    })
    .join("");

  if (block.blockName === null) return content;
  const name = block.blockName.replace(/^core\//, "");
  const attrs = Object.fromEntries(
    Object.entries(block.attrs ?? {}).filter(([key]) => !key.startsWith("_")),
  );
  const serializedAttrs = Object.keys(attrs).length
    ? ` ${serializeAttributes(attrs)}`
    : "";
  if (!content) return `<!-- wp:${name}${serializedAttrs} /-->`;
  return `<!-- wp:${name}${serializedAttrs} -->${content}<!-- /wp:${name} -->`;
}

/** @param {Record<string, any>} attrs */
export function serializeAttributes(attrs) {
  return JSON.stringify(attrs)
    .replace(/--/g, "\\u002d\\u002d")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\\"/g, "\\u0022");
}

/** @param {any} block @param {number[]} path */
function assertBlock(block, path) {
  if (!block || typeof block !== "object") {
    throw corrupt(path, "Block must be an object.");
  }
  if (!Array.isArray(block.innerBlocks) || !Array.isArray(block.innerContent)) {
    throw corrupt(path, "innerBlocks and innerContent must be arrays.");
  }
  if (block.innerContent.some((/** @type {any} */ chunk) => chunk !== null && typeof chunk !== "string")) {
    throw corrupt(path, "innerContent may contain only strings and null child markers.");
  }
  const markers = block.innerContent.filter((/** @type {any} */ chunk) => chunk === null).length;
  if (markers !== block.innerBlocks.length) {
    throw corrupt(
      path,
      `innerContent has ${markers} child marker(s), but innerBlocks has ${block.innerBlocks.length} child(ren).`,
      { markers, children: block.innerBlocks.length },
    );
  }
}

/** @param {number[]} path @param {string} message @param {Record<string, any>} [details] */
function corrupt(path, message, details = {}) {
  return new BlockTreeError(`${message} Path: ${path.join(".") || "root"}.`, {
    path,
    ...details,
  });
}
