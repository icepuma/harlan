import { mkdirSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type {
  Attachment,
  AttachmentKind,
  AttachmentPart,
  Store,
} from "./db";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/x-typescript",
  ".tsx": "text/x-typescript",
  ".jsx": "text/javascript",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".sh": "text/x-shellscript",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".zip": "application/zip",
};

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
};

const TEXT_LIKE_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/typescript",
  "application/sql",
  "application/graphql",
  "application/x-sh",
  "application/x-httpd-php",
  "application/csv",
]);

export function isTextLikeMime(mimeType: string): boolean {
  const mime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mime.startsWith("text/")) return true;
  if (mime.endsWith("+xml") || mime.endsWith("+json")) return true;
  return TEXT_LIKE_MIME_TYPES.has(mime);
}

const MODEL_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

// Image formats that model APIs accept as image blocks. SVG and formats such
// as BMP, AVIF, TIFF, or HEIC have to be sent as text or resources instead.
export function isModelImageMime(mimeType: string): boolean {
  const mime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  return MODEL_IMAGE_MIME_TYPES.has(mime);
}

export function attachmentKind(mimeType: string): AttachmentKind {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

export function attachmentPart(attachment: Attachment): AttachmentPart {
  return {
    type: "attachment",
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachmentKind(attachment.mimeType),
  };
}

function sanitizeName(name: string): string {
  const cleaned = name
    .replace(/[\\/\0\r\n]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "file").slice(0, 200);
}

function mimeFromName(name: string): string | null {
  const ext = extname(name).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? null;
}

export function normalizeMimeType(
  mimeType: string | null | undefined,
  name: string,
): string {
  const trimmed = (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (trimmed && trimmed !== "application/octet-stream") return trimmed;
  return mimeFromName(name) ?? "application/octet-stream";
}

function defaultFileName(mimeType: string): string {
  const ext = EXTENSION_BY_MIME[mimeType.split(";")[0]?.trim().toLowerCase() ?? ""];
  return `attachment-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}${ext ?? ".bin"}`;
}

export class AttachmentService {
  readonly dir: string;

  constructor(
    private readonly store: Store,
    uploadsDir: string,
  ) {
    this.dir = uploadsDir;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  pathFor(id: string): string | null {
    if (!/^[A-Za-z0-9-]+$/.test(id)) return null;
    return join(this.dir, id);
  }

  async saveBytes(opts: {
    threadId: string;
    name?: string;
    mimeType?: string | null;
    data: Uint8Array;
    messageId?: string | null;
  }): Promise<Attachment> {
    if (opts.data.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `File is too large. The maximum attachment size is ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`,
      );
    }
    const name = sanitizeName(opts.name?.trim() || defaultFileName(normalizeMimeType(opts.mimeType, "")));
    const mimeType = normalizeMimeType(opts.mimeType, name);
    const id = crypto.randomUUID();
    const path = this.pathFor(id);
    if (!path) throw new Error("Could not create attachment");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(path, opts.data, { mode: 0o600 });
    return this.store.createAttachment({
      id,
      threadId: opts.threadId,
      messageId: opts.messageId ?? null,
      name,
      mimeType,
      size: opts.data.byteLength,
    });
  }

  async saveBase64(opts: {
    threadId: string;
    name?: string;
    mimeType?: string | null;
    data: string;
    messageId?: string | null;
  }): Promise<Attachment> {
    const bytes = Buffer.from(opts.data, "base64");
    const mimeType = normalizeMimeType(opts.mimeType, opts.name ?? "");
    const name =
      opts.name?.trim() ||
      defaultFileName(mimeType);
    return this.saveBytes({
      threadId: opts.threadId,
      name,
      mimeType,
      data: bytes,
      messageId: opts.messageId,
    });
  }

  async readBytes(id: string): Promise<Uint8Array | null> {
    const path = this.pathFor(id);
    if (!path) return null;
    try {
      const buffer = await readFile(path);
      return new Uint8Array(buffer);
    } catch {
      return null;
    }
  }

  async removeFile(id: string): Promise<void> {
    const path = this.pathFor(id);
    if (!path) return;
    try {
      await unlink(path);
    } catch {
      // ignore missing files
    }
  }

  async removeForThread(threadId: string): Promise<void> {
    const attachments = this.store.listAttachmentsForThread(threadId);
    await Promise.all(attachments.map((a) => this.removeFile(a.id)));
  }

  async removeForAccount(accountId: string): Promise<void> {
    const attachments = this.store.listAttachmentsForAccount(accountId);
    await Promise.all(attachments.map((a) => this.removeFile(a.id)));
  }
}
