/** The files' refusals as HTTP: one wire shape, `{ error, message }`, and a status per reason. */
import type { UploadRefusal } from "./upload";
import type { MintRefusal } from "./transfer";

const STATUS: Record<string, number> = {
  "not-found": 404,
  forbidden: 403,
  mirrored: 403,
  "proposals-only": 403,
  flagged: 403,
  "not-a-file": 409,
  "not-a-doc": 409,
  "stale-base": 409,
  "too-large": 413,
  "over-quota": 413,
  empty: 400,
  "hash-mismatch": 400,
  "not-an-image": 415,
  "not-an-artifact": 409,
  "invalid-artifact": 400,
};

export function refused(r: UploadRefusal | MintRefusal | { ok: false; reason: string; message: string }): Response {
  const { ok: _, reason, ...rest } = r;
  return Response.json({ error: reason, ...rest }, { status: STATUS[reason] ?? 400 });
}

export const notFound = () => Response.json({ error: "not-found", message: "There is no file there that you can open." }, { status: 404 });
export const unauthorized = () => Response.json({ error: "unauthorized", message: "Sign in again." }, { status: 401 });
export const crossOrigin = () => Response.json({ error: "cross-origin", message: "Uploads come from Vulpes' own pages." }, { status: 403 });
