import { canView } from "@codefox/shared/access";
import { creatorRefusalDetail, type CreatorRefusal, keyCreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { eq } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { EventActor } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getDocument } from "@/lib/documents/service";
import { CORSAC_FALLBACK, ladderVisibility } from "@/lib/documents/visibility";
import { getWebhook, type WebhookRow } from "@/lib/webhooks/service";
import { isFennecLinkAgent, isFennecLinkKey } from "./fennec-link";
import { isGrowthLinkAgent, isGrowthLinkKey } from "./growth-link";
import { isLibraryLinkAgent, isLibraryLinkKey } from "./library-link";
import { isSechuraLinkAgent, isSechuraLinkKey } from "./sechura-link";
import { type ApiKeyRow, type BearerFailure, verifyBearer } from "./keys";
import { problem } from "@codefox/shared/http/problems";
import { API_KEY_LIMIT, nextCallSeconds, type RateLimitInfo, rateLimitHeaders, rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";

type DocumentRow = NonNullable<Awaited<ReturnType<typeof getDocument>>>;

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * 401 wording per refusal cause. Saying "not a Corsac key" leaks nothing — the
 * `csk_` prefix is public and printed in this very message — and it is the
 * difference between an integrator debugging for an hour and reading one line.
 * "Unknown" and "expired" both concern a token the caller already holds, so
 * naming which one it is tells them nothing they could not learn by trying.
 */
const UNAUTHORIZED_DETAIL: Record<BearerFailure | "missing", string> = {
  missing: "Provide an API key: Authorization: Bearer csk_…",
  malformed: "That is not a Corsac API key: a Corsac key starts with `csk_`",
  unknown: "This API key is not recognised: it may have been revoked",
  expired: "This API key has expired: mint a replacement in Settings → API and webhooks",
};

/**
 * Bearer auth for /api/v1. Returns the API key row, or a 401/403 problem
 * Response (with WWW-Authenticate: Bearer on the 401) the route hands back
 * as-is. Scope is enforced by method: a `read` key may only make safe requests
 * (GET/HEAD), so a narrow integration key cannot send, void, mint links, or
 * rotate secrets. A `full` key is unrestricted.
 *
 * A key acts as its creator, so it stops when they do (0033), through the
 * suite's creator gate (`@codefox/shared/keys/creator-gate.ts`): a creator
 * whose row is gone (`creator_removed`), one switched off on Settings, People
 * (0010), or one Codefox Admin's access feed denies (`decideAccess`, which
 * denies only under ACCESS_ENFORCEMENT=enforce) is a 401 (`creator_off`), with
 * the cause in `code`. The second is what makes suspending an agent in Admin stop the key
 * a Corsac admin minted for it. The keys the feed does not judge are the
 * Fennec and Library link agents': Admin never made them, so they can hold no grant, and
 * the box's env is what vouches for them (`lib/api/fennec-link.ts`, `lib/api/library-link.ts`).
 *
 * A key may ask `API_KEY_LIMIT` a minute, as a Pampas key may; past it the answer is a 429 with `Retry-After`.
 * A box link's key is not counted: one key carries everything a whole product asks (Fennec's nightly read of its paper).
 *
 * `credential` is the token already read off the request; /api/v1 leaves it to
 * the `Authorization: Bearer` default. /api/suite/tools never calls this: it accepts
 * only the foxden gateway's token (`lib/mcp/suite-auth.ts`).
 */
export async function requireApiKey(
  req: Request,
  credential: string | null = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ??
    null,
): Promise<ApiKeyRow | Response> {
  const result = credential ? await verifyBearer(db, credential) : null;
  if (!result?.ok) return unauthorized(result?.reason ?? "missing");
  const row = result.row;
  const [creator] = await db
    .select({ deactivatedAt: users.deactivatedAt, email: users.email, kind: users.kind })
    .from(users)
    .where(eq(users.id, row.createdBy))
    .limit(1);
  const boxLink =
    isFennecLinkKey(row) || isLibraryLinkKey(row) ||
    isGrowthLinkKey(row) ||
    isSechuraLinkKey(row) ||
    (!!creator && (
      isFennecLinkAgent(creator) || isLibraryLinkAgent(creator)
      || isGrowthLinkAgent(creator)
      || isSechuraLinkAgent(creator)
    ));
  const refused = await keyCreatorRefusal(
    row.createdBy,
    {
      findCreator: async () => creator,
      isSwitchedOff: (c) => Boolean(c.deactivatedAt),
      decideAccess,
    },
    { skipFeed: boxLink },
  );
  if (refused) return creatorRefused(refused);
  if (!boxLink) {
    const limit = rateLimitInfo("api", row.id, API_KEY_LIMIT);
    if (!limit.ok) return tooManyCalls(limit);
  }
  if (row.scope === "read" && !READ_METHODS.has(req.method.toUpperCase())) {
    return problem(403, "Forbidden", "This API key is read-only; use a full-scope key to make changes");
  }
  return row;
}

function unauthorized(reason: keyof typeof UNAUTHORIZED_DETAIL): Response {
  const res = problem(401, "Unauthorized", UNAUTHORIZED_DETAIL[reason]);
  res.headers.set("WWW-Authenticate", "Bearer");
  return res;
}

function tooManyCalls(info: RateLimitInfo): Response {
  return problem(
    429,
    "Too many requests",
    `At most ${info.limit} requests a minute per API key. The next request is possible in ${nextCallSeconds(info, API_KEY_LIMIT)}s; the whole budget is back in ${info.resetSeconds}s.`,
    { ...rateLimitHeaders(info), "retry-after": String(info.resetSeconds) },
    { code: "rate_limited" },
  );
}

function creatorRefused(refusal: CreatorRefusal): Response {
  return problem(401, "Unauthorized", creatorRefusalDetail(refusal, "Corsac"), { "www-authenticate": "Bearer" }, { code: refusal });
}

/**
 * Load a document this key is allowed to touch, or the 404 the route hands
 * back. A key reaches exactly what its CREATOR owns (`apiKeys.createdBy`)
 * with no admin inheritance: the row carries no role, and inheriting one
 * would silently widen every key already issued the day its creator is
 * promoted. Ownerless rows are unreachable, like `canAccessDocument`'s.
 *
 * 404, never 403 — the same non-disclosure rule `canAccessDocument`
 * documents for the session surface: another owner's document must not be
 * confirmed to exist. `kind` narrows the namespace, so a document id is a
 * 404 under /templates and a template id is a 404 under /documents.
 *
 * The one widening is `requireUsableTemplate`'s, for an agent's key reading
 * or instantiating a template the organisation shares.
 */
export async function requireKeyDocument(
  key: ApiKeyRow,
  id: string,
  kind?: "document" | "template",
): Promise<DocumentRow | Response> {
  const doc = await getDocument(db, id);
  if (!doc || doc.deletedAt || doc.ownerId !== key.createdBy || (kind && doc.kind !== kind))
    return problem(404, "Not found", `${kind ?? "document"} not found: ${id}`);
  return doc;
}

/**
 * Who a key's create or send is attributed to in the evidence chain, the way
 * `mcpActor` (lib/mcp/tools.ts) does it for MCP: a key carries no email, so the
 * chain records its label and id. The accountable person is the key's creator,
 * who owns everything the key makes.
 */
export const apiActor = (key: ApiKeyRow): EventActor => ({
  authMethod: "api_key",
  name: key.label,
  userAgent: `csk:${key.id}`,
});

/**
 * The key's creator when it is an agent, else null.
 *
 * An agent (0033) is the one creator whose key reaches past its own rows: an
 * organisation service identity exists to draw paper from the templates the
 * organisation shares, which a person's key never could, because a person's
 * key must not widen the day somebody shares a template. A person's key is
 * exactly what it was.
 */
export async function keyAgent(key: ApiKeyRow) {
  const [creator] = await db.select().from(users).where(eq(users.id, key.createdBy)).limit(1);
  return creator?.kind === "agent" ? creator : null;
}

/**
 * Load a template this key may USE (read it, or make a document from it), or
 * the 404 the route hands back. Its creator's own template, as
 * `requireKeyDocument` would; or, for an agent's key, a template the agent may
 * see on the sharing ladder (the shared `canView` that `canAccessDocument`
 * asks, with no address, as the list's `visibleToViewer` does: an agent is a
 * member, so that is the `org` rung). Editing, deleting, bulk-sending and direct links stay
 * `requireKeyDocument`'s, owner only, so an agent can never change a template
 * it does not own; a document it makes from one is its own.
 */
export async function requireUsableTemplate(key: ApiKeyRow, id: string): Promise<DocumentRow | Response> {
  const notFound = () => problem(404, "Not found", `template not found: ${id}`);
  const doc = await getDocument(db, id);
  if (!doc || doc.deletedAt || doc.kind !== "template") return notFound();
  if (doc.ownerId === key.createdBy) return doc;
  const agent = await keyAgent(key);
  return agent &&
    canView({ ...doc, visibility: ladderVisibility(doc) }, { id: agent.id, role: agent.role }, CORSAC_FALLBACK)
    ? doc
    : notFound();
}

/**
 * Load a webhook this key registered, or the 404 the route hands back. The
 * document rule again (0023): a key reaches what its creator registered, and
 * an ownerless (pre-0023) webhook is unreachable here: Settings → API and webhooks
 * still manages it. 404, never 403, for the same non-disclosure reason.
 */
export async function requireKeyWebhook(key: ApiKeyRow, id: string): Promise<WebhookRow | Response> {
  const row = await getWebhook(db, id);
  if (!row || row.createdBy !== key.createdBy)
    return problem(404, "Not found", `webhook not found: ${id}`);
  return row;
}
