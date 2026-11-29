/**
 * Sharing a page over MCP (product owner: everything a screen does, a tool does): the share dialog
 * (`list_page_shares`, `share_page`, `revoke_share`) and Shared with me (`shared_with_me`). Each runs the function the
 * dialog or the page runs (lib/shares/read.ts, lib/shares/write.ts, lib/outsiders/deliver.ts), as the caller: editors
 * share, a space's managers decide whether its pages go outside the organisation, and a colleague reaches only the
 * share made to them, its view recorded as on screen.
 *
 * Sharing reaches people: a colleague finds it under Shared with me, an address is emailed a link, and a link opens to
 * whoever holds it. So `share_page` is open-world; a share by link is a person's (its link is a credential, shown once,
 * that never enters a tool's answer: packages/shared/src/mcp/AGENTS.md); and it follows
 * the rooms' rule (lib/mcp/room-publish.ts): an MCP caller shares only in a space whose type lets AI write directly.
 */
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { getDb } from "@/lib/db/client";
import { readText } from "@/lib/artifacts/read";
import { blobStore } from "@/lib/files/store";
import { deliverable, NOT_DELIVERED_WORDS } from "@/lib/outsiders/deliver";
import { memberShare, shareDialog, sharedWithMe, type ShareListItem } from "@/lib/shares/read";
import { pinOf } from "@/lib/shares/share";
import { logView } from "@/lib/shares/views";
import { colleagueAddress, createShare, revokeShare, type NewShare } from "@/lib/shares/write";
import { getPage } from "@/lib/pages/queries";
import { aiPublishesIn, PUBLISH_IS_A_PERSONS, PublishIsAPersons } from "@/lib/rooms/publish-prepared";
import type { McpCtx } from "./auth";
import { appUrl, iso, json, KEY_REFUSED, keyOf, NOT_FOUND_PAGE, refuse, str, viewerOf, type Tool } from "./answer";
import { DESTROY, firstWrong, KEY_ARG, keyedTool, onceThen, OUTWARD, PERSON_ONLY, personalSpaceOf, READ, want } from "./kit";

/** What an MCP caller reads where AI does not write directly in the page's space: a person shares it, on its page. */
const SHARE_IS_A_PERSONS = "A person who edits the page shares it, from its Share button in Vulpes.";

const shareOut = (s: ShareListItem) => ({
  share_id: s.id,
  kind: s.kind,
  who: s.who,
  email: s.detail,
  version: s.version,
  follows_latest: s.followsLatest,
  password: s.password,
  verify: s.verify,
  expires_at: s.expiresAt ? iso(s.expiresAt) : null,
  created_at: iso(s.createdAt),
  by: s.by,
  views: s.views.count,
  stopped_at: s.stoppedAt ? iso(s.stoppedAt) : null,
});

const listPageSharesTool: Tool = {
  def: {
    name: "list_page_shares",
    title: "List a page's shares",
    description:
      "What a page's share dialog shows, to someone who may share it (an editor, the page not in the trash): its live shares (a colleague, an address, or a link, each with its version, expiry, password and address check, who made it and how often it was opened), " +
      "the shares stopped lately, the page's versions to choose from, and whether it may go outside the organisation and why not. Changes nothing.",
    inputSchema: { type: "object", properties: { page_id: { type: "string", description: "The page (pge_...)." } }, required: ["page_id"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const view = await shareDialog(getDb(), viewerOf(ctx), str(args.page_id));
    if ("error" in view) return refuse("forbidden", view.error, {}, { fix: null, who: "space-managers" });
    return json({
      page_id: str(args.page_id),
      title: view.title,
      versions: view.versions.map((v) => ({ number: v.number, name: v.name, created_at: iso(v.createdAt) })),
      latest: view.latest,
      shares: view.shares.map(shareOut),
      stopped: view.stopped.map(shareOut),
      outside: view.outside,
      email_set_up: view.mail,
      default_expiry_days: view.defaultExpiryDays,
    });
  },
};

const sharePageTool = keyedTool({
  name: "share_page",
  title: "Share a page",
  description:
    'As a page\'s Share, for its editors: with a colleague (kind "member", email: they find it under Shared with me) or with an address outside (kind "email": Vulpes emails them a link, with an expiry). A person is shared one version. ' +
    "Outside the organisation only where the space allows it, and over MCP only where AI writes directly in the space (elsewhere a person shares it). " +
    "A share by link is a person's, on the page's Share: its link is a credential shown once, and never enters a tool's answer. " +
    "With check_address alone, it says whether an address belongs to a colleague (and so would be shared inside) and changes nothing.",
  properties: {
    page_id: { type: "string", description: "The page to share." },
    kind: { type: "string", enum: ["member", "email"], description: "A colleague, or an address outside." },
    email: { type: "string", description: "With member or email: the person's address." },
    version: { type: "number", description: "The version to share (page_history)." },
    expires_in_days: { type: ["number", "null"], description: "With email: days until it stops (1 to 3650), or null for none." },
    check_address: { type: "string", description: "Only check whether this address is a colleague's; nothing is shared." },
  },
  required: ["page_id"],
  annotations: OUTWARD,
  check: (a) => {
    if (a.check_address !== undefined) return want.str(a, "check_address", true);
    if (a.kind === "link") return "A share by link is a person's, on the page's Share: its link is a credential, shown once, and never enters a tool's answer.";
    const wrong = firstWrong(want.str(a, "page_id", true), want.oneOf(a, "kind", ["member", "email"], true), want.str(a, "email", true));
    if (wrong) return wrong;
    if (!(typeof a.version === "number" && Number.isInteger(a.version) && a.version >= 1)) return "version is a version's number (page_history).";
    if (a.expires_in_days !== undefined && a.expires_in_days !== null && !(typeof a.expires_in_days === "number" && Number.isInteger(a.expires_in_days) && a.expires_in_days >= 1 && a.expires_in_days <= 3650)) return "expires_in_days is a whole number from 1 to 3650, or null.";
    return null;
  },
  where: async (ctx, a) => {
    if (a.check_address !== undefined) return personalSpaceOf(ctx);
    // An agent identity never shares by itself (lib/mcp/prepare-room.int.test.ts pins it for every door out).
    if (ctx.user.kind === "agent") return PERSON_ONLY("Sharing a page");
    const page = await getPage(getDb(), viewerOf(ctx), str(a.page_id));
    if (!page) return NOT_FOUND_PAGE();
    // A share is a door out, as a room is: an MCP caller opens one only where AI writes directly (lib/mcp/room-publish.ts).
    try {
      await aiPublishesIn(getDb(), viewerOf(ctx), page.space);
    } catch (e) {
      if (e instanceof PublishIsAPersons) return refuse("forbidden", e.message.replace(PUBLISH_IS_A_PERSONS, SHARE_IS_A_PERSONS), {}, { fix: null, who: "a-person" });
      throw e;
    }
    return page.space.id;
  },
  run: async (ctx, a) => {
    if (typeof a.check_address === "string") {
      const why = await colleagueAddress(getDb(), ctx.user.organisationId, a.check_address);
      return { address: a.check_address, colleague: why !== null, message: why ?? "Nobody here has that address: it would be shared outside the organisation." };
    }
    const days = (a.expires_in_days as number | null | undefined) ?? null;
    const input: NewShare = a.kind === "member" ? { kind: "member", email: a.email as string, version: a.version as number } : { kind: "email", email: a.email as string, version: a.version as number, expiresInDays: days };
    const made = await createShare(getDb(), viewerOf(ctx), str(a.page_id), input);
    if (!made.ok) return refuse("refused", made.message);
    return {
      page_id: str(a.page_id),
      share_id: made.shareId,
      message: a.kind === "email" ? "Shared. The link is on its way by email." : "Shared. They will find it under Shared with me.",
    };
  },
  fallback: "Could not share the page.",
});

const revokeShareTool = keyedTool({
  name: "revoke_share",
  title: "Stop a share",
  description: "As a share's Stop, in the page's share dialog: it no longer opens, for the colleague, the address or whoever holds the link. It cannot be started again; share anew instead. confirm repeats the share's id (list_page_shares).",
  properties: { page_id: { type: "string", description: "The page it shares." }, share_id: { type: "string", description: "The share (list_page_shares)." }, confirm: { type: "string", description: "The share id again, to confirm." } },
  required: ["page_id", "share_id", "confirm"],
  annotations: DESTROY,
  check: (a) => firstWrong(want.str(a, "page_id", true), want.str(a, "share_id", true)) ?? (a.confirm !== a.share_id ? "confirm repeats share_id, to say you mean to stop it." : null),
  where: async (ctx, a) => {
    const page = await getPage(getDb(), viewerOf(ctx), str(a.page_id));
    return page ? page.space.id : NOT_FOUND_PAGE();
  },
  run: async (ctx, a) => {
    const done = await revokeShare(getDb(), viewerOf(ctx), str(a.share_id));
    if (!done.ok) return refuse("refused", done.message);
    return { share_id: str(a.share_id), stopped: true, message: "Stopped. It no longer opens." };
  },
  fallback: "Could not stop the share.",
});

const sharedWithMeTool: Tool = {
  def: {
    name: "shared_with_me",
    title: "List what colleagues shared with you",
    description: "As Shared with me: the pages colleagues shared with the person you act for (each share's id, title, kind, who shared it and when, and its version). open_shared opens one. Changes nothing.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx) => {
    const list = await sharedWithMe(getDb(), viewerOf(ctx));
    return json({ shares: list.map((s) => ({ share_id: s.id, title: s.title, kind: s.pageKind, by: s.by, by_email: s.byEmail, version: s.version, shared_at: iso(s.sharedAt), url: appUrl(`/shared/${s.id}`) })) });
  },
};

const openSharedTool: Tool = {
  def: {
    name: "open_shared",
    title: "Open something a colleague shared with you",
    description:
      "As opening a share under Shared with me: that share as it was shared, a doc's text, a file as a file, an interactive page's HTML. Opening it is recorded as a view, as on screen, once per idempotency_key. Only shares made to you; a stopped one is gone.",
    inputSchema: {
      type: "object",
      properties: { share_id: { type: "string", description: "The share (shared_with_me)." }, idempotency_key: KEY_ARG },
      required: ["share_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx: McpCtx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const share = await memberShare(getDb(), viewerOf(ctx), str(args.share_id));
    if (!share) return refuse("not-found", "There is no share with that id made to you, or it has stopped.");
    const delivery = await deliverable(getDb(), { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
    if (!delivery.ok) {
      const words = NOT_DELIVERED_WORDS[delivery.reason];
      return refuse(delivery.reason === "not-ready" ? "not-yet-scanned" : "not-found", `${words.title}. ${words.hint}`);
    }
    // The view is recorded once per key: a retry reads it again without counting a second view.
    const logged = await onceThen(ctx, key, await personalSpaceOf(ctx), ["open_shared", share.id], () => logView(getDb(), { organisationId: share.organisationId, shareId: share.id, version: delivery.version.number, viewerId: ctx.user.id, userAgent: "MCP" }).then(() => ({})), "Could not open the share.");
    if (!logged.ok) return logged.result;
    const about = { share_id: share.id, title: delivery.page.title, kind: delivery.page.kind, version: delivery.version.number, version_name: delivery.version.name, url: appUrl(`/shared/${share.id}`) };
    const { version, page } = delivery;
    if (page.kind === "file" && version.blob) {
      const parts: Buffer[] = [];
      for await (const chunk of await blobStore().read(version.blob.hash)) parts.push(Buffer.from(chunk as Uint8Array));
      return fileToolResult({ bytes: Buffer.concat(parts), mimeType: version.blob.contentType, fileName: version.fileName ?? page.title, url: about.url }, about);
    }
    if (page.kind === "artifact" && version.blob) return json({ ...about, html: await readText(blobStore(), version.blob.hash) });
    return json({ ...about, markdown: version.markdown ?? "" });
  },
};

export const shareTools: Tool[] = [listPageSharesTool, sharePageTool, revokeShareTool, sharedWithMeTool, openSharedTool];
