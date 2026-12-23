import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { contactTouches, stopContactVisits, visitsStopped } from "@/lib/revenue/people";
import { touchWords } from "@/lib/revenue/touch-words";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

const CONTACT = { type: "string", description: "A contact_id from list_contacts" } as const;

const getContactTouchesTool: Tool = {
  def: {
    name: "get_contact_touches",
    title: "Get a person's touches",
    description:
      "One person's touches, newest first: each remembered visit to the website (once their browser was remembered and they became known), each " +
      "time they followed an email, and each sign-up, with its time, channel, source, campaign and the thing it names. before (a touch_id) pages back. " +
      "stopped says when they asked for their visits not to be connected. Changes nothing.",
    inputSchema: { type: "object", properties: { contact_id: CONTACT, before: { type: "integer", description: "Optional: the oldest touch_id of the last page" }, limit: { type: "integer", minimum: 1, maximum: 200, description: "Optional: at most this many, 50 by default" } }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.contact_id);
    const [{ touches, more }, stopped] = await Promise.all([contactTouches(getDb(), id, { before: typeof args.before === "number" ? args.before : null, limit: typeof args.limit === "number" ? args.limit : 50 }), visitsStopped(getDb(), id)]);
    return answer({
      contact_id: id,
      stopped: stopped ? { at: stopped.at.toISOString(), how: stopped.how } : null,
      touches: touches.map((t) => ({ touch_id: t.id, at: t.at.toISOString(), kind: t.kind, words: touchWords(t), channel: t.channel, source: t.source, medium: t.medium, campaign: t.campaign, content: t.content, referrer_host: t.referrerHost, thing: t.objectKind ? { kind: t.objectKind, id: t.objectId, name: t.objectName } : null })),
      more,
    });
  },
};

const stopContactVisitsTool: Tool = {
  def: {
    name: "stop_contact_visits",
    title: "Stop connecting a person's visits",
    description:
      "Record, for a manager, that a person asked for their visits to the company's website not to be connected to them " +
      "(for example by email): their remembered browsers, those visits and every touch of theirs are deleted, and no later " +
      "visit joins them. Never held. Only the person undoes it, from their preferences page. Returns { stopped, changed }.",
    inputSchema: { type: "object", properties: { contact_id: CONTACT }, required: ["contact_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await stopContactVisits(getDb(), ctx.user, strArg(args.contact_id), "manager");
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

export const revenuePeopleTools: readonly Tool[] = [getContactTouchesTool, stopContactVisitsTool];
