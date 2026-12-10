# mcp-wordpress

MCP server for WordPress REST API. Lets [Claude Code](https://claude.ai/code) read, edit, and manage WordPress pages, posts, shortcodes, and media — all from the CLI.

Works with any WordPress site, any theme, any set of plugins.

## Features

- **80 tools** covering content CRUD, Gutenberg blocks, direct-sale ads, classic menus/widgets, settings, Blocksy page layout, patterns, revisions, taxonomies, media, shortcode surgery, site diagnostics, and cache
- **Elementor document access** — reads and rewrites shortcode widgets inside `_elementor_data` through the companion route, because core REST silently discards protected-meta writes
- **Shortcode parser** — reads, replaces, and inserts shortcodes without touching surrounding content
- **Gutenberg-native** — addresses blocks by path, hash, anchor, metadata name, or explicit query and prevents ambiguous edits
- **Cache flush** — clears Elementor CSS, WP object cache, and popular cache plugins (W3TC, LiteSpeed, WP Super Cache, WP Fastest Cache)
- **Zero config** — just three env vars and you're connected

## Quick Start

### 1. Install

```bash
npx @leonardobora/mcp-wordpress
# or clone and run locally:
git clone https://github.com/leonardobora/mcp-wordpress.git
cd mcp-wordpress && npm install
```

### 2. Create a WordPress Application Password

1. Log in to WordPress admin
2. Go to **Users > Profile**
3. Scroll to **Application Passwords**
4. Enter a name (e.g. "Claude Code") and click **Add New Application Password**
5. Copy the generated password (you won't see it again)

### 3. Register in your project

Add a `.mcp.json` to the root of your project:

```json
{
  "mcpServers": {
    "wordpress": {
      "command": "npx",
      "args": ["-y", "@leonardobora/mcp-wordpress"],
      "env": {
        "WP_SITE_URL": "https://your-site.com",
        "WP_USERNAME": "your-username",
        "WP_APP_PASSWORD": "xxxx xxxx xxxx xxxx xxxx xxxx"
      }
    }
  }
}
```

Or if running from a local clone:

```json
{
  "mcpServers": {
    "wordpress": {
      "command": "node",
      "args": ["path/to/mcp-wordpress/src/server.js"],
      "env": {
        "WP_SITE_URL": "https://your-site.com",
        "WP_USERNAME": "your-username",
        "WP_APP_PASSWORD": "xxxx xxxx xxxx xxxx xxxx xxxx"
      }
    }
  }
}
```

### 4. (Optional) Install the companion mu-plugin

Copy `examples/mcp-wordpress-flush-cache.php` to your WordPress `wp-content/mu-plugins/` directory. Companion `1.2.0` registers four routes:

| Route | Enables |
|---|---|
| `POST wp-mcp/v1/flush-cache` | `wp_flush_cache` |
| `POST wp-mcp/v1/revisions/restore` | native revision restore for `wp_restore_revision` |
| `GET|POST wp-mcp/v1/blocksy/page-layout` | `wp_set_blocksy_page_layout` |
| `GET|POST wp-mcp/v1/elementor/document` | `wp_elementor_get_shortcode_content` / `wp_elementor_update_shortcode_content` |

Every tool that needs a companion route probes `/wp-json/` first and fails with a structured `501` pointing at this file when the route is missing. The Elementor route also needs the Elementor plugin active to persist through Elementor's document API; without Elementor it falls back to a direct `_elementor_data` write and reports `save_strategy: direct_meta_write`.

If your site already has a custom cache flush endpoint, set the `WP_FLUSH_ENDPOINT` env var:

```json
"env": {
  "WP_FLUSH_ENDPOINT": "my-plugin/v1/flush-cache"
}
```

## Available Tools

| Tool | Description |
|------|-------------|
| `wp_site_info`, `wp_whoami` | Site information and authenticated-user capabilities |
| `wp_list_pages`, `wp_get_page`, `wp_create_page`, `wp_update_page`, `wp_delete_page` | Page CRUD with pagination and concurrency guards |
| `wp_list_posts`, `wp_get_post`, `wp_create_post`, `wp_update_post`, `wp_delete_post` | Post CRUD, taxonomy assignment, scheduling and featured media |
| `wp_list_categories`, `wp_create_category`, `wp_ensure_category`, `wp_update_category`, `wp_delete_category` | Category management |
| `wp_list_tags`, `wp_create_tag`, `wp_ensure_tag`, `wp_update_tag`, `wp_delete_tag` | Tag management |
| `wp_list_media`, `wp_get_media`, `wp_upload_media`, `wp_update_media`, `wp_delete_media`, `wp_set_featured_image` | Media library and featured-image operations |
| `wp_blocks_list`, `wp_blocks_get`, `wp_blocks_find` | Gutenberg outlines and safe block addressing |
| `wp_blocks_insert`, `wp_blocks_replace`, `wp_blocks_update`, `wp_blocks_delete`, `wp_blocks_move` | Gutenberg mutations with structural diffs, hash guards, and normalization checks |
| `wp_list_sidebars`, `wp_list_widgets`, `wp_get_widget`, `wp_create_widget`, `wp_update_widget`, `wp_delete_widget`, `wp_move_widget` | Classic widget management, exact ordering, and structured ad creatives (including full-width placements) |
| `wp_list_content_blocks`, `wp_get_content_block`, `wp_update_content_block` | Existing Blocksy Content Block slots; creation is intentionally unavailable to prevent orphan blocks |
| `wp_list_revisions`, `wp_get_revision`, `wp_diff_revision`, `wp_restore_revision` | Revision history and restore with an honest core REST fallback |
| `wp_list_menus`, `wp_get_menu`, `wp_create_menu`, `wp_update_menu`, `wp_delete_menu`, `wp_list_menu_locations`, `wp_assign_menu_location` | Classic menus and theme-location assignment |
| `wp_list_menu_items`, `wp_get_menu_item`, `wp_create_menu_item`, `wp_update_menu_item`, `wp_delete_menu_item` | Classic menu item CRUD and ordering |
| `wp_get_settings`, `wp_update_settings` | Site settings and guarded static-front-page switching (`manage_options`) |
| `wp_set_blocksy_page_layout` | Optional-companion control for a page-specific right, left, or absent Blocksy sidebar |
| `wp_list_synced_patterns`, `wp_get_synced_pattern`, `wp_create_synced_pattern`, `wp_update_synced_pattern`, `wp_delete_synced_pattern` | Synced pattern CRUD |
| `wp_list_block_patterns`, `wp_get_block_pattern` | Read-only core/theme/plugin registered patterns |
| `wp_list_shortcodes` | Parse and list all shortcodes in a page |
| `wp_update_page_content` | Replace entire page content |
| `wp_update_post_content` | Replace entire post content |
| `wp_replace_shortcode` | Find and replace a specific shortcode in a page |
| `wp_insert_shortcode` | Insert content before/after a shortcode |
| `wp_elementor_get_shortcode_content` | Read the Elementor document through the companion route and list its shortcode widgets (`edit_post` + companion `1.2.0`) |
| `wp_elementor_update_shortcode_content` | Rewrite one shortcode widget; refuses to guess when the document holds several unless `widget_id` is passed |
| `wp_flush_cache` | Flush WordPress + Elementor + plugin caches |

## Usage Examples

Once registered, Claude Code can:

```text
> List all pages on the site
> Show me the shortcodes on the Home page
> Replace the hero title on the About page to "Our Story"
> Insert a testimonials section after the feature cards on the Home page
> What images do we have in the media library?
> Flush the cache for page #275
```

## How It Works

The server connects to the [WordPress REST API](https://developer.wordpress.org/rest-api/) using Basic Auth (Application Passwords). It exposes MCP tools that Claude Code can call to read and modify content.

For shortcode operations, the server includes a custom parser (`shortcode-utils.js`) that understands WordPress shortcode syntax — `[tag attr="value"]` and `[tag]content[/tag]` — enabling surgical find-and-replace without touching surrounding content.

The news-portal recipe in `src/portal/home.js` generates canonical Gutenberg sections for breaking news, category grids, latest posts, popularity, and up to three sponsors, plus an ordered sidebar recipe. Its Docker integration test applies the recipe through the registered MCP tools and verifies the resulting public HTML. Popularity is explicit: comments mode is labelled “Em alta por comentários”; “Mais vistas” requires a real view-provider shortcode.

Elementor keeps its document in the protected `_elementor_data` post meta, and core REST discards writes to it without an error. The two Elementor tools therefore go through the companion `wp-mcp/v1/elementor/document` route, which walks the element tree, refuses ambiguous targets, persists through Elementor's document API when the plugin is active, and falls back to a direct meta write plus cache purge when it is not.

All supported mutations accept `dry_run:true`. Set `WP_MCP_DRY_RUN=1` to force previews globally. Set `WP_MCP_CONFIRM_DESTRUCTIVE=1` to require a matching dry-run immediately before any permanent (`force:true`) deletion.

## Security

- **Never commit `.env` or Application Passwords** to version control
- Application Passwords can be revoked at any time from WordPress admin
- The server uses Basic Auth over HTTPS — ensure your site has SSL
- Consider creating a dedicated WordPress user with **Editor** role (not Administrator) for tighter permissions
- A page-scoped cache flush requires `edit_post` for that page; an explicit site-wide flush requires `edit_pages`

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `WP_SITE_URL` | Yes | WordPress site URL (e.g. `https://your-site.com`) |
| `WP_USERNAME` | Yes | WordPress username |
| `WP_APP_PASSWORD` | Yes | Application Password |
| `WP_FLUSH_ENDPOINT` | No | Custom REST endpoint for cache flush (default: `wp-mcp/v1/flush-cache`) |
| `WP_MCP_DRY_RUN` | No | Set to `1` to force every supported mutation into dry-run mode, regardless of per-call `dry_run` |
| `WP_MCP_CONFIRM_DESTRUCTIVE` | No | Set to `1` to require a matching dry-run immediately before any permanent (`force:true`) deletion |
| `WP_MCP_LICENSE_KEY` | No | License key (`MWP-XXXX-XXXX-XXXX-XXXX`). Required only when `WP_MCP_LICENSE_ENFORCE=1` |
| `WP_MCP_LICENSE_ENFORCE` | No | Set to `1` to enable the license check. **Off by default** — unlicensed mode is the default until the license service is generally available |
| `WP_MCP_LICENSE_API` | No | License service base URL (default `https://license.leonardobora.dev`) |
| `WP_MCP_LICENSE_CACHE` | No | Cache directory (default `$XDG_CACHE_HOME/mcp-wordpress`) |
| `WP_MCP_LICENSE_TTL_MS` | No | How long a positive licence answer is trusted (default 24h) |
| `WP_MCP_LICENSE_GRACE_DAYS` | No | Offline grace window when the license service is unreachable (default 7 days) |
| `WP_MCP_LICENSE_TIMEOUT_MS` | No | Per-request timeout for license checks (default 4000) |

## Licensing

The server checks a license before running any tool. The check is designed to be
invisible when things are working and unambiguous when they are not:

- **One call per 24 hours.** The answer is cached at
  `~/.cache/mcp-wordpress/license.json`, so a session with hundreds of tool calls
  performs a single license request. A cached decision is reused across processes
  — restarting the MCP server does not cost another round trip.
- **Offline grace.** If the license service cannot be reached and a previously
  valid answer is on disk, the server keeps working for up to 7 days
  (`WP_MCP_LICENSE_GRACE_DAYS`). It never grants grace past the license's own
  expiry date, and never grants grace on a key it never validated successfully.
- **Subscriptions.** The product is an annual subscription (card or Pix automatic
  debit), so the license service reports `active`, `past_due`, `pending`,
  `expired`, `revoked` or `unknown`. A `past_due` invoice keeps working for the
  Pix grace window (due date + 3 days); after that every tool call fails with
  `LICENSE_PAST_DUE` until the retried payment lands. The key never changes
  across renewals or upgrades.
- **Clear failure.** A blocked call returns a normal tool error, not a dead
  process:

  ```
  License check failed — tool call blocked
    Code     LICENSE_MISSING
    Message  No license key configured for this MCP server.
    Fix      Set WP_MCP_LICENSE_KEY in the env block of your MCP config, then restart the server.
  ```

  Codes: `LICENSE_MISSING`, `LICENSE_MALFORMED`, `LICENSE_INVALID`,
  `LICENSE_EXPIRED`, `LICENSE_REVOKED`, `LICENSE_UNREACHABLE`, `LICENSE_PAST_DUE`,
  `LICENSE_PENDING`.
- **Unlicensed mode.** `WP_MCP_LICENSE_ENFORCE=0` disables the check. This is a
  convenience switch, not a security boundary: the source is readable, so the
  license is a good-faith mechanism (and support tool), not DRM.

The issuing/verification service lives in [`license-service/`](./license-service/README.md)
(zero dependencies, `node:http` + `node:crypto`). It turns gateway webhooks into
keys and answers `POST /v1/license/validate`:

```bash
cd license-service
MWP_ADMIN_TOKEN=dev-token MWP_LICENSE_PORT=8787 npm start
# issue a key by hand (Pix sold over chat, support replacement, testing)
curl -s localhost:8787/v1/license/issue -H 'authorization: Bearer dev-token' \
  -H 'content-type: application/json' -d '{"duration_days": 365}'
```

## Testing

Run unit, type, lint, and offline MCP smoke checks:

```bash
npm test
npm run typecheck
npm run lint
npm run test:smoke
```

Run the isolated WordPress 7.1 + Blocksy + Elementor integration suite with Docker:

```bash
npm run integration:up
WP_MCP_IT=1 npm run test:integration
npm run integration:down
```

The integration environment uses only project-scoped containers and named volumes. `integration:down` removes those test volumes.

License coverage runs with the normal suite (`test/license/`): valid, invalid and
expired keys, the 24h cache (proved by request counts on a real license service),
the offline grace window, and the subscription states (`pending`, `past_due`
inside and outside the Pix window). The MCP end-to-end tests spawn the server as
a child process and drive it over stdio, so they exercise the same path Claude
Code does.

```bash
npm run test:license-service   # license service: webhooks, issuance, validation
```

## What's New

### 1.4.0

- **WordPress 7.1 verified** — the Docker integration suite now pins `wordpress:7.1.5-php8.3-apache` (measured: WordPress 7.1.5) with Blocksy and Elementor installed; 14 end-to-end tests and 77 unit tests pass (the same suite runs 95 once the license tests below are merged in).
- **Elementor document tools are real** — `wp_elementor_get_shortcode_content` and `wp_elementor_update_shortcode_content` no longer fail unconditionally. Companion `1.2.0` adds `GET|POST wp-mcp/v1/elementor/document`, which reads the element tree, rewrites one shortcode widget, refuses ambiguous documents without a `widget_id`, and persists through Elementor's document API (`save_strategy: elementor_document_api`) with a direct-meta fallback.
- **Tool count is measured, not grepped** — `src/registry.js` registers 80 unique `wp_*` tools at runtime; that number is what the README publishes and what `test/tools/registry.test.js` asserts.
- **Package contents pinned** — `package.json` now declares a `files` whitelist, so the tarball ships `src/`, `examples/`, `README.md` and `LICENSE` only.

Recent work brought the server from a single-file shortcode/Elementor tool to an 80-tool modular MCP server with a real WordPress test loop:

- **Modularized tools with dry-run support** — split the monolithic server into per-domain tool modules (`src/tools/*.js`) behind a shared registry (`src/registry.js`), and added opt-in `dry_run` previews plus the `WP_MCP_DRY_RUN` / `WP_MCP_CONFIRM_DESTRUCTIVE` env-var safeguards for destructive calls.
- **Content CRUD and taxonomy tools** — added full page/post create-update-delete and category/tag management, including idempotent `wp_ensure_category`/`wp_ensure_tag`.
- **Media management tools** — added the media library and featured-image tool set (`wp_list_media`, `wp_upload_media`, `wp_update_media`, `wp_delete_media`, `wp_set_featured_image`).
- **Docker WordPress integration suite** — added a project-scoped Docker Compose environment (`test/integration/`) that provisions a real WordPress + Blocksy site and runs end-to-end tests against it (`WP_MCP_IT=1 npm run test:integration`), wired into CI.
- **Expanded tool coverage to 80 tools** — added Gutenberg block, revision, widget, menu, settings, pattern, and Blocksy layout tools, plus companion REST endpoints for scoped cache purges and revision restore.
- **Gutenberg block and classic WordPress tools** — added block parsing/addressing/transform helpers, shortcode helpers, ad-creative generation, and the news-portal recipe (`src/portal/home.js`) that assembles canonical Gutenberg sections for breaking news, category grids, latest posts, popularity, and sponsors.
- **Full-width ad creative blocks** — extended the structured ad-creative helper (`src/blocks/ad.js`) with a `full_width` option for edge-to-edge placements.

## Acknowledgment

The expansion from a 14-tool server to the current 80-tool modular MCP server was
authored by **André Escocard** ([andreescocard](https://github.com/andreescocard)) and
merged in [PR #1](https://github.com/leonardobora/mcp-wordpress/pull/1): tool registry,
dry-run and destructive-operation safeguards, content/media/taxonomy tools, Gutenberg
blocks, menus, widgets, revisions, patterns, settings, the Blocksy companion endpoints,
the Docker WordPress integration suite, and CI/lint/typecheck coverage.

## License

MIT
