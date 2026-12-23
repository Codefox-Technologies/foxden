import { HEAD } from "@/lib/brand/head";
import { HOLD_WHO, waitingWords } from "@/lib/outward/words";
import type { ReplyState } from "@/lib/db/schema/listening";
import { REPLY_SEND_BACK_MAX } from "./reply-limits";

export const REPLY_STATE_WORDS: Record<ReplyState, string> = {
  draft: "Draft",
  waiting: waitingWords(true),
  queued: "Waiting for its turn",
  sending: "Sending",
  sent: "Sent",
  failed: "Did not go",
  unknown: "Not known",
};

export const REPLY_COPY = {
  composerLabel: "Your answer",
  placeholder: "Write an answer…",
  replyingAs: (account: string, network: string) => `${account} on ${network}`,
  from: "From",
  send: "Reply",
  ask: "Ask to send",
  strangerLine: "You are answering someone who did not write to you: keep it useful.",
  answersTitle: "Answers",
  waitingTitle: "An answer waits for a person",
  asks: (who: string) => `${who} asks to send this answer`,
  notKnownTitle: "Not known",
  notKnownLine: "It was sent, nothing came back, and the network cannot be asked whether it arrived. Look at the conversation: is it there?",
  isThere: "It is there",
  isNotThere: "It is not there",
  sendDraft: "Send",
  deleteDraft: "Delete",
  takeBack: "Take it back",
  sentAt: "Sent",
  openOn: (network: string) => `Open on ${network}`,
  released: "Released. It is going now.",
  sentBack: (who: string) => `Sent back to ${who}, with your reason.`,
  confirm: (where: string) => `This answer goes to ${where} now. Once people have seen it, it cannot be called back.`,
  decider: (managers: boolean) => (managers ? HOLD_WHO.managers : HOLD_WHO.anyone),
  whereWords: (network: string, handle: string, post: string | null) => `${network}, from ${handle}${post ? `, under ${post}` : ""}`,
  sentToast: "Sent. It is going now.",
  askedToast: "Asked. It waits for a person who may answer as the company.",
} as const;

export const REPLY_REFUSE = {
  answeredByHand: "Someone already answered this item by hand.",
  notFound: "That answer is not here any more.",
  itemNotFound: "That item is not in the inbox any more.",
  nowhere: (source: string) => `Answer it on ${source}: ${HEAD.name} cannot post there.`,
  account: "Choose one of the company's accounts this item can be answered from.",
  chooseAccount: "Say which of the company's accounts it goes from.",
  empty: "Write the answer first.",
  tooLong: "An answer holds at most 10,000 characters.",
  notDraft: "Only a draft can be changed or sent: this one has already been asked for, sent or settled.",
  notWaiting: "This answer is not waiting for a person any more.",
  notUnknown: "Only an answer whose arrival is not known can be settled like this.",
  onlyDrafts: "Only a draft can be deleted; an answer that went is part of the conversation.",
  changed: "This answer changed since you opened it. Look at it again.",
  oneLive: "Another answer to this item is already waiting or going. Let it finish, or take it back, first.",
  agentRelease: "An assistant asks; a person releases an answer or sends it back, on the item.",
  mayNotRelease: `${HOLD_WHO.managers} while only they may answer as the company.`,
  reason: "Say what should change: whoever asked reads it.",
  reasonLong: `Keep the reason under ${REPLY_SEND_BACK_MAX.toLocaleString("en-GB")} characters.`,
  outcome: "Say whether the answer is there in the conversation or not.",
  broken: (network: string) => `The ${network} account needs reconnecting: reconnect it, then send the answer again.`,
  gone: "That account is no longer connected.",
} as const;

export const REPLY_FINDINGS = {
  overLimit: (network: string, max: number, used: number) => `${network} takes at most ${max.toLocaleString("en-GB")} characters; this is ${used.toLocaleString("en-GB")}.`,
  placeholders: (found: readonly string[]) => `The answer still has ${found.join(", ")}. Fill ${found.length === 1 ? "it" : "them"} in or take ${found.length === 1 ? "it" : "them"} out before it goes.`,
  tellThem: (acct: string) => `Start it with ${acct}, so they are told of your answer.`,
  overBytes: (network: string, max: number, used: number) => `${network} takes at most ${max.toLocaleString("en-GB")} bytes; this is ${used.toLocaleString("en-GB")}.`,
} as const;

export const REPLY_FAILURE = {
  notFound: (network: string) => `${network} no longer has the post this answers, so the answer did not go.`,
} as const;

export const REPLY_NOTICE = {
  asks: (who: string, network: string) => `${who} asks to send an answer on ${network}.`,
  released: (network: string) => `Your answer on ${network} was released.`,
  sentBack: (network: string) => `Your answer on ${network} was sent back.`,
  sent: (network: string) => `Your answer on ${network} went.`,
  failed: (network: string) => `An answer on ${network} did not go.`,
  notKnown: (network: string) => `An answer on ${network} may have gone: say whether it is there.`,
} as const;
