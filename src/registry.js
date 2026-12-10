// @ts-check

import { tools as contentTools } from "./tools/content.js";
import { tools as contentCrudTools } from "./tools/content-crud.js";
import { tools as termTools } from "./tools/content-terms.js";
import { tools as mediaTools } from "./tools/content-media.js";
import { tools as shortcodeTools } from "./tools/shortcodes.js";
import { tools as siteTools } from "./tools/site.js";
import { tools as elementorTools } from "./tools/elementor.js";
import { tools as blockTools } from "./tools/blocks.js";
import { tools as revisionTools } from "./tools/revisions.js";
import { tools as widgetTools } from "./tools/widgets.js";
import { tools as contentBlockTools } from "./tools/content-blocks.js";
import { tools as menuTools } from "./tools/menus.js";
import { tools as settingsTools } from "./tools/settings.js";
import { tools as patternTools } from "./tools/patterns.js";
import { fail, wrap } from "./tools/_shared.js";
import { assertLicense } from "./license/guard.js";
import { formatLicenseError, LicenseError } from "./license/errors.js";

export const tools = [
  ...contentTools,
  ...contentCrudTools,
  ...termTools,
  ...mediaTools,
  ...shortcodeTools,
  ...elementorTools,
  ...blockTools,
  ...revisionTools,
  ...widgetTools,
  ...contentBlockTools,
  ...menuTools,
  ...settingsTools,
  ...patternTools,
  ...siteTools,
];

/**
 * Entitlement gate. Applied at registration so every tool the server exposes is
 * covered by one place, and a licence failure comes back as a normal tool error
 * (isError + readable text) instead of a dead process or a stack trace.
 * @param {(args: any) => Promise<any>} handler
 */
function gated(handler) {
  return async (/** @type {any} */ args) => {
    try {
      await assertLicense();
    } catch (error) {
      if (error instanceof LicenseError) return fail(formatLicenseError(error));
      throw error;
    }
    return handler(args);
  };
}

/** @param {any} server @param {{wp: any}} context */
export function registerAll(server, context) {
  const names = new Set();
  for (const definition of tools) {
    if (names.has(definition.name)) {
      throw new Error(`Duplicate tool registration: ${definition.name}`);
    }
    names.add(definition.name);
    server.registerTool(
      definition.name,
      {
        description: definition.description,
        inputSchema: definition.schema,
      },
      gated(wrap(definition, context)),
    );
  }
}
