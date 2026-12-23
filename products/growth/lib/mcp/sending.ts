import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { BOUNCE_BP, COMPLAINT_BP, SOFT_IN_ROW, PACE, PAUSE_SAMPLE, sendingLimits, setSendingLimits } from "@/lib/campaigns/limits";
import { setDailyLimit } from "@/lib/mail/allowance";
import type { DomainCheck, RecordCheck } from "@/lib/mail/dns";
import { addDomain, checkDomainOnService, checkSendingDomain, listDomains, removeDomain, type DomainRow } from "@/lib/mail/domains";
import { archiveSender, createSender, listSenders, mayCarry, recentTestSends, senderOf, setDefaultSender, updateSender, type SenderRow } from "@/lib/mail/senders";
import { sendingStatus } from "@/lib/mail/status";
import { sendTestEmail } from "@/lib/mail/test-send";
import { CONFIRMATION_LIMIT, DAILY_LIMIT, DOMAIN_STATUS_COPY, LIMITS, PROVIDER_COPY, UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { frequencyCapOut } from "./frequency-cap";
import { ADD, answer, CHANGE, confirmProp, DESTROY, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * Domains, senders and the limit are a manager's. No answer carries the provider's key, the mail server's password or
 * the reports' secret.
 */

/** It reads DNS and the mail provider outside the app, and keeps what it found. */
const CHECK = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const DOMAIN_ID = { type: "string", description: "A domain_id from list_sending_domains" } as const;
const SENDER_ID = { type: "string", description: "A sender_id from list_senders" } as const;

const record = (r: RecordCheck) => ({
  state: r.state,
  sentence: r.sentence,
  found: r.found,
  add: r.add.map((a) => ({ type: a.type, name: a.name, value: a.value, ...(a.priority !== undefined ? { priority: a.priority } : {}) })),
});

const checksOf = (c: DomainCheck | null) =>
  c && {
    via: c.via,
    note: c.note,
    spf: record(c.spf),
    dkim: record(c.dkim),
    dmarc: { ...record(c.dmarc), policy: c.dmarc.policy, at: c.dmarc.at, aligned: c.dmarc.aligned },
  };

const domainOut = (d: DomainRow) => ({
  domain_id: d.id,
  domain: d.domain,
  status: d.status,
  status_words: DOMAIN_STATUS_COPY[d.status].label,
  dkim_selector: d.dkimSelector,
  checked_at: d.checkedAt?.toISOString() ?? null,
  senders: d.senders,
  checks: checksOf(d.checks),
});

const senderOut = (s: SenderRow) => ({
  sender_id: s.id,
  name: s.name,
  email: s.email,
  reply_to: s.replyTo,
  default: s.isDefault,
  domain_id: s.domainId,
  domain: s.domain,
  domain_status: s.domainStatus,
  // In the words a send would be refused with.
  warning: mayCarry(s, UNCHECKED_RECIPIENTS + 1),
  archived: s.archivedAt !== null,
});

const getSendingStatusTool: Tool = {
  def: {
    name: "get_sending_status",
    title: "Get the sending status",
    description:
      "Read Settings, Sending at a glance: whether mail goes anywhere and through what (Resend, a mail server of the box's " +
      "own, a test mailbox, or none), whether delivery reports are received, where the mail service is set (Foxden Admin " +
      "while connected), today's use of the daily limit and when it resets (UTC), the sign-up confirmations' own allowance, how fast campaigns send and when they " +
      "pause themselves, the frequency cap (set_frequency_cap) and what it held back in the last 30 days, how many sending " +
      "domains pass their checks, and the senders with the default; and the mail services in use (services: the main and " +
      "the fallback, list_mail_services has the rest) and any that rests. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const [s, pace] = await Promise.all([sendingStatus(getDb()), sendingLimits(getDb())]);
    const out = (x: { id: string; name: string; kind: string; state: string } | null) => (x ? { service_id: x.id, name: x.name, kind: x.kind, state: x.state } : null);
    return answer({
      mail_on: s.mailOn,
      provider: s.mail.provider,
      provider_words: PROVIDER_COPY[s.mail.provider],
      delivery_reports: s.mail.reports,
      mail_service_set_in: s.setInAdmin ? { where: "Foxden Admin", url: s.setInAdmin } : { where: "this server's settings" },
      daily_limit: s.allowance.limit,
      sent_today: s.allowance.used,
      left_today: s.allowance.left,
      resets_at: s.allowance.resetsAt.toISOString(),
      confirmations: { daily_limit: s.confirmations.limit, sent_today: s.confirmations.used, left_today: s.confirmations.left },
      campaign_pace: {
        messages_per_second: pace.ratePerSecond,
        pause_at_bounce_percent: pace.bounceBp / 100,
        pause_at_complaint_percent: pace.complaintBp / 100,
        after_messages: PAUSE_SAMPLE,
      },
      frequency_cap: await frequencyCapOut(),
      domains: s.domains,
      senders: s.senders.total,
      default_sender: s.senders.default && { sender_id: s.senders.default.id, name: s.senders.default.name, email: s.senders.default.email },
      services: { main: out(s.services.main), fallback: out(s.services.fallback) },
      fallback: out(s.services.fallback),
      resting: s.services.resting.map((r) => ({ ...out(r)!, until: r.until?.toISOString() ?? null })),
    });
  },
};

const listSendingDomainsTool: Tool = {
  def: {
    name: "list_sending_domains",
    title: "List sending domains",
    description:
      "List the domains marketing mail is sent from, as Settings, Sending shows them: each domain_id, its state (passing, " +
      "failing, unchecked), when it was last checked, how many senders use it, and its SPF, DKIM and DMARC checks record " +
      "by record: what was found, a plain sentence, and each record to add (type, name, value; a null value is one the " +
      "mail provider gives). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ domains: (await listDomains(getDb())).map(domainOut) }),
};

const addSendingDomainTool: Tool = {
  def: {
    name: "add_sending_domain",
    title: "Add a sending domain",
    description:
      "Add a domain marketing mail is sent from, as Settings, Sending's Add a domain does, and check its records at once. " +
      "A subdomain of the company's (news.example.com) keeps marketing mail's reputation apart. For a manager. Returns the " +
      "domain with its checks, as list_sending_domains gives it.",
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string", maxLength: LIMITS.domain, description: "The domain, such as news.example.com" },
        dkim_selector: {
          type: "string",
          maxLength: LIMITS.selector,
          description: "Only for a mail server of your own: the DKIM selector it signs with (s1, mail2026). Resend's is known",
        },
      },
      required: ["domain"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addDomain(getDb(), ctx.user, { domain: args.domain, dkimSelector: args.dkim_selector });
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const checkSendingDomainTool: Tool = {
  def: {
    name: "check_sending_domain",
    title: "Check a sending domain again",
    description:
      "Check a sending domain's SPF, DKIM and DMARC records again now, as Settings, Sending's Check again does, and keep " +
      "the answer: Resend's own when it carries the mail and its key may read domains, DNS otherwise; it is checked on " +
      "every mail service in use. With service_id (from list_mail_services) it is checked on that service alone, as a " +
      "service's page does. Anyone can. A manager may set dkim_selector at the same time (an empty string clears it): " +
      "with service_id, the selector that service signs with. Returns the domain with its checks.",
    inputSchema: {
      type: "object",
      properties: {
        domain_id: DOMAIN_ID,
        dkim_selector: { type: "string", maxLength: LIMITS.selector, description: "For a manager: the DKIM selector a mail server of your own signs with" },
        service_id: { type: "string", description: "Optional: check it on this mail service alone (list_mail_services)" },
      },
      required: ["domain_id"],
    },
    annotations: CHECK,
  },
  handler: async (ctx, args) => {
    const serviceId = typeof args.service_id === "string" && args.service_id.trim() ? args.service_id.trim() : null;
    const selector = args.dkim_selector === undefined ? {} : { dkimSelector: args.dkim_selector };
    const done = serviceId ? await checkDomainOnService(getDb(), ctx.user, strArg(args.domain_id), serviceId, selector) : await checkSendingDomain(getDb(), ctx.user, strArg(args.domain_id), selector);
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const removeSendingDomainTool: Tool = {
  def: {
    name: "remove_sending_domain",
    title: "Remove a sending domain",
    description:
      "Take a domain off the sending domains, as its Remove on Settings, Sending does, for a manager: nothing can be sent " +
      "from it any more. Refused while a live sender uses it (archive_sender first). Returns { domain_id, domain, removed }.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID, ...confirmProp("domain_id") }, required: ["domain_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "domain_id" },
  },
  handler: async (ctx, args) => {
    const done = await removeDomain(getDb(), ctx.user, strArg(args.domain_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ domain_id: done.id, domain: done.domain, removed: done.removed });
  },
};

const listSendersTool: Tool = {
  def: {
    name: "list_senders",
    title: "List senders",
    description:
      "List who mail comes from, as Settings, Sending shows it: each sender_id, its name, From address, Reply-To, whether it " +
      `is the default, its domain and that domain's state, and warning: why it may not carry a send to more than ${UNCHECKED_RECIPIENTS} ` +
      "people (null when it may). include_archived adds the archived ones. Changes nothing.",
    inputSchema: { type: "object", properties: { include_archived: { type: "boolean", description: "true: archived senders too" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ senders: (await listSenders(getDb(), { archived: args.include_archived === true })).map(senderOut) }),
};

const getSenderTool: Tool = {
  def: {
    name: "get_sender",
    title: "Get a sender and its tests",
    description:
      "Read one sender, as its page shows it: its name, address, Reply-To, domain and warning, and the latest tests sent " +
      "from it, each with who it went to, the provider's message id, and the delivery report that came back (delivered, " +
      "bounced, complained, delivery_delayed, opened, clicked; null while none has). Changes nothing.",
    inputSchema: { type: "object", properties: { sender_id: SENDER_ID }, required: ["sender_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const sender = await senderOf(db, strArg(args.sender_id));
    if (!sender) return refuse("No sender has that id: list_senders, or Settings, Sending, names them.");
    const tests = await recentTestSends(db, sender.id);
    return answer({
      ...senderOut(sender),
      tests: tests.map((t) => ({
        test_send_id: t.id,
        to: t.toEmail,
        outcome: t.outcome,
        provider_message_id: t.providerMessageId,
        report: t.report,
        report_detail: t.reportDetail,
        reported_at: t.reportedAt?.toISOString() ?? null,
        sent_at: t.sentAt.toISOString(),
      })),
    });
  },
};

const SENDER_FIELDS = {
  name: { type: "string", maxLength: LIMITS.name, description: "The name people see beside the address: the company's, or a person's" },
  email: { type: "string", description: "The From address, on one of the sending domains, such as news@news.example.com" },
  reply_to: { type: "string", description: "Where replies go, if not to the From address; an empty string clears it" },
} as const;

const createSenderTool: Tool = {
  def: {
    name: "create_sender",
    title: "Add a sender",
    description:
      "Add a sender, as Settings, Sending's Add a sender does, for a manager: a name, a From address on one of the sending " +
      "domains, and optionally where replies go. The first sender is the default; make_default makes this one so. Returns the sender.",
    inputSchema: {
      type: "object",
      properties: { ...SENDER_FIELDS, make_default: { type: "boolean", description: "true: new campaigns start from this sender" } },
      required: ["name", "email"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createSender(getDb(), ctx.user, { name: args.name, email: args.email, replyTo: args.reply_to, makeDefault: args.make_default === true });
    if (isRefused(done)) return refuse(done.error);
    return answer(senderOut(done));
  },
};

const updateSenderTool: Tool = {
  def: {
    name: "update_sender",
    title: "Change a sender",
    description:
      "Change a sender's name, From address or Reply-To, as its Edit on Settings, Sending does, for a manager: only what is " +
      "passed changes, and a new address must be on a sending domain. While assistants wait for a person (get_agent_hold), " +
      "refused when a journey that is not archived (its live version, one waiting for a person, or an earlier one people are " +
      "still on), or a campaign let go or asked for and not started, will send from it: a " +
      "person changes it on the screen. Returns { sender, changed }.",
    inputSchema: { type: "object", properties: { sender_id: SENDER_ID, ...SENDER_FIELDS }, required: ["sender_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateSender(getDb(), ctx.user, strArg(args.sender_id), { name: args.name, email: args.email, replyTo: args.reply_to }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ sender: senderOut(done.sender), changed: done.changed });
  },
};

const setDefaultSenderTool: Tool = {
  def: {
    name: "set_default_sender",
    title: "Make a sender the default",
    description:
      "Make a sender the one new campaigns start from, as its Make default on Settings, Sending does, for a manager. " +
      "Returns { sender_id, changed }.",
    inputSchema: { type: "object", properties: { sender_id: SENDER_ID }, required: ["sender_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setDefaultSender(getDb(), ctx.user, strArg(args.sender_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ sender_id: done.id, changed: done.changed });
  },
};

const archiveSenderTool: Tool = {
  def: {
    name: "archive_sender",
    title: "Archive a sender",
    description:
      "Archive a sender, as its Archive on Settings, Sending does, for a manager: nothing more is sent from it. The default " +
      "is archived only when it is the last live sender (set_default_sender first). Returns { sender_id, archived }.",
    inputSchema: { type: "object", properties: { sender_id: SENDER_ID }, required: ["sender_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveSender(getDb(), ctx.user, strArg(args.sender_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ sender_id: done.id, archived: done.archived });
  },
};

const setDailyLimitTool: Tool = {
  def: {
    name: "set_daily_limit",
    title: "Raise or lower the daily sending limit",
    description:
      `Set how many messages campaigns and test sends may hand over each UTC day (${figure(DAILY_LIMIT.default)} unless changed), ` +
      `and with confirmation_limit the sign-up confirmations' own allowance (${figure(CONFIRMATION_LIMIT.default)} unless changed: ` +
      "a flood of sign-ups never takes a campaign's day), as Settings, Sending's Change the limit does, for a manager. It " +
      "applies to the next send. Returns { daily_limit, confirmation_limit, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        daily_limit: { type: "integer", minimum: DAILY_LIMIT.min, maximum: DAILY_LIMIT.max, description: "Messages a day, for campaigns and test sends" },
        confirmation_limit: { type: "integer", minimum: CONFIRMATION_LIMIT.min, maximum: CONFIRMATION_LIMIT.max, description: "Sign-up confirmation emails a day; left as it is when not given" },
      },
      required: ["daily_limit"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setDailyLimit(getDb(), ctx.user, args.daily_limit, args.confirmation_limit);
    if (isRefused(done)) return refuse(done.error);
    return answer({ daily_limit: done.limit, confirmation_limit: done.confirmations, changed: done.changed });
  },
};

const setSendingLimitsTool: Tool = {
  def: {
    name: "set_sending_limits",
    title: "Set how emails send",
    description:
      `Set how fast campaigns hand mail to the mail service (messages a second, ${PACE.default} unless changed; Resend's own ` +
      `default limit is 10) and the shares of hard bounces (${BOUNCE_BP.default / 100}%) and spam complaints ` +
      `(${COMPLAINT_BP.default / 100}%) past which a send pauses itself after its first ${PAUSE_SAMPLE} messages, as Settings, ` +
      "Sending's Campaign pace does, for a manager; and soft_bounces_in_row, how many final soft bounces in a row (with no " +
      `delivery between) put an address on the do-not-mail list (${SOFT_IN_ROW.default} unless changed, 0 never). Only what is ` +
      "given changes; every send reads them at its next batch. While the hold is on, raising soft_bounces_in_row or " +
      "setting 0 is a person's; lowering it is free. " +
      "Returns { messages_per_second, pause_at_bounce_percent, pause_at_complaint_percent, soft_bounces_in_row, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        messages_per_second: { type: "integer", minimum: PACE.min, maximum: PACE.max, description: "Messages a second handed to the mail service" },
        pause_at_bounce_percent: { type: "number", minimum: BOUNCE_BP.min / 100, maximum: BOUNCE_BP.max / 100, description: "Pause a send past this share of hard bounces, in percent" },
        pause_at_complaint_percent: { type: "number", minimum: COMPLAINT_BP.min / 100, maximum: COMPLAINT_BP.max / 100, description: "Pause a send past this share of spam complaints, in percent" },
        soft_bounces_in_row: { type: "integer", minimum: SOFT_IN_ROW.min, maximum: SOFT_IN_ROW.max, description: "Soft bounces in a row before an address goes on the do-not-mail list; 0 never" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setSendingLimits(getDb(), ctx.user, { ratePerSecond: args.messages_per_second, bouncePercent: args.pause_at_bounce_percent, complaintPercent: args.pause_at_complaint_percent, softBouncesInRow: args.soft_bounces_in_row }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ messages_per_second: done.ratePerSecond, pause_at_bounce_percent: done.bounceBp / 100, pause_at_complaint_percent: done.complaintBp / 100, soft_bounces_in_row: done.softBouncesInRow, changed: done.changed });
  },
};

const sendTestEmailTool: Tool = {
  def: {
    name: "send_test_email",
    title: "Send yourself a test",
    description:
      `Send one plain test message from a sender, as its page's Send me a test does: only ever to your own address in ${HEAD.name}, ` +
      "never to anyone else, counted against the daily limit. Refused when no mail service is set up. With service_id (from " +
      "list_mail_services) it goes through that mail service, even one not in use, to try it. Returns { test_send_id, to, " +
      "outcome (sent, or captured by a test mailbox), provider_message_id }; get_sender shows the delivery report when it arrives.",
    inputSchema: {
      type: "object",
      properties: { sender_id: SENDER_ID, service_id: { type: "string", description: "Optional: a service_id from list_mail_services to send the test through" } },
      required: ["sender_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const serviceId = typeof args.service_id === "string" && args.service_id.trim() ? args.service_id.trim() : undefined;
    const done = await sendTestEmail(getDb(), ctx.user, strArg(args.sender_id), new Date(), { serviceId });
    if (isRefused(done)) return refuse(done.error);
    return answer({ test_send_id: done.id, to: done.to, outcome: done.outcome, provider_message_id: done.providerMessageId, sender_id: done.sender.id });
  },
};

export const sendingTools: readonly Tool[] = [
  getSendingStatusTool,
  listSendingDomainsTool,
  addSendingDomainTool,
  checkSendingDomainTool,
  removeSendingDomainTool,
  listSendersTool,
  getSenderTool,
  createSenderTool,
  updateSenderTool,
  setDefaultSenderTool,
  archiveSenderTool,
  setDailyLimitTool,
  setSendingLimitsTool,
  sendTestEmailTool,
];
