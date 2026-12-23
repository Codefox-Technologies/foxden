import { isRefused } from "@/lib/access/manage";
import { CAP_LIMITS, frequencyCap, heldBack, setFrequencyCap } from "@/lib/campaigns/cap";
import { getDb } from "@/lib/db/client";
import { answer, CHANGE, refuse, type Tool } from "./kit";

/** With what it held back in the last 30 days. */
export async function frequencyCapOut() {
  const db = getDb();
  const [cap, held] = await Promise.all([frequencyCap(db), heldBack(db)]);
  return { on: cap !== null, emails: cap?.emails ?? null, days: cap?.days ?? null, held_30d: { emails: held.emails, people: held.people } };
}

const setFrequencyCapTool: Tool = {
  def: {
    name: "set_frequency_cap",
    title: "Set how often one person hears from you",
    description:
      `Set the frequency cap, as Settings, Sending does, for a person who can manage the app: no more than emails ` +
      `(${CAP_LIMITS.emails.min} to ${CAP_LIMITS.emails.max}) marketing emails to one person in days (${CAP_LIMITS.days.join(", ")}), ` +
      "across campaigns and journeys; or off: true. While it is on, a campaign's email to someone at the cap is not sent to " +
      "them (counted as held back), and a journey's waits until they are under it (at most the cap's days, then it is skipped). " +
      "Test sends and sign-up confirmations never count. A campaign's past_frequency_cap (in its file) or a journey " +
      "email's past_cap lets it go anyway. While the hold is on, turning it off, raising its emails or shortening its days " +
      "is a person's; turning it on or tightening it is free. Returns { on, emails, days, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        emails: { type: "integer", minimum: CAP_LIMITS.emails.min, maximum: CAP_LIMITS.emails.max, description: "At most this many marketing emails to one person" },
        days: { type: "integer", enum: [...CAP_LIMITS.days], description: "In this many days" },
        off: { type: "boolean", description: "true to turn the cap off" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setFrequencyCap(getDb(), ctx.user, { emails: args.emails, days: args.days, off: args.off }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ on: done.cap !== null, emails: done.cap?.emails ?? null, days: done.cap?.days ?? null, changed: done.changed });
  },
};

export const frequencyCapTools: readonly Tool[] = [setFrequencyCapTool];
