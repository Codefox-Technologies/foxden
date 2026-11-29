import { and, eq, inArray } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { spaces, users } from "@/lib/db/schema";
import { HYBRID_SENDS, hybridStatus, setHybridOn, type HybridStatus } from "@/lib/search/hybrid-settings";
import { listSpaces } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, viewerOf, WRITE, type Tool } from "./answer";

/**
 * Hybrid search over MCP (0052, design §13.1): its state as `describe_settings` and `set_hybrid_search` say it, and
 * an admin's switch for the organisation, as on Settings, audited and kept once per idempotency key. Switched on, the
 * answer says what that sends and where (`sends`, founder). A space's own switch decides what text
 * reaches the embedding model, so it is set by a person on screen and only shown here.
 */

export const SEARCH_SAID =
  'search.state is "on" (keyword ranking and meaning, merged), "off" (a manager\'s switch), "no-extension" (the database has no pgvector) or ' +
  '"no-embed-model" (no embedding model on this instance); keyword search works the same in every state. progress counts pages whose vectors are of their latest version.';

/** The state as a tool answers it; `spaces_off` lists the readable spaces whose managers keep them out. */
export async function searchOut(ctx: McpCtx, status?: HybridStatus) {
  const s = status ?? (await hybridStatus(getDb(), ctx.user.organisationId));
  const readable = (await listSpaces(getDb(), viewerOf(ctx))).map((space) => space.id);
  const off = readable.length
    ? await getDb()
        .select({ id: spaces.id, slug: spaces.slug, name: spaces.name })
        .from(spaces)
        .where(and(inArray(spaces.id, readable), eq(spaces.hybridSearch, false)))
        .orderBy(spaces.name)
    : [];
  return {
    state: s.state,
    on: s.on,
    words: s.words,
    embedder: s.embedder,
    progress: s.progress,
    last_error: s.lastError ? { code: s.lastError.code, at: s.lastError.at.toISOString() } : null,
    spaces_off: off,
  };
}

export const setHybridSearchTool: Tool = {
  def: {
    name: "set_hybrid_search",
    title: "Switch hybrid search on or off",
    description:
      "For a manager, as Settings, Search: switch hybrid search (keyword ranking and meaning, merged) on or off for the organisation, audited. " +
      "On, the extractor embeds every page's sections, then only what changes; off, search ranks keywords alone and the vectors made are kept. " +
      "On sends each page's text, section by section, in every space not switched off for it (confidential pages and personal spaces included), and each search, " +
      "through Foxden Admin's gateway to the embedding provider Admin names; never a page in the trash or a credential-flagged version. Switched on, sends says so in full. " +
      "Answers the state now. " +
      SEARCH_SAID,
    inputSchema: {
      type: "object",
      properties: {
        on: { type: "boolean", description: "true switches it on for the organisation; false switches it off." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["on", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (typeof args.on !== "boolean") return refuse("invalid-argument", "on is true or false.");
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager can switch hybrid search on or off.");
    const viewer = viewerOf(ctx);
    const on = args.on;
    try {
      // An organisation's switch is in no space: the receipt is kept against the admin's personal space, as set_suite_links' is.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const done = await oncePerKey(viewer, key, personal, ["set_hybrid_search", on], (tx) => setHybridOn(tx, viewer, on));
      if (!done.ok) return KEY_REUSED();
      return json({ search: await searchOut(ctx), ...(on ? { sends: HYBRID_SENDS } : {}), replayed: done.replayed });
    } catch (err) {
      return refuseThrown(err, "Could not switch hybrid search.");
    }
  },
};
