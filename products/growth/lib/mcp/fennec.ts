import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { addPersonToFennec } from "@/lib/fennec/add-person";
import { ADD_PERSON_NOTE_MAX, CROSSES_TO_FENNEC } from "@/lib/fennec/words";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { fennecLinkView, readFennecAgain } from "@/lib/fennec/link";
import { ADD, answer, managersOnly, OUTWARD, READ, refuse, type Tool } from "./kit";

/** The link's state and Read again now are a manager's; adding a person to Fennec is anyone's. */

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const getFennecLink: Tool = {
  def: {
    name: "get_fennec_link",
    title: "Get the link to Fennec, the CRM, and whether its contacts are in step",
    description:
      "Read Settings, Connections, Fennec: whether the app is linked to Fennec (the CRM), and while it is, Fennec's address, " +
      "whether the first full read of Fennec's contacts is done, when a read last went to the end (a campaign goes only " +
      "within a minute of one: fresh says whether it may now), when Fennec last answered, when the daily full read last " +
      "finished, how many contacts come from Fennec (and how many of them are archived), and the last error. Linked, " +
      `Fennec's contacts are mirrored here and managed there. ${CROSSES_TO_FENNEC} For a manager. Changes nothing.`,
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const link = await fennecLinkView(getDb());
    return answer({
      linked: link.linked,
      words: link.words,
      fennec_url: link.fennecUrl,
      first_read_done: link.firstReadDone,
      last_read_to_the_end_at: iso(link.lastRead),
      fresh: link.fresh,
      fennec_last_answered_at: iso(link.lastAnswered),
      last_full_read_at: iso(link.lastFullRead),
      contacts_from_fennec: link.contacts,
      archived: link.archived,
      last_error: link.error,
      last_error_at: iso(link.errorAt),
    });
  },
};

const syncFennecNow: Tool = {
  def: {
    name: "sync_fennec_now",
    title: "Read Fennec again now: pull its latest contacts",
    description:
      "Read Fennec again now, as Read again now on Settings, Connections does: the worker reads the contacts changed " +
      "there, and the unsubscribes, at once instead of at its next turn (every few minutes). get_fennec_link shows the " +
      "result a moment later. For a manager, while the app is linked to Fennec. Returns { queued: true } or { queued: false, alreadyAsked: true } for a repeat in the same minute.",
    inputSchema: { type: "object", properties: {} },
    annotations: ADD,
  },
  handler: async (ctx) => {
    const done = await readFennecAgain(getDb(), ctx.user);
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const addContactToFennec: Tool = {
  def: {
    name: "add_contact_to_fennec",
    title: "Add a contact to Fennec as a lead",
    description:
      "Make a contact held only here (get_contact's managed_in_fennec is false) a lead in Fennec, the CRM, as their page's Add to Fennec does, " +
      "so nobody types them again. Owned there by the person this call acts as (an agent's lead has no owner, so Fennec's routing places it). " +
      "Fennec finds them by their address alone: somebody it has already keeps their record and their lead, and is linked. Someone on the " +
      "do-not-mail list arrives unsubscribed. They need a first name (update_contact). From then on Fennec keeps their name, address and company. " +
      "Returns the lead's id, its address in Fennec and whether this call made it. Only while the app is linked to Fennec.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "The contact's id (con_...), from list_contacts" },
        note: { type: "string", description: `Optional: a line for the lead's message (at most ${ADD_PERSON_NOTE_MAX} characters)` },
      },
      required: ["contact_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await addPersonToFennec(getDb(), ctx.user, strArg(args.contact_id), { note: strArg(args.note) });
    if (isRefused(done)) return refuse(done.error);
    return answer({ contact_id: strArg(args.contact_id), lead_id: done.leadId, url: done.url, created: done.created });
  },
};

export const fennecTools: Tool[] = [getFennecLink, syncFennecNow, addContactToFennec];
