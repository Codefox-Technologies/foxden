import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { makeLeadFromItem, noteItemOnContact } from "@/lib/listening/fennec";
import { FENNEC_REFUSE, OWN_LINE_MAX } from "@/lib/listening/fennec-words";
import { answer, OUTWARD, refuse, type Tool } from "./kit";

/** Both reach Fennec and send nothing out of the company (OUTWARD). */

const ITEM_ID = { type: "string", description: "The item's id (mnt_...), from list_inbox or list_mentions" } as const;

const makeLeadTool: Tool = {
  def: {
    name: "make_lead_from_item",
    title: "Make a mention in the inbox a lead in Fennec",
    description:
      "Make an inbound lead in Fennec from a mention: what they wrote, their public name, handle and profile, and the links to it and to the item. " +
      "For LinkedIn's comments, Reddit and a provider that keeps less, only the two links go, never the words or the author: give name then. " +
      "Owned in Fennec by the person this call acts as (an agent's lead has no owner, so Fennec's routing places it), with the lead source Settings, Listening names (get_listening_settings). Use it for someone who asked for " +
      "something (a price, a demo, help), not to file everyone who mentions the company. Asked again for the same item, it answers the same lead. " +
      `${HEAD.name} never guesses an email address: give one only if they gave it. Returns the lead's id, its address in Fennec, whether this call made it, and joined: true when a given email address already had an open lead there and the mention joined it. ` +
      `Only while ${HEAD.name} is linked to Fennec.`,
    inputSchema: {
      type: "object",
      properties: {
        item_id: ITEM_ID,
        name: { type: "string", description: "Optional: the lead's name; the author's public name when left out (needed for LinkedIn's comments, Reddit and a provider that keeps less)" },
        company: { type: "string", description: "Optional: their company, if known" },
        email: { type: "string", description: "Optional: an email address they gave" },
        note: { type: "string", description: `Optional: a line of your own, put first in the lead's message (at most ${OWN_LINE_MAX} characters)` },
      },
      required: ["item_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await makeLeadFromItem(getDb(), ctx.user, strArg(args.item_id), { name: args.name, company: args.company, email: args.email, note: args.note }, new Date(), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ item_id: strArg(args.item_id), lead_id: done.leadId, url: done.url, created: done.created, joined: done.joined });
  },
};

const noteTool: Tool = {
  def: {
    name: "note_item_on_contact",
    title: "Note an inbox item on a contact in Fennec",
    description:
      `Add a note to a contact ${HEAD.name} mirrors from Fennec (list_contacts with origin fennec gives contact_id; Fennec's own contact id is taken too): ` +
      "what was written, the link to it and who noted it, with an optional line of your own first. Once per item and contact: asked again, it answers the " +
      `same note. Returns the note's id in Fennec, the contact and whether this call made it. Only while ${HEAD.name} is linked to Fennec.`,
    inputSchema: {
      type: "object",
      properties: {
        item_id: ITEM_ID,
        contact_id: { type: "string", description: "The contact's id, from list_contacts (origin fennec)" },
        note: { type: "string", description: `Optional: a line of your own, put first in the note (at most ${OWN_LINE_MAX} characters)` },
      },
      required: ["item_id", "contact_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await noteItemOnContact(getDb(), ctx.user, strArg(args.item_id), args.contact_id, args.note);
    if (isRefused(done)) return refuse(done.error === FENNEC_REFUSE.contact ? FENNEC_REFUSE.contactTool : done.error);
    return answer({ item_id: strArg(args.item_id), activity_id: done.activityId, fennec_contact_id: done.contactId, contact: done.name, url: done.url, created: done.created });
  },
};

export const fennecTools: readonly Tool[] = [makeLeadTool, noteTool];
