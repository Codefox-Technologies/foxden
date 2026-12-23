import { HEAD } from "@/lib/brand/head";
import type { DestinationKind, DestinationState } from "@/lib/db/schema/destinations";

/** Client-safe. */

export const KIND_WORDS: Readonly<Record<DestinationKind, string>> = { slack: "Slack", teams: "Microsoft Teams", webhook: "Webhook" };

export const KIND_HOW: Readonly<Record<DestinationKind, string>> = {
  slack: "In Slack, open your app's Incoming Webhooks page, add one for the channel, and copy its address.",
  teams: "In the channel, open Workflows, choose Send webhook alerts to a channel, finish it, and copy the address it gives.",
  webhook: "An https address of yours that takes a JSON post. Each post is signed: the secret to check it is shown once.",
};

export const STATE_WORDS: Readonly<Record<DestinationState, { label: string; tone: "success" | "quiet" | "danger"; mark: "published" | "paused" | "failed" }>> = {
  on: { label: "On", tone: "success", mark: "published" },
  off: { label: "Off", tone: "quiet", mark: "paused" },
  failing: { label: "Failing", tone: "danger", mark: "failed" },
};

export const DESTINATION_COPY = {
  title: "Slack, Teams and webhooks",
  blurb: `The Slack and Teams channels and the webhooks ${HEAD.name} posts to, for journeys, reports and events.`,
  emptyTitle: `Nothing is posted outside ${HEAD.name} yet`,
  emptyHint: "Add a Slack or Teams channel, or a webhook, then choose it on a journey's step, or choose the events it takes on its page.",
  secretNote: `This is the webhook's signing secret: its receiver checks each post with it. Copy it now: ${HEAD.name} will not show it again.`,
  added: (name: string) => `${HEAD.name} sent a test post to ${name}. It arrived, so it is added.`,
  arrived: (name: string) => `${HEAD.name} sent a test post to ${name}. It arrived.`,
  removeWarning: "Whatever posts here stops posting here. Its address is deleted.",
  usedByHint: "Journey steps choose it themselves, and the events it takes are chosen above; turning it off stops them all at once.",
  usedByNoneTitle: "Nothing posts here yet",
  usedByNone: "Choose it on a journey's step, or choose the events it takes above.",
  copiesLeave: `Posts carry the names, addresses and words of the people they are about, but never for LinkedIn, Reddit or a provider whose terms limit how long their words are kept. Events carry a person's ${HEAD.name} id and their email address, unless a destination's page turns addresses off. A copy in a channel or a receiver is beyond ${HEAD.name}: forgetting a person and the keeping period do not reach it.`,
  suiteEvents: `This page sends ${HEAD.name}'s own events, with each destination's choices. The suite's events from every app, ${HEAD.name}'s among them, are routed in Foxden Admin, under Events.`,
  testLine: (name: string) => `A test post from ${HEAD.name}: posts for ${name} will arrive here.`,
  seeIt: `See it in ${HEAD.name}`,
} as const;

export const DESTINATION_REFUSE = {
  turnOnHeld: (name: string) => `While the hold is on, a tool cannot turn ${name} back on: alerts and journeys would post through it at once. A person turns it on on Settings, Connections, on its own page. Turning one off never waits.`,
  manage: `Only a person who can manage ${HEAD.name} adds, turns on or removes a destination.`,
  agent: "An agent cannot add, turn on or remove a destination: a person who can manage does it, on Settings.",
  notFound: "No such destination.",
  kind: "Choose Slack, Microsoft Teams or Webhook.",
  name: "Give it a name of 1 to 80 characters, such as #marketing.",
  address: "Paste the address it gives you.",
  tooLong: "That address is longer than 2,000 characters.",
  notHttps: "The address must start with https://.",
  credentials: "The address must not carry a user name or a password.",
  port: "A webhook's address must use the standard https port.",
  slack: "A Slack address starts https://hooks.slack.com/services/ and has three parts after it. Copy it again from Slack's Incoming Webhooks page.",
  notPublic: `That address is not on the public internet (a private, local or reserved address). ${HEAD.name} posts only to public https addresses.`,
  unresolved: "That address's host does not answer. Check it and paste it again.",
  testFailed: (said: string) => `The test post did not arrive: ${said} Nothing was added.`,
  tooSoon: (name: string) => `A test was sent to ${name} less than a minute ago. Try again in a minute.`,
  notWebhook: "Only a webhook has a signing secret.",
  confirm: "To remove it, repeat its destination_id in confirm.",
} as const;

export const POST_STATE_WORDS: Readonly<Record<string, string>> = {
  queued: "Waiting",
  sending: "Going",
  posted: "Posted",
  failed: "Failed",
  dropped: "Dropped",
};

export const QUEUE_FULL_WORDS = "The receiver's queue is full (400).";

/** Slack names its refusal in its answer's text; the others are read from the status. */
export function answerWords(kind: DestinationKind, status: number | null, slackSays?: string | null): string {
  const who = kind === "slack" ? "Slack" : kind === "teams" ? "Teams" : "The receiver";
  if (status === null) return `${who} did not answer in time, or could not be reached.`;
  if (kind === "slack" && slackSays) {
    const said = SLACK_SAYS[slackSays];
    if (said) return `Slack says ${said}`;
  }
  if (status >= 200 && status < 300) return `${who} took it (${status}).`;
  if (status === 410) return `${who} says it is gone for good (410).`;
  if (status === 429) return `${who} asked ${HEAD.name} to slow down (429).`;
  if (kind === "teams" && (status === 401 || status === 403)) return `Teams refused it (${status}): the workflow may be off, or limited to people in the organisation.`;
  if (status === 404) return `${who} does not know this address (404).`;
  if (status >= 500) return `${who} had a problem of its own (${status}).`;
  return `${who} refused it (${status}).`;
}

const SLACK_SAYS: Readonly<Record<string, string>> = {
  invalid_payload: `the post was not one it reads. This is ${HEAD.name}'s fault, not the channel's.`,
  no_text: `the post had no text. This is ${HEAD.name}'s fault, not the channel's.`,
  action_prohibited: "an administrator of your Slack stopped posts to this channel.",
  channel_not_found: "the channel is gone, or the app is no longer in it.",
  channel_is_archived: "the channel was archived.",
  no_service: "this incoming webhook was turned off or removed.",
  no_service_id: "this address is missing part of itself.",
  no_team: "the Slack workspace is gone.",
  team_disabled: "the Slack workspace is turned off.",
  invalid_token: "this address no longer works.",
  rollup_error: "it had a problem of its own.",
};

export const failingNotice = (name: string, kind: DestinationKind, said: string) =>
  `${HEAD.name} cannot post to ${name} (${KIND_WORDS[kind]}): ${said} It is tried again when a person presses Try again.`;
