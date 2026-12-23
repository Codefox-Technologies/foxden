/**
 * The deal a Fennec deal card opened New room for (`?fennec_deal=<id>`), as Fennec answers for it now, for "For
 * whom?" (./for-whom.ts). A deal Fennec cannot be asked about, or does not answer for, is still offered (the room
 * links to it and reads it again later) under words that say so, never under its raw id.
 */
import { fennecPeer } from "@/lib/config/env";
import { LOOKUP_WORDS, readDeal } from "@/lib/integrations/fennec/lookup";

export interface OpenedDeal {
  dealId: string;
  title: string | null;
  companyId: string | null;
  companyName: string | null;
  /** Why Fennec said nothing about it, when it did not. */
  unread: string | null;
}

export async function openedDeal(organisationId: string, dealId: string): Promise<OpenedDeal> {
  const blank = { dealId, title: null, companyId: null, companyName: null };
  if (!fennecPeer()) return { ...blank, unread: LOOKUP_WORDS.not_configured };
  const read = await readDeal(organisationId, dealId);
  if (!read.ok) return { ...blank, unread: LOOKUP_WORDS[read.why] };
  if (!read.answer.found) return { ...blank, unread: "There is no such deal in Customers." };
  const { deal } = read.answer;
  return { dealId, title: deal.title, companyId: deal.company?.id ?? null, companyName: deal.company?.name ?? null, unread: null };
}
