import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { topicNamesOf } from "@/lib/forms/forms";
import { connectPampasForm, PAMPAS_COPY } from "@/lib/forms/pampas";
import { ADD, answer, refuse, type Tool } from "./kit";

/** The form it makes is then chosen in Pampas, on the Pampas form's Growth destination. */
const connectPampasFormTool: Tool = {
  def: {
    name: "connect_pampas_form",
    title: "Connect a Pampas form",
    description:
      "Make a form that takes its sign-ups from a Pampas form, as Forms' Connect a Pampas form does: it has no page of " +
      "its own; Pampas sends each response here with the words the person agreed to. Name it and choose its topics " +
      "(topic_ids, list_topics); it always confirms each address by email (confirm false is refused). Then, in Pampas, add the " +
      `${HEAD.name} destination to the form and choose this one. Refused while Pampas is not linked.`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 120, description: "Its name, which the Pampas destination's list shows" },
        topic_ids: { type: "array", items: { type: "string" }, maxItems: 20, description: "Every sign-up joins each of these topics; the oldest live topic when left out" },
        confirm: { type: "boolean", description: "Always true: a form fed by Pampas confirms each address by email first (false is refused)" },
      },
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const made = await connectPampasForm(db, ctx.user, { name: args.name, topicIds: args.topic_ids, confirm: args.confirm }, "tool");
    if (isRefused(made)) return refuse(made.error);
    const names = await topicNamesOf(db, made.topicIds);
    return answer({
      form_id: made.id,
      name: made.name,
      key: made.publicKey,
      kind: made.kind,
      topics: made.topicIds.map((id) => ({ topic_id: id, name: names.get(id) ?? null })),
      confirm: made.confirm,
      next: PAMPAS_COPY.finish(made.name),
    });
  },
};

export const pampasTools: readonly Tool[] = [connectPampasFormTool];
