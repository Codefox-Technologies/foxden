import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { InvalidStateError, ValidationError } from "./errors";

/**
 * No database: delegateCeremony gathers the facts under the document lock and calls this before it writes
 * anything.
 */

const MAX_DELEGATE_REASON_CHARS = 500;
const MAX_DELEGATE_NAME_CHARS = 200;

interface DelegationFacts {
  allowed: boolean;
  recipient: { id: string; role: string; completedAt: Date | null; declinedAt: Date | null };
  /** Consent is the first step of signing. */
  consented: boolean;
  /** Sender prefills do not count. */
  completedAField: boolean;
  onDocument: { email: string }[];
  /** Null when the document has no owner. */
  ownerEmail: string | null;
  to: { name: string; email: string };
  reason: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function assertDelegable(f: DelegationFacts): void {
  if (!f.allowed)
    throw new InvalidStateError("The sender has not allowed signers to delegate on this document");
  if (f.recipient.role !== "signer") throw new InvalidStateError("Only a signer can delegate");
  if (f.recipient.completedAt) throw new InvalidStateError("You have already signed this document");
  if (f.recipient.declinedAt) throw new InvalidStateError("You have declined this document");
  if (f.consented || f.completedAField)
    throw new InvalidStateError(
      "You have already started signing, so this can no longer be passed to someone else. " +
        "Finish signing, or decline and ask the sender to reissue.",
    );

  if (!f.to.name.trim()) throw new ValidationError("The new signer's name is required");
  if (f.to.name.trim().length > MAX_DELEGATE_NAME_CHARS)
    throw new ValidationError(`A name is at most ${MAX_DELEGATE_NAME_CHARS} characters`);
  if (!isEmailAddress(f.to.email.trim()))
    throw new ValidationError("That does not look like an email address");
  if (!f.reason.trim()) throw new ValidationError("A reason is required");
  if (f.reason.trim().length > MAX_DELEGATE_REASON_CHARS)
    throw new ValidationError(`The reason is at most ${MAX_DELEGATE_REASON_CHARS} characters`);

  // Includes the delegator: passing it to yourself would only burn a link rotation and an email.
  if (f.onDocument.some((r) => same(r.email, f.to.email)))
    throw new ValidationError("That address is already on this document");
  // A sender who did not put themselves on the document is not a party, and a signer must not route it back to
  // them. One who did is covered by the rule above.
  if (f.ownerEmail && same(f.ownerEmail, f.to.email))
    throw new ValidationError("The sender is not a signer on this document");
}
