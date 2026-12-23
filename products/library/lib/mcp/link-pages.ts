import { getDb } from "@/lib/db/client";
import { addLink, linkable, linkTypeName, parseDoc, removeLinks } from "@/lib/links/parse";
import { key as titleKey, resolveTitles } from "@/lib/links/write";
import { getPage } from "@/lib/pages/queries";
import { spaceIdsBySlug } from "@/lib/spaces/slug";
import { writeOrPropose } from "@/lib/write/write";
import { latestVersion, versionText } from "@/lib/write/versions";
import type { McpCtx } from "./auth";
import {
  actorOf,
  FLAGGED_FOR_AGENT,
  flaggedPages,
  json,
  KEY_REFUSED,
  keyDescription,
  keyOf,
  NOT_FOUND_PAGE,
  pageUrl,
  refuse,
  retried,
  str,
  viewerOf,
  WRITE,
  writeRefusal,
  type Tool,
} from "./answer";
import { proposedAnswer } from "./propose";

/**
 * Making or removing one link between two pages (`link_pages`, `unlink_pages`). A link is words in a page, so each is a
 * save of the page it is written in: through the write path (`writeOrPropose`) on the version the caller names, with an
 * idempotency key, landing as a version or a proposal exactly where `save_page` would.
 */

interface LinkTarget {
  from: NonNullable<Awaited<ReturnType<typeof getPage>>>;
  to: NonNullable<Awaited<ReturnType<typeof getPage>>>;
  base: number;
  markdown: string;
}

/**
 * The two pages a link write names, both live and readable, and the text of the version it is based
 * on: refused as `save_page` would be when the base is not the newest, the page is not a doc, or an
 * agent would be rewriting a credential-flagged version it may not read. A retry (a key already
 * answered) is not held to the newest version: the write path answers it from its receipt.
 */
async function linkTarget(ctx: McpCtx, args: Record<string, unknown>, key: string): Promise<LinkTarget | { refused: ReturnType<typeof refuse> }> {
  const base = args.base_version;
  if (typeof base !== "number" || !Number.isInteger(base) || base < 1) return { refused: refuse("invalid-argument", "base_version is the version of page_id you read (read_page's latest_version).") };
  const viewer = viewerOf(ctx);
  const [from, to] = await Promise.all([getPage(getDb(), viewer, str(args.page_id)), getPage(getDb(), viewer, str(args.to_page_id))]);
  if (!from || from.trashedAt || !to || to.trashedAt) return { refused: NOT_FOUND_PAGE() };
  if (from.id === to.id) return { refused: refuse("invalid-argument", "A page links to another page: page_id and to_page_id are the same.") };
  if (from.kind !== "doc") return { refused: refuse("not-a-doc", "Links are written in a doc's text; this page is a file or an artifact. Link it from a doc instead.") };
  const latest = await latestVersion(getDb(), from.id);
  if (latest && latest.number !== base && !(await retried(ctx, key))) return { refused: refuse("stale-base", "The page has a newer version than base_version. Read it and try again.", { current_version: latest.number }) };
  if (ctx.user.kind === "agent" && (await flaggedPages([from.id])).has(from.id)) return { refused: FLAGGED_FOR_AGENT() };
  return { from, to, base, markdown: (await versionText(getDb(), from.id, base)) ?? "" };
}

/**
 * The links the base version's text makes to `to`, by ordinal, of one type when given (null: plain ones):
 * each resolved as the links index resolves it (`writeLinks`), by its page's id, or by its title in its
 * space (the linking page's own when it names none). Read from the text, not the index, so a retry on
 * an older version sees what that version said.
 */
async function linksTo(t: LinkTarget, organisationId: string, type: string | null | undefined): Promise<Set<number>> {
  const links = parseDoc(t.markdown).links.filter((l) => !l.record && (type === undefined || l.type === type));
  const slugs = [...new Set(links.flatMap((l) => (l.title !== null && l.space ? [l.space] : [])))];
  const slugIds = await spaceIdsBySlug(getDb(), organisationId, slugs);
  const titled = links.flatMap((l) => {
    const spaceId = l.title === null ? undefined : l.space ? slugIds.get(l.space) : t.from.space.id;
    return spaceId ? [{ link: l, spaceId }] : [];
  });
  const resolved = await resolveTitles(getDb(), organisationId, titled.map((n) => ({ spaceId: n.spaceId, title: n.link.title! })));
  return new Set([
    ...links.filter((l) => l.pageId === t.to.id).map((l) => l.ordinal),
    ...titled.filter((n) => resolved.get(titleKey(n.spaceId, n.link.title!)) === t.to.id).map((n) => n.link.ordinal),
  ]);
}

/** A write's answer, as `save_page` gives it. */
function saved(ctx: McpCtx, result: Awaited<ReturnType<typeof writeOrPropose>>, extra: Record<string, unknown>) {
  if (!result.ok) return writeRefusal(result);
  if (result.outcome === "proposed") return json({ ...proposedAnswer(result, ctx), ...extra });
  return json({
    page_id: result.pageId,
    version: result.version,
    outcome: result.outcome,
    credential_flagged: result.credentialFlagged,
    replayed: result.replayed,
    url: pageUrl(result.pageId),
    session_id: ctx.sessionId,
    ...extra,
  });
}

const WRITE_PARAMS = {
  page_id: { type: "string", description: "The page the link is written in (a doc)." },
  to_page_id: { type: "string", description: "The page it links to." },
  base_version: { type: "integer", minimum: 1, description: "The version of page_id you read: read_page's latest_version." },
  idempotency_key: { type: "string", description: keyDescription },
} as const;

const linkPagesTool: Tool = {
  def: {
    name: "link_pages",
    title: "Link one page to another",
    description:
      "Write a link from one page (a doc) to another, saved as a new version of the linking page on the version you read (base_version), exactly as save_page would save it: " +
      "a version in your own space, a space you made, or one where AI writes directly; elsewhere a proposal for a person to review (outcome \"proposed\"). " +
      "With type, a typed link: a frontmatter property of that name (supersedes, decided-in, owner), added beside any values it already holds. " +
      "Without, a plain link in a new last paragraph: sentence is that line, with {link} where the link goes (default \"See also {link}.\"); say why the pages relate, " +
      "since the sentence is what related shows. The link is [[Title]] ([[space-slug:Title]] from another space), or the page's address when its title is ambiguous. " +
      "A link of that type that is already there is answered already_linked, with nothing saved. To link inside the body's own sentences, rewrite the page with save_page.",
    inputSchema: {
      type: "object",
      properties: {
        ...WRITE_PARAMS,
        type: { type: "string", description: "A typed link's name: a frontmatter property, letters, digits, _ . and - (not tags)." },
        sentence: { type: "string", description: "A plain link's line, one sentence with {link} where the link goes." },
        note: { type: "string", description: "A short note on the version." },
      },
      required: ["page_id", "to_page_id", "base_version", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const type = args.type === undefined ? null : str(args.type);
    if (type !== null && !linkTypeName(type)) return refuse("invalid-argument", "type is a frontmatter property name: up to 63 letters, digits, _ . or -, and not tags.");
    const sentence = args.sentence === undefined ? null : str(args.sentence);
    if (sentence !== null && (type !== null || !sentence || /\n/.test(sentence) || sentence.length > 500)) {
      return refuse("invalid-argument", "sentence is a plain link's line: one sentence of at most 500 characters, and not sent with type.");
    }
    const target = await linkTarget(ctx, args, key);
    if ("refused" in target) return target.refused;
    const { from, to } = target;
    if ((await linksTo(target, ctx.user.organisationId, type)).size) {
      return json({ page_id: from.id, to_page_id: to.id, type, already_linked: true, version: target.base, url: pageUrl(from.id), message: "That link is already there: nothing was saved." });
    }
    const resolved = await resolveTitles(getDb(), ctx.user.organisationId, [{ spaceId: to.space.id, title: to.title }]);
    const written =
      linkable(to.title) && resolved.get(titleKey(to.space.id, to.title)) === to.id
        ? `[[${to.space.id === from.space.id ? "" : `${to.space.slug}:`}${to.title}]]`
        : `[${to.title.replace(/[[\]]/g, "")}](/p/${to.id})`;
    const markdown = addLink(target.markdown, written, { type, sentence });
    const result = await writeOrPropose({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId: from.id,
      baseVersion: target.base,
      markdown,
      channel: "mcp",
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      note: str(args.note) || `Linked to ${to.title}${type ? ` (${type})` : ""}.`,
    });
    return saved(ctx, result, { to_page_id: to.id, type, written });
  },
};

const unlinkPagesTool: Tool = {
  def: {
    name: "unlink_pages",
    title: "Remove a page's links to another",
    description:
      "Remove every link one page (a doc) makes to another, or only those of one type, saved as a new version of the linking page on the version you read, exactly as save_page would " +
      "(a version where your saves land, a proposal for a person to review elsewhere). A link in the text becomes the words it showed, so its sentence still reads; " +
      "a typed link leaves its frontmatter property, and the property goes when nothing is left in it. Links to it from other pages are theirs: related lists them. " +
      "Refused not-linked when the version makes no such link.",
    inputSchema: {
      type: "object",
      properties: {
        ...WRITE_PARAMS,
        type: { type: ["string", "null"], description: "Only links of this type; null for only plain links. Omit it for every link to the page." },
        note: { type: "string", description: "A short note on the version." },
      },
      required: ["page_id", "to_page_id", "base_version", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.type !== undefined && args.type !== null && typeof args.type !== "string") return refuse("invalid-argument", "type is a link type, or null for plain links.");
    const type = args.type === undefined ? undefined : args.type === null ? null : str(args.type);
    const target = await linkTarget(ctx, args, key);
    if ("refused" in target) return target.refused;
    const { from, to } = target;
    const ordinals = await linksTo(target, ctx.user.organisationId, type);
    const removed = ordinals.size ? removeLinks(target.markdown, (l) => ordinals.has(l.ordinal)) : null;
    if (!removed) return refuse("not-linked", `Version ${target.base} of this page makes no ${type ? `${type} ` : type === null ? "plain " : ""}link to that page.`);
    const result = await writeOrPropose({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId: from.id,
      baseVersion: target.base,
      markdown: removed.markdown,
      channel: "mcp",
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      note: str(args.note) || `Unlinked ${to.title}.`,
    });
    return saved(ctx, result, { to_page_id: to.id, removed: removed.removed });
  },
};

/** The two link writes. */
export const linkTools: Tool[] = [linkPagesTool, unlinkPagesTool];
