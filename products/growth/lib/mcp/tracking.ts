import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { getTracking, KEEP_MONTHS, setTracking } from "@/lib/tracking/setting";
import { COUNT_OPENS_COPY, TRACKING_COPY } from "@/lib/tracking/words";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/** Changing it is a manager's. */

function trackingOut(t: { on: boolean; keepMonths: number | null; countOpens: boolean }) {
  return {
    on: t.on,
    keep_months: t.keepMonths,
    keep_until_deleted: t.keepMonths === null,
    count_opens: t.countOpens,
    words: `${t.on ? TRACKING_COPY.on : TRACKING_COPY.off} ${t.on && !t.countOpens ? `${COUNT_OPENS_COPY.off} ` : ""}${TRACKING_COPY.keep(t.keepMonths)}`,
    opens_note: TRACKING_COPY.opensCaveat,
    automatic_clicks_note: TRACKING_COPY.automatic,
    provider_reports_note: TRACKING_COPY.providerReports,
  };
}

const getTrackingTool: Tool = {
  def: {
    name: "get_tracking",
    title: "Get the email open and click tracking setting",
    description:
      "Read whether new campaigns track opens and clicks (\"Track opens and clicks\" on Settings, Sending: on by default), " +
      "whether they count opens at all (count_opens: on by default; off, a tracked email carries no open image and its clicks " +
      "are still counted), and how long each open and click is kept: until deleted by default (keep_months null, keep_until_deleted true), or the " +
      "months a manager set, after which the daily sweep removes it (a campaign's totals stay). Returns { on, keep_months, " +
      "keep_until_deleted, count_opens, words, opens_note, automatic_clicks_note, provider_reports_note }. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer(trackingOut(await getTracking(getDb()))),
};

const setTrackingTool: Tool = {
  def: {
    name: "set_tracking",
    title: "Turn email open and click tracking on or off",
    description:
      "Turn opens and clicks tracking on or off for new campaigns, or change how long each open and click is kept, as " +
      "Settings, Sending's Change tracking does, for a manager. Off: new campaigns carry their links as written and no " +
      "open image; campaigns already sent keep what they were sent with. Keeping is until deleted unless keep_months is " +
      "given; keep_until_deleted: true puts it back. count_opens false stops counting opens and keeps counting clicks. " +
      "While the hold is on, turning it on, keeping longer and turning count_opens back on are a person's; off and shorter are free. " +
      "Only what is given changes. Returns the setting " +
      "with changed.",
    inputSchema: {
      type: "object",
      properties: {
        on: { type: "boolean", description: "true tracks opens and clicks in new campaigns; false does not" },
        count_opens: { type: "boolean", description: "false: new tracked emails carry no open image, and their clicks are still counted; true counts opens again" },
        keep_months: { type: "integer", minimum: KEEP_MONTHS.min, maximum: KEEP_MONTHS.max, description: "Months each open and click is kept, then removed by the daily sweep (by default they are kept until deleted)" },
        keep_until_deleted: { type: "boolean", description: "true keeps every open and click until deleted (the default), with no sweep; to keep for a number of months, give keep_months instead" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    if (args.keep_until_deleted !== undefined && typeof args.keep_until_deleted !== "boolean") return refuse("keep_until_deleted is true or false.");
    if (args.keep_until_deleted === true && args.keep_months !== undefined) return refuse("Give keep_months or keep_until_deleted, not both.");
    if (args.count_opens !== undefined && typeof args.count_opens !== "boolean") return refuse("count_opens is true or false.");
    const done = await setTracking(getDb(), ctx.user, { on: args.on, keepMonths: args.keep_until_deleted === true ? null : args.keep_months, countOpens: args.count_opens }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...trackingOut(done), changed: done.changed });
  },
};

export const trackingTools: readonly Tool[] = [getTrackingTool, setTrackingTool];
