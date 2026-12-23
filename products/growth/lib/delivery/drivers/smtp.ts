import { finishMail } from "@codefox/shared/email/envelope.ts";
import type { ServiceSecrets } from "../box";
import { smtpTagging } from "../tagging";
import { MAIL_FAILURE_WORDS, MailHostBlockedError, MailHostUnresolvedError, smtpFailureOf, vetMailHost } from "../hosts";
import { smtpConnect } from "./seams";
import type { CheckFound, Driver, DriverService } from "./types";

/**
 * TLS or STARTTLS, never plain, dialled at the address the outbound guard vetted just now, with the host's name kept
 * for TLS.
 */
export async function smtpOptions(service: DriverService, secrets: ServiceSecrets): Promise<Record<string, unknown>> {
  const s = service.settings;
  const host = s.host ?? "";
  const address = await vetMailHost(host);
  return {
    host: address,
    port: s.port,
    secure: s.security === "tls",
    requireTLS: s.security === "starttls",
    tls: { servername: host },
    auth: { user: s.user, pass: secrets.password ?? "" },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  };
}

/** Nothing was taken, so it reads as a server that could not be reached. */
const unreachableHost = (err: MailHostBlockedError | MailHostUnresolvedError): Error => Object.assign(new Error(err.message), { code: "ESOCKET", command: "CONN" });

export const smtpDriver: Driver = {
  async send(service, secrets, msg) {
    const tagging = smtpTagging({ tags: msg.tags, from: msg.from, reports: service.reports, reportsSettings: service.reportsSettings });
    const finished = finishMail({ ...msg, headers: { ...(msg.headers ?? {}), ...tagging.headers } }, { byPerson: msg.byPerson });
    let options: Record<string, unknown>;
    try {
      options = await smtpOptions(service, secrets);
    } catch (err) {
      throw err instanceof MailHostBlockedError || err instanceof MailHostUnresolvedError ? unreachableHost(err) : err;
    }
    const info = (await smtpConnect(options).sendMail({
      from: msg.from,
      to: msg.to,
      subject: finished.subject,
      html: msg.html,
      text: finished.text,
      ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
      headers: finished.headers,
      ...(tagging.messageId ? { messageId: tagging.messageId } : {}),
      // A service whose reports come to the bounce mailbox sends with its address as the return path, so every bounce goes
      // there.
      ...(service.reports === "mailbox" && service.reportsSettings.mailbox_address ? { envelope: { from: service.reportsSettings.mailbox_address, to: msg.to } } : {}),
    })) as { messageId?: unknown } | null;
    const messageId = typeof info?.messageId === "string" ? info.messageId : undefined;
    return { outcome: "accepted", relay: service.settings.host, ...(messageId ? { messageId } : {}) };
  },

  async check(service, secrets): Promise<CheckFound> {
    const host = service.settings.host ?? "";
    try {
      await smtpConnect(await smtpOptions(service, secrets)).verify();
      return { ok: true, words: `${host} answered and took the sign-in.`, maxRate: null, facts: { host: host || null, signed_in: true } };
    } catch (error) {
      // One fixed sentence per kind of failure: never what the far end said.
      const failure = smtpFailureOf(error);
      const cause = failure === "login" ? "key" : failure === "connect" ? "outage" : "setup";
      return { ok: false, cause, words: MAIL_FAILURE_WORDS[failure](host), maxRate: null, facts: { host: host || null, signed_in: false } };
    }
  },
};
