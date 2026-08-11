# mcp-wordpress

MCP server for WordPress REST API. Lets [Claude Code](https://claude.ai/code) read, edit, and manage WordPress pages, posts, shortcodes, and media — all from the CLI.

Works with any WordPress site, any theme, any set of plugins.

## Features

- **14 tools** covering the full content lifecycle: list, read, edit, shortcode surgery, Elementor support, media, cache
- **Shortcode parser** — reads, replaces, and inserts shortcodes without touching surrounding content
- **Elementor-aware** — reads/writes `_elementor_data` directly when pages use Elementor widgets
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

### 4. (Optional) Enable cache flush

Copy `examples/mcp-wordpress-flush-cache.php` to your WordPress `wp-content/mu-plugins/` directory. This enables the `wp_flush_cache` tool.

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
| `wp_list_shortcodes` | Parse and list all shortcodes in a page |
| `wp_update_page_content` | Replace entire page content |
| `wp_update_post_content` | Replace entire post content |
| `wp_replace_shortcode` | Find and replace a specific shortcode in a page |
| `wp_insert_shortcode` | Insert content before/after a shortcode |
| `wp_list_media` | List media library items with URLs |
| `wp_elementor_get_shortcode_content`, `wp_elementor_update_shortcode_content` | Reserved compatibility tools that currently fail explicitly; safe Elementor REST support is planned for v1.4 |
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

Elementor `_elementor_data` is protected post meta and cannot be safely read or written through the core posts REST controller. The compatibility tools therefore fail explicitly instead of reporting false success.

All supported mutations accept `dry_run:true`. Set `WP_MCP_DRY_RUN=1` to force previews globally.

## Security

- **Never commit `.env` or Application Passwords** to version control
- Application Passwords can be revoked at any time from WordPress admin
- The server uses Basic Auth over HTTPS — ensure your site has SSL
- Consider creating a dedicated WordPress user with **Editor** role (not Administrator) for tighter permissions
- The cache flush endpoint requires `edit_pages` capability

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `WP_SITE_URL` | Yes | WordPress site URL (e.g. `https://your-site.com`) |
| `WP_USERNAME` | Yes | WordPress username |
| `WP_APP_PASSWORD` | Yes | Application Password |
| `WP_FLUSH_ENDPOINT` | No | Custom REST endpoint for cache flush (default: `wp-mcp/v1/flush-cache`) |

## Testing

Run unit, type, lint, and offline MCP smoke checks:

```bash
npm test
npm run typecheck
npm run lint
npm run test:smoke
```

Run the isolated WordPress 6.8 + Blocksy integration suite with Docker:

```bash
npm run integration:up
WP_MCP_IT=1 npm run test:integration
npm run integration:down
```

The integration environment uses only project-scoped containers and named volumes. `integration:down` removes those test volumes.

## License

MIT
