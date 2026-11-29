import { randomUUID } from "node:crypto";
import { z } from "zod/v3";
import { AppError } from "@/lib/errors";
import { putObject } from "@/lib/storage";
import { ATTACHMENT_MAX_BYTES, attachmentTypeSchema } from "@/lib/attachments/limits";

export { ATTACHMENT_MAX_BYTES, ATTACHMENTS_MAX_PER_MESSAGE, attachmentTypeSchema } from "@/lib/attachments/limits";

export const attachmentUploadSchema = z.object({
  contentType: attachmentTypeSchema,
  // Standard base64, no data: prefix. Sized generously against the decoded cap.
  contentBase64: z.string().min(1).max(Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 1024),
});
export type AttachmentUpload = z.infer<typeof attachmentUploadSchema>;

// Leading bytes of each allowed format. Not the security boundary by itself (a
// crafted file can still pass this and decode as garbage), but it stops a
// renamed non-image from ever reaching the object store or an <img> tag.
const MAGIC: readonly [Uint8Array, string][] = [
  [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png"],
  [new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg"],
  [new Uint8Array([0x47, 0x49, 0x46, 0x38]), "image/gif"],
  [new Uint8Array([0x52, 0x49, 0x46, 0x46]), "image/webp"],
];

function looksLikeAllowedImage(content: Buffer): boolean {
  for (const [magic, mime] of MAGIC) {
    if (magic.every((byte, i) => content[i] === byte)) {
      if (mime === "image/webp") {
        // "WEBP" at offset 8, or it is some other RIFF payload.
        return content[8] === 0x57 && content[9] === 0x45 && content[10] === 0x42 && content[11] === 0x50;
      }
      return true;
    }
  }
  return false;
}

/** Decodes, validates and stores one pasted image. Throws AppError on a bad upload. */
export async function storeAttachment(upload: AttachmentUpload): Promise<{ id: string; contentType: string; byteSize: number; storageKey: string }> {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(upload.contentBase64, "base64");
  } catch {
    throw new AppError("attachment_invalid", 400, "That attachment could not be read.");
  }
  if (bytes.length === 0 || bytes.length > ATTACHMENT_MAX_BYTES) {
    throw new AppError("attachment_too_large", 400, `Attachments must be under ${Math.floor(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.`);
  }
  if (!looksLikeAllowedImage(bytes)) {
    throw new AppError("attachment_invalid", 400, "That file doesn't look like a supported image.");
  }
  const id = randomUUID();
  const storageKey = `message-attachments/${id}`;
  await putObject(storageKey, bytes);
  return { id, contentType: upload.contentType, byteSize: bytes.length, storageKey };
}
