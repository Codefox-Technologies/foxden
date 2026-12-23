/**
 * Pure. The order: an unsigned agreement, since nothing is agreed until it is in place; commission windows
 * closing within `portal_closing_soon_days`; referrals that have not moved in `portal_stalled_days`, as a
 * count and a link, never a notification; otherwise introduce someone, or say there is nothing to do.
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
