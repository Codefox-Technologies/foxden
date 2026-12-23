/**
 * - signer: fills fields and signs; the only role that owns fields.
 * - approver: opens the document and approves or declines.
 * - viewer: opens the document and acknowledges it.
 * - cc: no token and no turn; only receives the sealed copy.
 * "Participant" is every role with a signing token, a place in the order and a part in completing the
 * document.
 */
export const RECIPIENT_ROLES = ["signer", "approver", "viewer", "cc"] as const;
export type RecipientRole = (typeof RECIPIENT_ROLES)[number];

export const PARTICIPANT_ROLES = ["signer", "approver", "viewer"] as const;
type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export function isParticipantRole(role: string): role is ParticipantRole {
  return (PARTICIPANT_ROLES as readonly string[]).includes(role);
}

export function canOwnFields(role: string): boolean {
  return role === "signer";
}

export const ROLE_LABELS: Record<RecipientRole, string> = {
  signer: "Signer",
  approver: "Approver",
  viewer: "Viewer",
  cc: "CC",
};

/** Never a person's name: "Signer", then "Signer 2". */
export function nextRoleName(role: RecipientRole, taken: Iterable<string | null>): string {
  const used = new Set(taken);
  const label = ROLE_LABELS[role];
  if (!used.has(label)) return label;
  let n = 2;
  while (used.has(`${label} ${n}`)) n++;
  return `${label} ${n}`;
}
