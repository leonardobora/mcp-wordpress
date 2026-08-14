// @ts-check

import { z } from "zod";
import { WpApiError } from "../wp/errors.js";
import { renderPlan } from "../format/markdown.js";

const destructivePreviews = new Set();
const MAX_DESTRUCTIVE_PREVIEWS = 100;

export const PostStatus = z.enum([
  "publish",
  "future",
  "draft",
  "pending",
  "private",
]);
export const PositiveId = z.number().int().positive();
export const PostRef = z.union([PositiveId, z.string().min(1)]);
export const Paging = {
  page: z.number().int().min(1).default(1).describe("Result page"),
  per_page: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Results per page"),
};
export const DryRun = {
  dry_run: z.boolean().default(false).describe("Preview changes without writing"),
};
export const Guard = {
  if_unmodified_since: z
    .string()
    .min(1)
    .optional()
    .describe("Fail if modified_gmt changed since this timestamp"),
};

/** @param {Record<string, any>} source @param {string[]} fields */
export function pickDefined(source, fields) {
  return Object.fromEntries(
    fields
      .filter((field) => source[field] !== undefined)
      .map((field) => [field, source[field]]),
  );
}

/** @param {any[]} definitions */
export function defineTools(definitions) {
  return definitions;
}

/** @param {string} text */
export function ok(text) {
  return { content: [{ type: /** @type {const} */ ("text"), text }] };
}

/** @param {string} text */
export function fail(text) {
  return { ...ok(text), isError: true };
}

/**
 * Apply consistent error handling to every registered tool.
 * @param {{name?: string, capability?: string, handler: (context: any, args: any) => Promise<any> | any}} definition
 * @param {any} context
 */
export function wrap(definition, context) {
  return async (/** @type {any} */ args) => {
    try {
      const result = await definition.handler(context, args);
      if (!isEffectPlan(result)) return result;

      const dryRun = args.dry_run === true || process.env.WP_MCP_DRY_RUN === "1";
      const destructiveKey = destructivePlanKey(definition, result);
      if (dryRun) {
        if (destructiveKey && process.env.WP_MCP_CONFIRM_DESTRUCTIVE === "1") {
          rememberDestructivePreview(destructiveKey);
        }
        return ok(`Dry run — no changes made.\n\n${renderPlan(result)}${destructiveKey && process.env.WP_MCP_CONFIRM_DESTRUCTIVE === "1" ? "\n\nDestructive confirmation recorded for this exact plan." : ""}`);
      }
      if (destructiveKey && process.env.WP_MCP_CONFIRM_DESTRUCTIVE === "1") {
        if (!destructivePreviews.delete(destructiveKey)) {
          return fail("Destructive confirmation required\n  Run this exact call with dry_run:true first, inspect the preview, then repeat it without dry_run.");
        }
      }

      /** @type {any[]} */
      const responses = [];
      for (const effect of result.effects) {
        if (typeof effect.execute === "function") {
          responses.push(await effect.execute(context, responses));
          continue;
        }
        responses.push(
          await context.wp.request(effect.endpoint, {
            method: effect.verb,
            root: effect.root,
            body: effect.body === undefined ? undefined : JSON.stringify(effect.body),
          }),
        );
      }
      const success = result.success
        ? result.success(responses)
        : `${result.summary}\n\nApplied ${result.effects.length} effect(s).`;
      return ok(success);
    } catch (error) {
      if (error instanceof WpApiError) {
        return fail(renderWpApiError(error, definition.capability));
      }
      if (error && typeof error === "object" && "code" in error && /^(BLOCK_|AD_|SHORTCODE_)/.test(String(error.code))) {
        const details = "data" in error && error.data
          ? `\n  Details  ${JSON.stringify(error.data)}`
          : "";
        return fail(`Content structure error\n  Code     ${error.code}\n  Message  ${"message" in error ? error.message : String(error)}${details}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      return fail(`Unexpected tool error\n  Message  ${message}`);
    }
  };
}

/** @param {any} definition @param {any} plan */
function destructivePlanKey(definition, plan) {
  const destructive = plan.effects.some((/** @type {any} */ effect) =>
    effect.verb === "DELETE" && /(?:\?|&)force=true(?:&|$)/.test(effect.endpoint));
  if (!destructive) return null;
  return JSON.stringify({
    tool: definition.name,
    effects: plan.effects.map((/** @type {any} */ effect) => ({
      verb: effect.verb, endpoint: effect.endpoint, root: effect.root, body: effect.body,
      before: effect.before, after: effect.after,
    })),
  });
}

/** @param {string} key */
function rememberDestructivePreview(key) {
  if (destructivePreviews.size >= MAX_DESTRUCTIVE_PREVIEWS) {
    destructivePreviews.delete(destructivePreviews.values().next().value);
  }
  destructivePreviews.add(key);
}

/** @param {any} value */
function isEffectPlan(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.summary === "string" &&
    Array.isArray(value.effects)
  );
}

/** @param {WpApiError} error @param {string | undefined} capability */
export function renderWpApiError(error, capability) {
  const status =
    error.status === -1
      ? "Timeout"
      : error.status === 0
        ? "Network"
        : `${error.status}${error.statusText ? ` ${error.statusText}` : ""}`;
  return [
    "WordPress API error",
    `  HTTP     ${status}`,
    `  Code     ${error.code}`,
    `  Message  ${error.message}`,
    error.endpoint ? `  Endpoint ${error.endpoint}` : null,
    capability ? `  Needs    ${capability}` : null,
    error.suggestion ? `  Hint     ${error.suggestion}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}
