import type { AppId } from "@codefox/shared/contracts/events.ts";
import { productName } from "@/lib/workspace-products";

/**
 * Every word the console's bell says. A notice is fixed copy with a few typed blanks: a product, a count, a
 * schedule's times, and for the New people topic only a person's name or address.
 * **Nothing else is ever written in**: no error text, vendor answer, stack trace, token, key or key prefix, IP
 * address, user agent, OAuth client name, secret, redirect URI, subscription name or URL. The details stay on
 * the page the notice opens. Admin sends no notification mail.
 */

export interface Copy {
  title: string;
  body: string | null;
}

interface PersonBlank {
  name?: string | null;
  email?: string | null;
}

const MAX_NAME = 80;

/** Text that reads like a credential, an error, a stack or an address, not a person. */
function looksUnsafe(value: string): boolean {
  return (
    /\b(cfs|cfa|csk|pfk|sk|pk|ghp|gho|xox[abp])[_-][A-Za-z0-9]|\bAKIA[A-Z0-9]{8}|\beyJ[A-Za-z0-9]/.test(value) ||
    /[A-Za-z0-9+/=_-]{24,}/.test(value) ||
    /:\/\/|\bwww\.|<|>|`|\{|\}/.test(value) ||
    // A path, a query, a user agent or an assignment: no person's name has these.
    /[\\/;=|$%^*\[\]]/.test(value) ||
    /\b(error|exception|errno|econn\w*|etimedout|enotfound|stack|traceback|undefined|null)\b/i.test(value) ||
    /\bat\s+\S+\s+\(/.test(value) ||
    /\b\d{1,3}(\.\d{1,3}){3}\b/.test(value) ||
    /[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,}/i.test(value) ||
    /\b(bearer|token|secret|password|apikey|api_key)\b/i.test(value)
  );
}

/** Null when nothing safe is left. */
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

/** Never anything that is not plainly a name. */
export function personLabel(person: PersonBlank): string {
  const name = clean(person.name);
  if (name) return name;
  const email = clean(person.email);
  return email && EMAIL.test(email) ? email.toLowerCase() : "A new person";
}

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

export const askedForApp = (person: PersonBlank, app: AppId): Copy => ({
  title: `${personLabel(person)} asks for ${productName(app)}`,
  body: "Their page in People opens with it chosen. Save to give it.",
});

export const appGiven = (app: AppId): Copy => ({
  title: `You can use ${productName(app)} now`,
  body: null,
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
  body: `Admin gave up on a delivery after ${plural(count(attempts), "attempt", "attempts")}. Assistants shows which one.`,
});

/** `runs` is `describeSchedule`'s words, or null when there is no next time to name. */
export const schedulePaused = (runs: string | null): Copy => ({
  title: "A scheduled task was paused",
  body: `${runs ? `It ran ${runs}. ` : ""}Its connection or an app refused it, so it does not run again until it is resumed. Ask the assistant that set it up to resume it.`,
});

export const scheduleUnreadable = (): Copy => ({
  title: "A scheduled task was paused",
  body: "Its times could not be read, so it does not run. Ask the assistant that set it up to schedule it again.",
});

export const scheduleFailed = (runs: string | null): Copy => ({
  title: "A scheduled task did not work",
  body: runs
    ? `It runs ${runs} and tries again at its next time. You are told again only after it has worked once.`
    : "It was set to run once, so it does not try again. Ask the assistant that set it up what happened.",
});
