import type { AreaWords } from "@/lib/audit/words";

const version = (meta: Record<string, unknown>) => (typeof meta.version === "number" ? ` version ${meta.version}` : "");
const days = (n: unknown) => (n === 0 || n === undefined || n === null ? "from now on" : `scoring the last ${n} days`);

export const scoringWords: AreaWords = {
  "scoring.draft_changed": (l) => `changed the draft of the score rules${version(l.meta)}`,
  "scoring.draft_discarded": (l) => `discarded the draft of the score rules${version(l.meta)}`,
  "scoring.published": (l) => `published the score rules${version(l.meta)}, ${days(l.meta.rescore_days)}`,
  "scoring.asked": (l) => `asked to publish the score rules${version(l.meta)}; it waits for a person`,
  "scoring.sent_back": (l) => `sent back the score rules${version(l.meta)}`,
  "scoring.turned_off": () => "turned scoring off",
  "scoring.points_added": (l) => `added ${typeof l.meta.points === "number" && l.meta.points > 0 ? "+" : ""}${l.meta.points ?? ""} points to a person's score`,
  "scoring.stopped": (l) => (l.meta.how === "person" ? "a person asked not to be scored, on their preferences page" : "recorded that a person asked not to be scored"),
  "scoring.started_again": () => "a person asked to be scored again, on their preferences page",
};
