import { HEAD } from "@/lib/brand/head";
import type { MailServiceKind, MailServiceState, MailServiceUse } from "@/lib/db/schema";

export const KIND_WORDS: Readonly<Record<MailServiceKind, string>> = {
  suite: "Foxden's mail service",
  ses: "Amazon SES",
  postmark: "Postmark",
  smtp: "Another mail server",
};

export const USE_WORDS: Readonly<Record<MailServiceUse, { label: string; tone: "accent" | "neutral" }>> = {
  main: { label: "Main", tone: "accent" },
  fallback: { label: "Fallback", tone: "neutral" },
};

export const STATE_WORDS: Readonly<Record<MailServiceState, { label: string; tone: "success" | "warning" | "danger" | "quiet" }>> = {
  unchecked: { label: "Not checked", tone: "quiet" },
  ready: { label: "Taking mail", tone: "success" },
  resting: { label: "Resting", tone: "warning" },
  refused: { label: "Stopped by the provider", tone: "danger" },
  unreadable: { label: "Enter its key again", tone: "danger" },
};

export const FALLBACK_RULE =
  "The fallback takes over only while the main cannot be reached, refuses its key, or has used up its quota. It never takes over when a service stops your account for bounces or complaints.";

/** What an Amazon SES key needs, and nothing else. */
export const SES_POLICY = JSON.stringify(
  {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["ses:SendEmail", "ses:GetAccount", "ses:GetEmailIdentity", "ses:GetConfigurationSet"], Resource: "*" }],
  },
  null,
  2,
);

export const SES_STEPS = [
  { title: "An IAM user with this policy", description: "Make an access key for it. Never use your account's root key." },
  { title: "Production access", description: "Out of the sandbox, Amazon sends to anyone; in it, only to addresses you verified, 200 a day." },
  { title: "Your sending domain", description: "Verified with Easy DKIM, and a custom MAIL FROM domain, such as bounce.news.example.com." },
  { title: "A configuration set", description: `${HEAD.name} sends with it, and its event destination later carries the reports.` },
] as const;

/** Amazon's endpoints list. */
export const SES_REGIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "us-east-1", label: "US East (N. Virginia)" },
  { value: "us-east-2", label: "US East (Ohio)" },
  { value: "us-west-1", label: "US West (N. California)" },
  { value: "us-west-2", label: "US West (Oregon)" },
  { value: "ca-central-1", label: "Canada (Central)" },
  { value: "eu-west-1", label: "Ireland" },
  { value: "eu-west-2", label: "London" },
  { value: "eu-west-3", label: "Paris" },
  { value: "eu-central-1", label: "Frankfurt" },
  { value: "eu-north-1", label: "Stockholm" },
  { value: "eu-south-1", label: "Milan" },
  { value: "af-south-1", label: "Cape Town" },
  { value: "me-south-1", label: "Bahrain" },
  { value: "il-central-1", label: "Tel Aviv" },
  { value: "ap-south-1", label: "Mumbai" },
  { value: "ap-southeast-1", label: "Singapore" },
  { value: "ap-southeast-2", label: "Sydney" },
  { value: "ap-southeast-3", label: "Jakarta" },
  { value: "ap-northeast-1", label: "Tokyo" },
  { value: "ap-northeast-2", label: "Seoul" },
  { value: "ap-northeast-3", label: "Osaka" },
  { value: "sa-east-1", label: "Sao Paulo" },
  { value: "us-gov-west-1", label: "AWS GovCloud (US-West)" },
];

export const regionName = (region: string | undefined): string => SES_REGIONS.find((r) => r.value === region)?.label ?? region ?? "";

/** Never the far end's own words. */
export type MailFailure = "blocked" | "connect" | "login" | "protocol" | "certificate";
export const MAIL_FAILURE_WORDS: Readonly<Record<MailFailure, (host: string) => string>> = {
  blocked: (host) => `${host} is not a public address: ${HEAD.name} connects only to mail servers on the internet.`,
  connect: (host) => `${host} could not be reached.`,
  login: (host) => `${host} refused the sign-in.`,
  protocol: (host) => `${host} did not answer as a mail server.`,
  certificate: (host) => `${host}'s certificate could not be checked.`,
};

export const SERVICE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change its mail services.`,
  agent: "An assistant cannot add a mail service, change one's connection or choose which carries the mail: a person does that on Settings, Sending.",
  notFound: "No mail service has that id: list_mail_services names them.",
  kind: "Choose Amazon SES, Postmark or another mail server.",
  name: "Give the service a name of 1 to 80 characters.",
  nameTaken: (name: string) => `A mail service is already called "${name}". Choose another name.`,
  region: "Choose the region your Amazon SES account sends from.",
  configurationSet: `Give the name of the configuration set ${HEAD.name} sends with.`,
  sesKeys: "Give the access key id and its secret access key.",
  postmarkToken: "Give the server API token of the Postmark server that sends your marketing mail.",
  stream: "Give the id of a Broadcasts message stream, such as broadcast.",
  host: "Give the mail server's host name, such as relay.example.com.",
  port: "Give a mail port: 465 for TLS, 587 or 2525 for STARTTLS, or 25.",
  privateHost: (host: string) => MAIL_FAILURE_WORDS.blocked(host),
  security: "Choose TLS or STARTTLS. A password never crosses the network in clear.",
  user: "Give the user name the mail server signs in with.",
  password: "Give the password the mail server signs in with.",
  practiceOff: "A practice service needs this server's test mailbox, and this server has none: it would send nothing and say it did.",
  suite: `Foxden's mail service is set in Foxden Admin, or in this server's settings: ${HEAD.name} cannot change or remove it.`,
  inUse: (name: string) => `${name} is in use. Stop using it first, then remove it.`,
  removed: (name: string) => `${name} was removed.`,
  unreadable: (name: string) => `${name}'s key no longer opens on this server. Enter its key again on its page.`,
  notReady: (name: string) => `${name} has not passed a check yet. Check it now, then choose it again.`,
  sandbox: (name: string) =>
    `${name} is in Amazon's sandbox: Amazon sends only to addresses you verified there, 200 a day. Ask Amazon for production access first.`,
  transactional: (name: string, stream: string) =>
    `${name}'s stream ${stream} is not a Broadcasts stream. Postmark keeps marketing mail on a Broadcasts stream: make one, and give its id.`,
  mainIsNotFallback: (name: string) => `${name} is the main service. Make another one the main first.`,
  domainNotPassing: (domain: string, name: string, count: number) =>
    `${domain}${count > 1 ? ` and ${count - 1} more of your senders' domains` : ""} ${count > 1 ? "do" : "does"} not pass on ${name} yet: add the records its page shows, check again, then make it main.`,
  checkFailed: (words: string) => `The check did not pass, so nothing was saved: ${words}`,
  fallbackNotPromoted: (domain: string, name: string, count: number) =>
    `${name} stays the fallback and nothing carries the mail now: ${domain}${count > 1 ? ` and ${count - 1} more of your senders' domains` : ""} ${count > 1 ? "do" : "does"} not pass on it. Sends pause until a person chooses a main on Settings, Sending.`,
} as const;

export function kindLine(kind: MailServiceKind, settings: { region?: string; host?: string; stream?: string }, suiteWords: string): string {
  switch (kind) {
    case "suite":
      return suiteWords;
    case "ses":
      return `${KIND_WORDS.ses}, ${regionName(settings.region)}`;
    case "postmark":
      return `${KIND_WORDS.postmark}, the ${settings.stream ?? ""} stream`;
    case "smtp":
      return `${KIND_WORDS.smtp}, ${settings.host ?? ""}`;
  }
}

export function cannotWordsFor(name: string, cause: string | null): string {
  switch (cause) {
    case "key":
      return `${name} refused its key`;
    case "capacity":
      return `${name} has used up its quota for now`;
    case "setup":
      return `${name} is not set up for this mail`;
    default:
      return `${name} could not be reached`;
  }
}

export const MAILBOX_STATE_WORDS: Readonly<Record<"unchecked" | "reading" | "failing" | "unreadable", { label: string; tone: "success" | "danger" | "quiet" }>> = {
  unchecked: { label: "Not checked", tone: "quiet" },
  reading: { label: "Reading", tone: "success" },
  failing: { label: "Failing", tone: "danger" },
  unreadable: { label: "Enter its password again", tone: "danger" },
};

export const MAILBOX_EMPTY = `For a mail server that sends no reports: ${HEAD.name} reads the bounce reports that come back to one mailbox, and puts addresses that will not take mail on the do-not-mail list.`;
