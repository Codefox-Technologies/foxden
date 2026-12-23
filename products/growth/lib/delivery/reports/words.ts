import { sql } from "drizzle-orm";
import { figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import type { DbOrTx } from "@/lib/db/client";

export const REPORTS_ABOUT: Readonly<Record<string, string>> = {
  ses: `Amazon SES sends its events through an Amazon SNS topic. ${HEAD.name} reads only the topic you name here, checks Amazon's signature on each, and confirms the subscription itself.`,
  postmark: `Postmark posts its webhooks to ${HEAD.name}, with a user and password ${HEAD.name} made for it: Postmark signs nothing, so the password is what proves it.`,
  sendgrid: `SendGrid signs each post of its events, and ${HEAD.name} checks the signature with the key you paste here.`,
  mailbox: `Bounces come back to the bounce mailbox, which ${HEAD.name} reads every five minutes.`,
  resend: `Resend reports what happened to each message through its webhook, signed with this server's secret.`,
  none: `Nothing reports back yet: bounces are not read. Choose where its reports come from.`,
};

export const REPORT_STEPS: Readonly<Record<string, readonly string[]>> = {
  ses: [
    "In Amazon SES, give the configuration set an event destination to an SNS topic: Send, Delivery, Bounce, Complaint, Reject and Delivery delay.",
    "In Amazon SNS, subscribe the address below to the topic over HTTPS, with raw message delivery off.",
    `Paste the topic's ARN here. ${HEAD.name} confirms the subscription when Amazon asks.`,
  ],
  postmark: [
    "In Postmark, open the stream's Webhooks and add a webhook to the address below.",
    "Tick Bounce, Spam complaint, Delivery and Subscription change.",
  ],
  sendgrid: ["In SendGrid, Mail Settings, Event Webhook: post to the address below, with every event on.", "Turn Signed Event Webhook on and paste its verification key here."],
  mailbox: [],
};

export function weekWords(week: Record<"hard" | "soft" | "complaint" | "unsubscribed" | "other", number>): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => n > 0 && parts.push(`${figure(n)} ${n === 1 ? one : many}`);
  add(week.hard, "hard bounce", "hard bounces");
  add(week.soft, "soft bounce", "soft bounces");
  add(week.complaint, "complaint", "complaints");
  add(week.unsubscribed, "unsubscribe", "unsubscribes");
  add(week.other, "refusal of the sender", "refusals of the sender");
  return parts.length ? parts.join(", ") : "Nothing";
}

export async function bounceMailboxSet(dbx: DbOrTx): Promise<boolean> {
  const rows = (await dbx.execute(sql`SELECT to_regclass('public.bounce_mailboxes') IS NOT NULL AS made`)) as unknown as Array<{ made: boolean }>;
  if (!rows[0]?.made) return false;
  const live = (await dbx.execute(sql`SELECT 1 FROM bounce_mailboxes WHERE removed_at IS NULL LIMIT 1`)) as unknown as unknown[];
  return live.length > 0;
}
