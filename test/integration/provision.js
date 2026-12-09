#!/usr/bin/env node
// @ts-check

import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const compose = ["compose", "-f", path.join(directory, "docker-compose.yml")];

run([...compose, "up", "-d", "--force-recreate", "db", "wordpress"]);
await waitForWordPress();

if (!wp(["core", "is-installed"], true)) {
  wp(["core", "install", "--url=http://localhost:8080", "--title=MCP Integration", "--admin_user=admin", "--admin_password=integration-admin-password", "--admin_email=admin@example.test", "--skip-email"]);
}
if (!wp(["theme", "is-installed", "blocksy"], true)) {
  wp(["theme", "install", "blocksy"]);
}
wp(["theme", "activate", "blocksy"]);
wp(["rewrite", "structure", "/%postname%/", "--hard"]);
wp(["rewrite", "flush", "--hard"]);
ensureUser("mcpbot", "mcp@example.test", "editor");
ensureUser("contributorbot", "contributor@example.test", "contributor");
wp(["user", "add-cap", "mcpbot", "edit_theme_options"]);
wp(["user", "add-cap", "mcpbot", "manage_options"]);

const editorPassword = wp(["user", "application-password", "create", "mcpbot", "integration", "--porcelain"]);
const contributorPassword = wp(["user", "application-password", "create", "contributorbot", "integration", "--porcelain"]);

const count = Number(wp(["post", "list", "--post_type=post", "--post_status=publish", "--format=count"]));
if (count < 25) wp(["post", "generate", `--count=${25 - count}`, "--post_type=post", "--post_status=publish"]);

wp(["plugin", "install", "elementor", "--activate"]);

const elementorPage = seedElementorPage("MCP Elementor probe", [
  ["shortcode", { shortcode: "[probe_shortcode]" }],
]);
const elementorMultiPage = seedElementorPage("MCP Elementor multi probe", [
  ["shortcode", { shortcode: "[probe_one]" }],
  ["shortcode", { shortcode: "[probe_two]" }],
]);

await writeFile(
  path.join(directory, ".credentials.json"),
  JSON.stringify({
    siteUrl: "http://localhost:8080",
    editor: { username: "mcpbot", appPassword: editorPassword },
    contributor: { username: "contributorbot", appPassword: contributorPassword },
    elementorPage,
    elementorMultiPage,
  }, null, 2),
);
console.log("WordPress integration environment is ready on http://localhost:8080");

/**
 * Create a page whose Elementor document holds the given widgets.
 * @param {string} title
 * @param {[string, Record<string, unknown>][]} widgets
 */
function seedElementorPage(title, widgets) {
  const existing = wp(["post", "list", "--post_type=page", `--title=${title}`, "--post_status=draft,publish", "--format=ids"]).trim();
  const pageId = existing
    ? Number(existing.split(/\s+/)[0])
    : Number(wp(["post", "create", "--post_type=page", "--post_status=publish", `--post_title=${title}`, "--post_content=", "--porcelain"]));
  const document = [{
    id: "1a2b3c4",
    elType: "container",
    isInner: false,
    settings: {},
    elements: widgets.map(([widgetType, settings], index) => ({
      id: `w${index}0a1b2c`.slice(0, 7),
      elType: "widget",
      widgetType,
      settings,
      elements: [],
    })),
  }];
  wp(["post", "meta", "update", String(pageId), "_elementor_data", JSON.stringify(document)]);
  wp(["post", "meta", "update", String(pageId), "_elementor_edit_mode", "builder"]);
  wp(["post", "meta", "update", String(pageId), "_elementor_version", "4.4.3"]);
  wp(["post", "meta", "update", String(pageId), "_elementor_template_type", "wp-page"]);
  return pageId;
}

/** @param {string[]} args @param {boolean} [allowFailure] */
function wp(args, allowFailure = false) {
  try {
    return run([...compose, "run", "--rm", "cli", "wp", ...args], allowFailure).trim();
  } catch (error) {
    if (allowFailure) return "";
    throw error;
  }
}

/** @param {string} username @param {string} email @param {string} role */
function ensureUser(username, email, role) {
  const existing = wp(["user", "get", username, "--field=ID"], true);
  if (!existing) wp(["user", "create", username, email, `--role=${role}`, "--user_pass=integration-password", "--porcelain"]);
}

async function waitForWordPress() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch("http://localhost:8080/wp-json/");
      if (response.ok || response.status === 404) return;
    } catch {
      // Container may still be starting; retry until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("WordPress did not become ready within 120 seconds");
}

/** @param {string[]} args @param {boolean} [quietFailure] */
function run(args, quietFailure = false) {
  return execFileSync("docker", args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", quietFailure ? "pipe" : "inherit"],
  });
}
