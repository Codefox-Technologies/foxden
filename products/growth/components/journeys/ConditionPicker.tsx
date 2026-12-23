"use client";

import { Combobox } from "@/packages/brand/react/Combobox";
import { Button, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import type { RuleCondition, RuleGroup } from "@/lib/audience/rules/tree";
import { LIFECYCLES, LIFECYCLE_WORDS } from "@/lib/audience/rules/words";
import { JOURNEY_LIMITS, type Condition } from "@/lib/journeys/definition";
import { conditionWords, DEALS_KEPT_JOURNEY, namesDeals, type Names } from "@/lib/journeys/words";
import type { ReactNode } from "react";
import { ActivityBuilder, freshMatch } from "@/components/scoring/ActivityBuilder";
import type { ActivityLists } from "@/lib/scoring/activity/kinds";

export interface PickerLists {
  topics: ReadonlyArray<{ id: string; name: string }>;
  segments: ReadonlyArray<{ id: string; name: string }>;
  emails: ReadonlyArray<{ id: string; label: string }>;
  tags: readonly string[];
  fennec?: { deals: boolean; stages: ReadonlyArray<{ id: string; label: string; pipeline: string }>; leadStages: ReadonlyArray<{ key: string; name: string }> } | null;
  /** Only while the link is on; `deals` for a person who may see revenue. */
  scoring?: { lists: ActivityLists } | null;
}

const NO_ACTIVITY_LISTS: ActivityLists = { campaigns: [], forms: [], guides: [], surveys: [], topics: [], sites: [], sequences: [], unavailable: {} };
type Since = Extract<Condition, { kind: "activity" }>["since"];
const SINCE_OPTIONS: Array<{ value: string; label: string; since: Since }> = [
  { value: "entered", label: "Since they entered", since: "entered" },
  { value: "step", label: "Since they reached this step", since: "step" },
  { value: "7", label: "In the last 7 days", since: { days: 7 } },
  { value: "30", label: "In the last 30 days", since: { days: 30 } },
];
const sinceKey = (s: Since) => (typeof s === "string" ? s : String(s.days));
const freshActivity = (): Condition => ({ kind: "activity", match: freshMatch("page_view"), since: "entered" });

function ActivityCondition({ label, value, onChange, others, lists }: { label: string; value: Extract<Condition, { kind: "activity" }>; onChange: (next: Condition) => void; others: ReactNode; lists: PickerLists }) {
  return (
    <div className="growth-stack">
      <Field label={label}>{others}</Field>
      <ActivityBuilder value={value.match} lists={lists.scoring?.lists ?? NO_ACTIVITY_LISTS} onChange={(match) => onChange({ ...value, match })} />
      <Field label="When">
        <Select value={sinceKey(value.since)} onChange={(e) => onChange({ ...value, since: SINCE_OPTIONS.find((o) => o.value === e.currentTarget.value)?.since ?? "entered" })}>
          {[...SINCE_OPTIONS, ...(SINCE_OPTIONS.some((o) => o.value === sinceKey(value.since)) ? [] : [{ value: sinceKey(value.since), label: `In the last ${sinceKey(value.since)} days`, since: value.since }])].map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

const PICKS = {
  tag_has: "Has the tag",
  tag_has_not: "Does not have the tag",
  segment: "Is in the segment",
  attribute_is: "An attribute is",
  attribute_contains: "An attribute contains",
  attribute_set: "An attribute is set",
  topic_subscribed: "Is subscribed to the topic",
  topic_not_subscribed: "Is not subscribed to the topic",
  opened: "Has a recorded open of an email",
  clicked: "Clicked in an email",
  clicked_link: "Clicked one link in an email",
  lifecycle_is: "Is, in Customers,",
  deal_open_at: "Has an open deal in Customers at",
  lead_stage_is: "Their lead stage in Customers is",
} as const;
type Pick = keyof typeof PICKS;
const EMAIL_PICKS: Pick[] = ["opened", "clicked", "clicked_link"];
const DEAL_PICKS: Pick[] = ["lifecycle_is", "deal_open_at"];
const FENNEC_PICKS: Pick[] = [...DEAL_PICKS, "lead_stage_is"];

interface Read {
  pick: Pick;
  value: string;
  key: string;
  stepId: string | null;
  position: number;
}

function one(rules: RuleGroup): RuleCondition | null {
  if (rules.rules.length !== 1) return null;
  const r = rules.rules[0]!;
  return "rules" in r || "match" in r ? null : (r as RuleCondition);
}

/** Null when it holds more than the picker writes. */
export function readPick(c: Condition): Read | null {
  const base = { value: "", key: "", stepId: null, position: 1 };
  if (c.kind === "segment") return { ...base, pick: "segment", value: c.segment_id };
  if (c.kind === "email") return { ...base, pick: c.did, stepId: c.step_id, position: c.link_position ?? 1 };
  // An activity condition is drawn by its own editor (`ActivityCondition`).
  if (c.kind === "activity") return null;
  const r = one(c.rules);
  if (!r) return null;
  const value = typeof r.value === "string" ? r.value : "";
  if (r.field === "tag" && (r.op === "has" || r.op === "has_not")) return { ...base, pick: r.op === "has" ? "tag_has" : "tag_has_not", value };
  if (r.field === "attribute" && (r.op === "is" || r.op === "contains" || r.op === "is_set")) return { ...base, pick: r.op === "is" ? "attribute_is" : r.op === "contains" ? "attribute_contains" : "attribute_set", key: r.key ?? "", value };
  if (r.field === "topic" && (r.op === "subscribed" || r.op === "not_subscribed") && r.value === undefined) return { ...base, pick: r.op === "subscribed" ? "topic_subscribed" : "topic_not_subscribed", key: r.key ?? "" };
  if (r.field === "fennec_lifecycle" && r.op === "is") return { ...base, pick: "lifecycle_is", value };
  if (r.field === "fennec_deal_stage" && r.op === "open_at") return { ...base, pick: "deal_open_at", key: r.key ?? "" };
  if (r.field === "fennec_lead_stage" && r.op === "is") return { ...base, pick: "lead_stage_is", value };
  return null;
}

const rule = (r: RuleCondition): Condition => ({ kind: "rules", rules: { match: "all", rules: [r] } });

export function writePick(p: Read): Condition {
  switch (p.pick) {
    case "tag_has":
    case "tag_has_not":
      return rule({ field: "tag", op: p.pick === "tag_has" ? "has" : "has_not", value: p.value });
    case "segment":
      return { kind: "segment", segment_id: p.value, frozen: null };
    case "attribute_is":
    case "attribute_contains":
      return rule({ field: "attribute", key: p.key, op: p.pick === "attribute_is" ? "is" : "contains", value: p.value });
    case "attribute_set":
      return rule({ field: "attribute", key: p.key, op: "is_set" });
    case "topic_subscribed":
    case "topic_not_subscribed":
      return rule({ field: "topic", key: p.key, op: p.pick === "topic_subscribed" ? "subscribed" : "not_subscribed" });
    case "lifecycle_is":
      return rule({ field: "fennec_lifecycle", op: "is", value: p.value });
    case "deal_open_at":
      return rule({ field: "fennec_deal_stage", key: p.key, op: "open_at" });
    case "lead_stage_is":
      return rule({ field: "fennec_lead_stage", op: "is", value: p.value });
    default:
      return { kind: "email", step_id: p.stepId, did: p.pick, link_position: p.pick === "clicked_link" ? p.position : null };
  }
}

function fresh(pick: Pick, lists: PickerLists): Read {
  const base: Read = { pick, value: "", key: "", stepId: null, position: 1 };
  if (pick === "segment") return { ...base, value: lists.segments[0]?.id ?? "" };
  if (pick === "topic_subscribed" || pick === "topic_not_subscribed") return { ...base, key: lists.topics[0]?.id ?? "" };
  if (pick === "tag_has" || pick === "tag_has_not") return { ...base, value: lists.tags[0] ?? "" };
  if (pick === "lifecycle_is") return { ...base, value: "customer" };
  if (pick === "deal_open_at") return { ...base, key: lists.fennec?.stages[0]?.id ?? "" };
  if (pick === "lead_stage_is") return { ...base, value: lists.fennec?.leadStages[0]?.key ?? "" };
  return base;
}

export function ConditionPicker({
  label,
  value,
  onChange,
  emails,
  lists,
  names,
}: {
  label: string;
  value: Condition;
  onChange: (next: Condition) => void;
  /** Whether an open or a click in the journey's emails may be chosen (not for a trigger). */
  emails: boolean;
  lists: PickerLists;
  names: Names;
}) {
  // A condition on Fennec's deals, for a person who may not see revenue: kept exactly as set, read only.
  if (namesDeals(value) && !lists.fennec?.deals) {
    return (
      <div className="growth-stack-tight">
        <strong>{label}</strong>
        <p>When {conditionWords(value, names)}.</p>
        <p className="growth-muted">{DEALS_KEPT_JOURNEY}</p>
      </div>
    );
  }
  // "Did something" is offered where the journey's own emails are (a branch, a goal, leaving), not as a
  // trigger's rule.
  const allPicks = (Object.keys(PICKS) as Pick[]).filter((p) => (emails || !EMAIL_PICKS.includes(p)) && (!FENNEC_PICKS.includes(p) || (lists.fennec && (lists.fennec.deals || !DEAL_PICKS.includes(p)))));
  const choose = (next: string) => onChange(next === "activity" ? freshActivity() : writePick(fresh(next as Pick, lists)));
  if (value.kind === "activity") {
    const others = (
      <Select value="activity" onChange={(e) => choose(e.currentTarget.value)}>
        <option value="activity">Did something</option>
        {allPicks.map((p) => (
          <option key={p} value={p}>
            {PICKS[p]}
          </option>
        ))}
      </Select>
    );
    return <ActivityCondition label={label} value={value} onChange={onChange} others={others} lists={lists} />;
  }
  const read = readPick(value);
  if (!read) {
    return (
      <div className="growth-stack-tight">
        <strong>{label}</strong>
        <p>When {conditionWords(value, names)}.</p>
        <p className="growth-muted">It was written with more in it than this picker writes, so it is shown as it reads.</p>
        <span>
          <Button size="sm" onClick={() => onChange(writePick(fresh("tag_has", lists)))}>
            Replace it
          </Button>
        </span>
      </div>
    );
  }
  const set = (patch: Partial<Read>) => onChange(writePick({ ...read, ...patch }));
  const picks = (Object.keys(PICKS) as Pick[]).filter(
    (p) => (emails || !EMAIL_PICKS.includes(p)) && (!FENNEC_PICKS.includes(p) || (lists.fennec && (lists.fennec.deals || !DEAL_PICKS.includes(p))) || p === read.pick),
  );
  const isEmail = EMAIL_PICKS.includes(read.pick);
  return (
    <div className="growth-stack">
      <Field label={label}>
        <Select value={read.pick} onChange={(e) => choose(e.currentTarget.value)}>
          {picks.map((p) => (
            <option key={p} value={p}>
              {PICKS[p]}
            </option>
          ))}
          {emails ? <option value="activity">Did something</option> : null}
        </Select>
      </Field>
      {read.pick === "tag_has" || read.pick === "tag_has_not" ? (
        <Field label="Tag" hint="One in use, or a new one.">
          <Combobox value={read.value} onValueChange={(v) => set({ value: v })} allowCustom clearable={false} options={[...new Set([read.value, ...lists.tags].filter(Boolean))].map((t) => ({ value: t, label: t }))} />
        </Field>
      ) : null}
      {read.pick === "segment" ? (
        <Field label="Segment" hint={lists.segments.length ? "Its rules are kept as they are when the journey starts or a change is published." : "There is no segment yet: make one on Segments."}>
          <Select value={read.value} onChange={(e) => set({ value: e.currentTarget.value })} disabled={!lists.segments.length}>
            {lists.segments.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {read.pick.startsWith("attribute_") ? (
        <div className="growth-inline">
          <Field label="Attribute">
            <Input value={read.key} onValueChange={(v) => set({ key: v })} maxLength={64} placeholder="company" />
          </Field>
          {read.pick !== "attribute_set" ? (
            <Field label={read.pick === "attribute_is" ? "Is" : "Contains"}>
              <Input value={read.value} onValueChange={(v) => set({ value: v })} maxLength={200} />
            </Field>
          ) : null}
        </div>
      ) : null}
      {read.pick === "topic_subscribed" || read.pick === "topic_not_subscribed" ? (
        <Field label="Topic">
          <Select value={read.key} onChange={(e) => set({ key: e.currentTarget.value })}>
            {lists.topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {read.pick === "lifecycle_is" ? (
        <Field label="Lifecycle" hint="From their deals in Customers: no deal is a lead, an open deal an opportunity, a won deal a customer.">
          <Select value={read.value} onChange={(e) => set({ value: e.currentTarget.value })}>
            {LIFECYCLES.map((l) => (
              <option key={l} value={l}>
                {LIFECYCLE_WORDS[l]}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {read.pick === "deal_open_at" ? (
        <Field label="Stage" hint={lists.fennec?.stages.length ? undefined : "No stages have been read from Customers yet."}>
          <Select value={read.key} onChange={(e) => set({ key: e.currentTarget.value })} disabled={!lists.fennec?.stages.length}>
            {[...new Set((lists.fennec?.stages ?? []).map((t) => t.pipeline))].map((pipeline) => (
              <optgroup key={pipeline} label={pipeline}>
                {(lists.fennec?.stages ?? [])
                  .filter((t) => t.pipeline === pipeline)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>
      ) : null}
      {read.pick === "lead_stage_is" ? (
        <Field label="Lead stage">
          <Select value={read.value} onChange={(e) => set({ value: e.currentTarget.value })} disabled={!lists.fennec?.leadStages.length}>
            {(lists.fennec?.leadStages ?? []).map((l) => (
              <option key={l.key} value={l.key}>
                {l.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {isEmail ? (
        <div className="growth-inline">
          <Field label="Which email" hint="Only an email they have already passed can say yes.">
            <Select value={read.stepId ?? ""} onChange={(e) => set({ stepId: e.currentTarget.value || null })}>
              <option value="">Any email of this journey</option>
              {lists.emails.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          {read.pick === "clicked_link" ? (
            <Field label="Link" hint="Counted from the top of the email.">
              <NumberInput value={String(read.position)} min={1} max={JOURNEY_LIMITS.linkPosition} onValueChange={(v) => set({ position: Math.max(1, Number(v) || 1) })} />
            </Field>
          ) : null}
        </div>
      ) : null}
      {isEmail ? <p className="growth-muted">Opens are counted at least; clicks leave out likely mail scanners.</p> : null}
    </div>
  );
}
