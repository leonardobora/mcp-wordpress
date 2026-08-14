// @ts-check

import { buildAdBlock } from "../blocks/ad.js";
import { parseBlocks } from "../blocks/parse.js";
import { serializeBlocks } from "../blocks/serialize.js";

/**
 * Build the page-only portion of the news portal (sections C-G in the plan).
 * "views" is intentionally not inferred from comments: use a real shortcode
 * supplied by an installed analytics/view-count plugin.
 * @param {{categories:Array<{id:number,name:string}>,sponsors?:any[],popular?:{mode:"comments"}|{mode:"views",shortcode:string}}} options
 */
export function buildNewsPortalHome({ categories, sponsors = [], popular = { mode: "comments" } }) {
  assertCategories(categories);
  if (!Array.isArray(sponsors) || sponsors.length > 3) {
    throw new PortalRecipeError("PORTAL_INVALID_SPONSORS", "sponsors must contain at most three complete ad creatives.");
  }

  const sections = [
    namedGroup("Portal: Breaking News", "portal-breaking", [
      heading("Últimas notícias"),
      queryBlock({ perPage: 5, presentation: "headlines" }),
    ]),
    ...categories.map((category) => namedGroup(
      `Portal: Categoria ${category.name}`,
      "portal-category",
      [heading(category.name), queryBlock({ perPage: 4, categoryId: category.id, presentation: "cards" })],
    )),
    namedGroup("Portal: Últimos posts", "portal-latest", [
      heading("Últimos posts"),
      queryBlock({ perPage: 6, presentation: "cards" }),
    ]),
    popularSection(popular),
  ];

  if (sponsors.length) {
    sections.push(namedGroup("Portal: Patrocinadores", "portal-sponsors", [
      heading("Patrocinadores"),
      columns(sponsors.map((creative) => buildAdBlock(creative))),
    ]));
  }

  const content = sections.join("");
  assertCanonical(content);
  return content;
}

/** Build the ordered widget content for section H. */
/** @param {{popular?:{mode:"comments"}|{mode:"views",shortcode:string}}} [options] */
export function buildNewsPortalWidgets({ popular = { mode: "comments" } } = {}) {
  const widgets = [
    {
      key: "portal-popular",
      title: popular.mode === "views" ? "Mais vistas" : "Em alta por comentários",
      content: namedGroup("Portal widget: Popular", "portal-widget-popular", [popularWidget(popular)]),
    },
    {
      key: "portal-latest",
      title: "Últimos posts",
      content: namedGroup("Portal widget: Últimos posts", "portal-widget-latest", [
        heading("Últimos posts", 3),
        '<!-- wp:latest-posts {"postsToShow":5,"displayPostDate":true,"displayFeaturedImage":true,"featuredImageSizeWidth":150,"featuredImageSizeHeight":150,"addLinkToFeaturedImage":true} /-->',
      ]),
    },
    {
      key: "portal-categories",
      title: "Categorias",
      content: namedGroup("Portal widget: Categorias", "portal-widget-categories", [
        heading("Categorias", 3),
        '<!-- wp:categories {"showPostCounts":true} /-->',
      ]),
    },
  ];
  for (const widget of widgets) assertCanonical(widget.content);
  return widgets;
}

export class PortalRecipeError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.name = "PortalRecipeError"; this.code = code; }
}

/** @param {any[]} categories */
function assertCategories(categories) {
  if (!Array.isArray(categories) || categories.length < 1) {
    throw new PortalRecipeError("PORTAL_CATEGORIES_REQUIRED", "At least one category is required.");
  }
  const ids = new Set();
  for (const category of categories) {
    if (!Number.isInteger(category?.id) || category.id <= 0 || typeof category?.name !== "string" || !category.name.trim()) {
      throw new PortalRecipeError("PORTAL_INVALID_CATEGORY", "Each category needs a positive id and non-empty name.");
    }
    if (ids.has(category.id)) throw new PortalRecipeError("PORTAL_DUPLICATE_CATEGORY", `Category #${category.id} is duplicated.`);
    ids.add(category.id);
  }
}

/** @param {{mode:"comments"}|{mode:"views",shortcode:string}} popular */
function popularSection(popular) {
  const title = popular.mode === "views" ? "Mais vistas" : "Em alta por comentários";
  const content = popular.mode === "views"
    ? shortcodeBlock(requireViewsShortcode(popular.shortcode))
    : queryBlock({ perPage: 5, presentation: "ranking", orderBy: "comment_count" });
  return namedGroup("Portal: Popular", "portal-popular", [heading(title), content]);
}

/** @param {{mode:"comments"}|{mode:"views",shortcode:string}} popular */
function popularWidget(popular) {
  const title = popular.mode === "views" ? "Mais vistas" : "Em alta por comentários";
  return `${heading(title, 3)}${popular.mode === "views"
    ? shortcodeBlock(requireViewsShortcode(popular.shortcode))
    : queryBlock({ perPage: 5, presentation: "ranking", orderBy: "comment_count" })}`;
}

/** @param {string} value */
function requireViewsShortcode(value) {
  if (typeof value !== "string" || !/^\[[A-Za-z_][\s\S]*\]$/.test(value.trim()) || value.includes("<!--")) {
    throw new PortalRecipeError("PORTAL_VIEWS_PROVIDER_REQUIRED", "Views mode requires a real shortcode from an installed view-count provider.");
  }
  return value.trim();
}

/** @param {{perPage:number,presentation:"headlines"|"cards"|"ranking",categoryId?:number,orderBy?:string}} options */
function queryBlock({ perPage, presentation, categoryId, orderBy = "date" }) {
  const query = {
    perPage, pages: 0, offset: 0, postType: "post", order: "desc", orderBy,
    author: "", search: "", exclude: [], sticky: "", inherit: false,
    ...(categoryId ? { taxQuery: { category: [categoryId] } } : {}),
  };
  const template = presentation === "headlines"
    ? `${postTitle(3)}<!-- wp:post-date {"format":"d/m/Y"} /-->`
    : presentation === "ranking"
      ? postTitle(3)
      : `<!-- wp:post-featured-image {"isLink":true,"aspectRatio":"4/3"} /-->${postTitle(3)}<!-- wp:post-excerpt {"moreText":"Leia mais"} /-->`;
  const layout = presentation === "cards" ? { type: "grid", columnCount: 3 } : { type: "default" };
  return `<!-- wp:query ${JSON.stringify({ query, namespace: `portal/${presentation}` })} --><div class="wp-block-query"><!-- wp:post-template ${JSON.stringify({ layout })} -->${template}<!-- /wp:post-template --><!-- wp:query-no-results --><p>Nenhuma notícia encontrada.</p><!-- /wp:query-no-results --></div><!-- /wp:query -->`;
}

/** @param {string} name @param {string} className @param {string[]} children */
function namedGroup(name, className, children) {
  const attrs = { metadata: { name }, className, layout: { type: "constrained" } };
  return `<!-- wp:group ${JSON.stringify(attrs)} --><div class="wp-block-group ${className}">${children.join("")}</div><!-- /wp:group -->`;
}

/** @param {string[]} content */
function columns(content) {
  const items = content.map((item) => `<!-- wp:column --><div class="wp-block-column">${item}</div><!-- /wp:column -->`).join("");
  return `<!-- wp:columns --><div class="wp-block-columns">${items}</div><!-- /wp:columns -->`;
}

/** @param {string} text @param {number} [level] */
function heading(text, level = 2) {
  const tag = `h${level}`;
  return `<!-- wp:heading ${JSON.stringify({ level })} --><${tag} class="wp-block-heading">${escapeHtml(text)}</${tag}><!-- /wp:heading -->`;
}

/** @param {number} level */
function postTitle(level) {
  return `<!-- wp:post-title ${JSON.stringify({ level, isLink: true })} /-->`;
}

/** @param {string} shortcode */
function shortcodeBlock(shortcode) { return `<!-- wp:shortcode -->${shortcode}<!-- /wp:shortcode -->`; }

/** @param {string} content */
function assertCanonical(content) {
  if (serializeBlocks(parseBlocks(content)) !== content) {
    throw new PortalRecipeError("PORTAL_NON_CANONICAL_BLOCKS", "The generated portal markup did not round-trip byte exactly.");
  }
}

/** @param {string} value */
function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
