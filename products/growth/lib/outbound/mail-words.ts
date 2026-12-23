import { HEAD } from "@/lib/brand/head";

export const DOMAIN_REFUSE = {
  companyOwn: "This is your company's own domain. Cold mail from it puts every email your company sends at risk. Buy a separate domain for outreach.",
  starter: "Microsoft's starter domains cannot send outreach. Add a domain you own.",
  empty: "Name the domain you bought for outreach, such as yourcompany-mail.com.",
  address: "Name the domain only, such as yourcompany-mail.com, not an address.",
  notADomain: (domain: string) => `${domain} is not a domain name. Use one such as yourcompany-mail.com.`,
  taken: (domain: string) => `${domain} is one of your outreach domains already.`,
  notFound: "No outreach domain has that id: list_outreach_domains, or Settings, Outreach, names them.",
  hasMailboxes: (domain: string, n: number) => `${domain} still has ${n === 1 ? "a mailbox" : `${n} mailboxes`}. Remove ${n === 1 ? "it" : "them"} first, then the domain.`,
  selector: "A DKIM selector is a short name such as google or selector1: letters, digits and dashes.",
  couldNotCheck: (domain: string) => `${HEAD.name} could not read DNS for ${domain} just now, so nothing changed. Check again in a minute.`,
};

export const MAILBOX_REFUSE = {
  notFound: "No outreach mailbox has that id: list_outreach_mailboxes, or Settings, Outreach, names them.",
  domainNotPassing: "Connect mailboxes on an outreach domain that passes its checks.",
  notOnDomain: (address: string, domain: string) => `${address} is not on ${domain}. Use an address on the outreach domain.`,
  taken: (address: string) => `${address} is connected already.`,
  address: "Give the mailbox's whole address, such as jo@yourcompany-mail.com.",
  ownerNotMember: `The mailbox's owner must be a member who can use ${HEAD.name}.`,
  ownOnly: "You connect your own mailbox. A person who can manage connects one for another member.",
  ownerOrManager: "Only the mailbox's owner or a person who can manage changes it.",
  resumeByTool: "A person resumes a mailbox on its page.",
  raiseByTool: "Raise a limit on the mailbox's page.",
  ceiling: "A mailbox's own ceiling is 1 to 100 a day, or blank for the workspace's.",
  signature: "A signature is plain text, at most 600 characters.",
  removed: "That mailbox was removed.",
  notPaused: "That mailbox is not paused.",
  cannotResume: "A mailbox that is not connected is connected again, not resumed.",
  provider: "Connect a mailbox through Google, Microsoft or another mail service.",
  practice: "A practice mailbox is for the tests and the demo, on a server with a test mailbox.",
  signIn: (answer: string) => `We could not sign in to that mail service: ${answer}`,
};

export const SMTP_REFUSE = {
  smtpHost: "Name the server that sends its mail, such as smtp.yourmailservice.com.",
  imapHost: "Name the server it reads mail from, such as imap.yourmailservice.com.",
  ports: "Each port is a number from 1 to 65535 (SMTP is usually 465 or 587, IMAP 993).",
  security: "Connect over TLS or STARTTLS. A plain connection would send the password unguarded, so it is refused.",
  user: "Give the sign-in name the mail service knows this mailbox by.",
  password: "Give the password the mail service knows this mailbox by (an app password where it offers one).",
  passwordAgain: "A changed server, port, security or sign-in name needs the password typed again: the sealed one only goes where it was given for.",
};

export const OAUTH_REFUSE = {
  notSetUp: (provider: string) => `${provider} is not set up for this server yet: the suite's ${provider} client is added on Foxden's Connections.`,
  lost: "That sign-in was started somewhere else or took too long. Start it again from Settings, Outreach.",
  declined: (provider: string) => `${provider} did not grant the mailbox. Connect it again and allow sending and reading mail.`,
  scopes: (provider: string) => `${provider} granted less than outreach needs: allow both sending and reading mail, then connect again.`,
  noRefresh: (provider: string) => `${provider} did not hand over a lasting sign-in. Connect it again: the consent screen comes up once more.`,
  noAddress: (provider: string) => `${provider} did not say which mailbox signed in. Connect it again.`,
  otherAccount: (signedIn: string, expected: string) => `The sign-in is for ${signedIn}, not ${expected}. Sign in as the outreach mailbox.`,
  reconnect: "The mailbox's sign-in was withdrawn. Its owner connects it again from Settings, Outreach.",
};

export const SYNC_WORDS = {
  cannotRead: (address: string) => `${address} could not be read three times in a row`,
  notTaken: (providerId: string) => `This message could not be read here. Open it in the mailbox itself (its id there: ${providerId}) and answer or stop the person by hand.`,
  unreturnedBounce: (recipient: string) => `A delivery report says mail to ${recipient} could not be delivered, but it does not show which email it was for, so nothing was stopped. If the address is dead, stop them in their sequence yourself.`,
};

export const PAUSED_WORDS: Readonly<Record<string, string>> = {
  blocked: "Paused: a provider refused a send with a block. Look at the mailbox with its provider before you resume it.",
  bounces: "Paused: too many hard bounces. Look at where these addresses came from before you resume it.",
  domain: "Paused: its domain failed two checks in a row.",
  connection: "Paused: it could not sign in or read its mail.",
  person: "Paused by a person.",
  owner_left: "Paused: the person it sends for can no longer use the app. Give its people to another mailbox, or remove it.",
};

export const removedMailboxWords = (owner: string, n: number): string =>
  n === 0
    ? `${owner}'s mailbox was removed. Nobody was waiting on it.`
    : `${owner}'s mailbox was removed. Choose another for ${n === 1 ? "this person" : `these ${n} people`}, or stop them.`;

export const SETTINGS_REFUSE = {
  /** A tool may only tighten: a change that allows more is a person's, on screen. */
  loosenByTool: "Loosen a setting on Settings, Outreach.",
  manage: `Only a person who can manage ${HEAD.name} changes outreach's settings.`,
};

export const OUTREACH_SETTINGS_WORDS = {
  separateAccount: "Keep outreach mailboxes in a separate Google or Microsoft account, so a suspension cannot stop your company's own mail.",
  /** Said plainly before anyone connects one. */
  readAndKept: "Everything that lands in this mailbox is read and kept, and messages that answer no sequence show in the Inbox for your team.",
  ours: "These thresholds are ours: no mail provider publishes one.",
  neverOwn: "never your company's domain",
  noWarmUp: `${HEAD.name} never sends mail only to build a mailbox's name: providers forbid warm-up networks.`,
  supportTitle: "Support",
  supportBlurb: "Culpeo says whether support has an open conversation with someone, never what it is about. Their next outreach email can wait until that conversation is resolved.",
  supportSwitch: "Wait while support is talking to someone",
  supportSwitchHint: "Their next email is looked at again each hour, and their row in the sequence says why it waits. While Culpeo does not answer, emails wait too. Calls, WhatsApp and LinkedIn steps are not held.",
  supportOn: "An email waits while support is talking to its person.",
  supportOff: "Emails no longer wait for support.",
};
