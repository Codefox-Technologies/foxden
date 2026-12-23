import { sql, type SQL } from "drizzle-orm";
import { contacts, type FennecRecord } from "@/lib/db/schema";
import type { Basis } from "./rules/decide";

/** A lead source is never "they asked": Fennec writes one on almost everyone, a prospect import included. */
export function basisOf(p: { agreed: boolean; customer: boolean; record: Pick<FennecRecord, "inbound"> | null | undefined; signedUp: boolean }): Basis {
  if (p.agreed) return "consented";
  if (p.customer) return "customer";
  if (p.record?.inbound === true || p.signedUp) return "enquired";
  return "cold";
}

/**
 * On a form that asks people to confirm, only once a sign-up of theirs is confirmed: anyone can type someone else's
 * address. A contact a form made with no sign-up kept counts unless that form asks people to confirm.
 */
export const signedUpSql = (): SQL<boolean> => sql<boolean>`(
  EXISTS (SELECT 1 FROM form_signups fs JOIN forms ff ON ff.id = fs.form_id WHERE fs.contact_id = ${contacts.id} AND (fs.state = 'confirmed' OR ff.confirm = false))
  OR (${contacts.source} = 'form'
    AND NOT EXISTS (SELECT 1 FROM form_signups fs WHERE fs.contact_id = ${contacts.id})
    AND NOT EXISTS (SELECT 1 FROM forms ff WHERE ff.id = ${contacts.sourceDetail} AND ff.confirm)))`;
