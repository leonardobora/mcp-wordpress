// @ts-check

import { annotateBlocks, parseBlocks } from "./parse.js";
import { BlockAddressError, resolveBlock } from "./address.js";

/** Insert one block spec (or every block in raw_html) relative to a reference. */
/** @param {any[]} blocks @param {{at:any, position:string, block:any}} operation */
export function insertBlock(blocks, { at, position, block }) {
  const tree = cloneTree(blocks);
  const target = resolveBlock(tree, at);
  const additions = materializeBlockSpec(block);
  attach(tree, target, position, additions);
  return annotateBlocks(tree);
}

/** Replace one addressed block with zero or more block specs. */
/** @param {any[]} blocks @param {{at:any, blocks:any[]}} operation */
export function replaceBlock(blocks, { at, blocks: replacements }) {
  const tree = cloneTree(blocks);
  const target = resolveBlock(tree, at);
  const nodes = replacements.flatMap(materializeBlockSpec);
  replaceNode(tree, target, nodes);
  return annotateBlocks(tree);
}

/** Update block attributes and/or leaf markup without changing its identity fallback rules. */
/** @param {any[]} blocks @param {{at:any, attrs?:any, attrs_mode?:"merge"|"replace", innerHTML?:string}} operation */
export function updateBlock(blocks, { at, attrs, attrs_mode = "merge", innerHTML }) {
  const tree = cloneTree(blocks);
  const target = resolveBlock(tree, at);
  if (attrs !== undefined) {
    target.attrs = attrs_mode === "replace"
      ? cloneValue(attrs)
      : deepMerge(target.attrs ?? {}, attrs);
  }
  if (innerHTML !== undefined) {
    replaceInnerHtml(target, innerHTML);
  }
  return annotateBlocks(tree);
}

/** Delete exactly one addressed block. */
/** @param {any[]} blocks @param {{at:any}} operation */
export function deleteBlock(blocks, { at }) {
  const tree = cloneTree(blocks);
  const target = resolveBlock(tree, at);
  replaceNode(tree, target, []);
  return annotateBlocks(tree);
}

/** Move a block without reserializing it, rejecting moves into its own subtree. */
/** @param {any[]} blocks @param {{from:any, to:any, position:string}} operation */
export function moveBlock(blocks, { from, to, position }) {
  const tree = cloneTree(blocks);
  const source = resolveBlock(tree, from);
  const target = resolveBlock(tree, to);
  if (source === target || containsNode(source, target)) {
    throw new BlockAddressError(
      "BLOCK_INVALID_MOVE",
      "A block cannot be moved relative to itself or into its own descendant.",
    );
  }
  replaceNode(tree, source, []);
  attach(tree, target, position, [source]);
  return annotateBlocks(tree);
}

/** Convert a safe JSON spec or raw serialized markup into parser-compatible nodes. */
/** @param {any} spec @returns {any[]} */
export function materializeBlockSpec(spec) {
  if (spec?.raw_html !== undefined) {
    const parsed = parseBlocks(spec.raw_html);
    if (!parsed.length) {
      throw new BlockAddressError("BLOCK_INVALID_SPEC", "raw_html did not contain any content.");
    }
    return parsed;
  }
  if (!spec || typeof spec.name !== "string" || !spec.name) {
    throw new BlockAddressError("BLOCK_INVALID_SPEC", "A block spec requires name or raw_html.");
  }
  const children = (spec.innerBlocks ?? []).flatMap(materializeBlockSpec);
  const html = spec.innerHTML ?? "";
  return [{
    blockName: normalizeName(spec.name),
    attrs: cloneValue(spec.attrs ?? {}),
    innerBlocks: children,
    innerHTML: html.replace("{{children}}", ""),
    innerContent: buildInnerContent(html, children.length),
  }];
}

/** Assert the core child-marker invariant recursively. Useful in property tests. */
/** @param {any[]} blocks */
export function assertInnerContentInvariant(blocks) {
  for (const block of blocks) {
    const markers = block.innerContent.filter((/** @type {any} */ part) => part === null).length;
    if (markers !== block.innerBlocks.length) {
      throw new Error(
        `Invariant failed at ${(block._path ?? []).join(".")}: ${markers} markers for ${block.innerBlocks.length} children`,
      );
    }
    assertInnerContentInvariant(block.innerBlocks);
  }
}

/** @param {any[]} tree @param {any} target @param {string} position @param {any[]} nodes */
function attach(tree, target, position, nodes) {
  if (position === "firstChild" || position === "lastChild") {
    const index = position === "firstChild" ? 0 : target.innerBlocks.length;
    insertChildren(target, index, nodes);
    return;
  }
  if (position !== "before" && position !== "after") {
    throw new BlockAddressError("BLOCK_INVALID_POSITION", `Unknown position: ${position}.`);
  }
  const location = locate(tree, target);
  const index = location.index + (position === "after" ? 1 : 0);
  if (location.parent === null) {
    tree.splice(index, 0, ...nodes);
  } else {
    insertChildren(location.parent, index, nodes);
  }
}

/** @param {any[]} tree @param {any} target @param {any[]} nodes */
function replaceNode(tree, target, nodes) {
  const location = locate(tree, target);
  if (location.parent === null) {
    tree.splice(location.index, 1, ...nodes);
    return;
  }
  const parent = location.parent;
  parent.innerBlocks.splice(location.index, 1, ...nodes);
  const markerIndex = nthMarkerIndex(parent.innerContent, location.index);
  parent.innerContent.splice(markerIndex, 1, ...nodes.map(() => null));
  syncInnerHtml(parent);
}

/** @param {any} parent @param {number} childIndex @param {any[]} nodes */
function insertChildren(parent, childIndex, nodes) {
  parent.innerBlocks.splice(childIndex, 0, ...nodes);
  if (!nodes.length) return;
  const markers = nodes.map(() => null);
  if (parent.innerBlocks.length === nodes.length) {
    parent.innerContent = insertMarkersIntoMarkup(parent.innerContent.join(""), markers);
  } else {
    const markerIndex = childIndex === parent.innerBlocks.length - nodes.length
      ? parent.innerContent.length
      : nthMarkerIndex(parent.innerContent, childIndex);
    parent.innerContent.splice(markerIndex, 0, ...markers);
  }
  syncInnerHtml(parent);
}

/** @param {any[]} tree @param {any} target */
function locate(tree, target) {
  const rootIndex = tree.indexOf(target);
  if (rootIndex !== -1) return { parent: null, index: rootIndex };
  const stack = [...tree];
  while (stack.length) {
    const parent = stack.pop();
    const index = parent.innerBlocks.indexOf(target);
    if (index !== -1) return { parent, index };
    stack.push(...parent.innerBlocks);
  }
  throw new BlockAddressError("BLOCK_NOT_FOUND", "Block disappeared during transformation.");
}

/** @param {(string|null)[]} content @param {number} childIndex */
function nthMarkerIndex(content, childIndex) {
  let seen = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === null && seen++ === childIndex) return index;
  }
  return content.length;
}

/** @param {string} html @param {null[]} markers */
function insertMarkersIntoMarkup(html, markers) {
  const placeholder = html.indexOf("{{children}}");
  if (placeholder !== -1) {
    return [html.slice(0, placeholder), ...markers, html.slice(placeholder + 12)];
  }
  const closingTag = html.lastIndexOf("</");
  if (closingTag !== -1) {
    return [html.slice(0, closingTag), ...markers, html.slice(closingTag)];
  }
  return html ? [html, ...markers] : [...markers];
}

/** @param {string} html @param {number} childCount */
function buildInnerContent(html, childCount) {
  return childCount
    ? insertMarkersIntoMarkup(html, Array(childCount).fill(null))
    : [html];
}

/** Safely replace literal markup while preserving child positions when possible. */
/** @param {any} block @param {string} html */
function replaceInnerHtml(block, html) {
  if (!block.innerBlocks.length) {
    block.innerHTML = html;
    block.innerContent = [html];
    return;
  }
  block.innerContent = insertMarkersIntoMarkup(html, Array(block.innerBlocks.length).fill(null));
  syncInnerHtml(block);
}

/** @param {any} block */
function syncInnerHtml(block) {
  block.innerHTML = block.innerContent.filter((/** @type {any} */ part) => part !== null).join("");
}

/** @param {any} node @param {any} sought */
function containsNode(node, sought) {
  return node.innerBlocks.some((/** @type {any} */ child) => child === sought || containsNode(child, sought));
}

/** @param {string} name */
function normalizeName(name) {
  if (name === "freeform" || name === "core/freeform") return null;
  return name.includes("/") ? name : `core/${name}`;
}

/** @param {any} base @param {any} patch */
function deepMerge(base, patch) {
  const result = cloneValue(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value) &&
        result[key] && typeof result[key] === "object" && !Array.isArray(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = cloneValue(value);
    }
  }
  return result;
}

/** @param {any} value */
function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value);
}

/** @param {any[]} blocks */
function cloneTree(blocks) {
  return structuredClone(blocks);
}
