import { domainToASCII } from "node:url";

/** Shared by client contacts and approval policies, so the two never judge one address differently. */

/**
 * Lower case, at most 320 characters, and one plain mailbox (no display name, list, comment or quoting
 * characters), so what is compared is what the transport sends to: `a,b@x.example` would reach
 * `b@x.example`.
 */
const MAILBOX_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
export function normalizeAddress(raw: string): string | null {
  const a = raw.trim().toLowerCase();
  return MAILBOX_RE.test(a) && [...a].length <= 320 ? a : null;
}

/**
 * NFKC, lower case, the domain in punycode, no `+tag`, Gmail's dots dropped. Coarser than delivery on
 * purpose: two addresses that may be one person count as one. Never used to choose where mail goes.
 */
export function mailboxKey(address: string): string {
  const a = address.normalize("NFKC").trim().toLowerCase();
  const at = a.lastIndexOf("@");
  if (at < 1) return a;
  const whole = a.slice(0, at);
  let local = whole.split("+")[0] || whole;
  let domain = domainToASCII(a.slice(at + 1)) || a.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}
