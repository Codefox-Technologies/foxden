import type { ActivityLine, AreaWords } from "@/lib/audit/words";

const service = (line: ActivityLine): string =>
  line.meta.kind === "ses" ? "Amazon SES" : line.meta.kind === "postmark" ? "Postmark" : line.meta.kind === "smtp" ? "a mail server" : line.meta.kind === "suite" ? "Foxden's mail service" : "a mail service";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const SOURCE: Readonly<Record<string, string>> = { resend: "Resend", ses: "Amazon SES", postmark: "Postmark", sendgrid: "SendGrid", mailbox: "the bounce mailbox" };

const CAUSE: Readonly<Record<string, string>> = {
  outage: "it could not be reached",
  key: "it refused its key",
  capacity: "its quota was used up",
  setup: "it was not set up for this mail",
};

export const deliveryWords: AreaWords = {
  "mail.service_added": (l) => `Added ${service(l)} as a mail service`,
  "mail.service_changed": (l) => `Changed the connection of ${service(l)}`,
  "mail.service_made_main": (l) => `Made ${service(l)} the main mail service`,
  "mail.service_made_fallback": (l) => `Made ${service(l)} the fallback mail service`,
  "mail.service_stopped": (l) => `Stopped using ${service(l)}${l.meta.fallback_now_main === true ? "; the fallback became the main" : ""}`,
  "mail.service_removed": (l) => `Removed ${service(l)}`,
  "mail.service_checked": (l) => `Checked ${service(l)}: ${l.meta.passed === true ? "it passed" : "it did not pass"}`,
  "mail.service_resting": (l) => `${capital(service(l))} rested: ${CAUSE[String(l.meta.cause)] ?? "it could not take mail"}${l.meta.moved === true ? "; the fallback carried the mail" : ""}`,
  "mail.service_back": (l) => `${capital(service(l))} took mail again`,
  "mail.service_refused": (l) => `${capital(service(l))} stopped the account; emails through it paused`,
  "mail.soft_bounces_listed": (l) => `Put ${l.meta.count === 1 || l.meta.count === undefined ? "an address" : `${l.meta.count} addresses`} on the do-not-mail list after ${typeof l.meta.in_row === "number" ? l.meta.in_row : "several"} soft bounces in a row`,
  "mail.unsubscribed_at_provider": (l) => `Put ${l.meta.count === 1 || l.meta.count === undefined ? "an address" : `${l.meta.count} addresses`} on the do-not-mail list: unsubscribed through ${SOURCE[String(l.meta.source)] ?? "the mail service"}`,
  "mail.reports_set": (l) => `Set up how ${service(l)} reports bounces and complaints`,
  "mail.service_reports_removed": (l) => `Stopped reading ${service(l)}'s reports${l.meta.why === "bounce_mailbox_removed" ? ": the bounce mailbox was removed" : ""}`,
  "mail.bounce_mailbox_set": (l) => `Set up the bounce mailbox${l.meta.practice === true ? ", a practice one" : ""}`,
  "mail.bounce_mailbox_changed": () => "Changed the bounce mailbox",
  "mail.bounce_mailbox_removed": () => "Removed the bounce mailbox",
  "mail.bounce_mailbox_failing": () => "The bounce mailbox could not be read",
};
