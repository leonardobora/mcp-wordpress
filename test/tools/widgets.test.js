// @ts-check

import assert from "node:assert/strict";
import test from "node:test";
import { tools } from "../../src/tools/widgets.js";
import { wrap } from "../../src/tools/_shared.js";

test("ad widget create resolves media, previews safely, and reports unavailable cache", async () => {
  const wp = widgetWpStub();
  const definition = findTool("wp_create_widget");
  const args = {
    sidebar: "sidebar-1",
    ad_creative: {
      advertiser: "Loja Centro",
      slot_key: "sidebar_top",
      media_id: 91,
      destination_url: "https://shop.example/promo",
      target: "_blank",
      loading: "lazy",
    },
    auto_purge: true,
    dry_run: true,
  };
  const preview = await wrap(definition, { wp })(args);
  assert.equal(wp.writes.length, 0);
  assert.match(preview.content[0].text, /cache:not_available/);
  assert.match(preview.content[0].text, /sponsored noopener/);

  const saved = await wrap(definition, { wp })({ ...args, dry_run: false });
  assert.equal(wp.writes.length, 1);
  assert.match(saved.content[0].text, /Ad: Loja Centro \| slot:sidebar_top/);
  assert.match(saved.content[0].text, /Cache: not_available/);
});

test("move widget creates sidebar transfer and exact final ordering effects", async () => {
  const wp = widgetWpStub();
  const definition = findTool("wp_move_widget");
  const plan = await definition.handler({ wp }, {
    id: "block-4", sidebar: "footer-1", position: 1, dry_run: true,
  });
  assert.equal(plan.effects.length, 2);
  assert.deepEqual(plan.effects[0].body, { sidebar: "footer-1" });
  assert.deepEqual(plan.effects[1].body, { widgets: ["text-1", "block-4", "block-8"] });
});

test("widget inventory extracts advertiser and stable slot key", async () => {
  const wp = widgetWpStub();
  const create = findTool("wp_create_widget");
  const plan = await create.handler({ wp }, {
    sidebar: "sidebar-1",
    ad_creative: {
      advertiser: "Loja Centro", slot_key: "sidebar_top", media_id: 91,
      destination_url: "https://shop.example/promo", target: "_blank", loading: "lazy",
    },
    auto_purge: false,
  });
  wp.widgetContent = plan.effects[0].body.instance.raw.content;
  const list = await findTool("wp_list_widgets").handler({ wp }, {});
  assert.match(list.content[0].text, /Ad: Loja Centro \| slot:sidebar_top \| media:91/);
});

/** @param {string} name */
function findTool(name) {
  const definition = tools.find((tool) => tool.name === name);
  assert.ok(definition);
  return definition;
}

function widgetWpStub() {
  return {
    flushEndpoint: "wp-mcp/v1/flush-cache",
    writes: /** @type {any[]} */ ([]),
    widgetContent: "",
    async getSiteInfo() { return { routes: {} }; },
    /** @param {string} path @param {any} [options] */
    async request(path, options = {}) {
      if (path === "/media/91?context=edit") {
        return { id: 91, source_url: "https://example.com/ad.jpg", alt_text: "Promoção da Loja Centro", media_details: { width: 1200, height: 300 } };
      }
      if (path === "/widgets/block-4?context=edit") {
        return { id: "block-4", id_base: "block", sidebar: "sidebar-1", instance: { raw: { content: this.widgetContent } } };
      }
      if (path === "/sidebars/footer-1?context=edit") {
        return { id: "footer-1", widgets: ["text-1", "block-8"] };
      }
      if (path === "/widgets?context=edit") {
        return [{ id: "block-4", id_base: "block", sidebar: "sidebar-1", instance: { raw: { content: this.widgetContent } } }];
      }
      if (path === "/widgets" && options.method === "POST") {
        const body = JSON.parse(options.body);
        this.writes.push(body);
        this.widgetContent = body.instance.raw.content;
        return { id: "block-4", id_base: "block", sidebar: body.sidebar, instance: { raw: { content: body.instance.raw.content } } };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
  };
}
