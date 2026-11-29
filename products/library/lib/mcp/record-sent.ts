/**
 * `record_sent` (0073; lib/history/sent-outside.ts): a person records that a version went outside Library another way
 * (their own mail, a meeting, before Library), as History's "Record as sent" does, so `page_history`'s `sent` and
 * `sent_versions` count it as signed off. With `withdraw`, a mistaken record is withdrawn. An agent identity is refused
 * and not shown the tool (surface.ts PERSON_TOOLS): sent means signed off, and signing off is a person's.
 */
import { getDb } from "@/lib/db/client";
import { liveSend, MAX_SENT_NOTE, PersonsActError, recordSentOutside, withdrawSentOutside } from "@/lib/history/sent-outside";
import { getPage } from "@/lib/pages/queries";
import { NotFoundError } from "@/lib/spaces/access";
import { spaceRightIncludes } from "@codefox/shared/access";
import { int, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, oncePerKey, refuse, str, viewerOf, WRITE, type Tool } from "./answer";

const PERSONS_ACT = () => refuse("forbidden", new PersonsActError().message, {}, { fix: "Ask a person to record it, on the version's row in History.", who: "a-person" });

export const recordSentTool: Tool = {
  def: {
    name: "record_sent",
    title: "Record a version as sent another way",
    description:
      "Records that a version of a page went outside Library another way (from someone's own mail, in a meeting, before Library), as History's \"Record as sent\" does: page_history's sent and sent_versions then count it (via \"outside\"), and sent means signed off. " +
      `A person's act: an agent identity is refused. Needs the edit right on the page. sent_on is the day it went (YYYY-MM-DD, today or before); note says how it went in at most ${MAX_SENT_NOTE} characters, never an address. ` +
      "The same version recorded for the same day again answers the first record (created false). To withdraw a mistaken record, send withdraw true with send_id (its id in page_history's sent).",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page's id." },
        version: { type: "integer", minimum: 1, description: "The version that was sent (page_history's number)." },
        sent_on: { type: "string", description: "The day it went, such as 2026-10-09." },
        note: { type: "string", description: 'How it went, such as "By email, from Bastian". Never an address.' },
        withdraw: { type: "boolean", description: "true to withdraw the recorded send named by send_id." },
        send_id: { type: "string", description: "With withdraw: the recorded send's id (page_history's sent, via \"outside\")." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["page_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.kind === "agent") return PERSONS_ACT();
    if (args.withdraw !== undefined && typeof args.withdraw !== "boolean") return refuse("invalid-argument", "withdraw is true or false.");
    const withdraw = args.withdraw === true;
    const viewer = viewerOf(ctx);
    const person = { ...viewer, kind: ctx.user.kind };
    const page = await getPage(getDb(), viewer, str(args.page_id));
    if (!page) return NOT_FOUND_PAGE();
    if (!spaceRightIncludes(page.space.right, "edit")) return refuse("forbidden", "You can read this page but not record where it went: its space's editors can. A manager of the space can give you the edit right.");
    try {
      if (withdraw) {
        const sendId = str(args.send_id);
        if (!sendId) return refuse("invalid-argument", "Send send_id with withdraw: the recorded send's id, from page_history's sent.");
        let out: { withdrawn: boolean; version: number } | null = null;
        const done = await oncePerKey(viewer, key, page.spaceId, ["record_sent", page.id, "withdraw", sendId], async (tx) => {
          out = await withdrawSentOutside(tx, person, { pageId: page.id, sendId, how: "mcp" });
        });
        if (!done.ok) return KEY_REUSED();
        const result = out as { withdrawn: boolean; version: number } | null;
        return json({ page_id: page.id, send_id: sendId, ...(result ? { version: result.version, withdrawn: result.withdrawn } : {}), replayed: done.replayed });
      }
      if (args.send_id !== undefined) return refuse("invalid-argument", "send_id is for withdraw: leave it out to record a send.");
      const version = int(args.version, "version", { min: 1 });
      if (typeof version === "string") return refuse("invalid-argument", version);
      if (version === undefined) return refuse("invalid-argument", "Send version: the number of the version that was sent, from page_history.");
      const sentOn = str(args.sent_on);
      if (!sentOn) return refuse("invalid-argument", "Send sent_on: the day it went, such as 2026-10-09.");
      if (args.note !== undefined && typeof args.note !== "string") return refuse("invalid-argument", "note is text.");
      let out: Awaited<ReturnType<typeof recordSentOutside>> | null = null;
      const done = await oncePerKey(viewer, key, page.spaceId, ["record_sent", page.id, version, sentOn, args.note ?? null], async (tx) => {
        out = await recordSentOutside(tx, person, { pageId: page.id, version, sentOn, note: args.note as string | undefined, how: "mcp" });
      });
      if (!done.ok) return KEY_REUSED();
      // A replayed key ran nothing: it answers the record as it stands (none, once withdrawn).
      const made = (out as Awaited<ReturnType<typeof recordSentOutside>> | null) ?? (await liveSend(getDb(), viewer.organisationId, page.id, version, sentOn));
      return json({
        page_id: page.id,
        version,
        send: made ? { id: made.id, via: "outside", sent_on: made.sentOn, note: made.note } : null,
        created: Boolean(made && "created" in made && made.created),
        replayed: done.replayed,
      });
    } catch (e) {
      if (e instanceof PersonsActError) return PERSONS_ACT();
      if (e instanceof NotFoundError) return NOT_FOUND_PAGE();
      if (e instanceof Error) return refuse("refused", e.message);
      throw e;
    }
  },
};
