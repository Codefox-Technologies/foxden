import { HEAD } from "@/lib/brand/head";

/** The line is at most 100 characters; the guide at most 1,500, starting "Delivery: ". */
export const DELIVERY_LINE = "mail services and which takes over, bounce and complaint reports, the spam check";
export const DELIVERY_GUIDE =
  `Delivery: list_mail_services shows each service carrying ${HEAD.name}'s mail, which is main and which is the fallback, and why one ` +
  "rests. The fallback takes over only when the main cannot be reached, refuses its key or has used up its quota, never when a " +
  "provider stopped the account for bounces or complaints, and no email is ever sent twice: one left in doubt stays with its " +
  "service until a report settles it. Keys, passwords, report trust (an SNS topic, a SendGrid key) and which service is main " +
  "or fallback are set by a person on Settings, Sending; say so and give the page rather than asking for a key. " +
  "stop_using_mail_service takes one out of use at once; remove_mail_service removes one out of use. check_mail_service and " +
  "check_bounce_mailbox ask the provider or the mailbox now and send nothing; read_bounce_mailbox reads the bounce mailbox now. " +
  "list_bounce_reports says what came back from every service and the bounce mailbox, what it matched and what " +
  `was done; a report that names no message ${HEAD.name} sent never puts an address on the do-not-mail list. Gmail reports no single ` +
  "complaint to anyone. Before an email goes, check_email_spam gives a score with each finding in words; it is advice and " +
  "never stops a send. A test through one service: send_test_email with service_id.";
export const DELIVERY_TITLE = "mail services, failover, bounce reports and the spam check";
