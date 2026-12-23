import type { AreaWords } from "@/lib/audit/words";
import { SOURCE_WORDS } from "@/lib/studio/words";

const sources = (meta: Record<string, unknown>) =>
  (Object.keys(SOURCE_WORDS) as Array<keyof typeof SOURCE_WORDS>)
    .filter((s) => typeof meta[s] === "boolean")
    .map((s) => `${SOURCE_WORDS[s].label.toLowerCase()} ${meta[s] ? "on" : "off"}`)
    .join(", ");

export const studioWords: AreaWords = {
  "studio.voice_changed": ({ meta }) => `saved the brand voice as version ${String(meta.version)}${typeof meta.fields === "string" && meta.fields ? ` (${meta.fields.replace(/_/g, " ").replace(/,/g, ", ")})` : ""}`,
  "studio.voice_restored": ({ meta }) => `put the brand voice back to version ${String(meta.from)}, saved as version ${String(meta.version)}`,
  "studio.settings_changed": ({ meta }) =>
    [sources(meta) ? `changed what the studio may read: ${sources(meta)}` : "", typeof meta.say_ai_pictures === "boolean" ? `turned ${meta.say_ai_pictures ? "on" : "off"} saying a picture is made with AI in its description` : ""].filter(Boolean).join("; ") ||
    "changed what the studio may read: no change",
  "studio.draft_made": ({ meta }) => {
    const what = meta.kind === "post" ? (meta.place === "series_gap" ? "a post for a series' empty week" : "a post") : meta.kind === "page" ? (meta.place === "page_block" ? "a page block" : "a page") : meta.kind === "blog_post" ? "a blog post" : meta.place === "journey_email" ? "a journey's email" : "an email";
    return `${meta.routine ? `a routine drafted ${what}` : meta.how === "quotes" ? "started a draft from a customer's words" : `had the studio draft ${what}`}${typeof meta.material === "number" && meta.material ? `, reading ${meta.material} ${meta.material === 1 ? "piece" : "pieces"} of material` : ""}${meta.via === "tool" ? ", through a tool" : ""}`;
  },
  "studio.draft_used": ({ meta }) =>
    `made a studio draft into ${meta.as === "template" ? "a template" : meta.as === "post" ? "a draft post" : meta.as === "page" ? "a page draft" : meta.as === "journey_email" ? "a journey's draft email" : meta.as === "blog_post" ? "a blog post draft" : "an email"}${meta.via === "editor" ? ", in its editor" : ""}`,
  "studio.draft_discarded": () => "discarded a studio draft",
  "studio.draft_restored": () => "restored a discarded studio draft",
  "studio.routine_created": ({ meta }) => `made a routine that drafts ${meta.kind === "after_meeting" ? "after meetings" : meta.kind === "weekly" ? "weekly" : "monthly"}`,
  "studio.routine_changed": ({ meta }) => `changed a routine${meta.fields ? ` (${String(meta.fields).replace(/,/g, ", ")})` : ""}`,
  "studio.routine_switched": ({ meta }) => (meta.on ? "switched a routine on" : "switched a routine off"),
  "studio.routine_removed": () => "removed a routine",
  "studio.routine_run_asked": () => "asked a routine to run now",
  "studio.routine_paused": () => "paused a routine: its owner can no longer use the app",
  "studio.release_template_set": () => "chose the release template customers sign in Corsac",
  "studio.release_sent": () => "sent a customer a release to sign in Corsac",
  "studio.release_closed": ({ meta }) => `a customer's release in Corsac closed: ${String(meta.state ?? "")}`,
  "post.series_changed": () => "changed what a series is about",
  "image.made": ({ meta }) => `made ${typeof meta.shape === "string" && meta.shape ? `a ${meta.shape}` : "a"} picture with AI`,
};
