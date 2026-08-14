// @ts-check

import { readFile } from "node:fs/promises";
import path from "node:path";
import { WpApiError } from "../errors.js";

/** @type {Record<string, string>} */
const MIME_TYPES = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export class MediaResource {
  /** @param {any} client */
  constructor(client) {
    this.client = client;
  }

  /** @param {any} source */
  async readSource(source) {
    if (source.path) {
      return { bytes: await readFile(source.path), contentType: null };
    }
    if (source.url) return this.client.fetchExternal(source.url);
    if (source.base64) {
      const normalized = source.base64.replace(/^data:[^;]+;base64,/, "");
      if (!normalized || !/^[a-zA-Z0-9+/]*={0,2}$/.test(normalized)) {
        throw new WpApiError("Invalid base64 media source.", {
          status: 400,
          code: "invalid_media_base64",
          endpoint: "POST /wp/v2/media",
        });
      }
      return { bytes: Buffer.from(normalized, "base64"), contentType: null };
    }
    throw new WpApiError("A path, URL, or base64 media source is required.", {
      status: 400,
      code: "media_source_required",
      endpoint: "POST /wp/v2/media",
    });
  }

  /** @param {{source: any, filename: string, mimeType?: string, metadata?: Record<string, any>}} input */
  async upload(input) {
    const source = await this.readSource(input.source);
    const mimeType = input.mimeType || source.contentType || inferMimeType(input.filename);
    const filename = safeFilename(input.filename);
    let media = await this.client.request("/media", {
      method: "POST",
      timeoutMs: this.client.uploadTimeoutMs,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
      body: source.bytes,
    });
    if (input.metadata && Object.keys(input.metadata).length) {
      media = await this.client.request(`/media/${media.id}`, {
        method: "POST",
        body: JSON.stringify(input.metadata),
      });
    }
    return media;
  }
}

/** @param {string} filename */
function safeFilename(filename) {
  const safe = path.basename(filename).replace(/["\r\n]/g, "_");
  if (!safe) {
    throw new WpApiError("A valid media filename is required.", {
      status: 400,
      code: "invalid_media_filename",
      endpoint: "POST /wp/v2/media",
    });
  }
  return safe;
}

/** @param {string} filename */
function inferMimeType(filename) {
  return MIME_TYPES[path.extname(filename).toLowerCase()] || "application/octet-stream";
}
