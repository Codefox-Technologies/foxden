import { randomUUID } from "node:crypto";
import { z } from "zod/v3";
import { looksLikeAllowedImage } from "@codefox/shared/contracts/bug-report.ts";
import { AppError } from "@/lib/errors";
import { putObject } from "@/lib/storage";
import { ATTACHMENT_MAX_BYTES, attachmentTypeSchema } from "@/lib/attachments/limits";

export { ATTACHMENT_MAX_BYTES, ATTACHMENTS_MAX_PER_MESSAGE } from "@/lib/attachments/limits";

export const attachmentUploadSchema = z.object({
  contentType: attachmentTypeSchema,
  // Standard base64, no data: prefix. Sized generously against the decoded cap.
  contentBase64: z.string().min(1).max(Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 1024),
});
export type AttachmentUpload = z.infer<typeof attachmentUploadSchema>;

/** Decodes, validates and stores one pasted image. Throws AppError on a bad upload. */
export async function storeAttachment(upload: AttachmentUpload): Promise<{ id: string; contentType: string; byteSize: number; storageKey: string }> {
  // Base64 decoding never throws: characters outside the alphabet are skipped, and what is left fails the checks below.
  const bytes = Buffer.from(upload.contentBase64, "base64");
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
