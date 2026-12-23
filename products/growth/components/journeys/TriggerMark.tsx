import "./journeys.css";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import type { Trigger } from "@/lib/journeys/definition";
import { TRIGGER_KINDS } from "@/lib/journeys/kinds";
import { triggerProduct } from "@/lib/journeys/kinds/suite";
import { callOutcomeWords } from "@/lib/outbound/words";
import { conditionWords, matchNames, orList, type Names } from "@/lib/journeys/words";
import { matchWords } from "@/lib/scoring/activity/match";
import { count } from "@/lib/audience/words";

export function TriggerMark({ trigger, size = 40 }: { trigger: Trigger | null; size?: 32 | 40 }) {
  return (
    <span className="growth-jn-trigger" data-size={size} aria-hidden="true">
      {trigger && triggerProduct(trigger.kind) ? <SuiteHead app={triggerProduct(trigger.kind)!} size={size === 40 ? 22 : 18} /> : <Icon name={trigger ? TRIGGER_KINDS[trigger.kind].icon : "zap"} />}
    </span>
  );
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function triggerShort(t: Trigger, names: Names): string {
  switch (t.kind) {
    case "topic_joined":
      return `Joins ${names.topic(t.topic_id)}`;
    case "form_signup":
      return `Signs up through ${names.form(t.form_id)}`;
    case "matches":
      return `Comes to match: ${conditionWords(t.condition, names)}`;
    case "quiet":
      return `No open or click in ${count(t.days, "day", "days")}`;
    case "date":
      return t.date === "added" ? "Each year on the day they were added" : t.date === "joined_topic" ? "Each year on the day they joined" : `Each year on their ${t.attribute_key ?? "date"}`;
    case "deal_stage":
      return `A deal reaches ${t.stage_ids.length ? orList(t.stage_ids.map((id) => names.ref(id))) : "a stage not chosen yet"} in Customers`;
    case "activity":
      return upperFirst(matchWords(t.match, matchNames(names)));
    case "score":
      return `Score ${t.direction === "up" ? "reaches" : "falls below"} ${t.threshold_id ? names.ref(t.threshold_id) : "a threshold not chosen yet"}`;
    case "meeting_booked":
      return "Books a meeting";
    case "call_wrapped":
      return t.outcomes.length ? `A call ends as ${orList(t.outcomes.map(callOutcomeWords))}` : "A call is wrapped up";
    case "release_signed":
      return "Signs a release";
  }
}
