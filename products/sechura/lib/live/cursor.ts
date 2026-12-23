import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * The delivery position sealed with a key only this session's stream holds, so a subscriber can't read,
 * forge or count other people's activity from it. The plaintext has a FIXED width, so a cursor's size says
 * nothing either.
 */
export interface CursorPosition { incarnation: string; seq: number; mark: string }

export const ZERO_MARK = "000000000000";
const IV = 12;
const TAG = 16;

export function cursorKey(appSecret: string, sessionHash: string): Buffer {
  return createHmac("sha256", appSecret).update(`sechura.live-cursor.v1|${sessionHash}`).digest();
}

export function sealCursor(key: Buffer, p: CursorPosition): string {
  if (!/^[0-9a-f]{12}$/.test(p.mark) || !Number.isSafeInteger(p.seq) || p.seq < 0) throw new Error("bad cursor position");
  const plain = `${p.incarnation}.${String(p.seq).padStart(16, "0")}.${p.mark}`;
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

/** Null when malformed, tampered with, or sealed for another session. */
export function openCursor(key: Buffer, cursor: string): CursorPosition | null {
  try {
    const raw = Buffer.from(cursor, "base64url");
    if (raw.length <= IV + TAG) return null;
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV));
    d.setAuthTag(raw.subarray(IV, IV + TAG));
    const plain = Buffer.concat([d.update(raw.subarray(IV + TAG)), d.final()]).toString("utf8");
    const m = /^([0-9a-f-]{36})\.(\d{16})\.([0-9a-f]{12})$/.exec(plain);
    if (!m) return null;
    return { incarnation: m[1]!, seq: Number(m[2]), mark: m[3]! };
  } catch {
    return null;
  }
}
