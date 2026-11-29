import { z } from "zod/v3";

// Isomorphic on purpose: the composer (client) enforces the same cap before it
// ever reads a paste, and the server (lib/domain/attachments.ts) enforces it
// again on the way in. No node:* imports here, so this is safe in a browser
// bundle. Matches the suite's bug-report screenshot policy
// (packages/shared/src/contracts/events.ts): 4 MiB per image, 3 per message.
export const ATTACHMENT_MAX_BYTES = 4 * 1024 * 1024;
export const ATTACHMENTS_MAX_PER_MESSAGE = 3;
// The JSON body a message with attachments may reach: they travel inline as base64, so the reader must admit the
// whole budget the schemas allow (the 64 KiB default would 413 a real image before it is validated).
export const ATTACHMENT_MESSAGE_MAX_BYTES =
  ATTACHMENTS_MAX_PER_MESSAGE * (Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 1024) + 64 * 1024;
const ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export const attachmentTypeSchema = z.enum(ATTACHMENT_TYPES);
