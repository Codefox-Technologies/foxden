import { OutboundBlockedError, resolveOutboundAddresses, type OutboundRefusalReason } from "@codefox/shared/net/outbound.ts";
import { deliveryLookup } from "./drivers/seams";
import { MAIL_FAILURE_WORDS, type MailFailure } from "./words";

export { MAIL_FAILURE_WORDS, type MailFailure };

/**
 * Each host goes through the suite's outbound guard, at save, at check and at every connect, and the connection dials
 * exactly the address that was vetted. Only the mail ports. A failure is said in one fixed sentence per kind, never
 * in the far end's words, so Growth cannot be used to read another server's banner. The installation's own mail
 * server is the operator's and does not pass through here.
 */
export const MAIL_PORTS = { smtp: [25, 465, 587, 2525], imap: [143, 993] } as const;

export class MailHostBlockedError extends Error {
  readonly failure = "blocked" as const;
  constructor(readonly host: string) {
    super(MAIL_FAILURE_WORDS.blocked(host));
    this.name = "MailHostBlockedError";
  }
}

export const mailPort = (kind: keyof typeof MAIL_PORTS, port: number): boolean => (MAIL_PORTS[kind] as readonly number[]).includes(port);

/** A public relay's DNS can fail for a minute, which is not a private address. */
export class MailHostUnresolvedError extends Error {
  readonly failure = "connect" as const;
  constructor(readonly host: string) {
    super(MAIL_FAILURE_WORDS.connect(host));
    this.name = "MailHostUnresolvedError";
  }
}

export async function vetMailHost(host: string): Promise<string> {
  try {
    const [first] = await resolveOutboundAddresses(`https://${host}/`, { subject: "mail server", refuseNonPublicHostnames: true, lookup: deliveryLookup() });
    if (!first) throw new MailHostUnresolvedError(host);
    return first.address;
  } catch (err) {
    if (err instanceof MailHostUnresolvedError) throw err;
    // The guard names a failed lookup by its reason; everything else it refuses is a non-public host.
    if (err instanceof OutboundBlockedError) throw (err as { reason?: OutboundRefusalReason }).reason === "unresolved" ? new MailHostUnresolvedError(host) : new MailHostBlockedError(host);
    throw err;
  }
}

export function smtpFailureOf(err: unknown): MailFailure {
  if (err instanceof MailHostBlockedError) return "blocked";
  const e = err as { code?: unknown; command?: unknown; message?: unknown };
  const code = typeof e?.code === "string" ? e.code : "";
  const command = typeof e?.command === "string" ? e.command.toUpperCase() : "";
  const message = typeof e?.message === "string" ? e.message : "";
  if (code === "EAUTH" || command.startsWith("AUTH")) return "login";
  if (code === "ETLS" || /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(`${code} ${message}`)) return "certificate";
  if (code === "EPROTOCOL" || code === "EENVELOPE" || /greeting|unexpected/i.test(message)) return "protocol";
  return "connect";
}
