import type { OutreachMailboxProvider } from "@/lib/db/schema";
import { gmailProvider } from "./gmail";
import { graphProvider } from "./graph";
import { practiceProvider } from "./practice";
import { smtpProvider } from "./smtp";
import type { MailboxProvider, MailboxRef } from "./provider";

const PROVIDERS: Record<OutreachMailboxProvider, (m: MailboxRef) => MailboxProvider> = {
  practice: (m) => practiceProvider(m.id),
  smtp: (m) => smtpProvider(m.id, m.secretBox ?? ""),
  google: (m) => gmailProvider(m.id, m.address),
  microsoft: (m) => graphProvider(m.id, m.address),
};

/** The door to a mailbox, or null for a kind with none. */
export function providerFor(m: MailboxRef): MailboxProvider | null {
  return PROVIDERS[m.provider]?.(m) ?? null;
}
