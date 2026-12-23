import type { ActivityLine, AreaWords } from "@/lib/audit/words";
import { languageLabel } from "@/lib/languages/codes";

const language = (l: ActivityLine, key = "language"): string => (typeof l.meta[key] === "string" ? languageLabel(l.meta[key] as string) : "a language");

export const languagesWords: AreaWords = {
  "language.turned_on": (l) => `Turned on ${language(l)}`,
  "language.turned_off": (l) => `Turned off ${language(l)}`,
  "language.default_changed": (l) => `Made ${language(l)} the default language${typeof l.meta.from === "string" ? `, in place of ${language(l, "from")}` : ""}`,
  "language.footer_changed": (l) => `Changed the words under every email in ${language(l)}`,
  "campaign.translation_made": (l) => `Made an email's translation into ${language(l)}${l.meta.from === "studio" ? " from the studio's draft" : ""}${l.meta.by_tool === true ? " through a tool" : ""}`,
  "campaign.translation_changed": (l) => `Changed an email's translation into ${language(l)}${l.meta.by_tool === true ? " through a tool" : ""}${l.meta.back_to_draft === true ? "; it is a draft again until a person marks it ready" : ""}`,
  "campaign.translation_readied": (l) => `Marked an email's translation into ${language(l)} ready: it rides when the email starts`,
  "campaign.translation_unreadied": (l) => `Took back the ready mark on an email's translation into ${language(l)}`,
  "campaign.translation_removed": (l) => `Removed an email's translation into ${language(l)}`,
  "journey.translation_made": (l) => `Made a journey email's translation into ${language(l)}${l.meta.by_tool === true ? " through a tool" : ""}`,
  "journey.translation_changed": (l) => `Changed a journey email's translation into ${language(l)}${l.meta.by_tool === true ? " through a tool" : ""}${l.meta.back_to_draft === true ? "; it is a draft again until a person marks it ready" : ""}`,
  "journey.translation_readied": (l) => `Marked a journey email's translation into ${language(l)} ready: it freezes with the journey's next publish`,
  "journey.translation_unreadied": (l) => `Took back the ready mark on a journey email's translation into ${language(l)}`,
  "journey.translation_removed": (l) => `Removed a journey email's translation into ${language(l)}`,
};
