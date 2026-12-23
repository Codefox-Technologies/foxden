import { strArg, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { addSuppression, listSuppressions, removeSuppression, suppressionCounts } from "@/lib/audience/suppressions";
import { LIMITS, REASON_COPY, SUPPRESSION_REASONS } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import type { SuppressionReason } from "@/lib/db/schema";
import { answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/** Taking one off is a manager's, and never an agent's for a bounce or a complaint. */

const cursorOf = (raw: string): { at: string; email: string } | null => {
  const at = raw.indexOf("|");
  return at > 0 && !Number.isNaN(Date.parse(raw.slice(0, at))) ? { at: raw.slice(0, at), email: raw.slice(at + 1) } : null;
};

const listSuppressionsTool: Tool = {
  def: {
    name: "list_suppressions",
    title: "List the do-not-mail list",
    description:
      "List the addresses never mailed, newest first, as the Do not mail page does: each address with why (unsubscribed, " +
      "bounced, complained, manual, fennec), how it got there, its note and since when. Search by address, narrow by reason, " +
      "and page with next_cursor. total and by_reason count the whole list.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Part of an address" },
        reason: { type: "string", enum: [...SUPPRESSION_REASONS], description: "Only this reason" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Addresses per page, default 50" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    if (args.reason !== undefined && !(SUPPRESSION_REASONS as readonly unknown[]).includes(args.reason)) return refuse(`reason must be one of ${SUPPRESSION_REASONS.join(", ")}.`);
    const raw = strArg(args.cursor);
    const after = raw ? cursorOf(raw) : null;
    if (raw && !after) return refuse("That cursor is not one this list gave: start again without it.");
    const db = getDb();
    const limit = typeof args.limit === "number" ? Math.min(200, Math.max(1, Math.trunc(args.limit))) : 50;
    const [list, counts] = await Promise.all([listSuppressions(db, { q: strArg(args.query), reason: args.reason as SuppressionReason | undefined, after, limit }), suppressionCounts(db)]);
    return withUntrustedNote(
      answer({
        total: counts.total,
        by_reason: counts.byReason,
        next_cursor: list.next ? `${list.next.at}|${list.next.email}` : null,
        addresses: list.rows.map((r) => ({
          email: r.email,
          reason: r.reason,
          reason_words: REASON_COPY[r.reason],
          source: r.source,
          note: r.note,
          added_by: r.byName,
          since: r.createdAt.toISOString(),
          // Taken off here, and Fennec still holds it.
          ...(r.lift.words ? { fennec_holds: r.lift.words } : {}),
        })),
      }),
    );
  },
};

const suppressEmail: Tool = {
  def: {
    name: "suppress_email",
    title: "Never mail an address",
    description:
      "Put an address on the do-not-mail list, as the Do not mail page's form does: it is never mailed from now on, on any " +
      "topic, whatever its subscriptions say. Anyone may. An address on the list already keeps its reason. Returns { email, added, reason }.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "The address" },
        note: { type: "string", maxLength: LIMITS.note, description: "Why, kept beside it" },
      },
      required: ["email"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await addSuppression(getDb(), ctx.user, { email: strArg(args.email), note: typeof args.note === "string" ? args.note : null });
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const unsuppressEmail: Tool = {
  def: {
    name: "unsuppress_email",
    title: "Take an address off the do-not-mail list",
    description:
      "Take an address off the do-not-mail list, as the Do not mail page's Take off the list does, for a person who can manage " +
      "the app: it may be mailed again on the topics it is subscribed to, and added to outreach again. An agent acting on its own does not open it to outreach, and can never lift a bounce or a spam " +
      "complaint: a person does. While assistants wait for a person, a live journey that it now comes to enter holds it for a " +
      "person (Waiting for you). Linked to Fennec, Fennec is asked to take back the unsubscribe it was told of; while Fennec " +
      "still holds one the address is not mailed, and held says so. Returns { email, removed, held }.",
    inputSchema: { type: "object", properties: { email: { type: "string", description: "An address from list_suppressions" }, ...confirmProp("email") }, required: ["email", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "email" },
  },
  handler: async (ctx, args) => {
    const done = await removeSuppression(getDb(), ctx.user, strArg(args.email), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...done, ...(done.removed ? {} : { note: "That address is not on the list." }) });
  },
};

export const doNotMailTools: readonly Tool[] = [listSuppressionsTool, suppressEmail, unsuppressEmail];
