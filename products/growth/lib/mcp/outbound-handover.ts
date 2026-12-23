import { isRefused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { TROUBLE_COPY } from "@/lib/fennec/words";
import { readHandover, startHandover } from "@/lib/outbound/handover";
import { HANDOVER_COPY } from "@/lib/outbound/words";
import { answer, confirmProp, DESTROY, MANAGE_SEE_REFUSAL, READ, refuse, type Tool } from "./kit";

/**
 * It sends nothing (each sequence arrives as a draft, its people waiting), so it is not held; it cannot be undone, so
 * it takes `confirm`.
 */

const getSequenceHandoverTool: Tool = {
  def: {
    name: "get_sequence_handover",
    title: "Read Fennec's sequences, before and after the hand-over",
    description:
      "Fennec's email sequences as Outreach shows them: whether they were handed to this app (and when), each " +
      "sequence with its steps (the template's subject and words, the business days it waits) and how many people are in " +
      "it, and the drafts made from them here with their state. While not handed over, start_sequence_handover moves them.",
    inputSchema: { type: "object", properties: {} },
    annotations: { ...READ, openWorldHint: true },
  },
  handler: async (ctx) => {
    if (ctx.user.kind !== "agent" && !canManage(ctx.user)) return refuse(MANAGE_SEE_REFUSAL);
    const view = await readHandover(getDb(), ctx.user);
    if (!view.fennec.ok) return refuse(view.fennec.why === "off" ? HANDOVER_COPY.notLinked : TROUBLE_COPY[view.fennec.why]);
    return answer({
      handed_at: view.fennec.data.handedAt,
      running: view.running,
      sequences: view.fennec.data.sequences.map((s) => ({
        fennec_id: s.id,
        name: s.name,
        active: s.isActive,
        people: s.enrolments.length,
        steps: s.steps.map((st) => ({ after_business_days: st.delayBusinessDays, subject: st.subject, body: st.body })),
      })),
      drafts: view.made.map((m) => ({ sequence_id: m.id, name: m.name, state: m.state, fennec_id: m.fennecSequenceId })),
    });
  },
};

const startSequenceHandoverTool: Tool = {
  def: {
    name: "start_sequence_handover",
    title: "Hand Fennec's sequences to this app",
    description:
      "Hand Fennec's email sequences over, once, as a person who can manage the app does on Outreach: each arrives " +
      "as a draft sequence here with its templates as plain text (a Fennec variable with no field here stays as written, " +
      "and the draft's check names it), and each person in it waits at the step they were at, with its date kept, until " +
      "someone starts that draft; nothing is sent by this. Fennec itself sends no sequence step any more, and from then on its rules that " +
      "enrol or stop people ask this app. It cannot be undone: pass scope \"all\" and confirm equal to it. Runs in the " +
      "background; get_sequence_handover shows the drafts. Returns { queued, words }.",
    inputSchema: {
      type: "object",
      properties: { scope: { type: "string", enum: ["all"], description: "Every one of Fennec's sequences: the hand-over is all or nothing" }, ...confirmProp("scope") },
      required: ["scope", "confirm"],
    },
    // Fennec stops sending its sequences, for good.
    annotations: { ...DESTROY, idempotentHint: false, openWorldHint: true },
    confirm: { arg: "scope" },
  },
  handler: async (ctx) => {
    const done = await startHandover(getDb(), ctx.user, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ queued: true, words: HANDOVER_COPY.queued });
  },
};

export const outboundHandoverTools: readonly Tool[] = [getSequenceHandoverTool, startSequenceHandoverTool];
