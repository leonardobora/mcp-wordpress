#!/usr/bin/env node
// @ts-check

import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const compose = ["compose", "-f", path.join(directory, "docker-compose.yml")];

run([...compose, "up", "-d", "db", "wordpress"]);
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

await writeFile(
  path.join(directory, ".credentials.json"),
  JSON.stringify({
    siteUrl: "http://localhost:8080",
    editor: { username: "mcpbot", appPassword: editorPassword },
    contributor: { username: "contributorbot", appPassword: contributorPassword },
  }, null, 2),
);
console.log("WordPress integration environment is ready on http://localhost:8080");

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
