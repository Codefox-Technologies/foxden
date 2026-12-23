import type { SlackContent, SlackMention } from "./render";

// Rows written by earlier versions hold choices that are gone: an incoming webhook (`delivery` 'webhook') sends
// nothing, `content` 'summary' shares no more than metadata, and a mention of a group or a person notifies the
// channel. The rows keep what they hold until somebody saves the settings.

export const contentLevel = (stored: string): SlackContent => (stored === "full" ? "full" : "metadata");

export const mentionKind = (stored: string): SlackMention => (stored === "none" ? "none" : "here");
