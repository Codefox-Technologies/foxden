import {
  adminConnected,
  bugReportDestination,
  codefoxAuthConfig,
  entraConfig,
  type Env,
  googleOidcConfig,
  libraryFilingPeer,
  suiteEventDestination,
} from "@/lib/config/env";

/** A party this instance really sends data to. */
interface Subprocessor {
  party: string;
  purpose: string;
  data: string;
  when: string;
}

/** `tsaUrls` is null when it could not be read: the row then names no authority. */
export interface InstanceFacts {
  tsaUrls: string[] | null;
  webhookCount: number;
  /** `aiReady`: connected is not enough without an AI key. */
  aiReady: boolean;
}

/**
 * Null for an IP address or an internal name, which would map the operator's network on a public page, and for
 * a value that will not parse: it may hold a password, so it is never echoed.
 */
const publicHostOf = (url: string): string | null => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const named = host.includes(".") && !host.startsWith("[") && !/^[\d.]+$/.test(host);
    return named && !/\.(internal|intranet|local|localhost|lan|corp|home\.arpa|svc)$/.test(host) ? host : null;
  } catch {
    return null;
  }
};

const at = (name: string, url: string, unnamed: string): string => {
  const host = publicHostOf(url);
  return host ? `${name} at ${host}` : unnamed;
};

/**
 * From this instance's own configuration. Adding an outbound dependency means adding a row here. Names and
 * public hosts only, never a key or a private address: the page is public.
 */
export function subprocessors(e: Env, facts: InstanceFacts): Subprocessor[] {
  const rows: Subprocessor[] = [];
  const add = (party: string, purpose: string, data: string, when: string) => rows.push({ party, purpose, data, when });

  if (e.HOSTING_PROVIDER)
    add(e.HOSTING_PROVIDER, "Hosting for this instance", "Everything at rest, as the infrastructure provider", "Always");

  const relay = e.EMAIL_BACKEND === "resend" ? "Resend" : e.EMAIL_BACKEND === "smtp" ? at("SMTP relay", e.SMTP_URL ?? "", "The operator's SMTP relay") : null;
  if (relay)
    add(
      relay,
      "Transactional email: invitations, reminders, completion and decline notices",
      "Recipient name, email address, document title",
      "On every email this instance sends",
    );

  if (e.TSA_ENABLED) {
    const authorities = [...new Set((facts.tsaUrls ?? []).map(publicHostOf).filter((h) => h !== null))];
    add(
      authorities.length ? authorities.join(", ") : "RFC 3161 timestamp authorities",
      "Trusted time over the seal and over audit-chain heads",
      "A SHA-256 digest only, never document content or identities",
      "On every seal and anchor",
    );
  }

  // Nothing is sent when Admin is not connected or holds no AI key. What the model sees is bounded in
  // lib/autofields/party-llm.ts.
  if (adminConnected(e) && facts.aiReady)
    add(
      "The AI provider set in Foxden Admin",
      "Optional help in the builder: which signer a detected field belongs to",
      "Signers' names and short field labels. Never the PDF",
      "Only when a sender detects fields on a document with several signers",
    );

  if (googleOidcConfig(e) && !codefoxAuthConfig(e))
    add("Google", "Operator sign-in via OAuth", "Name and email address of operators, never of signers", "At each Google sign-in");

  if (entraConfig(e) && !codefoxAuthConfig(e))
    add("Microsoft", "Operator sign-in via OAuth", "Name and email address of operators, never of signers", "At each Microsoft sign-in");

  if (adminConnected(e) || codefoxAuthConfig(e))
    add("Foxden Admin", "Central sign-in and access grants for operators", "Operator identity only", "At sign-in and on access changes");

  const events = suiteEventDestination(e);
  if (events)
    add(
      publicHostOf(events.url) ? `Suite events to ${publicHostOf(events.url)}` : "Suite events to the operator's own server",
      "Telling this organization's CRM what happened to a document",
      "Document title, signers' names and email addresses, and a reference to the sealed PDF",
      "As a document moves",
    );

  const library = libraryFilingPeer(e);
  if (library)
    add(at("Vulpes Library", library.origin, "Vulpes Library"), "Filing signed documents", "The signed documents Settings says are filed", "While filing is on in Settings");

  const pulse = bugReportDestination(e);
  if (pulse)
    add(at("Pulse", pulse.origin, "Pulse"), "Bug reports from operators", "What the person writes, and the page they were on", "Only when an operator sends one");

  if (facts.webhookCount > 0)
    add(
      "Webhook endpoints registered here",
      "Document events, to the addresses this instance's managers chose",
      "Document id, title and status",
      "On each event an endpoint subscribes to",
    );

  return rows;
}
