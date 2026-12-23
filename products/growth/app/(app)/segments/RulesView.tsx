import { describeCondition, type RuleGroup } from "@/lib/audience/rules/tree";
import { EVERYONE, MATCH_WORDS } from "@/lib/audience/rules/words";

export function RulesView({ rules, topic }: { rules: RuleGroup; topic: (id: string) => string }) {
  if (rules.rules.length === 0) return <p className="growth-muted">{EVERYONE}.</p>;
  const group = (g: RuleGroup, nested: boolean, key: string) => (
    <div className={nested ? "growth-rule-group growth-stack-tight" : "growth-stack-tight"} key={key}>
      <span className="growth-muted">{MATCH_WORDS[g.match].label}:</span>
      <ul className="growth-rule-list">
        {g.rules.map((n, i) => (
          <li key={i}>{"rules" in n ? group(n, true, `${key}.${i}`) : describeCondition(n, topic)}</li>
        ))}
      </ul>
    </div>
  );
  return group(rules, false, "0");
}
