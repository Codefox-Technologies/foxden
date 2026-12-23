import MailComposer from "nodemailer/lib/mail-composer";

/**
 * Built once from what was frozen at release; nothing here reads the database, so what goes is exactly what was
 * released. The stop line is always last, so no body can take it off, and both one-click unsubscribe headers go. No
 * `Auto-Submitted`, no `Precedence`: it is a person's message, and a reader's mail app must treat it as one.
 */

export interface OutreachMail {
  from: { name: string; address: string };
  to: string;
  subject: string;
  /** With its angle brackets. */
  messageId: string;
  /** A follow-up's: the first email's Message-ID; null for a new thread. */
  inReplyTo: string | null;
  references: string[];
  body: string;
  signature: string;
  /** As frozen, the stop line last. */
  foot: string[];
  /**
   * The one-click header's. Null for a reply to someone Growth holds no contact for: the header then offers the
   * mailbox's own address only.
   */
  stopUrl: string | null;
  date: Date;
  /** Absent for an untracked one, which is plain text only. */
  html?: string | null;
}

/** Each a paragraph of its own. */
export function outreachText(body: string, signature: string, foot: readonly string[]): string {
  return [body.trim(), signature.trim(), ...foot.map((l) => l.trim())].filter(Boolean).join("\n\n");
}

/** "Re: " once, never "Re: Re:". */
export function replySubject(first: string): string {
  return /^re:\s/i.test(first.trim()) ? first.trim() : `Re: ${first.trim()}`;
}

export async function composeOutreach(m: OutreachMail): Promise<string> {
  const composer = new MailComposer({
    from: { name: m.from.name, address: m.from.address },
    to: m.to,
    subject: m.subject,
    messageId: m.messageId,
    date: m.date,
    text: outreachText(m.body, m.signature, m.foot),
    textEncoding: "quoted-printable",
    ...(m.html ? { html: m.html } : {}),
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
    ...(m.references.length ? { references: m.references } : {}),
    headers: m.stopUrl
      ? { "List-Unsubscribe": `<${m.stopUrl}>, <mailto:${m.from.address}?subject=unsubscribe>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
      : { "List-Unsubscribe": `<mailto:${m.from.address}?subject=unsubscribe>` },
  });
  const built = await new Promise<Buffer>((resolve, reject) => composer.compile().build((err, out) => (err ? reject(err) : resolve(out))));
  return built.toString("utf8");
}
