// @ts-check

import { blockCandidate, walkBlocks } from "./address.js";

/** Render a compact outline without leaking serialized Gutenberg markup. */
/** @param {any[]} blocks @param {{depth?:number, filter?:string}} [options] */
export function summarizeBlocks(blocks, { depth = 2, filter } = {}) {
  return walkBlocks(blocks)
    .filter((block) => block._path.length <= depth)
    .filter((block) => !filter || block.blockName === normalizeName(filter))
    .map(formatOutlineLine)
    .join("\n");
}

/** Render one block for get/find results. */
/** @param {any} block @param {boolean} [includeHtml] */
export function summarizeBlock(block, includeHtml = false) {
  const candidate = blockCandidate(block);
  const fields = [
    `Path: ${candidate.path}`,
    `Hash: ${candidate.hash}`,
    `Block: ${candidate.blockName ?? "freeform"}`,
    block._anchor ? `Anchor: ${block._anchor}` : null,
    block._name ? `Name: ${block._name}` : null,
    `Attributes: ${JSON.stringify(block.attrs ?? {})}`,
    `Preview: ${candidate.preview || "(empty)"}`,
    includeHtml ? `Inner HTML:\n\`\`\`html\n${block.innerHTML}\n\`\`\`` : null,
  ];
  return fields.filter(Boolean).join("\n");
}

/** Structural block-tree diff based on stable hashes, paths, and block names. */
/** @param {any[]} before @param {any[]} after */
export function renderBlocksDiff(before, after) {
  const oldBlocks = walkBlocks(before);
  const newBlocks = walkBlocks(after);
  const oldHashes = new Map(oldBlocks.map((block) => [block._hash, block]));
  const newHashes = new Map(newBlocks.map((block) => [block._hash, block]));
  const oldPaths = new Map(oldBlocks.map((block) => [block._path.join("."), block]));
  const newPaths = new Map(newBlocks.map((block) => [block._path.join("."), block]));
  const lines = [];
  const consumedOld = new Set();
  const consumedNew = new Set();

  for (const [path, oldBlock] of oldPaths) {
    const newBlock = newPaths.get(path);
    if (newBlock && oldBlock._hash !== newBlock._hash &&
        oldBlock.blockName === newBlock.blockName &&
        !newHashes.has(oldBlock._hash) && !oldHashes.has(newBlock._hash)) {
      lines.push(`~ ${path} ${label(newBlock)}${attributeChanges(oldBlock.attrs, newBlock.attrs)}`);
      consumedOld.add(oldBlock._hash);
      consumedNew.add(newBlock._hash);
    }
  }
  for (const oldBlock of oldBlocks) {
    if (consumedOld.has(oldBlock._hash)) continue;
    const moved = newHashes.get(oldBlock._hash);
    if (moved) {
      if (oldBlock._path.join(".") !== moved._path.join(".")) {
        lines.push(`↔ ${oldBlock._path.join(".")} → ${moved._path.join(".")} ${label(moved)}`);
      }
      consumedNew.add(moved._hash);
    } else {
      lines.push(`- ${oldBlock._path.join(".")} ${label(oldBlock)}`);
    }
  }
  for (const newBlock of newBlocks) {
    if (!consumedNew.has(newBlock._hash)) {
      lines.push(`+ ${newBlock._path.join(".")} ${label(newBlock)}`);
    }
  }
  return lines.length ? lines.join("\n") : "No block changes.";
}

/** @param {any} block */
function formatOutlineLine(block) {
  const candidate = blockCandidate(block);
  const indent = "  ".repeat(Math.max(0, block._path.length - 1));
  return `${indent}${candidate.path}  ${candidate.blockName ?? "freeform"}  #${candidate.hash}  "${candidate.preview}"`;
}

/** @param {any} block */
function label(block) {
  const candidate = blockCandidate(block);
  return `${candidate.blockName ?? "freeform"} #${candidate.hash} "${candidate.preview}"`;
}

/** @param {Record<string, any>} before @param {Record<string, any>} after */
function attributeChanges(before = {}, after = {}) {
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !deepEqual(before[key], after[key]))
    .map((key) => ` attrs.${key}: ${JSON.stringify(before[key] ?? null)} → ${JSON.stringify(after[key] ?? null)}`);
  return changes.join("");
}

/** @param {any} left @param {any} right */
function deepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** @param {string} name */
function normalizeName(name) {
  return name.includes("/") ? name : `core/${name}`;
}
