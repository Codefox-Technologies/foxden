import { HEAD } from "@/lib/brand/head";
import type { AudienceRule, ConsentBasis, ConsentSource, ContactSource, SubscriptionState, SuppressionReason } from "@/lib/db/schema";

/** A refusal names what only a person who can manage may do, in the suite's level words, never a stored role. */

export const REFUSE = {
  rule: `Only a person who can manage ${HEAD.name} can choose who a topic reaches.`,
  archiveTopic: `Only a person who can manage ${HEAD.name} can archive a topic.`,
  restoreTopic: `Only a person who can manage ${HEAD.name} can bring back an archived topic.`,
  restoreTaken: "A topic in use has that name: rename it first, then bring this one back.",
  topicInUse: (campaign: string) =>
    `"${campaign}" goes out on this topic and is not done yet: archive the topic, or change who it reaches, once that email is sent or cancelled.`,
  unsuppress: `Only a person who can manage ${HEAD.name} can take an address off the do-not-mail list.`,
  erase: `Only a person who can manage ${HEAD.name} can erase a contact.`,
  export: `Only a person who can manage ${HEAD.name} can export contacts.`,
  /** It came from the address's own mail server or owner, so a person decides. */
  agentUnsuppress:
    "An agent cannot take a bounced or complained address off the do-not-mail list. A person who can manage " +
    `${HEAD.name} does that, on the Do not mail page.`,
} as const;

export const RULE_COPY: Readonly<Record<AudienceRule, { label: string; sentence: string }>> = {
  subscribed: {
    label: "Only people who subscribed",
    sentence: "Mail on this topic reaches only contacts who asked for it.",
  },
  customers: {
    label: "Subscribers and customers",
    sentence: "Mail on this topic also reaches contacts you subscribed as existing customers, who can unsubscribe at any time.",
  },
  not_unsubscribed: {
    label: "Everyone who has not unsubscribed",
    sentence: "Mail on this topic reaches every contact except those who unsubscribed from it: for notices they need, such as a change to your service.",
  },
};

export const AUDIENCE_RULES = Object.keys(RULE_COPY) as AudienceRule[];

/** `none` is no record at all. */
export const STATE_COPY: Readonly<Record<SubscriptionState | "none", string>> = {
  subscribed: "Subscribed",
  unsubscribed: "Unsubscribed",
  pending: "Waiting to confirm",
  none: "Not subscribed",
};

export const BASIS_COPY: Readonly<Record<ConsentBasis, string>> = {
  consent: "they asked",
  customer: "an existing customer",
  legitimate_interest: "legitimate interest",
  unknown: "not recorded",
};

export const CONSENT_SOURCE_COPY: Readonly<Record<ConsentSource, string>> = {
  member: "on a screen",
  agent: "by an agent",
  import: "from an import",
  form: "from a subscribe form",
  fennec: "from Customers",
  contact: "by the contact",
  journey: "by a journey",
};

export const SOURCE_COPY: Readonly<Record<ContactSource, string>> = {
  added: "Added by hand",
  import: "Imported",
  form: "Subscribe form",
  fennec: "From Customers",
  guide: "Asked for a guide",
};

export const CONTACT_SOURCES = Object.keys(SOURCE_COPY) as ContactSource[];

export const REASON_COPY: Readonly<Record<SuppressionReason, string>> = {
  unsubscribed: "Unsubscribed",
  bounced: "Bounced",
  complained: "Marked as spam",
  manual: "Added by hand",
  fennec: "Unsubscribed in Fennec",
};

export const SUPPRESSION_REASONS = Object.keys(REASON_COPY) as SuppressionReason[];

export const NOT_MAILABLE_COPY = {
  topic_archived: "The topic is archived.",
  archived: "The contact is archived.",
  suppressed: "The address is on the do-not-mail list.",
  unsubscribed: "They unsubscribed from this topic.",
  pending: "They have not confirmed their subscription yet.",
  basis: "They are subscribed as a customer, and this topic mails only people who asked for it.",
  not_subscribed: "They have not subscribed to this topic.",
} as const;

export type NotMailable = keyof typeof NOT_MAILABLE_COPY;

export const LIMITS = {
  name: 120,
  company: 200,
  tag: 50,
  tags: 50,
  attributeKey: 60,
  attributeValue: 500,
  attributes: 50,
  topicName: 80,
  topicDescription: 300,
  note: 500,
  statement: 500,
  bulk: 1000,
} as const;

const NUMBER = new Intl.NumberFormat("en-GB");

export const figure = (n: number): string => NUMBER.format(n);

export const count = (n: number, one: string, many: string): string => `${figure(n)} ${n === 1 ? one : many}`;

/** An address loses the number its owner added ("viktor.nakamura.51@" reads VN, not V5). */
export const faceName = (name: string): string => (name.includes("@") ? name.replace(/[.\-_+]?\d+(?=@)/, "") : name);
