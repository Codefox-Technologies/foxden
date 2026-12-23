import { eq } from "drizzle-orm";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { appForPrefix, isSuitePrefix, prefixForApp, SUITE_PREFIXES } from "@codefox/shared/contracts/suite-graph.ts";
import { aiStatus } from "@/lib/ai/status";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { adminConnected, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { askOn, setSuiteLinks, suiteProducts, type SuiteProductState } from "@/lib/suite/settings";
import type { McpCtx } from "./auth";
import { SEARCH_SAID, searchOut } from "./search-settings";
import { ADMIN_ONLY, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, viewerOf, WRITE, type Tool } from "./answer";

/**
 * Phase 4's settings over MCP (design §12), each read or changed through the function
 * Settings uses (lib/suite/settings.ts, lib/ai/status.ts):
 *
 * - `describe_settings`: which way Library's AI goes, whether Ask is on, and each product's links: switched on, and
 *   live now. Read only. Each space's `ask_reads` is in `list_spaces`, shown and never set: a setting that decides
 *   what AI may read is not one an AI sets (phase 3's question 4).
 * - `set_suite_links`: an admin's switch for one product's links, as on Settings, audited, once per idempotency key.
 *
 * A product is named as a link writes it (`fennec`, `arctic`, `corsac`), never by its app id.
 */

/** What keeps a product's links from being live, in the order Settings says it; null when they are live. */
const waitingFor = (p: SuiteProductState, connected: boolean): "codefox-admin" | "address" | "switch" | null =>
  p.live ? null : !connected ? "codefox-admin" : !p.origin ? "address" : "switch";

const productOut = (p: SuiteProductState, connected: boolean) => ({
  app: prefixForApp(p.app),
  name: SUITE_APPS.find((a) => a.id === p.app)?.name ?? p.app,
  on: p.on,
  live: p.live,
  waiting_for: waitingFor(p, connected),
});

const SUITE_SAID =
  "on is the organisation's switch (a manager's; a new organisation starts with it on, one from before 17 Nov 2026 with it off until a manager turns it on). live says whether its links reach it now: Foxden Admin connected, " +
  'the product\'s address known on this box, and the switch on; waiting_for names the first of those missing ("codefox-admin", "address" or "switch"). ' +
  "Whether a product answered a given call is in related's suite_unanswered.";

export const describeSettingsTool: Tool = {
  def: {
    name: "describe_settings",
    title: "Describe AI and links to other products",
    description:
      'Read only. Which way Library\'s AI goes (ai.mode: "gateway", through Foxden Admin; or "off", with off_words saying how to turn it on); ' +
      "whether Ask is on for the organisation (ask.on, a manager's switch) and offered now (ask.offered: on, with AI not off); " +
      "and for each product pages can link into (Fennec, Arctic, Corsac) whether its links are switched on and live. " +
      SUITE_SAID +
      " A manager also sees Admin's address (ai.gateway) and any retired AI keys this box still holds, which nothing reads (ai.ignored_keys). " +
      "Change a product's links with set_suite_links (a manager's). Ask, and whether Ask may read a space (list_spaces' ask_reads), are changed by a person, on screen. " +
      "search is hybrid search's state (set_hybrid_search, a manager's). " +
      SEARCH_SAID,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx) => {
    const e = env();
    const ai = aiStatus(e);
    const connected = adminConnected(e);
    const asking = await askOn(getDb(), ctx.user.organisationId);
    const products = await suiteProducts(getDb(), ctx.user.organisationId, e);
    return json({
      ai: { mode: ai.mode, off_words: ai.offWords, ...(ctx.user.role === "admin" ? { gateway: ai.gateway, ignored_keys: ai.ignoredKeys } : {}) },
      ask: { on: asking, offered: asking && ai.mode !== "off" },
      suite: products.map((p) => productOut(p, connected)),
      search: await searchOut(ctx),
    });
  },
};

const PRODUCT_NAMES = SUITE_PREFIXES.map((p) => `"${p}"`).join(", ");

export const setSuiteLinksTool: Tool = {
  def: {
    name: "set_suite_links",
    title: "Switch links into another product on or off",
    description:
      `For a manager, as Settings, Connections: switch on (or off) the links from pages into one product (app: ${PRODUCT_NAMES}) for the whole organisation, audited. ` +
      "While a product's links are on and live, a page's [[fennec:deal/<id>|Name]] shows the record to each reader that product lets see it, and related follows it; " +
      "off, or for a reader it does not answer yes for, the link is the author's words alone. Answers the product's state now. " +
      SUITE_SAID,
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", enum: [...SUITE_PREFIXES], description: "The product, as a link names it." },
        on: { type: "boolean", description: "true switches its links on for the organisation; false switches them off." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["app", "on", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx: McpCtx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (typeof args.app !== "string" || !isSuitePrefix(args.app)) return refuse("invalid-argument", `app is ${PRODUCT_NAMES}.`);
    if (typeof args.on !== "boolean") return refuse("invalid-argument", "on is true or false.");
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager can change which products pages link into.");
    const app = appForPrefix(args.app);
    const on = args.on;
    const viewer = viewerOf(ctx);
    // A product describe_settings does not list is not on this server: nothing to switch.
    if (!(await suiteProducts(getDb(), viewer.organisationId)).some((p) => p.app === app)) return refuse("invalid-argument", "That product is not on this server. describe_settings lists the ones that are.");
    try {
      // An organisation's switch is in no space: the receipt is kept against the admin's personal space, as a
      // person's notification choices are (set_notification_choices), so no receipts table of its own is needed.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const done = await oncePerKey(viewer, key, personal, ["set_suite_links", app, on], (tx) => setSuiteLinks(tx, viewer, app, on));
      if (!done.ok) return KEY_REUSED();
      const e = env();
      const now = (await suiteProducts(getDb(), viewer.organisationId, e)).find((p) => p.app === app)!;
      return json({ ...productOut(now, adminConnected(e)), replayed: done.replayed });
    } catch (err) {
      return refuseThrown(err, "Could not change which products pages link into.");
    }
  },
};
