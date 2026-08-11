// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { inspectAdBlock } from "../../src/blocks/ad.js";
import { parseBlocks } from "../../src/blocks/parse.js";
import { serializeBlocks } from "../../src/blocks/serialize.js";
import { PortalRecipeError, buildNewsPortalHome, buildNewsPortalWidgets } from "../../src/portal/home.js";

const categories = [
  { id: 2, name: "Geral" },
  { id: 3, name: "Política" },
  { id: 4, name: "Educação" },
];
const sponsors = [1, 2, 3].map((id) => ({
  advertiser: `Patrocinador ${id}`,
  slot_key: `home-sponsor-${id}`,
  media: { id, source_url: `https://cdn.example.test/ad-${id}.png`, width: 600, height: 180, alt_text: `Banner do patrocinador ${id}` },
  destination_url: `https://advertiser-${id}.example.test/`,
}));

test("portal home builds named C-G sections with category queries and three ads", () => {
  const content = buildNewsPortalHome({ categories, sponsors });
  assert.equal(serializeBlocks(parseBlocks(content)), content);
  for (const name of ["Breaking News", "Categoria Geral", "Categoria Política", "Categoria Educação", "Últimos posts", "Popular", "Patrocinadores"]) {
    assert.match(content, new RegExp(`Portal: ${name}`));
  }
  assert.match(content, /"taxQuery":\{"category":\[3\]\}/);
  assert.match(content, /Em alta por comentários/);
  const ads = parseBlocks(content).flatMap(walk).map((block) => inspectAdBlock(serializeBlocks([block]))).filter(Boolean);
  assert.equal(ads.length, 3);
  assert.deepEqual(ads.map((ad) => ad?.slot_key), ["home-sponsor-1", "home-sponsor-2", "home-sponsor-3"]);
});

test("views mode is honest and requires a real provider shortcode", () => {
  assert.throws(
    () => buildNewsPortalHome({ categories, popular: { mode: "views", shortcode: "" } }),
    (error) => error instanceof PortalRecipeError && error.code === "PORTAL_VIEWS_PROVIDER_REQUIRED",
  );
  const content = buildNewsPortalHome({ categories, popular: { mode: "views", shortcode: '[popular-posts range="last30days"]' } });
  assert.match(content, /Mais vistas/);
  assert.match(content, /wp:shortcode/);
  assert.doesNotMatch(content, /comment_count/);
});

test("sidebar recipe yields ordered popular, latest-thumbnail, and category widgets", () => {
  const widgets = buildNewsPortalWidgets();
  assert.deepEqual(widgets.map((widget) => widget.key), ["portal-popular", "portal-latest", "portal-categories"]);
  assert.match(widgets[1].content, /"featuredImageSizeWidth":150/);
  assert.match(widgets[2].content, /wp:categories/);
  for (const widget of widgets) assert.equal(serializeBlocks(parseBlocks(widget.content)), widget.content);
});

/** @param {any} block */
function walk(block) { return [block, ...(block.innerBlocks ?? []).flatMap(walk)]; }
