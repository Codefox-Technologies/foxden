import { createHash } from "node:crypto";
import { simpleParser, type AddressObject } from "mailparser";
import { inboundEmailV1Schema, type InboundEmailV1 } from "@codefox/shared/contracts/intake.ts";
import type { InboundInput } from "../receive";
import type { Id } from "@/lib/core/types";

/**
 * Attachments are described, never stored; the text part is capped. Correlation keys come from In-Reply-To
 * and References, so a reply to a message send_email sent (`e.<hash>@<host>`) resumes a run waiting on it.
 */
export const TEXT_CAP = 100_000;
export const RAW_CAP = 10 * 1024 * 1024;

const bare = (id: string | null | undefined): string | null => {
  const s = (id ?? "").trim().replace(/^<|>$/g, "").trim();
  return s ? s.slice(0, 998) : null;
};
const idsOf = (v: string | string[] | undefined): string[] =>
  (Array.isArray(v) ? v : v ? v.split(/\s+/) : []).map(bare).filter((x): x is string => !!x).slice(0, 50);
const addresses = (a: AddressObject | AddressObject[] | undefined): string[] =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((o) => o.value.map((v) => v.address ?? "")).filter(Boolean).slice(0, 100).map((s) => s.slice(0, 320));

export interface ParsedEmail { payload: InboundEmailV1; correlation: string[] }

export async function parseEmail(source: Buffer, mailbox: string, via: "imap" | "mailgun", fallbackId: string): Promise<ParsedEmail> {
  const p = await simpleParser(source, { skipHtmlToText: false, skipImageLinks: true, skipTextLinks: true });
  const from = p.from?.value[0];
  const references = idsOf(p.references);
  const inReplyTo = bare(typeof p.inReplyTo === "string" ? p.inReplyTo : null);
  const payload = inboundEmailV1Schema.parse({
    v: 1, mailbox, via,
    messageId: bare(p.messageId) ?? fallbackId,
    inReplyTo,
    references,
    from: from?.address ? { address: from.address.slice(0, 320), name: from.name ? from.name.slice(0, 320) : null } : null,
    to: addresses(p.to),
    subject: (p.subject ?? "").slice(0, 998),
    text: (p.text ?? "").slice(0, TEXT_CAP),
    attachments: p.attachments.slice(0, 100).map((a) => ({
      filename: a.filename ? a.filename.slice(0, 255) : null, contentType: (a.contentType || "application/octet-stream").slice(0, 255), size: a.size ?? 0,
    })),
    receivedAt: new Date().toISOString(),
  });
  const correlation = [...new Set([inReplyTo, ...references].filter((x): x is string => !!x))].map((id) => `email:${id}`);
  return { payload, correlation };
}

/** The dedup key is the Message-ID, per mailbox. */
export function emailInput(workspaceId: Id, endpointId: Id, mailbox: string, e: ParsedEmail): Omit<InboundInput, "alsoInTx"> {
  const key = `${endpointId}:${e.payload.messageId}`;
  return {
    workspaceId, endpointId, source: "email", channel: mailbox,
    externalId: key.length <= 1000 ? key : `sha256:${createHash("sha256").update(key).digest("hex")}`,
    correlation: e.correlation, payload: e.payload, contractVersion: 1,
  };
}
