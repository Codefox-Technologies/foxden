/**
 * The one thing the home screen puts in focus: the partner's next move.
 *
 * A partner visits now and then, often on a phone, and the first thing they
 * read should be what to do, not a table. In order:
 *
 * 1. An unsigned agreement, because nothing is agreed on a referral until it is
 *    in place. We send it; their move is to look out for it.
 * 2. Commission windows closing within `portal_closing_soon_days`: the moment to introduce someone
 *    new, which is why Bastian asked for the windows at all.
 * 3. Referrals that have not moved in `portal_stalled_days`: who to ask. A count and a link,
 *    never a notification (Bastian: silent, show the count).
 * 4. Otherwise, introduce someone (where this instance takes uploads), or, with
 *    nothing to act on, say so.
 *
 * Pure, so the order has a test that needs no database.
 */
type PortalNextStep =
  | { kind: "agreement" }
  | { kind: "closing"; count: number }
  | { kind: "stalled"; count: number }
  | { kind: "refer"; first: boolean }
  | { kind: "nothing"; first: boolean };

export function portalNextStep(input: {
  agreementSigned: boolean;
  closingSoon: number;
  stalled: number;
  canUpload: boolean;
  referrals: number;
}): PortalNextStep {
  if (!input.agreementSigned) return { kind: "agreement" };
  if (input.closingSoon > 0) return { kind: "closing", count: input.closingSoon };
  if (input.stalled > 0) return { kind: "stalled", count: input.stalled };
  const first = input.referrals === 0;
  return input.canUpload ? { kind: "refer", first } : { kind: "nothing", first };
}
