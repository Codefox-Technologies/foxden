import type { FormField, GuideDelivery, GuideNewsletterAsk } from "@/lib/db/schema";
import type { GuideRow } from "./guides";
import { GUIDE_DEFAULTS } from "./words";

/** Pure and client-safe. */
export interface GuideView {
  id: string;
  key: string;
  title: string;
  description: string;
  cover: string;
  fields: readonly FormField[];
  buttonLabel: string;
  afterMessage: string;
  /** The guide's newsletter: its form, topics and consent wording, or null for none. */
  topicBox: TopicBox | null;
  /** with: asking joins it; box: an unticked box. */
  newsletterAsk: GuideNewsletterAsk;
  delivery: GuideDelivery;
  /** closed: switched off, no file yet, or by email only while no email can go; archived: no longer offered. */
  state: "open" | "closed" | "archived";
  /** A burst switched it on, and the server has keys. */
  captcha?: boolean;
}

export interface TopicBox {
  formId: string;
  topics: string[];
  wording: string;
}

export type GuideViewParts = Pick<GuideRow, "id" | "publicKey" | "title" | "description" | "cover" | "fields" | "buttonLabel" | "afterMessage" | "delivery" | "newsletterAsk" | "archivedAt" | "switchedOffAt" | "fileId">;

export function guideViewOf(g: GuideViewParts, box: TopicBox | null): GuideView {
  return {
    id: g.id,
    key: g.publicKey,
    title: g.title,
    description: g.description,
    cover: g.cover,
    fields: g.fields,
    buttonLabel: g.buttonLabel || GUIDE_DEFAULTS.button,
    afterMessage: g.afterMessage || GUIDE_DEFAULTS.after,
    topicBox: box,
    newsletterAsk: g.newsletterAsk,
    delivery: g.delivery,
    // As `takesRequests` says (`./switched-off.ts`), kept here so this file stays free of the server's modules.
    state: g.archivedAt ? "archived" : g.switchedOffAt === null && g.fileId !== null ? "open" : "closed",
  };
}
