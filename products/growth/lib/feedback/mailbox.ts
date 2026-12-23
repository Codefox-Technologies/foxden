import { sql, type SQL } from "drizzle-orm";

/** As one person holds it: lower case, a `+tag` dropped, and at Gmail the dots and the two domains as one. */
export function mailbox(address: string): string {
  const at = address.trim().toLowerCase().lastIndexOf("@");
  if (at < 1) return address.trim().toLowerCase();
  let local = address.trim().toLowerCase().slice(0, at);
  let domain = address.trim().toLowerCase().slice(at + 1);
  local = local.split("+")[0]!;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

/**
 * The same rule as `mailbox`, over normalized addresses. A migration indexes this expression on contacts and
 * suppressions: change one, change both.
 */
export const mailboxSql = (column: SQL): SQL => sql`(CASE WHEN split_part(${column}, '@', 2) IN ('gmail.com', 'googlemail.com')
  THEN replace(split_part(split_part(${column}, '@', 1), '+', 1), '.', '') || '@gmail.com'
  ELSE split_part(split_part(${column}, '@', 1), '+', 1) || '@' || split_part(${column}, '@', 2) END)`;
