import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import { humanizeOption } from "./constants";
import { defaultStageLabel, LEAD_STAGES, parseStageLabels, serializeStageLabels, stageLabel } from "./stage-labels";

const refuse = (m: string): never => {
  throw new Error(m);
};

/**
 * The funnel's WORDS are configuration; its shape is not. These assert the line
 * between the two, because the whole safety of the change rests on it: the slug
 * is what is stored, in `leads.status`, in every `audit_events` payload, in
 * every activity title and in every CSV a client has already downloaded. A
 * label is a display decision and can be undone; a slug rename would be
 * retroactive data loss with no error message.
 */
describe("parseStageLabels", () => {
  it("reads the pairs a client typed", () => {
    expect(parseStageLabels("discovery_booked=Site survey booked, contacted=Reached", refuse)).toEqual([
      "discovery_booked=Site survey booked",
      "contacted=Reached",
    ]);
  });

  it("is empty for an instance that has never touched it", () => {
    expect(parseStageLabels("", refuse)).toEqual([]);
    expect(parseStageLabels(null, refuse)).toEqual([]);
  });

  // Any key a stage can have parses (an admin's own stage); setSetting holds the key to the list.
  it("refuses what is not a stage's key at all", () => {
    expect(() => parseStageLabels("Site Survey=Survey", refuse)).toThrow(/not one of the lead stages/);
    expect(parseStageLabels("site_survey=Survey", refuse)).toEqual(["site_survey=Survey"]);
  });

  it("refuses a bare word, because a label without its stage means nothing", () => {
    expect(() => parseStageLabels("Site survey booked", refuse)).toThrow(/stage=Label/);
  });

  it("refuses a blank label and an over-long one", () => {
    expect(() => parseStageLabels("contacted=", refuse)).toThrow(/Give contacted a label/);
    expect(() => parseStageLabels(`contacted=${"x".repeat(41)}`, refuse)).toThrow(/too long/);
  });

  it("round-trips through the single text column the setting is stored in", () => {
    const raw = "contacted=Reached,discovery_booked=Site survey booked";
    expect(serializeStageLabels(parseStageLabels(raw, refuse))).toBe(raw);
  });

  it("takes a label for each of the two stages added on 5 October", () => {
    expect(parseStageLabels("outreach_attempted=Tried, nurture=Parked", refuse)).toEqual([
      "outreach_attempted=Tried",
      "nurture=Parked",
    ]);
  });

  it("keeps the first of a repeated stage rather than the last", () => {
    expect(parseStageLabels("contacted=First,contacted=Second", refuse)).toEqual(["contacted=First"]);
  });
});

describe("stageLabel", () => {
  const catalogue = (slug: string) => (slug === "contacted" ? "Contacted" : `leads.statuses.${slug}`);

  it("prefers what the workspace configured", () => {
    expect(stageLabel(["contacted=Reached"], "contacted", catalogue)).toBe("Reached");
  });

  it("falls back to the message catalogue", () => {
    expect(stageLabel([], "contacted", catalogue)).toBe("Contacted");
  });

  /**
   * next-intl renders a key it cannot resolve as the key path itself, which is
   * how "Sales targets" spent days describing itself as
   * `settings.pages.targetsDescription`. A stage must never do the same.
   */
  it("never shows a translation key to a user", () => {
    expect(stageLabel([], "discovery_booked", catalogue)).toBe("Meeting booked");
  });

  it("has an answer for every stage with nothing configured at all", () => {
    for (const slug of LEAD_STAGES) {
      const label = stageLabel([], slug);
      expect(label).not.toBe("");
      expect(label).not.toContain(".");
    }
  });
});

/**
 * A workspace that renames a stage types its label in Settings → Options, which
 * shows the defaults in sentence case. The stepper title-cased what it typed
 * ("Requirements Call Booked") and every other screen printed the catalogue's
 * lower-case words beside it ("new", "discovery booked"), so one lead page read
 * three ways. The catalogue now says what Options, the CSV and the timeline
 * already say, and the stepper prints a label as it was written.
 */
describe("the default word for each stage", () => {
  it("is the word Settings → Options shows for it", () => {
    for (const slug of LEAD_STAGES) expect(en.leads.statuses[slug as keyof typeof en.leads.statuses], slug).toBe(defaultStageLabel(slug));
    // And `qualified`, a converted lead's status before the funnel had stages
    // (migration 0012), which an audit row that old can still name.
    for (const [slug, word] of Object.entries(en.leads.statuses)) expect(word, slug).toBe(defaultStageLabel(slug));
  });

  // The stage keeps its value and reads its out-of-the-box word, the neutral
  // one a fresh install writes (one team's "Discovery sat" earlier),
  // wherever it is shown, including the places that pass no catalogue (the
  // CSV, the timeline, the refusals), and a configured label still wins.
  it("reads Meeting held for discovery_completed, with or without the catalogue", () => {
    expect(stageLabel([], "discovery_completed")).toBe("Meeting held");
    expect(stageLabel([], "outreach_attempted")).toBe("Outreach attempted");
    expect(stageLabel([], "nurture")).toBe("Nurture");
    expect(stageLabel(["discovery_completed=Survey done"], "discovery_completed")).toBe("Survey done");
    expect(defaultStageLabel("constructor")).toBe("Constructor");
    expect(humanizeOption("discovery_completed")).toBe("Discovery completed");
  });

  it("orders the stages as the PRD does, nurture outside the working order", () => {
    expect(LEAD_STAGES).toEqual([
      "new",
      "outreach_attempted",
      "contacted",
      "discovery_booked",
      "discovery_completed",
      "converted",
      "nurture",
      "disqualified",
    ]);
  });

  it("is printed on the stepper as written, not re-cased", () => {
    // The track itself is drawn by the record pages' shared journey.
    for (const file of ["app/(crm)/leads/[id]/page.tsx", "app/(crm)/leads/[id]/stage-journey.tsx", "components/record/journey.tsx"]) {
      const source = readFileSync(path.join(process.cwd(), "src", file), "utf8");
      expect(source, file).not.toMatch(/\bcapitalize\b/);
    }
  });
});

// A fresh install writes its own rows (scripts/bootstrap.mjs); its words for the
// two meeting stages are the code's out-of-the-box ones, so the placeholder
// Settings shows is the word the install started with.
describe("the meeting stages' out-of-the-box words", () => {
  it("are the ones a fresh install writes", () => {
    const bootstrap = readFileSync(path.join(process.cwd(), "scripts/bootstrap.mjs"), "utf8");
    for (const key of ["discovery_booked", "discovery_completed"]) {
      expect(bootstrap).toContain(`["${key}", "${defaultStageLabel(key)}"]`);
    }
  });
});
