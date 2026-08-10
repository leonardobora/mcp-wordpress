// @ts-check

import { z } from "zod";
import { MediaResource } from "../wp/resources/media.js";
import { PostsResource } from "../wp/resources/posts.js";
import { DryRun, PostRef, PositiveId, defineTools, ok, pickDefined } from "./_shared.js";
import { title } from "./_format.js";

const MediaSource = z.union([
  z.object({ path: z.string().min(1) }),
  z.object({ url: z.string().url() }),
  z.object({ base64: z.string().min(1) }),
]);

export const tools = defineTools([
  {
    name: "wp_upload_media",
    description:
      "Upload media from a local path, URL, or base64 source, then set attachment metadata.",
    capability: "upload_files; edit_post when attaching to a post",
    schema: {
      source: MediaSource,
      filename: z.string().min(1),
      mime_type: z.string().min(1).optional(),
      title: z.string().optional(),
      alt_text: z.string().optional(),
      caption: z.string().optional(),
      description: z.string().optional(),
      post: PositiveId.optional(),
      ...DryRun,
    },
    handler: async (/** @type {any} */ _context, /** @type {any} */ args) => {
      const metadata = pickDefined(args, [
        "title", "alt_text", "caption", "description", "post",
      ]);
      const sourceDescription = describeSource(args.source);
      return {
        summary: `Upload ${args.filename} from ${sourceDescription}`,
        effects: [{
          verb: "POST",
          endpoint: "/media",
          before: {},
          after: {
            filename: args.filename,
            mime_type: args.mime_type ?? "inferred",
            source: sourceDescription,
            ...metadata,
          },
          diffKind: "fields",
          execute: async (/** @type {any} */ { wp }) =>
            new MediaResource(wp).upload({
              source: args.source,
              filename: args.filename,
              mimeType: args.mime_type,
              metadata,
            }),
        }],
        success: (/** @type {any[]} */ [media]) =>
          `Uploaded media #${media.id} "${title(media)}".\nURL: ${media.source_url}\nAlt: ${media.alt_text || "(none)"}`,
      };
    },
  },
  {
    name: "wp_get_media",
    description: "Get a media attachment by ID.",
    schema: { id: PositiveId },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const media = await wp.request(`/media/${id}?context=edit`);
      return ok([
        `# Media #${media.id}: ${title(media)}`,
        `URL: ${media.source_url}`,
        `MIME: ${media.mime_type}`,
        `Alt: ${media.alt_text || "(none)"}`,
        `Caption: ${media.caption?.raw ?? media.caption?.rendered ?? "(none)"}`,
        `Modified GMT: ${media.modified_gmt}`,
      ].join("\n"));
    },
  },
  {
    name: "wp_update_media",
    description: "Update media attachment metadata.",
    capability: "edit_post on the attachment",
    schema: {
      id: PositiveId,
      title: z.string().optional(),
      alt_text: z.string().optional(),
      caption: z.string().optional(),
      description: z.string().optional(),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const current = await wp.request(`/media/${args.id}?context=edit`);
      const body = pickDefined(args, ["title", "alt_text", "caption", "description"]);
      if (!Object.keys(body).length) return ok("No media metadata fields supplied to update.");
      return {
        summary: `Update media #${args.id}`,
        effects: [{
          verb: "POST",
          endpoint: `/media/${args.id}`,
          body,
          before: mediaBefore(current, Object.keys(body)),
          after: body,
          diffKind: "fields",
        }],
        success: (/** @type {any[]} */ [media]) =>
          `Updated media #${media.id} "${title(media)}".`,
      };
    },
  },
  {
    name: "wp_delete_media",
    description: "Permanently delete a media attachment. WordPress requires force:true.",
    capability: "delete_post on the attachment",
    schema: { id: PositiveId, force: z.literal(true).default(true), ...DryRun },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ { id }) => {
      const current = await wp.request(`/media/${id}?context=edit`);
      return {
        summary: `Permanently delete media #${id}`,
        effects: [{
          verb: "DELETE",
          endpoint: `/media/${id}?force=true`,
          before: { id, title: title(current), source_url: current.source_url },
          after: { status: "deleted" },
          diffKind: "fields",
        }],
        success: () => `Media #${id} permanently deleted.`,
      };
    },
  },
  {
    name: "wp_set_featured_image",
    description: "Assign a media attachment as the featured image of a post or page.",
    capability: "edit_post or edit_page",
    schema: {
      ref: PostRef,
      media_id: z.number().int().min(0),
      post_type: z.enum(["post", "page"]).default("post"),
      ...DryRun,
    },
    handler: async (/** @type {any} */ { wp }, /** @type {any} */ args) => {
      const type = args.post_type === "post" ? "posts" : "pages";
      const current = await new PostsResource(wp, type).resolve(args.ref);
      if (!current) return ok(`${args.post_type === "post" ? "Post" : "Page"} not found.`);
      return {
        summary: `Set featured image of ${args.post_type} #${current.id} to media #${args.media_id}`,
        effects: [{
          verb: "POST",
          endpoint: `/${type}/${current.id}`,
          body: { featured_media: args.media_id },
          before: { featured_media: current.featured_media },
          after: { featured_media: args.media_id },
          diffKind: "fields",
        }],
        success: () => `Featured image for ${args.post_type} #${current.id} set to media #${args.media_id}.`,
      };
    },
  },
]);

/** @param {any} source */
function describeSource(source) {
  if (source.path) return `path:${source.path}`;
  if (source.url) return `url:${source.url}`;
  return `base64 (${source.base64.length} characters)`;
}

/** @param {any} media @param {string[]} fields */
function mediaBefore(media, fields) {
  return Object.fromEntries(fields.map((field) => {
    const value = media[field];
    return [field, value && typeof value === "object" ? (value.raw ?? value.rendered) : value];
  }));
}
