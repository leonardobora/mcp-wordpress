// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { AdCreativeError, buildAdBlock, inspectAdBlock } from "../../src/blocks/ad.js";
import { parseBlocks } from "../../src/blocks/parse.js";
import { serializeBlocks } from "../../src/blocks/serialize.js";

const creative = {
  advertiser: "Mercado São José",
  slot_key: "sidebar_top",
  media: {
    id: 91,
    source_url: "https://example.com/banner.jpg",
    width: 1200,
    height: 300,
    alt_text: "Ofertas do Mercado São José",
  },
  destination_url: "https://advertiser.example/ofertas?a=1&b=2",
  target: /** @type {const} */ ("_blank"),
  loading: /** @type {const} */ ("lazy"),
};

test("ad helper emits canonical, identifiable, sponsored and accessible block markup", () => {
  const markup = buildAdBlock(creative);
  assert.equal(serializeBlocks(parseBlocks(markup)), markup);
  assert.match(markup, /rel="sponsored noopener"/);
  assert.match(markup, /loading="lazy"/);
  assert.match(markup, /width="1200" height="300"/);
  assert.doesNotMatch(markup, /figcaption/);
  assert.match(markup, /aria-label="Publicidade: Mercado São José"/);
  assert.match(markup, /a=1&amp;b=2/);
  assert.deepEqual(inspectAdBlock(markup), {
    advertiser: "Mercado São José",
    slot_key: "sidebar_top",
    media_id: 91,
    destination_url: "https://advertiser.example/ofertas?a=1&b=2",
    source_url: "https://example.com/banner.jpg",
  });
});

test("ad helper emits full-width style attributes when full_width is true, and none when false", () => {
  const fullWidthMarkup = buildAdBlock({ ...creative, full_width: true });
  assert.match(fullWidthMarkup, /<figure class="wp-block-image size-full" style="width:100%;margin:0">/);
  assert.match(fullWidthMarkup, /<a[^>]* style="display:block;width:100%"/);
  assert.match(fullWidthMarkup, /<img[^>]* style="width:100%;height:auto;display:block"/);
  assert.match(fullWidthMarkup, /"full_width":true/);

  const defaultMarkup = buildAdBlock({ ...creative, full_width: false });
  assert.doesNotMatch(defaultMarkup, /style="/);
  assert.doesNotMatch(defaultMarkup, /full_width/);
});

test("ad helper rejects unsafe destinations and incomplete attachments", () => {
  assert.throws(
    () => buildAdBlock({ ...creative, destination_url: "javascript:alert(1)" }),
    (error) => error instanceof AdCreativeError && error.code === "AD_INVALID_URL",
  );
  assert.throws(
    () => buildAdBlock({ ...creative, media: { ...creative.media, alt_text: "" } }),
    (error) => error instanceof AdCreativeError && error.code === "AD_MISSING_ALT",
  );
  assert.throws(
    () => buildAdBlock({ ...creative, media: { ...creative.media, width: 0 } }),
    (error) => error instanceof AdCreativeError && error.code === "AD_MISSING_DIMENSIONS",
  );
});
