import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { withCommandTx } from "@/lib/db/tx";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { PREFERENCE_FAMILIES } from "./keys";
import { listPreferences, setPreference } from "./store";
import { presenceChoiceChanged } from "@/lib/live/runtime";

/** The credential holder's OWN preferences only, and only a person keeps them (an agent's key is refused). */
const FAMILIES = Object.keys(PREFERENCE_FAMILIES).join(", ");
export const SetPreferenceInput = z.object({
  key: z.string().min(1).max(320).describe(`The preference: ${FAMILIES}; board ones are family:<board>:<view> (e.g. collapsed:jobs:main).`),
  value: z.unknown().describe("Its new value (as get_preferences shows them), or null to forget it."),
}).strict();

export async function getPreferencesOp(actor: Actor, _raw: unknown) {
  return apiRead(async (tx) => ({ preferences: await listPreferences(tx, actor) }));
}

export async function setPreferenceOp(actor: Actor, raw: unknown) {
  const r = SetPreferenceInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  await withCommandTx((tx) => setPreference(tx, actor, r.data.key, r.data.value ?? null));
  if (r.data.key === "presence") await presenceChoiceChanged(actor.principal.id);
  return { key: r.data.key, saved: true };
}

export const PREFERENCE_TOOLS: WorkToolset = [
  tool({
    name: "get_preferences", title: "Get my preferences", scope: "read",
    description: "Your own preferences in this workspace: favourite boards (keys), collapsed groups, folded kanban columns and column widths per board view, how Home groups your work, which notices reach your inbox and email digest, and whether others are shown that you're on a board or record (presence).",
  }, z.object({}).strict(), getPreferencesOp),
  tool({
    name: "set_preference", title: "Set one of my preferences", scope: "readwrite", idempotent: true,
    description: `Sets one of your own preferences (never anyone else's): ${FAMILIES}. Notifications: {"kinds":{"mention":{"inbox":true,"email":false}},"follow":{"created":true}}. Presence: {"share":false} stops others seeing that you're here. A value of null forgets it.`,
  }, SetPreferenceInput, setPreferenceOp),
];
