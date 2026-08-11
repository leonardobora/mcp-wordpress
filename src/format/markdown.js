// @ts-check

import { renderBlocksDiff } from "../blocks/summarize.js";

/** @param {any} plan */
export function renderPlan(plan) {
  const effects = plan.effects.map((/** @type {any} */ effect, /** @type {number} */ index) => {
    const heading = `### Effect ${index + 1}: ${effect.verb} ${effect.endpoint}`;
    const diff = renderEffectDiff(effect);
    return diff ? `${heading}\n\n${diff}` : heading;
  });
  const normalization = plan.normalization
    ? `### Normalization required\n\n${renderTextDiff(plan.normalization.before, plan.normalization.after)}`
    : null;
  return [plan.summary, normalization, ...effects].filter(Boolean).join("\n\n");
}

/** @param {any} effect */
export function renderEffectDiff(effect) {
  if (effect.diffKind === "fields") {
    return renderFieldsDiff(effect.before ?? {}, effect.after ?? {});
  }
  if (effect.diffKind === "text") {
    return renderTextDiff(String(effect.before ?? ""), String(effect.after ?? ""));
  }
  if (effect.diffKind === "blocks") {
    return renderBlocksDiff(effect.before ?? [], effect.after ?? []);
  }
  return "";
}

/** @param {Record<string, any>} before @param {Record<string, any>} after */
export function renderFieldsDiff(before, after) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const rows = keys
    .filter((key) => !Object.is(before[key], after[key]))
    .map(
      (key) =>
        `| ${escapeCell(key)} | ${escapeCell(formatValue(before[key]))} | ${escapeCell(formatValue(after[key]))} |`,
    );
  if (!rows.length) return "No field changes.";
  return ["| Field | Before | After |", "|---|---|---|", ...rows].join("\n");
}

/**
 * Compact unified-style diff. It preserves three unchanged lines around the
 * changed region and avoids quadratic work on long WordPress documents.
 * @param {string} before
 * @param {string} after
 */
export function renderTextDiff(before, after) {
  if (before === after) return "No text changes.";
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const contextStart = Math.max(0, prefix - 3);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const contextEnd = Math.min(oldLines.length, oldEnd + 3);
  const output = [
    "```diff",
    `@@ -${contextStart + 1},${contextEnd - contextStart} +${contextStart + 1},${newEnd - contextStart + Math.min(3, suffix)} @@`,
  ];
  for (const line of oldLines.slice(contextStart, prefix)) output.push(` ${line}`);
  for (const line of oldLines.slice(prefix, oldEnd)) output.push(`-${line}`);
  for (const line of newLines.slice(prefix, newEnd)) output.push(`+${line}`);
  for (const line of oldLines.slice(oldEnd, contextEnd)) output.push(` ${line}`);
  output.push("```");
  return output.join("\n");
}

/** @param {any} value */
function formatValue(value) {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value || "(empty)";
  return JSON.stringify(value);
}

/** @param {string} value */
function escapeCell(value) {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ↵ ");
}
