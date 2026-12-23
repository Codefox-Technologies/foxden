import { starterDocument } from "@/lib/design/starters";
import type { Condition, JourneyDefinition, Step } from "./definition";

/** Step ids are left out: the definition mints them. Client-safe. */

export const STARTER_IDS = ["welcome", "tag_drip", "win_back", "sunset", "deal_stage", "score_ready", "price_page", "after_guide", "cooled", "anniversary", "blank"] as const;
export type JourneyStarterId = (typeof STARTER_IDS)[number];

export interface StarterInput {
  topicId: string | null;
  senderId: string | null;
  timeZone: string;
  tag?: string;
  thresholds?: { highest: string; lowest: string } | null;
}

type StepIn = Omit<Step, "id"> & { id?: string };

const letter = () => starterDocument("letter")!;
const email = (label: string): StepIn => ({ kind: "email", label, subject: "", document: letter(), sender_id: null }) as StepIn;
const waitDays = (n: number): StepIn => ({ kind: "wait", label: `Wait ${n} ${n === 1 ? "day" : "days"}`, for: { amount: n, unit: "days" }, until: null }) as StepIn;
const clickedAny: Condition = { kind: "email", step_id: null, did: "clicked", link_position: null };

export function starterDefinition(id: JourneyStarterId, input: StarterInput): Omit<JourneyDefinition, "steps"> & { steps: StepIn[] } {
  const base = {
    version: 1 as const,
    topic_id: input.topicId,
    sender_id: input.senderId,
    time_zone: input.timeZone,
    entry: { daily_limit: 500, reentry: "never" as const, reentry_after_days: 90 },
    exit: { on_goal: false, on_stop_matching: false, when: null },
    goal: null,
  };
  switch (id) {
    case "welcome":
      return {
        ...base,
        trigger: { kind: "topic_joined", topic_id: input.topicId, include_imports: false },
        steps: [
          email("Welcome"),
          waitDays(2),
          email("What we do best"),
          waitDays(5),
          { kind: "branch", label: "Clicked in either?", condition: clickedAny, yes: [], no: [email("In case you missed it") as Step] } as StepIn,
        ],
        goal: { condition: clickedAny, within_days: 14 },
      };
    case "tag_drip":
      return {
        ...base,
        trigger: { kind: "matches", condition: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: input.tag ?? "customer" }] } }, at_start: "skip" },
        steps: [email("First follow-up"), waitDays(3), email("Second follow-up")],
        exit: { on_goal: false, on_stop_matching: true, when: null },
      };
    case "win_back":
      return {
        ...base,
        trigger: { kind: "quiet", days: 120, min_sent: 3, time: "09:00", at_start: "enter" },
        steps: [
          email("Still want to hear from us?"),
          waitDays(7),
          { kind: "branch", label: "Clicked?", condition: clickedAny, yes: [{ kind: "end", label: "They are back" } as Step], no: [email("Last one unless you say so") as Step] } as StepIn,
        ],
        // They leave on an open (the exit) or a click (the goal), and once they are no longer quiet.
        exit: { on_goal: true, on_stop_matching: true, when: { kind: "email", step_id: null, did: "opened", link_position: null } },
        goal: { condition: clickedAny, within_days: 30 },
      };
    case "sunset":
      return {
        ...base,
        trigger: { kind: "quiet", days: 180, min_sent: 5, time: "09:00", at_start: "enter" },
        steps: [
          email("Still want to hear from us?"),
          waitDays(7),
          {
            kind: "branch",
            label: "Clicked?",
            condition: clickedAny,
            yes: [{ kind: "end", label: "They are back" } as Step],
            no: [email("We will stop writing unless you say so") as Step, waitDays(7) as Step, { kind: "topic_off", label: "Take off the topic", topic_ids: input.topicId ? [input.topicId] : [] } as Step],
          } as StepIn,
        ],
        exit: { on_goal: true, on_stop_matching: true, when: { kind: "email", step_id: null, did: "opened", link_position: null } },
        goal: { condition: clickedAny, within_days: 30 },
      };
    case "deal_stage":
      return { ...base, trigger: { kind: "deal_stage", stage_ids: [], who: "main" }, steps: [email("About your project"), waitDays(3), email("A few answers before we start")] };
    case "price_page":
      return {
        ...base,
        trigger: { kind: "activity", match: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/prices" } } },
        steps: [
          {
            kind: "wait_for",
            label: "Wait until they sign up",
            until: { kind: "activity", match: { kind: "signup", form_id: null } },
            within: { amount: 3, unit: "days" },
            yes: [],
            no: [email("Questions about our prices?") as Step],
          } as StepIn,
        ],
        entry: { ...base.entry, reentry: "again" as const, reentry_after_days: 30 },
      };
    case "score_ready":
      return {
        ...base,
        trigger: { kind: "score", score_key: "main", threshold_id: input.thresholds?.highest ?? "", direction: "up" },
        // A journey sends at least one email, so the member's call follows a short note.
        steps: [{ kind: "notify", label: "Tell a member", member_ids: [], note: "Sales-ready now: worth a call." } as StepIn, email("A word from our team")],
        entry: { ...base.entry, reentry: "again" as const, reentry_after_days: 90 },
      };
    case "after_guide":
      return { ...base, trigger: { kind: "activity", match: { kind: "guide", guide_id: null, did: "downloaded" } }, steps: [waitDays(2), email("How did the guide help?")] };
    case "cooled":
      return {
        ...base,
        trigger: { kind: "score", score_key: "main", threshold_id: input.thresholds?.lowest ?? "", direction: "down" },
        steps: [email("Anything we can help with?")],
        entry: { ...base.entry, reentry: "again" as const, reentry_after_days: 90 },
      };
    case "anniversary":
      return { ...base, trigger: { kind: "date", date: "added", attribute_key: null, time: "09:00" }, steps: [email("A year with us")] };
    case "blank":
      return { ...base, trigger: { kind: "topic_joined", topic_id: input.topicId, include_imports: false }, steps: [email("Email 1")] };
  }
}

export const STARTER_WORDS: Record<JourneyStarterId, { name: string; about: string }> = {
  welcome: { name: "Welcome series", about: "Three emails over a week for each new subscriber, the third only to those who have not clicked yet." },
  tag_drip: { name: "After a tag", about: "Two emails a few days apart when someone gets a tag; they leave if the tag goes." },
  win_back: { name: "Win back quiet readers", about: "A word to readers with no recorded open or click in months, and a last one if they do not click." },
  sunset: { name: "Sunset quiet readers", about: "A last word to readers quiet for half a year; those who still do not click are taken off the topic, recorded as the journey's doing." },
  deal_stage: { name: "When a deal reaches a stage", about: "Two emails to the person on a deal in Fennec when it reaches a stage you choose, such as Survey booked. Needs the link to Fennec." },
  score_ready: { name: "When someone becomes Sales-ready", about: "Tells a member when someone's score reaches your highest threshold, so they call while it is warm. Needs score rules." },
  price_page: { name: "Price page follow-up", about: "When someone views your prices, waits three days for them to sign up; those who do not get one email. Change the page's address first. Needs a site that remembers visitors." },
  after_guide: { name: "After a guide download", about: "A follow-up two days after someone downloads a guide." },
  cooled: { name: "Re-engage people who cooled", about: "One email when someone's score falls below your lowest threshold as their points fade. Needs score rules." },
  anniversary: { name: "Anniversary", about: "A note on the anniversary of the day someone was added." },
  blank: { name: "Start from blank", about: "One email to each new subscriber: build the rest yourself." },
};

export const isStarter = (v: unknown): v is JourneyStarterId => typeof v === "string" && (STARTER_IDS as readonly string[]).includes(v);
