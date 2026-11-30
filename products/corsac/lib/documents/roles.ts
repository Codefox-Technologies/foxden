/**
 * Recipient roles, defined once.
 *
 * - signer: fills fields and signs.
 * - approver: no fields; opens the document and approves or declines.
 * - viewer: no fields; opens the document and acknowledges it ("I have read
 *   this"). Distinct from cc, which only receives the sealed copy.
 * - cc: no ceremony at all, no token, no turn.
 *
 * "Participant" is every role with a ceremony: a signing token, a place in the
 * sequential order, and a part in deciding that the document is complete.
 * Only a signer owns fields.
 */
export const RECIPIENT_ROLES = ["signer", "approver", "viewer", "cc"] as const;
export type RecipientRole = (typeof RECIPIENT_ROLES)[number];

export const PARTICIPANT_ROLES = ["signer", "approver", "viewer"] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export function isParticipantRole(role: string): role is ParticipantRole {
  return (PARTICIPANT_ROLES as readonly string[]).includes(role);
}

/** Only signers can own fields. */
export function canOwnFields(role: string): boolean {
  return role === "signer";
}

/** The word a sender or certificate uses for the role. */
export const ROLE_LABELS: Record<RecipientRole, string> = {
  signer: "Signer",
  approver: "Approver",
  viewer: "Viewer",
  cc: "CC",
};

/**
 * The name a new template role starts with in the builder: what it does
 * ("Signer"), numbered past the names already taken ("Signer 2"), never a
 * person's name (#1049). The sender can type a better one.
 */
export function nextRoleName(role: RecipientRole, taken: Iterable<string | null>): string {
  const used = new Set(taken);
  const label = ROLE_LABELS[role];
  if (!used.has(label)) return label;
  let n = 2;
  while (used.has(`${label} ${n}`)) n++;
  return `${label} ${n}`;
}
