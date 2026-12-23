import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { OWN_LINE_MAX } from "@/lib/listening/fennec-words";
import { handToSupport } from "@/lib/listening/support";
import { answer, OUTWARD, refuse, type Tool } from "./kit";

/** It reaches Culpeo and sends nothing out of the company (OUTWARD): the reply to the person is written there. */
const handToSupportTool: Tool = {
  def: {
    name: "hand_to_support",
    title: "Hand a mention in the inbox to support in Culpeo",
    description:
      "Open a conversation in Culpeo (support) from a mention: what they wrote, their public name and handle, the links to it and to the item, and who handed it over. " +
      "For LinkedIn's comments, Reddit and a provider that keeps less, only the two links go, never the words or the author: give name then. " +
      "Use it for someone who needs help (a fault, an order, an account), not for a sales question (make_lead_from_item is for that). " +
      `Nothing is sent to the person: the support team answers in Culpeo, and their reply reaches the person by email only when email is given. ${HEAD.name} never guesses an email address: give one only if they gave it. ` +
      "Asked again for the same item, it answers the same conversation. Returns the conversation's id, its address in Culpeo, the inbox it is in and whether this call opened it; " +
      `get_inbox_item shows it as support from then on. Only while ${HEAD.name} is linked to Culpeo.`,
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string", description: "The item's id (mnt_...), from list_inbox or list_mentions" },
        name: { type: "string", description: "Optional: the person's name; the author's public name when left out (needed for LinkedIn's comments, Reddit and a provider that keeps less)" },
        email: { type: "string", description: "Optional: an email address they gave, so support's reply can reach them" },
        note: { type: "string", description: `Optional: a line of your own, which support reads first (at most ${OWN_LINE_MAX} characters)` },
      },
      required: ["item_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await handToSupport(getDb(), ctx.user, strArg(args.item_id), { name: args.name, email: args.email, note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ item_id: strArg(args.item_id), conversation_id: done.conversationId, url: done.url, inbox: done.inbox, created: done.created });
  },
};

export const supportTools: readonly Tool[] = [handToSupportTool];
