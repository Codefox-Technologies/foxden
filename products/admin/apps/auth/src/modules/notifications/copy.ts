import type { AppId } from "@codefox/shared/contracts/events.ts";
import { productName } from "@/lib/workspace-products";

/**
 * Every word the console's bell says, in one place (product owner: "be careful of what we send people
 * outside of the org"). A notice is fixed copy with a few typed blanks: a product (an app id, named from the registry),
 * a count, and for the New people topic only, the person's display name or address. Nothing else is ever written in:
 * no error text, vendor answer, stack trace, token, key or key prefix, IP address, user agent, OAuth client name,
 * secret or redirect URI, subscription name or URL. The details stay on the console page the notice opens.
 *
 * The bell row and the Desktop notice (the same title and body) are drawn from these templates only. Admin sends no
 * notification mail (`NOTIFICATION_MAIL` in `./topics.ts`), so there is no email copy; one would be a line per topic
 * naming no person, account or address, beside a link behind sign-in.
 */

export interface Copy {
  title: string;
  body: string | null;
}

/** A person as the New people topic may name them: what their sign-in or invitation recorded. */
export interface PersonBlank {
  name?: string | null;
  email?: string | null;
}

const MAX_NAME = 80;

/** Text that reads like a credential, an error, a stack or an address of something rather than a person. */
function looksUnsafe(value: string): boolean {
  return (
    /\b(cfs|cfa|csk|pfk|sk|pk|ghp|gho|xox[abp])[_-][A-Za-z0-9]|\bAKIA[A-Z0-9]{8}|\beyJ[A-Za-z0-9]/.test(value) ||
    /[A-Za-z0-9+/=_-]{24,}/.test(value) ||
    /:\/\/|\bwww\.|<|>|`|\{|\}/.test(value) ||
    // A path, a query, a user agent ("Mozilla/5.0 (X11; ...)") or an assignment: no person's name has these.
    /[\\/;=|$%^*\[\]]/.test(value) ||
    /\b(error|exception|errno|econn\w*|etimedout|enotfound|stack|traceback|undefined|null)\b/i.test(value) ||
    /\bat\s+\S+\s+\(/.test(value) ||
    /\b\d{1,3}(\.\d{1,3}){3}\b/.test(value) ||
    /[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,}/i.test(value) ||
    /\b(bearer|token|secret|password|apikey|api_key)\b/i.test(value)
  );
}

/** Control and direction characters out, whitespace folded, length capped; null when nothing safe is left. */
function clean(value: string | null | undefined): string | null {
  if (!value) return null;
  const folded = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!folded || folded.length > MAX_NAME || looksUnsafe(folded)) return null;
  return folded;
}

const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** The person's display name, else their address, else "A new person": never anything that is not plainly a name. */
export function personLabel(person: PersonBlank): string {
  const name = clean(person.name);
  if (name) return name;
  const email = clean(person.email);
  return email && EMAIL.test(email) ? email.toLowerCase() : "A new person";
}

/** A count as a whole, non-negative number. */
const count = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const invitationAccepted = (person: PersonBlank): Copy => ({
  title: `${personLabel(person)} accepted their invitation`,
  body: "Their product access is on their page in People.",
});

export const joinedByDomain = (person: PersonBlank): Copy => ({
  title: `${personLabel(person)} signed in for the first time`,
  body: "They joined by your company's email domain, without an invitation.",
});

export const madeOwnerByDomain = (person: PersonBlank): Copy => ({
  title: `${personLabel(person)} was made a workspace owner by your domain`,
  body: "Signing in with an address on your company's domain made them an owner of this console.",
});

export const productUnreachable = (app: AppId): Copy => ({
  title: `${productName(app)} stopped answering Admin`,
  body: "Restart it from its row on Products. People using it cannot reach it until it is back.",
});

export const productAnswering = (app: AppId): Copy => ({
  title: `${productName(app)} is answering Admin again`,
  body: null,
});

export const productNeedsAttention = (app: AppId, items: number): Copy => ({
  title: `${productName(app)} needs attention: ${plural(count(items), "setup item", "setup items")}`,
  body: "Workspace setup says what each one turns off and how to fix it.",
});

export const aiRefusing = (app: AppId): Copy => ({
  title: `${productName(app)}'s AI calls are being refused`,
  body: "Its page in the AI gateway says why and what clears it.",
});

export const assistantConnected = (): Copy => ({
  title: "A new connection was authorized",
  body: "An assistant can now act through the foxden gateway. The activity log records who authorized it.",
});

export const agentKeyCreated = (): Copy => ({
  title: "A gateway key was made for an agent",
  body: "Revoke it on the agent's page if nobody here expected it.",
});

export const agentClientCreated = (): Copy => ({
  title: "A machine client was made for an agent",
  body: "Remove it on the agent's page if nobody here expected it.",
});

export const deliveryFailing = (attempts: number): Copy => ({
  title: "An agent event endpoint keeps failing",
  body: `Admin gave up on a delivery after ${plural(count(attempts), "attempt", "attempts")}. Agent events shows which endpoint.`,
});
