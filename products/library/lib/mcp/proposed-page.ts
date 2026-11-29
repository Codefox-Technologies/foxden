import type { PageProposed } from "@/lib/proposals/new-page";
import type { McpCtx } from "./auth";
import { appUrl } from "./answer";

/**
 * `save_page`'s answer for a new doc filed as a proposed page (build phase release 3, item 6; lib/proposals/new-page.ts):
 * where its caller may only suggest, the page waits for a person to accept it. There is no page yet, so `page_id` is
 * null; the proposal's id and where a person reviews it are what the caller keeps.
 */
export function proposedPageAnswer(p: PageProposed, ctx: McpCtx, unused: string[]): Record<string, unknown> {
  const said = [
    p.unchanged ? `Nothing changed: the page proposed with this key already says this and still waits for review, so nothing new was filed.` : null,
    `Filed as a proposed page, "${p.title}": it is not in the space until a person who edits it accepts it at review_url, and then it is a page made in your session (revert_ai_session undoes it). If they decline, nothing is made.`,
    p.key ? `Its key "${p.key}" is not held meanwhile: your next save with this key, before they accept, replaces this proposal; and if a page takes the key first, accepting makes this one without it.` : null,
    p.superseded.length ? `It replaces ${p.superseded.length === 1 ? "the proposal" : `${p.superseded.length} proposals`} you made earlier with this key, which no longer wait.` : null,
    p.credentialFlagged ? "It holds a credential-shaped value, so it is flagged: people see it, agents do not. Rotate that credential." : null,
    unused.length ? `${unused.join(", ")} name a version, so they are not kept with a proposal.` : null,
  ].filter(Boolean);
  return {
    page_id: null,
    outcome: "proposed",
    kind: "doc",
    proposal_id: p.proposalId,
    title: p.title,
    parent_id: p.parentId,
    ...(p.key ? { key: p.key } : {}),
    ...(p.superseded.length ? { superseded: p.superseded } : {}),
    ...(p.unchanged ? { unchanged: true } : {}),
    credential_flagged: p.credentialFlagged,
    replayed: p.replayed,
    review_url: appUrl(p.reviewPath),
    session_id: ctx.sessionId,
    message: said.join(" "),
  };
}
