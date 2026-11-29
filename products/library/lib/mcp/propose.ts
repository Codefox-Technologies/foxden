import { getDb } from "@/lib/db/client";
import { getPage } from "@/lib/pages/queries";
import { proposalsOf } from "@/lib/proposals/read";
import { proposeEdit, reviewPath, type Proposed, type ProposeRefused } from "@/lib/proposals/write";
import type { McpCtx } from "./auth";
import { actorOf, appUrl, iso, json, KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_PAGE, pageUrl, refuse, str, viewerOf, WRITE, type Tool } from "./answer";
import { answeredFrom, baseOf, linksAnswer, mentionModeOf, prepareMentions } from "./link-feedback";

/**
 * `propose_edit` (design §6.7, §12): an AI's whole doc filed as a proposal on the version
 * it read, for a person who edits the page to review change by change. WS3's `proposeEdit`, on channel `mcp`
 * with the call's session, in any space where the caller may suggest (the space's `suggestions_from`),
 * whether or not AI writes directly there. Accepting or rejecting is never done over MCP: review is a
 * person's act, so an AI never approves an AI.
 */

/** A filed proposal as a tool answers it (`propose_edit`, and `save_page` where AI only proposes). */
export function proposedAnswer(p: Omit<Proposed, "ok">, ctx: McpCtx): Record<string, unknown> {
  return {
    page_id: p.pageId,
    outcome: "proposed",
    proposal_id: p.proposalId,
    base_version: p.baseVersion,
    changes: p.changes,
    credential_flagged: p.credentialFlagged,
    replayed: p.replayed,
    review_url: appUrl(p.reviewPath),
    url: pageUrl(p.pageId),
    session_id: ctx.sessionId,
    message: [
      `Filed as a proposal with ${p.changes.length} change${p.changes.length === 1 ? "" : "s"}: the page is unchanged until someone who edits it accepts them at review_url.`,
      p.credentialFlagged ? "It holds a credential-shaped value, so it is flagged: people see it, agents do not. Rotate that credential." : null,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** A proposal's refusal, with what the caller needs to try again. */
export function proposeRefusal(r: ProposeRefused) {
  if (r.reason === "not-found") return NOT_FOUND_PAGE();
  if (r.reason === "stale-base") return refuse(r.reason, r.message, { current_version: r.currentVersion });
  return refuse(r.reason, r.message);
}

export const proposeEditTool: Tool = {
  def: {
    name: "propose_edit",
    title: "Propose an edit",
    description:
      "Suggest a change to a doc for a person to review, instead of writing it: send the doc's full new markdown and base_version, the version you read (read_page's latest_version). " +
      "It is filed as a proposal: the page stays as it is, and someone who can edit it accepts or rejects each change at review_url. Use it where save_page cannot land as a version " +
      "(list_spaces' can_save is false), or wherever a person should decide. Any space whose suggestions_from lets you suggest (list_spaces). " +
      "A stale base_version is refused with the current version: read it and propose again. A doc's text only, never a file or an artifact, and never a mirrored page. " +
      "A proposal you no longer want is withdrawn by reverting your session (revert_ai_session) or by its reviewer. " +
      "The answer's links say what the text links, which [[links]] name no page yet, and which known pages it names without a link, with the link to write.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The doc to change." },
        base_version: { type: "integer", minimum: 1, description: "The version your text is based on: the latest you read." },
        markdown: { type: "string", description: "The doc's full new text, in markdown." },
        note: { type: "string", description: "A short note for the reviewer: what you changed and why." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "base_version", "markdown", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const base = args.base_version;
    if (typeof base !== "number" || !Number.isInteger(base) || base < 1) return refuse("invalid-argument", "base_version is the version number you read (read_page's latest_version).");
    if (typeof args.markdown !== "string") return refuse("invalid-argument", "Send the doc's full new text as markdown.");
    const pageId = str(args.page_id);
    const note = str(args.note) || null;
    // H18: the proposal's links, and the known pages it names without one, linked where the space's type says so.
    const page = pageId ? await getPage(getDb(), viewerOf(ctx), pageId) : null;
    const prepared = page
      ? await prepareMentions(ctx, { spaceId: page.spaceId, pageId, title: page.title, markdown: args.markdown, before: await baseOf(pageId, base) }, mentionModeOf(undefined, page.space))
      : null;
    const proposed = await proposeEdit({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId,
      baseVersion: base,
      markdown: prepared?.markdown ?? args.markdown,
      note,
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      // What was asked, never what it was linked into (lib/write/access.ts' `Asked`).
      asked: { markdown: args.markdown },
    });
    if (!proposed.ok) return proposeRefusal(proposed);
    const answered = prepared ? await answeredFrom(prepared, { replayed: proposed.replayed, pageId, proposalId: proposed.proposalId }) : null;
    return json({ ...proposedAnswer(proposed, ctx), ...(answered ? { links: await linksAnswer(ctx, answered, { pageId, flagged: proposed.credentialFlagged }) } : {}) });
  },
};

/**
 * `read_page`'s `include_proposals` (§6.8: "an MCP read can include them on request"): the page's proposals,
 * waiting or every one, each change with both sides. Read through WS3's `proposalsOf`, so a page the caller
 * cannot read has none, and a credential-flagged proposal's text is withheld from an agent identity.
 */
export async function proposalsForMcp(ctx: McpCtx, pageId: string, which: "waiting" | "all") {
  const list = await proposalsOf(getDb(), { ...viewerOf(ctx), kind: ctx.user.kind }, pageId, { status: which, text: true });
  return (list ?? []).map((p) => ({
    id: p.id,
    proposer: { name: p.proposer.name, kind: p.proposer.kind },
    source: p.source,
    status: p.status,
    base_version: p.baseVersion,
    note: p.note,
    created_at: iso(p.createdAt),
    waiting: p.counts.waiting,
    accepted: p.counts.accepted,
    rejected: p.counts.rejected,
    review_url: appUrl(reviewPath(p.pageId, p.id)),
    ...(p.withheld ? { withheld: "credential-flagged" } : {}),
    changes: p.changes.map((c) => ({ number: c.number, hash: c.hash, decision: c.decision, before: c.baseMarkdown, after: c.proposedMarkdown })),
  }));
}
