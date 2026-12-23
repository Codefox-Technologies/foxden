import { desc, eq, sql as dsql } from "drizzle-orm";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { dateLocale } from "@/common/date-format";
import { zoneInWords } from "@/common/time-zone";
import { businessTimeZone, features } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { activities, contacts, deals, leads, pipelines } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { getSendingBrand } from "@/modules/brands/service";
import { nextMeeting } from "@/modules/integrations/arctic/booking";
import { clientMail } from "@/modules/messaging/layout";
import { sendLetter } from "@/modules/messaging/letter";
import { quoteRecipients, type QuoteRecipient } from "@/modules/proposals/quote-mail";
import type { Translate } from "@/modules/proposals/quote-print";
import { type AgreedMeeting, type AgreedOn, meetingsAgreed } from "./agreed";

/** A draft, the person's to change: it goes out only when they press Send, to somebody on the record. */
export class FollowUpError extends Error {}

export async function followUpRecipients(db: DbOrTx, on: AgreedOn, guests: readonly string[]): Promise<QuoteRecipient[]> {
  const people = "dealId" in on ? await quoteRecipients(db, on.dealId) : await personOf(db, on.contactId);
  const there = (p: QuoteRecipient) => (guests.includes(p.email.trim().toLowerCase()) ? 0 : 1);
  return [...people].sort((a, b) => there(a) - there(b));
}

async function personOf(db: DbOrTx, contactId: string): Promise<QuoteRecipient[]> {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId)).limit(1);
  if (!c?.email) return [];
  return [{ contactId: c.id, name: `${c.firstName} ${c.lastName}`.trim() || c.email, firstName: c.firstName || c.lastName || c.email, email: c.email, unsubscribed: c.emailUnsubscribedAt !== null }];
}

export async function nextOn(db: DbOrTx, on: AgreedOn): Promise<Date | null> {
  if ("contactId" in on) return (await nextMeeting(db, on))?.at ?? null;
  const [deal] = await db.select({ contactId: deals.contactId }).from(deals).where(eq(deals.id, on.dealId)).limit(1);
  return deal ? ((await nextMeeting(db, { contactId: deal.contactId, dealId: on.dealId }))?.at ?? null) : null;
}

/** "22 December", in the order the team writes dates. */
const inWords = (at: Date, timeZone: string) => new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "long", timeZone }).format(at);
const clock = (at: Date) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: businessTimeZone() }).format(at);

/** What is already done is left out: it is not news to them. */
export function followUpDraft(meeting: AgreedMeeting, about: { firstName: string; sender: string; seller: string; next: Date | null }, t: Translate): { subject: string; message: string } {
  const list = (items: AgreedMeeting["items"]) =>
    items.map((i) => `- ${i.text.trim()}${i.due ? ` (${t("followUp.by", { date: inWords(new Date(`${i.due}T00:00:00Z`), "UTC") })})` : ""}`).join("\n");
  const open = meeting.items.filter((i) => !i.done);
  const [ours, theirs] = [open.filter((i) => !i.theirs), open.filter((i) => i.theirs)];
  return {
    subject: t("followUp.subject", { title: meeting.title || t("untitled") }),
    message: [
      t("followUp.hello", { name: about.firstName }),
      t("followUp.thanks", { date: inWords(meeting.at, businessTimeZone()) }),
      ours.length ? `${t("followUp.we")}\n${list(ours)}` : null,
      theirs.length ? `${t("followUp.you")}\n${list(theirs)}` : null,
      about.next ? t("followUp.next", { when: `${inWords(about.next, businessTimeZone())}, ${clock(about.next)} (${zoneInWords(about.next).city}, ${zoneInWords(about.next).offset})` }) : null,
      `${t("followUp.bye")}\n${about.sender}\n${about.seller}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

/** The opportunity's pipeline's brand, or the person's newest lead's. */
export async function brandOn(db: DbOrTx, on: AgreedOn) {
  const [row] =
    "dealId" in on
      ? await db.select({ brandId: pipelines.brandId }).from(deals).innerJoin(pipelines, eq(pipelines.id, deals.pipelineId)).where(eq(deals.id, on.dealId)).limit(1)
      : await db.select({ brandId: leads.brandId }).from(leads).where(eq(leads.contactId, on.contactId)).orderBy(desc(leads.createdAt)).limit(1);
  return row ? getSendingBrand(db, row.brandId) : null;
}

export async function sendFollowUp(
  db: Db,
  input: { on: AgreedOn; meetingId: string; contactId: string; subject: string; message: string; /** One was already sent, and the person knows. */ again?: boolean },
  sender: { id: string; name: string; email: string },
  t: Translate,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<{ to: string; name: string }> {
  if (!features.email()) throw new FollowUpError(MAIL_OFF_COPY);
  const [subject, message] = [input.subject.trim(), input.message.trim()];
  if (!subject || !message) throw new FollowUpError(t("followUp.empty"));
  const meeting = (await meetingsAgreed(db, input.on, opts)).find((m) => m.meetingId === input.meetingId);
  if (!meeting) throw new FollowUpError(t("followUp.gone"));
  // A colleague sent one while this dialog was open.
  if (meeting.followedUp && !input.again) throw new FollowUpError(t("followUp.already", { name: meeting.followedUp.to }));
  const to = (await followUpRecipients(db, input.on, [])).find((p) => p.contactId === input.contactId);
  if (!to) throw new FollowUpError(t("followUp.nobody"));
  if (to.unsubscribed) throw new FollowUpError(t("followUp.unsubscribed", { name: to.name }));
  const brand = await brandOn(db, input.on);
  if (!brand) throw new FollowUpError(t("followUp.gone"));

  const mail = {
    subject,
    ...clientMail(brand.name, {
      title: subject,
      body: message.split(/(?:\r?\n){2,}/).map((part) => part.trim()).filter(Boolean),
      footer: [t("followUp.reply", { name: sender.name, email: sender.email })],
    }),
  };
  const dealId = "dealId" in input.on ? input.on.dealId : null;
  await sendLetter(
    db,
    {
      brand, to, dealId, sender, mail,
      words: { failed: t("followUp.failed"), unrecorded: t("followUp.unrecorded", { name: to.name }) },
      record: async (tx, emailMessageId) => {
        await tx
          .update(activities)
          .set({ payload: dsql`coalesce(${activities.payload}, '{}'::jsonb) || jsonb_build_object('followUp', jsonb_build_object('at', ${new Date().toISOString()}::text, 'to', ${to.name}::text))` })
          .where(dsql`${activities.payload}->>'recallMeetingId' = ${input.meetingId}`);
        await writeAudit(tx, {
          actorUserId: sender.id, action: "meeting.followed_up", entityType: dealId ? "deal" : "contact", entityId: dealId ?? to.contactId,
          after: { meetingId: input.meetingId, contactId: to.contactId, emailMessageId },
        });
      },
    },
    FollowUpError,
  );
  return { to: to.email, name: to.name };
}
