/** The artifact routes' request bodies and refusals as HTTP: one wire shape, `{ error, message }`, and a status per reason. */
import type { ArtifactRefusal } from "./write";
import type { UnpackRefusal } from "./zip";

const STATUS: Record<string, number> = {
  "not-found": 404,
  forbidden: 403,
  mirrored: 403,
  "proposals-only": 403,
  "not-an-artifact": 409,
  "stale-base": 409,
  "invalid-artifact": 400,
  "too-large": 413,
  "over-quota": 413,
};

export function artifactRefused(r: ArtifactRefusal | UnpackRefusal): Response {
  const { ok: _, reason, ...rest } = r;
  return Response.json({ error: reason, ...rest }, { status: STATUS[reason] ?? 400 });
}

/** A request's whole body, refused past `max` bytes as it arrives (never read further). */
export async function readBody(request: Request, max: number): Promise<Buffer | "too-large"> {
  if (!request.body) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > max) return "too-large";
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** `?base=` as the version a save replaces: a number, or "none" (null) for a page with no version yet. */
export function baseParam(value: string | null): number | null | undefined {
  if (value === "none") return null;
  return value && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
}
