import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { commentThreads, proposals, proposalThreads, users, versions } from "@/lib/db/schema";
import { mentionLink } from "@/lib/comments/mentions";
import { threadsOf } from "@/lib/comments/read";
import { addComment, reply, setResolved, type CommentResult, type MentionReport, type NewAnchor } from "@/lib/comments/write";
import { getPage } from "@/lib/pages/queries";
import { startReviewThread } from "@/lib/proposals/threads";
import { reviewPath } from "@/lib/proposals/write";
import type { McpCtx } from "./auth";
import { actorOf, appUrl, int, json, KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_PAGE, pageUrl, refuse, str, viewerOf, WRITE, type Tool } from "./answer";

/**
 * `comment` (design §6.8, §9, §12): WS2's `addComment`, `reply` and `setResolved`, and WS3's
 * `startReviewThread` for a suggestion's change, as the caller with the call's session (so a mention it
 * makes is an AI's, `byAi`). Who may comment is the space's `comments_from`, checked by the write.
 *
 * A thread sits on a passage of a doc (`quote`, found exactly once, in the latest version or the one named),
 * a page of a PDF (`pdf_page`), a suggested change (`proposal_id`, `change`), or the page as a whole. A
 * mention is `@` and a person's address in the body, stored as the link a person's mention is
 * (`[@Name](mailto:address)`); the answer says who was told and who was not, and why.
 */

/** `@` and an address, at the start or after a space or an opening bracket (never inside a link already written). */
const ADDRESS = /(^|[\s(])@([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

/** Each `@address` as a mention link, named as the organisation knows the person (the address itself for nobody here). */
export async function linkMentions(organisationId: string, body: string): Promise<string> {
  const addresses = [...new Set([...body.matchAll(ADDRESS)].map((m) => m[2]!.toLowerCase()))];
  if (!addresses.length) return body;
  const people = await getDb().select({ email: users.email, name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), inArray(users.email, addresses)));
  const nameOf = new Map(people.map((p) => [p.email.toLowerCase(), p.name]));
  return body.replace(ADDRESS, (_m, lead: string, address: string) => lead + mentionLink({ name: nameOf.get(address.toLowerCase()) ?? address, email: address }));
}

const mentionsOut = (m: MentionReport) => ({ told: m.told, not_told: m.notTold.map((n) => ({ name: n.name, email: n.email, why: n.why, message: n.words })) });

function commentRefusal(r: Extract<CommentResult, { ok: false }>) {
  if (r.reason === "ambiguous-quote") return refuse(r.reason, r.message, { count: r.count });
  if (r.reason === "resolved") return refuse(r.reason, "This thread is resolved. Send resolve false with your reply to reopen it first.");
  return refuse(r.reason, r.message);
}

/** Where the anchor parameters point, or why they cannot. */
type Target = { reply: string } | { proposal: string; change: number | null } | { anchor: NewAnchor };

function targetOf(args: Record<string, unknown>): Target | string {
  const given = (k: string) => args[k] !== undefined && args[k] !== null;
  const has = { reply: given("reply_to"), quote: given("quote"), pdf: given("pdf_page"), proposal: given("proposal_id") };
  if (Object.values(has).filter(Boolean).length > 1) return "Send one of reply_to, quote, pdf_page or proposal_id: a reply, a passage, a page of a PDF, or a suggested change.";
  if ((given("quote_before") || given("quote_after")) && !has.quote) return "quote_before and quote_after narrow a quote: send them with quote.";
  if (given("version") && !has.quote && !has.pdf) return "version names the version a quote or a PDF's page is in: send it with quote or pdf_page.";
  if (given("change") && !has.proposal) return "change is a suggested change's number: send it with proposal_id.";
  if (given("resolve") && !has.reply) return "resolve is for a thread you reply to (reply_to): true resolves it after your reply, false reopens it first.";
  const version = int(args.version, "version", { min: 1 });
  if (typeof version === "string") return version;
  if (has.reply) return { reply: str(args.reply_to) };
  if (has.proposal) {
    const change = int(args.change, "change", { min: 1 });
    if (typeof change === "string") return change;
    return { proposal: str(args.proposal_id), change: change ?? null };
  }
  if (has.quote) {
    if (typeof args.quote !== "string" || !args.quote) return "quote is the passage's words, exactly as the page reads them.";
    // The words either side are matched as they stand against the passage, spaces included: never trimmed.
    const side = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    return { anchor: { kind: "text", quote: args.quote, before: side(args.quote_before), after: side(args.quote_after), version: version ?? null } };
  }
  if (has.pdf) {
    const pdfPage = int(args.pdf_page, "pdf_page", { min: 1 });
    if (typeof pdfPage === "string") return pdfPage;
    return { anchor: { kind: "pdf-page", version: version ?? 0, pdfPage: pdfPage! } };
  }
  return { anchor: { kind: "page" } };
}

export const commentTool: Tool = {
  def: {
    name: "comment",
    title: "Comment on a page",
    description:
      "Start a thread on a page, or reply to one (reply_to, a thread's id from read_page's include_comments). Say what you comment on: quote a doc's passage (its words exactly as the page reads them, " +
      "without markdown marks, within one paragraph; quote_before and quote_after are a few words either side when it is there more than once), give pdf_page for a page of a PDF, " +
      "or proposal_id (and change) for a suggested change; with none of them, the thread is on the page as a whole. A quote is found in the latest version, or the version you name: " +
      "found twice it is refused with ambiguous-quote and the count, missing with quote-not-found. " +
      "Mention someone with @ and their address (@ana@example.com): only people who can open the page are told, and the answer lists who was told and who was not, and why. " +
      "With reply_to, resolve true resolves the thread after your reply, and false reopens it first.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page." },
        body: { type: "string", description: "What you say, in plain text; @address mentions a person." },
        reply_to: { type: "string", description: "A thread's id: reply to it." },
        quote: { type: "string", description: "A doc's passage, exactly as the page reads it." },
        quote_before: { type: "string", description: "A few words just before the passage, when it is in the page more than once." },
        quote_after: { type: "string", description: "A few words just after the passage." },
        version: { type: "integer", minimum: 1, description: "The version the quote, or the PDF's page, is in (default: the latest)." },
        pdf_page: { type: "integer", minimum: 1, description: "A page of a PDF, from 1." },
        proposal_id: { type: "string", description: "A suggested change's proposal (read_page's include_proposals)." },
        change: { type: "integer", minimum: 1, description: "Which of its changes; leave out for the suggestion as a whole." },
        resolve: { type: "boolean", description: "With reply_to: true resolves the thread after your reply, false reopens it before." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "body", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (typeof args.body !== "string") return refuse("invalid-argument", "body is what you say, as text.");
    if (args.resolve !== undefined && typeof args.resolve !== "boolean") return refuse("invalid-argument", "resolve is true or false.");
    const target = targetOf(args);
    if (typeof target === "string") return refuse("invalid-argument", target);
    const db = getDb();
    const page = await getPage(db, viewerOf(ctx), str(args.page_id));
    if (!page) return NOT_FOUND_PAGE();
    const org = ctx.user.organisationId;
    const who = { actor: actorOf(ctx), organisationId: org, idempotencyKey: key, mcpSessionId: ctx.sessionId, body: await linkMentions(org, args.body) };
    let result: CommentResult;
    let url = pageUrl(page.id);
    let resolved: boolean | undefined;

    if ("reply" in target) {
      const [thread] = await db.select({ id: commentThreads.id }).from(commentThreads).where(and(eq(commentThreads.organisationId, org), eq(commentThreads.pageId, page.id), eq(commentThreads.id, target.reply)));
      if (!thread) return refuse("not-found", "There is no thread with that id on this page.");
      const answer = () => reply({ ...who, threadId: thread.id });
      result = await answer();
      // Reopened only to take this reply, and only the first time: a retry is answered from its receipt.
      if (!result.ok && result.reason === "resolved" && args.resolve === false) {
        const reopened = await setResolved({ actor: who.actor, organisationId: org, threadId: thread.id, resolved: false });
        if (!reopened.ok) return commentRefusal(reopened);
        result = await answer();
        resolved = false;
      }
      if (result.ok && !result.replayed && args.resolve === true) {
        const done = await setResolved({ actor: who.actor, organisationId: org, threadId: thread.id, resolved: true });
        if (!done.ok) return commentRefusal(done);
        resolved = true;
      }
    } else if ("proposal" in target) {
      const [proposal] = await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.organisationId, org), eq(proposals.pageId, page.id), eq(proposals.id, target.proposal)));
      if (!proposal) return refuse("not-found", "There is no suggestion with that id on this page.");
      result = await startReviewThread({ ...who, proposalId: proposal.id, change: target.change });
      url = appUrl(reviewPath(page.id, proposal.id));
    } else {
      let anchor = target.anchor;
      if (anchor.kind === "pdf-page" && !anchor.version) {
        const [latest] = await db.select({ number: versions.number }).from(versions).where(eq(versions.pageId, page.id)).orderBy(desc(versions.number)).limit(1);
        anchor = { ...anchor, version: latest?.number ?? 0 };
      }
      result = await addComment({ ...who, pageId: page.id, anchor });
      if (anchor.kind === "pdf-page") url = `${url}?v=${anchor.version}`;
    }

    if (!result.ok) return commentRefusal(result);
    return json({
      page_id: page.id,
      thread_id: result.threadId,
      comment_id: result.commentId,
      mentions: mentionsOut(result.mentions),
      ...(resolved !== undefined ? { resolved } : {}),
      replayed: result.replayed,
      url: "proposal" in target ? url : `${url}#thread-${result.threadId}`,
      session_id: ctx.sessionId,
    });
  },
};

/**
 * `read_page`'s `include_comments` (§6.8): the page's threads, open or every one, through WS2's `threadsOf`,
 * so a page the caller cannot read has none and an agent identity never reads a credential-flagged comment
 * or quote (`withheld`). A thread on a suggested change says which.
 */
export async function threadsForMcp(ctx: McpCtx, pageId: string, which: "open" | "all") {
  const db = getDb();
  const threads = (await threadsOf(db, { organisationId: ctx.user.organisationId, actor: actorOf(ctx), pageId }, { resolved: which === "all" ? "all" : false })) ?? [];
  const onProposal = threads.some((t) => t.kind === "proposal")
    ? new Map(
        (await db.select().from(proposalThreads).where(and(eq(proposalThreads.organisationId, ctx.user.organisationId), inArray(proposalThreads.threadId, threads.map((t) => t.id))))).map((l) => [l.threadId, l]),
      )
    : new Map<string, { proposalId: string; changeNumber: number | null }>();
  const agent = ctx.user.kind === "agent";
  return threads.map((t) => {
    const link = onProposal.get(t.id);
    return {
      id: t.id,
      on: t.kind,
      ...(t.kind === "text" ? { quote: t.quote, quote_before: t.before || null, quote_after: t.after || null, state: t.state } : {}),
      ...(t.kind === "text" && agent && t.quote === null ? { withheld: "credential-flagged" } : {}),
      ...(t.kind === "pdf-page" ? { pdf_page: t.pdfPage } : {}),
      ...(link ? { proposal_id: link.proposalId, change: link.changeNumber } : {}),
      version: t.version,
      started_by: t.createdBy.name,
      created_at: t.createdAt,
      resolved: t.resolved ? { by: t.resolved.by, at: t.resolved.at } : null,
      comments: t.comments
        .filter((c) => !c.deleted)
        .map((c) => ({
          id: c.id,
          author: c.author.name,
          body: agent && c.flagged ? null : c.body,
          ...(agent && c.flagged ? { withheld: "credential-flagged" } : {}),
          created_at: c.createdAt,
          ...(c.editedAt ? { edited_at: c.editedAt } : {}),
        })),
    };
  });
}
