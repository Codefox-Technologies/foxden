import { eq } from "drizzle-orm";
import { creatorRefusalDetail, type CreatorRefusal, keyCreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { decideAccess } from "@/lib/access/feed";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { type ApiKeyRow, verifyBearer } from "./keys";
import { problem } from "@codefox/shared/http/problems";

/**
 * 401 wording per refusal cause (Corsac's shape, corsac lib/api/auth.ts).
 * Saying "not a Pampas key" leaks nothing (the `pfk_` prefix is public and
 * printed in this very message), and it is the difference between an
 * integrator debugging for an hour and reading one line. Task 1 distinguishes
 * revoked from unknown on purpose, so the 401 may say so; no detail ever
 * echoes the presented token. The creator refusals are the suite's wording
 * (`creatorRefusalDetail`).
 */
const BEARER_DETAIL: Record<"malformed" | "unknown" | "revoked", string> = {
  malformed: "That is not a Pampas API key: a Pampas key starts with `pfk_`",
  unknown: "This API key is not recognised",
  revoked: "This API key has been revoked. Make a replacement in Settings → API keys",
};

/**
 * A key acts as the person who minted it, so it stops when they do: the suite's
 * creator gate (`@codefox/shared/keys/creator-gate.ts`). One indexed read of the
 * creator's row, then the access feed's decision, which is answered from the
 * process's folded copy of Admin's feed (no network on the request path beyond
 * its usual refresh; `off` and an unwired box allow before reading anything). A
 * suspended person, or one whose Pampas access was taken away in Admin, is
 * denied there. Pampas has no local switch on a user: People is Admin's.
 *
 * Roles do not narrow a key: every /api/v1 operation is one a member may do in
 * the app, so a creator who can still use Pampas keeps the key's scope.
 */
export function creatorRefusal(createdBy: string): Promise<CreatorRefusal | null> {
  return keyCreatorRefusal(createdBy, {
    findCreator: async (id) =>
      (await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1))[0],
    decideAccess,
  });
}

/**
 * Bearer auth for the keyed REST surface (/api/v1; /api/mcp takes only the
 * suite gateway's token, lib/mcp/suite-auth.ts). Returns the API key
 * row, or a 401/403 problem Response (with WWW-Authenticate: Bearer on the
 * 401) the route hands back as-is. Scope is declared by the caller: a route
 * that mutates passes `need: "readwrite"`, which a `read` key fails. A key
 * whose creator was removed or lost access is a 401 too (`creatorRefusal`),
 * with the cause in `code`.
 */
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
