import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { addOutreachDomain, checkOutreachDomain, listOutreachDomains, removeOutreachDomain, type OutreachDomainView } from "@/lib/outbound/domains";
import { listOutreachMailboxes, mailboxDays, outreachMailboxOf, pauseMailbox, removeMailbox, resumeMailbox, setMailboxLimits, type MailboxView } from "@/lib/outbound/mailboxes";
import { MAILBOX_REFUSE } from "@/lib/outbound/mail-words";
import { getOutreachSettings, setOutreachSettings } from "@/lib/outbound/settings";
import { BATCH_MAX, draftFirstLines, LINE_MAX } from "@/lib/outbound/ai/lines";
import { suggestOutreachReply } from "@/lib/outbound/ai/reply";
import { sequenceResults } from "@/lib/outbound/results";
import { answer, ADD, CHANGE, confirmProp, DESTROY, managersOnly, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * No tool connects a mailbox (a consent page or a password), raises a limit, resumes one while the hold is on, or
 * loosens a setting.
 */

const DOMAIN_ID = { type: "string", description: "A domain_id from list_outreach_domains" } as const;
const MAILBOX_ID = { type: "string", description: "A mailbox_id from list_outreach_mailboxes" } as const;
const CHECK = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const recordOut = (r: { state: string; sentence: string; add?: Array<{ type: string; name: string; value: string | null }> | null }) => ({
  state: r.state,
  sentence: r.sentence,
  ...(r.add && r.add.length > 0 ? { to_add: r.add } : {}),
});

/** Never a raw DNS answer. */
export function domainOut(d: OutreachDomainView) {
  const c = d.checks;
  return {
    domain_id: d.id,
    domain: d.domain,
    status: d.status,
    dkim_selector: d.dkimSelector,
    mailboxes: d.mailboxes,
    checked_at: d.checkedAt?.toISOString() ?? null,
    checks: c
      ? {
          mx: recordOut(c.mx),
          spf: recordOut(c.spf),
          dkim: recordOut(c.dkim),
          dmarc: recordOut(c.dmarc),
          web: { state: c.web.state, sentence: c.web.sentence },
          note: c.note,
        }
      : null,
  };
}

/** Never its sealed connection. */
export function mailboxOut(m: MailboxView) {
  return {
    mailbox_id: m.id,
    address: m.address,
    domain: m.domain,
    owner: m.ownerName,
    provider: m.provider,
    state: m.state,
    paused_reason: m.pausedReason,
    paused_words: m.pausedWords,
    signature: m.signature,
    own_ceiling: m.ceiling,
    ceiling: m.ceilingNow,
    ramp: m.rampWords,
    today: m.today,
    ramp_started_on: m.rampStartedOn,
    weeks_put_back: m.rampWeeksBack,
    last_read_at: m.syncedAt?.toISOString() ?? null,
    read_error: m.syncError,
  };
}

const listOutreachDomainsTool: Tool = {
  def: {
    name: "list_outreach_domains",
    title: "List the outreach domains",
    description:
      `The domains bought for cold outreach, as Settings, Outreach shows them: each with its checks (MX, SPF, DKIM, DMARC, and whether its web address forwards to the company's site as advice), the records still to add, and how many mailboxes are on it. ` +
      `A cold email domain is never the company's own domain: add_outreach_domain refuses those. Changes nothing.`,
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ domains: (await listOutreachDomains(getDb())).map(domainOut) }),
};

const listOutreachMailboxesTool: Tool = {
  def: {
    name: "list_outreach_mailboxes",
    title: "List the outreach mailboxes",
    description:
      "The members' cold email mailboxes, as Settings, Outreach shows them: each with its address, its owner, its provider (google, microsoft, smtp, practice), its state, today's sends against its cap, its ramp (\"Week 2: 15 a day, rising by 5 a week to 40\") and when it last read its mail. A paused mailbox says why. Never a password or token. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ mailboxes: (await listOutreachMailboxes(getDb())).map(mailboxOut) }),
};

const getOutreachMailboxTool: Tool = {
  def: {
    name: "get_outreach_mailbox",
    title: "Get an outreach mailbox",
    description:
      "One cold email mailbox as list_outreach_mailboxes gives it, with its sending health for the last 30 days: sends, bounces, blocks and replies per day, its cap, its connection (when it last read, any read error), and its signature. Its owner or a person who can manage changes the signature and its own ceiling with set_outreach_mailbox. Changes nothing.",
    inputSchema: { type: "object", properties: { mailbox_id: MAILBOX_ID }, required: ["mailbox_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.mailbox_id);
    const m = await outreachMailboxOf(getDb(), id);
    if (!m) return refuse(MAILBOX_REFUSE.notFound);
    const days = await mailboxDays(getDb(), id);
    return answer({
      ...mailboxOut(m),
      days: days.map((d) => ({ day: d.day, cap: d.cap, sent: d.sent, conversation: d.conversation, bounced: d.bounced, blocked: d.blocked, replied: d.replied })),
    });
  },
};

const getOutreachHealthTool: Tool = {
  def: {
    name: "get_outreach_health",
    title: "Get outreach's sending health",
    description:
      `How every cold email mailbox is keeping its limits, as a sequence's sending health shows it: today's sends against each cap (a mailbox never passes its daily limit), bounces, blocks and replies over the last 30 days, and each paused mailbox with its reason. With the workspace's pace (the ramp and the ceiling, the gap and the window) from get_outreach_settings. Changes nothing.`,
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const db = getDb();
    const mailboxes = await listOutreachMailboxes(db);
    const health = await Promise.all(
      mailboxes.map(async (m) => {
        const days = await mailboxDays(db, m.id);
        const sum = (what: "sent" | "bounced" | "blocked" | "replied" | "conversation") => days.reduce((n, d) => n + d[what], 0);
        return {
          mailbox_id: m.id,
          address: m.address,
          state: m.state,
          paused_reason: m.pausedReason,
          paused_words: m.pausedWords,
          today: m.today,
          ramp: m.rampWords,
          last_30_days: { sent: sum("sent"), conversation: sum("conversation"), bounced: sum("bounced"), blocked: sum("blocked"), replied: sum("replied") },
        };
      }),
    );
    const s = await getOutreachSettings(db);
    return answer({
      mailboxes: health,
      pace: { ramp_start: s.rampStart, ramp_step: s.rampStep, ceiling: s.ceiling, gap_seconds: [s.gapMinSeconds, s.gapMaxSeconds], window: s.window },
    });
  },
};

const addOutreachDomainTool: Tool = {
  def: {
    name: "add_outreach_domain",
    title: "Add an outreach domain",
    description:
      `Add a domain the company bought for cold outreach, and check it at once (its MX, SPF, DKIM and DMARC records, and whether its web address forwards to the company's site as advice), as Add a domain does on Settings, Outreach. Refused for the company's own domain, a domain its newsletters or ${HEAD.name}'s notices already send from, and Microsoft's starter domains: cold mail from any of those puts everyday mail at risk. Sending nothing, it may be asked by a person who can manage ${HEAD.name} or their assistant.`,
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string", description: "The domain bought for outreach, such as yourcompany-mail.com" },
        dkim_selector: { type: "string", description: "The selector its mail is signed with, when it is not Google's or Microsoft's (check_outreach_domain tries those)" },
      },
      required: ["domain"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await addOutreachDomain(getDb(), ctx.user, { domain: args.domain, dkimSelector: args.dkim_selector });
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const checkOutreachDomainTool: Tool = {
  def: {
    name: "check_outreach_domain",
    title: "Check an outreach domain again",
    description:
      "Check an outreach domain's records again now, as Check again does on Settings, Outreach: MX (replies must arrive), SPF, DKIM and DMARC, and whether its web address forwards to the company's site (advice, never part of passing). Reads DNS only; sends nothing. A check that could not be made changes nothing. Anyone who can use the tool may check; a person who can manage may also name the selector its mail is signed with.",
    inputSchema: {
      type: "object",
      properties: {
        domain_id: DOMAIN_ID,
        dkim_selector: { type: "string", description: "The selector its mail is signed with, such as google or selector1; blank to try the known ones" },
      },
      required: ["domain_id"],
    },
    annotations: CHECK,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.domain_id);
    const done = await checkOutreachDomain(getDb(), ctx.user, id, args.dkim_selector !== undefined ? { dkimSelector: args.dkim_selector } : {});
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const removeOutreachDomainTool: Tool = {
  def: {
    name: "remove_outreach_domain",
    title: "Remove an outreach domain",
    description:
      "Take an outreach domain off, as Remove does on Settings, Outreach: refused while a mailbox is still on it (remove them first). What it sent keeps its name. Irreversible: confirm with the domain_id.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID, ...confirmProp("domain_id") }, required: ["domain_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "domain_id" },
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const id = strArg(args.domain_id);
    const done = await removeOutreachDomain(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ domain_id: id, removed: done.removed });
  },
};

const setOutreachMailboxTool: Tool = {
  def: {
    name: "set_outreach_mailbox",
    title: "Change an outreach mailbox's signature or ceiling",
    description:
      "Change a cold email mailbox's signature, or its own daily ceiling (blank for the workspace's), as its owner or a person who can manage does on its page. A ceiling may only come down here: raise a limit on the mailbox's page. Its signature is the plain text under every message it sends.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox_id: MAILBOX_ID,
        signature: { type: "string", description: "The plain text signature under every message this mailbox sends, at most 600 characters" },
        ceiling: { type: "integer", minimum: 1, maximum: 100, description: "This mailbox's own daily ceiling, 1 to 100; blank (null) for the workspace's. A tool may only lower it" },
      },
      required: ["mailbox_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.mailbox_id);
    const done = await setMailboxLimits(getDb(), ctx.user, id, { signature: args.signature, ceiling: args.ceiling }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(mailboxOut(done));
  },
};

const pauseOutreachMailboxTool: Tool = {
  def: {
    name: "pause_outreach_mailbox",
    title: "Pause an outreach mailbox",
    description:
      "Pause a cold email mailbox now: it sends and reads nothing until a person who can manage resumes it on its page. Anyone may ask; stopping is never held. Pausing one already paused changes nothing. Its people's next steps wait for another mailbox.",
    inputSchema: {
      type: "object",
      properties: { mailbox_id: MAILBOX_ID, note: { type: "string", description: "Why it was paused, kept with the change" } },
      required: ["mailbox_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.mailbox_id);
    const done = await pauseMailbox(getDb(), ctx.user, id, typeof args.note === "string" ? args.note : null);
    if (isRefused(done)) return refuse(done.error);
    return answer(mailboxOut(done));
  },
};

const resumeOutreachMailboxTool: Tool = {
  def: {
    name: "resume_outreach_mailbox",
    title: "Resume an outreach mailbox",
    description:
      "Resume a paused cold email mailbox. While the hold is on this waits for a person who can manage, on the mailbox's page: a tool cannot put mail back out. Nothing else changes.",
    inputSchema: { type: "object", properties: { mailbox_id: MAILBOX_ID }, required: ["mailbox_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const id = strArg(args.mailbox_id);
    const done = await resumeMailbox(getDb(), ctx.user, id, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(mailboxOut(done));
  },
};

const removeOutreachMailboxTool: Tool = {
  def: {
    name: "remove_outreach_mailbox",
    title: "Remove an outreach mailbox",
    description:
      "Take a cold email mailbox off: its password and tokens are deleted, it sends and reads nothing more, and the answer says how many people were waiting on it and what to do for them (choose another mailbox, or stop them). Irreversible: confirm with the mailbox_id.",
    inputSchema: { type: "object", properties: { mailbox_id: MAILBOX_ID, ...confirmProp("mailbox_id") }, required: ["mailbox_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "mailbox_id" },
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const id = strArg(args.mailbox_id);
    const done = await removeMailbox(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ mailbox_id: id, removed: done.removed, waiting: done.waiting, what_next: done.words });
  },
};

/** Never a sealed key. */
function settingsOut(s: Awaited<ReturnType<typeof getOutreachSettings>>) {
  return {
    ramp_start: s.rampStart,
    ramp_step: s.rampStep,
    ceiling: s.ceiling,
    gap_min_seconds: s.gapMinSeconds,
    gap_max_seconds: s.gapMaxSeconds,
    window: s.window,
    bounce_pause: s.bouncePause,
    reply_keep_days: s.replyKeepDays,
    company_reply: s.companyReply,
    one_at_a_time: s.oneAtATime,
    stop_words: s.stopWords,
    source_words: s.sourceWords,
    privacy_url: s.privacyUrl,
    ai_sort: s.aiSort,
    wait_for_support: s.waitForSupport,
    deal_stages: s.dealStages,
    extra_throwaway: s.extraThrowaway,
  };
}

const getOutreachSettingsTool: Tool = {
  def: {
    name: "get_outreach_settings",
    title: "Get the outreach settings",
    description:
      `The workspace's outreach settings, as Settings, Outreach shows them: the ramp and the ceiling, the gap between two sends from one mailbox, the sending window, the bounce pause, what a reply from a colleague does and how long reply text is kept, the stop words, the source lines and the privacy notice, AI sorting of replies, whether an email waits while support is talking to the person in Culpeo, and the extra throwaway domains. These thresholds are ${HEAD.name}'s own: no mail provider publishes one. Changes nothing.`,
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer(settingsOut(await getOutreachSettings(getDb()))),
};

const SETTING_ARGS = {
  ramp_start: { type: "integer", minimum: 1, maximum: 100, description: "A mailbox's first week's daily limit" },
  ramp_step: { type: "integer", minimum: 0, maximum: 50, description: "How much the daily limit rises each week" },
  ceiling: { type: "integer", minimum: 1, maximum: 100, description: "The most any mailbox sends in a day" },
  gap_min_seconds: { type: "integer", minimum: 30, maximum: 3600, description: "The shortest gap between two sends from one mailbox, in seconds" },
  gap_max_seconds: { type: "integer", minimum: 30, maximum: 7200, description: "The longest gap between two sends from one mailbox, in seconds" },
  window: { type: "object", description: 'The sending window: { days: ["mon", ...], from: "08:00", to: "17:30" }' },
  bounce_pause: { type: "object", description: "The bounce pause: { of_last, hard, per_day }. A mailbox pauses on that many hard bounces in its last N sends, or in a day" },
  reply_keep_days: { type: "integer", minimum: 30, maximum: 730, description: "Clear reply text after this many days; null keeps it with the contact" },
  company_reply: { type: "string", enum: ["stop_others", "ask", "nothing"], description: "What a reply from someone at the person's company does to the others there" },
  one_at_a_time: { type: "boolean", description: "A person is in at most one live sequence at a time" },
  stop_words: { type: "array", items: { type: "string" }, description: "Words and phrases that mean stop; a reply holding one stops the person. A tool may add, never remove" },
  source_words: { type: "object", description: 'What "where we found you" says, per source (fennec, lusha, listening, ...): one sentence each' },
  privacy_url: { type: "string", description: "The privacy notice's address, carried where a rule asks for it" },
  ai_sort: { type: "boolean", description: "The studio labels human replies while AI is set up; one it reads as a clear no stops all email to that person" },
  wait_for_support: { type: "boolean", description: "A person's next email waits while support has an open conversation with them in Culpeo (only while Culpeo is linked). A tool may turn it on, never off" },
  deal_stages: { type: "array", items: { type: "string" }, description: "Fennec's stage ids that mean a person is in conversation" },
  extra_throwaway: { type: "array", items: { type: "string" }, description: "Domains the company adds to the throwaway list" },
} as const;

const setOutreachSettingsTool: Tool = {
  def: {
    name: "set_outreach_settings",
    title: "Change the outreach settings",
    description:
      `Change the workspace's outreach settings, as Settings, Outreach does. Through a tool, only what tightens: a lower ramp or ceiling, longer gaps, a narrower window, a stricter bounce pause, more stop words, sorting off, waiting for support on, a keeping period set or shortened. A change that allows more, or mixes the two, is a person's on screen: "Loosen a setting on Settings, Outreach." Send only the parts that change.`,
    inputSchema: { type: "object", properties: { ...SETTING_ARGS } },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(SETTING_ARGS)) if (args[key] !== undefined) patch[key] = args[key];
    const done = await setOutreachSettings(getDb(), ctx.user, patch, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer(settingsOut(done));
  },
};

const draftOutreachLinesTool: Tool = {
  def: {
    name: "draft_outreach_lines",
    title: "Draft first lines for outreach emails",
    description:
      `Drafts one opening sentence per person (at most ${BATCH_MAX} people, at most ${LINE_MAX} characters each) for a sequence's first email, from the person's name and company, their reason's words and the email, through ${HEAD.name}'s studio as you (each person is one AI ask under your limit). A line with a link, a figure or a name it was not given, a merge field, or a claimed earlier conversation with someone written to cold is refused for that person alone. Keeps nothing and sends nothing: put the lines you keep on the people you add. request_id: the same one again counts nothing twice.`,
    inputSchema: {
      type: "object",
      properties: {
        sequence_id: { type: "string", description: "A sequence_id from list_sequences" },
        people: {
          type: "array",
          description: "The people to draft for: each a contact_id, and the reason_id of the reason to write from where there is one",
          minItems: 1,
          maxItems: BATCH_MAX,
          items: { type: "object", properties: { contact_id: { type: "string", description: "A person's contact_id" }, reason_id: { type: "string", description: "A reason_id of theirs" } }, required: ["contact_id"], additionalProperties: false },
        },
        request_id: { type: "string", minLength: 8, maxLength: 64, description: "Your own id for this ask (8 to 64 letters, digits, - or _)" },
      },
      required: ["sequence_id", "people"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const people = Array.isArray(args.people) ? (args.people as Array<{ contact_id?: unknown; reason_id?: unknown }>).map((p) => ({ contactId: strArg(p.contact_id), reasonId: typeof p.reason_id === "string" ? p.reason_id : null })) : [];
    const done = await draftFirstLines(getDb(), ctx.user, { sequenceId: strArg(args.sequence_id), people, requestId: typeof args.request_id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(args.request_id) ? args.request_id : null });
    if (isRefused(done)) return refuse(done.error);
    return answer({ lines: done.map((l) => ({ contact_id: l.contactId, line: l.line, refused: l.error })) });
  },
};

const suggestOutreachReplyTool: Tool = {
  def: {
    name: "suggest_outreach_reply",
    title: "Suggest an answer to an outreach reply",
    description:
      `Drafts an answer to a reply an outreach mailbox received, in the mailbox owner's voice and from the thread, through ${HEAD.name}'s studio as you (the owner or a person who can manage). It is kept as the reply's draft: nothing is sent. Sending it is a person's, and a tool's send waits for a person while the hold is on.`,
    inputSchema: { type: "object", properties: { message_id: { type: "string", description: "An outreach reply's message_id from the Inbox's outreach queue" } }, required: ["message_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await suggestOutreachReply(getDb(), ctx.user, strArg(args.message_id), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ message_id: done.messageId, draft: done.text, sent: false });
  },
};

const getSequenceResultsTool: Tool = {
  def: {
    name: "get_sequence_results",
    title: "Get what a sequence brought",
    description:
      "What one outreach sequence brought, as its page shows it: people enrolled and reached, human replies, replies labelled interested, hard bounces, meetings booked, deals opened in Fennec within 60 days of a person's first step, calls made from its call steps with their talk time, and people stopped by reason; per step and per version to try, the same, with opens and clicks (a mail scanner's clicks apart) only for tracked steps (null means not tracked); and per mailbox its sends, replies, bounces and blocks; WhatsApp messages sent, delivered and read (read only where the person's WhatsApp sends receipts, null when none came). Changes nothing.",
    inputSchema: { type: "object", properties: { sequence_id: { type: "string", description: "A sequence_id from list_sequences" } }, required: ["sequence_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const r = await sequenceResults(getDb(), strArg(args.sequence_id));
    return answer({
      sequence_id: r.sequenceId,
      enrolled: r.enrolled,
      reached: r.reached,
      replied: r.replied,
      interested: r.interested,
      bounced: r.bounced,
      booked: r.booked,
      // `booked` is their sum, each person's meeting once. `cancelled_in_arctic` is not in `booked`.
      meetings_from: { arctic: r.meetings.arctic, on_a_call: r.meetings.call, on_a_call_and_booked: r.meetings.callAndBooking, recorded: r.meetings.recorded, cancelled_in_arctic: r.meetings.cancelled },
      deals_opened: r.deals,
      // Talk time in seconds; `timed` counts those whose length Cape told.
      calls: { made: r.calls.made, timed: r.calls.timed, talk_seconds: r.calls.talkSec },
      stopped: r.stopped,
      steps: r.steps.map((s) => ({ step_id: s.stepId, variant: s.variant, reached: s.reached, replied: s.replied, interested: s.interested, bounced: s.bounced, opened: s.opened, clicked: s.clicked, scanner_clicks: s.scannerClicks })),
      mailboxes: r.mailboxes.map((m) => ({ mailbox_id: m.mailboxId, address: m.address, sent: m.sent, replied: m.replied, bounced: m.bounced, blocked: m.blocked })),
      // Read is null until a receipt came, never a "not read" count.
      whatsapp: { sent: r.whatsapp.sent, delivered: r.whatsapp.delivered, read: r.whatsapp.read || null },
    });
  },
};

export const outboundMailTools: readonly Tool[] = [
  listOutreachDomainsTool,
  listOutreachMailboxesTool,
  getOutreachMailboxTool,
  getOutreachHealthTool,
  addOutreachDomainTool,
  checkOutreachDomainTool,
  removeOutreachDomainTool,
  setOutreachMailboxTool,
  pauseOutreachMailboxTool,
  resumeOutreachMailboxTool,
  removeOutreachMailboxTool,
  getOutreachSettingsTool,
  setOutreachSettingsTool,
  draftOutreachLinesTool,
  suggestOutreachReplyTool,
  getSequenceResultsTool,
];
