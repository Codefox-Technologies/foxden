import { eq } from "drizzle-orm";
import { creatorRefusalDetail, type CreatorRefusal, keyCreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { decideAccess } from "@/lib/access/feed";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { type ApiKeyRow, verifyBearer } from "./keys";
import { problem } from "@codefox/shared/http/problems";

/** No detail ever echoes the presented token. */
const BEARER_DETAIL: Record<"malformed" | "unknown" | "revoked", string> = {
  malformed: "That is not a Pampas API key: a Pampas key starts with `pfk_`",
  unknown: "This API key is not recognised",
  revoked: "This API key has been revoked. Make a replacement in Settings → API keys",
};

/**
 * A key acts as the person who minted it, so it stops when they do. One read of the creator's row, then the access
 * feed's decision from the process's folded copy.
 * Roles do not narrow a key: every /api/v1 operation is one a member may do in the app.
 */
export function creatorRefusal(createdBy: string): Promise<CreatorRefusal | null> {
  return keyCreatorRefusal(createdBy, {
    findCreator: async (id) =>
      (await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1))[0],
    decideAccess,
  });
}

export async function requireApiKey(
  req: Request,
  need: "read" | "readwrite",
): Promise<ApiKeyRow | Response> {
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
  if (!token) return problem(401, "Unauthorized", "Missing bearer token", { "www-authenticate": "Bearer" });
  const v = await verifyBearer(db, token);
  if (!v.ok) return problem(401, "Unauthorized", BEARER_DETAIL[v.cause], { "www-authenticate": "Bearer" });
  const refused = await creatorRefusal(v.key.createdBy);
  if (refused) return problem(401, "Unauthorized", creatorRefusalDetail(refused, "Pampas"), { "www-authenticate": "Bearer" }, { code: refused });
  if (need === "readwrite" && v.key.scope !== "readwrite")
    return problem(403, "Forbidden", "This API key is read-only; a readwrite-scope key is required");
  return v.key;
}
