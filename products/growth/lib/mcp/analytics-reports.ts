import { iso } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { archiveReport, createReport, getReport, listReports, maskAddress, pauseReport, removeRecipient, reportAsked, reportSends, reportWaits, updateReport, type ReportView } from "@/lib/results-reports/reports";
import { sendPreview } from "@/lib/results-reports/send";
import { whenWords } from "@/lib/results-reports/schedule";
import { REPORT_SECTIONS, REPORT_WORDS } from "@/lib/results-reports/words";
import { answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";
import { HEAD } from "@/lib/brand/head";

/**
 * A tool's new mail, and a tool's widening of a live one, wait for a person while the hold is on (the live mail keeps
 * sending what was released); pause and archive never wait, and no tool resumes a mail. Outside addresses are masked
 * in every answer; a stop link is never in one.
 */

const out = (v: ReportView) => {
  const r = v.report;
  const asked = reportAsked(r);
  return {
    report_id: r.id,
    name: r.name,
    // On with a tool's change beside it reads as waiting; paused or archived stay what they are.
    state: r.state === "on" && reportWaits(r, v.recipients.some((x) => x.pending)) ? "waiting" : r.state,
    sections: r.sections,
    site_id: r.siteId,
    ...(r.viewId ? { view_id: r.viewId } : {}),
    fold_small: r.foldSmall,
    when: whenWords(r),
    frequency: r.frequency,
    weekday: r.weekday,
    hour: r.hour,
    time_zone: r.timeZone,
    sender_id: r.senderId,
    share_id: r.shareId,
    report_ids: r.reportIds,
    next_at: iso(r.nextAt),
    last_sent_at: iso(r.lastSentAt),
    recipients: v.recipients.map((x) => ({
      recipient_id: x.id,
      kind: x.kind,
      ...(x.kind === "member" ? { user_id: x.userId, name: x.name } : x.kind === "address" ? { address: maskAddress(x.address) } : { destination_id: x.destinationId, name: x.destinationName }),
      ...(x.pending ? { waiting: true } : {}),
    })),
    ...(r.askedChange ? { waiting_change: { sections: asked.sections, site_id: asked.siteId, sender_id: asked.senderId, share_id: asked.shareId, report_ids: asked.reportIds } } : {}),
    ...(r.sentBackNote ? { sent_back_note: r.sentBackNote } : {}),
  };
};

const SHAPE = {
  name: { type: "string", maxLength: 80, description: "Its name, such as Monday numbers" },
  sections: { type: "array", items: { type: "string", enum: [...REPORT_SECTIONS] }, description: `What it holds. revenue only for a person who can manage ${HEAD.name}; outside addresses never get it` },
  site_id: { type: "string", description: "all (the default) or a site_id from list_tracked_sites" },
  fold_small: { type: "boolean", description: "Rows under 5 visitors read 'under 5' (off by default)" },
  frequency: { type: "string", enum: ["weekly", "monthly"], description: "Weekly on a weekday, or monthly on the 1st (weekly by default)" },
  weekday: { type: "integer", minimum: 1, maximum: 7, description: "1 Monday (the default) to 7 Sunday" },
  hour: { type: "integer", minimum: 0, maximum: 23, description: "In the company's business time zone (8 by default)" },
  sender_id: { type: "string", description: "Who it comes from (list_senders); the default sender when empty" },
  share_id: { type: "string", description: "A live shared link (list_results_shares) outside addresses get as their button" },
  members: { type: "array", items: { type: "string" }, description: `People who can use ${HEAD.name}, by user id; on a change, added` },
  addresses: { type: "array", items: { type: "string" }, maxItems: 10, description: "Outside addresses (a manager's only); on a change, added" },
  destination_ids: { type: "array", items: { type: "string" }, description: "Slack or Teams channels (list_destinations); on a change, added" },
  note: { type: "string", maxLength: 500, description: "Why, for the person who releases it" },
  report_ids: {
    type: "array",
    items: { type: "string" },
    maxItems: 10,
    description: "Saved reports (list_reports) it carries as top rows and a CSV link, none that names people; sections may then be empty. A report changed later waits for a person",
  },
} as const;

const view = async (id: string) => (await listReports(getDb(), { archived: true })).find((v) => v.report.id === id) ?? null;

const listResultsReportsTool: Tool = {
  def: {
    name: "list_results_reports",
    title: "List the Results mails",
    description: "Every Results mail that is not archived: what it holds, when it goes, its recipients (outside addresses masked), its state and its next time. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ reports: (await listReports(getDb())).map(out) }),
};

const getResultsReportTool: Tool = {
  def: {
    name: "get_results_report",
    title: "Get a Results mail",
    description: "One Results mail from list_results_reports, with its last ten sends (period, how many went, failed, or not sent with why). Changes nothing.",
    inputSchema: { type: "object", properties: { report_id: { type: "string", description: "The mail, from list_results_reports" } }, required: ["report_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const v = await view(String(args.report_id ?? ""));
    if (!v) return refuse(`There is no Results mail ${String(args.report_id ?? "")}. list_results_reports names each one.`);
    const sends = await reportSends(getDb(), v.report.id);
    return answer({ ...out(v), sends: sends.map((s) => ({ period: s.periodKey, state: s.state, sent: s.recipients, failed: s.failed, posts: s.posts, at: iso(s.at), ...(s.state === "not_sent" ? { why: REPORT_WORDS.notSent } : {}) })) });
  },
};

const createResultsReportTool: Tool = {
  def: {
    name: "create_results_report",
    title: "Set up a Results mail",
    description: `Set up a mail of the website's results on a schedule, to people who can use ${HEAD.name}, outside addresses or channels. While the hold is on it waits for a person before it sends anything.`,
    inputSchema: { type: "object", properties: { ...SHAPE }, required: ["name", "sections"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await createReport(getDb(), ctx.user, args, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(out((await view(done.id))!));
  },
};

const updateResultsReportTool: Tool = {
  def: {
    name: "update_results_report",
    title: "Change a Results mail",
    description:
      "Change a mail from list_results_reports; what you leave out stays, and members, addresses and destination_ids are added. Holding less applies at once; holding more or adding a recipient waits for a person while the hold is on, and the mail keeps sending as it was meanwhile.",
    inputSchema: {
      type: "object",
      properties: {
        report_id: { type: "string", description: "The mail, from list_results_reports" },
        ...SHAPE,
        remove_recipient_ids: { type: "array", items: { type: "string" }, description: "Recipients to take off (recipient_id from get_results_report); never waits" },
      },
      required: ["report_id"],
    },
    annotations: { ...CHANGE, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const id = String(args.report_id ?? "");
    for (const rid of Array.isArray(args.remove_recipient_ids) ? args.remove_recipient_ids.map(String) : []) {
      const gone = await removeRecipient(getDb(), ctx.user, id, rid);
      if (isRefused(gone)) return refuse(gone.error);
    }
    const rest = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "remove_recipient_ids" && k !== "report_id"));
    if (!Object.keys(rest).length) return answer(out((await view(id))!));
    const done = await updateReport(getDb(), ctx.user, id, args, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(out((await view(done.id))!));
  },
};

const pauseResultsReportTool: Tool = {
  def: {
    name: "pause_results_report",
    title: "Pause a Results mail",
    description: "Pause a mail from list_results_reports: it sends nothing until a person resumes it on its page. Never waits; there is no tool to resume.",
    inputSchema: { type: "object", properties: { report_id: { type: "string", description: "The mail, from list_results_reports" } }, required: ["report_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await pauseReport(getDb(), ctx.user, String(args.report_id ?? ""));
    if (isRefused(done)) return refuse(done.error);
    return answer(out((await view(done.id))!));
  },
};

const archiveResultsReportTool: Tool = {
  def: {
    name: "archive_results_report",
    title: "Archive a Results mail",
    description: "Archive a mail from list_results_reports: it sends no more. Never waits.",
    inputSchema: { type: "object", properties: { report_id: { type: "string", description: "The mail, from list_results_reports" } }, required: ["report_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveReport(getDb(), ctx.user, String(args.report_id ?? ""));
    if (isRefused(done)) return refuse(done.error);
    return answer({ report_id: done.id, state: done.state });
  },
};

const sendResultsReportPreviewTool: Tool = {
  def: {
    name: "send_results_report_preview",
    title: "Send a Results mail's preview to yourself",
    description: "Send the next mail of a report from list_results_reports now, to the person you act for alone, never to anyone else. Never waits. Says plainly when nothing could go (no mail service).",
    inputSchema: { type: "object", properties: { report_id: { type: "string", description: "The mail, from list_results_reports" } }, required: ["report_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const r = await getReport(getDb(), String(args.report_id ?? ""));
    if (!r) return refuse(`There is no Results mail ${String(args.report_id ?? "")}. list_results_reports names each one.`);
    const done = await sendPreview(getDb(), ctx.user, r.id);
    if ("error" in done) return refuse(done.error);
    return answer(done);
  },
};

export const analyticsReportTools: readonly Tool[] = [listResultsReportsTool, getResultsReportTool, createResultsReportTool, updateResultsReportTool, pauseResultsReportTool, archiveResultsReportTool, sendResultsReportPreviewTool];
