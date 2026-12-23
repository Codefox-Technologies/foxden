import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/config/env";
import { isUuid } from "@/lib/ids";
import type { Id } from "../types";

/** Short-lived links are bound to the signed-in person, file and operation. */
export type FileLinkUse = "download" | "view";
export const FILE_LINK_TTL_MS = 10 * 60_000;

const mac = (fileId: Id, principalId: Id, exp: number, use: FileLinkUse) =>
  createHmac("sha256", env().APP_SECRET).update(`sechura.file-link.v1\0${fileId}\0${principalId}\0${exp}\0${use}`).digest("base64url");

export function signFileLink(fileId: Id, principalId: Id, use: FileLinkUse, now = Date.now(), ttlMs = FILE_LINK_TTL_MS): { token: string; expiresAt: Date } {
  const exp = now + ttlMs;
  return { token: `${principalId}.${exp}.${mac(fileId, principalId, exp, use)}`, expiresAt: new Date(exp) };
}

/** The person a link was made for, or null when it is malformed, tampered with, for another file or use, or expired. */
export function openFileLink(token: string, fileId: Id, use: FileLinkUse, now = Date.now()): Id | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [principalId, e, got] = parts;
  const exp = Number(e);
  if (!principalId || !isUuid(principalId) || !got || !/^\d{1,16}$/.test(e ?? "") || exp <= now) return null;
  const want = Buffer.from(mac(fileId, principalId, exp, use));
  const have = Buffer.from(got);
  return want.length === have.length && timingSafeEqual(want, have) ? principalId : null;
}
