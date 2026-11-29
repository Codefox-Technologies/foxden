export interface Disclosure {
  text: string;
  privacyUrl?: string;
}

export interface DisclosureInput {
  orgName: string;
  operatorContact: string | null;
  retention: { responseDays: number | null } | null;
  recordIp: boolean;
  captureUtm: boolean;
  headHtmlHosts: string[];
  aiProvider?: string | null;
  privacyUrl?: string;
  privacyLine?: string;
}

function list(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/**
 * Assemble the respondent-facing disclosure from the settings that actually
 * govern this form. Optional facts are omitted instead of guessed.
 */
export function buildDisclosure(input: DisclosureInput): Disclosure {
  const orgName = input.orgName.trim();
  const operatorContact = input.operatorContact?.trim();
  const sentences = [
    orgName
      ? `This form is operated by ${orgName}${operatorContact ? `; contact ${operatorContact}` : ""}.`
      : operatorContact ? `For questions about this form, contact ${operatorContact}.` : "This form is operated by the owner of this site.",
  ];

  if (input.retention) {
    sentences.push(input.retention.responseDays === null
      ? "Answers are kept indefinitely."
      : `Answers are kept for ${input.retention.responseDays} days.`);
  }
  if (input.recordIp) sentences.push("Your IP address is recorded.");
  if (input.captureUtm) sentences.push("Marketing tags from the link you followed are recorded.");
  if (input.aiProvider) {
    sentences.push(`The form owner may use AI tools (provider: ${input.aiProvider}) to summarise answers.`);
  }

  const hosts = [...new Set(input.headHtmlHosts.map((host) => host.trim()).filter(Boolean))];
  if (hosts.length > 0) {
    sentences.push(`Third-party scripts may load from ${list(hosts)}.`);
  }

  sentences.push("You can download or delete your answers from the link on the confirmation screen.");
  const privacyLine = input.privacyLine?.trim();
  if (privacyLine) sentences.push(privacyLine);

  const privacyUrl = input.privacyUrl?.trim();
  return {
    text: sentences.join(" "),
    ...(privacyUrl ? { privacyUrl } : {}),
  };
}
