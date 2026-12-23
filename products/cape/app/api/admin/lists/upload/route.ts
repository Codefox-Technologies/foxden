import { json, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { env } from "@/lib/config/env";
import { uploadList } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

/**
 * The file is the raw body, streamed to disk as it arrives and never held whole. This path is left out of `proxy.ts`, which
 * would otherwise copy the body into memory and cut it at 10 MB. `x-cape-file-name` and `x-cape-list-name` are URI-encoded.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const decode = (v: string | null) => { try { return v ? decodeURIComponent(v) : ""; } catch { return ""; } };
  const fileName = decode(req.headers.get("x-cape-file-name")) || "list.csv";
  const listName = decode(req.headers.get("x-cape-list-name")) || fileName.replace(/\.[A-Za-z0-9]+$/, "");
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > 50 * 1024 * 1024) return json({ code: "too_large" }, 413);
  const result = await uploadList({ userId: user.id, meta: requestMeta(req) }, tenantId, { storageDir: env().STORAGE_DIR, fileName, listName, body: req.body });
  if (result.status === "ok") return json({ list: result.list }, 201);
  return json({ code: result.code }, result.code === "too_large" ? 413 : result.code === "old_excel" || result.code === "unsupported_format" ? 415 : 400);
}
