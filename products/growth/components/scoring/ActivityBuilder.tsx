"use client";

import { Segmented } from "@/packages/brand/react/Filter";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ACTIVITY_KINDS, KIND_GROUPS, type ActivityLists, type Named } from "@/lib/scoring/activity/kinds";
import type { ActivityMatch, AnswerTest, MatchKind, ReplyLabel, TextOp, TextTest } from "@/lib/scoring/activity/match";

export type { ActivityLists } from "@/lib/scoring/activity/kinds";

const REPLY_LABEL_OPTIONS: Named[] = [
  { id: "interested", name: "Interested" },
  { id: "not_now", name: "Not now" },
  { id: "wrong_person", name: "Wrong person" },
  { id: "left_alone", name: "Left alone" },
  { id: "other", name: "Other" },
];

const OPS: Array<{ value: TextOp; label: string }> = [
  { value: "is", label: "Is" },
  { value: "starts_with", label: "Starts with" },
  { value: "contains", label: "Contains" },
];

export function freshMatch(kind: MatchKind): ActivityMatch {
  const example = ACTIVITY_KINDS.find((k) => k.kind === kind)!.example;
  if (example.kind === "page_view") return { ...example, path: { op: "starts_with", text: "" } };
  return example;
}

function TextTestFields({ label, value, onChange, placeholder, optional }: { label: string; value: TextTest | null; onChange: (t: TextTest | null) => void; placeholder: string; optional?: boolean }) {
  const t = value ?? { op: "contains" as TextOp, text: "" };
  return (
    <Field label={label} optional={optional}>
      <div className="growth-stack-tight">
        <Segmented label={`${label}: how to compare`} value={t.op} options={OPS} onValueChange={(op) => onChange({ ...t, op: op as TextOp })} />
        <Input value={t.text} placeholder={placeholder} maxLength={300} onValueChange={(text) => onChange(optional && !text ? null : { ...t, text })} />
      </div>
    </Field>
  );
}

function Pick({ label, any, value, options, onChange }: { label: string; any: string; value: string | null; options: Named[]; onChange: (id: string | null) => void }) {
  return (
    <Field label={label}>
      <Select value={value ?? ""} onChange={(e) => onChange(e.currentTarget.value || null)} search={options.length > 8}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const ANSWER_OPS = [
  { value: "any", label: "Anything" },
  { value: "is", label: "Is" },
  { value: "is_not", label: "Is not" },
  { value: "contains", label: "Contains" },
] as const;

export function ActivityBuilder({ value, onChange, lists }: { value: ActivityMatch; onChange: (m: ActivityMatch) => void; lists: ActivityLists }) {
  const m = value;
  return (
    <div className="growth-stack">
      <Field label="What they do">
        <Select value={m.kind} onChange={(e) => onChange(freshMatch(e.currentTarget.value as MatchKind))} search={false}>
          {KIND_GROUPS.map((g) => (
            <optgroup key={g.id} label={g.label}>
              {ACTIVITY_KINDS.filter((k) => k.group === g.id).map((k) => (
                <option key={k.kind} value={k.kind} disabled={!!lists.unavailable[k.kind] && k.kind !== m.kind}>
                  {lists.unavailable[k.kind] ? `${k.label} (${lists.unavailable[k.kind]})` : k.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      {lists.unavailable[m.kind] ? <p className="growth-muted">{lists.unavailable[m.kind]}</p> : null}
      {m.kind === "email_open" ? <Pick label="Email" any="Any email" value={m.campaign_id} options={lists.campaigns} onChange={(campaign_id) => onChange({ ...m, campaign_id })} /> : null}
      {m.kind === "email_click" ? (
        <>
          <Pick label="Email" any="Any email" value={m.campaign_id} options={lists.campaigns} onChange={(campaign_id) => onChange({ ...m, campaign_id })} />
          <TextTestFields label="The link's address" optional value={m.link} placeholder="/prices" onChange={(link) => onChange({ ...m, link })} />
        </>
      ) : null}
      {m.kind === "signup" ? <Pick label="Form" any="Any form" value={m.form_id} options={lists.forms} onChange={(form_id) => onChange({ ...m, form_id })} /> : null}
      {m.kind === "form_answer" ? <AnswerFields m={m} lists={lists} onChange={onChange} /> : null}
      {m.kind === "guide" ? (
        <>
          <Pick label="Guide" any="Any guide" value={m.guide_id} options={lists.guides} onChange={(guide_id) => onChange({ ...m, guide_id })} />
          <Segmented
            label="When they"
            value={m.did}
            onValueChange={(did) => onChange({ ...m, did: did as "requested" | "downloaded" })}
            options={[
              { value: "downloaded", label: "Download it" },
              { value: "requested", label: "Ask for it" },
            ]}
          />
        </>
      ) : null}
      {m.kind === "survey_answer" ? (
        <>
          <Pick label="Survey" any="Any survey" value={m.survey_id} options={lists.surveys} onChange={(survey_id) => onChange({ ...m, survey_id })} />
          <Segmented
            label="With a score that is"
            value={m.band ?? "any"}
            onValueChange={(band) => onChange({ ...m, band: band === "any" ? null : (band as "low" | "middle" | "high") })}
            options={[
              { value: "any", label: "Any" },
              { value: "low", label: "Low" },
              { value: "middle", label: "Middle" },
              { value: "high", label: "High" },
            ]}
          />
        </>
      ) : null}
      {m.kind === "unsubscribed" ? <Pick label="Topic" any="Any topic" value={m.topic_id} options={lists.topics} onChange={(topic_id) => onChange({ ...m, topic_id })} /> : null}
      {m.kind === "page_view" ? (
        <>
          <Pick label="Site" any="Any tracked site" value={m.site_id} options={lists.sites} onChange={(site_id) => onChange({ ...m, site_id })} />
          <TextTestFields label="The page's address" value={m.path} placeholder="/pricing" onChange={(path) => onChange({ ...m, path: path ?? { op: "starts_with", text: "" } })} />
        </>
      ) : null}
      {m.kind === "site_event" ? (
        <>
          <Pick label="Site" any="Any tracked site" value={m.site_id} options={lists.sites} onChange={(site_id) => onChange({ ...m, site_id })} />
          <Field label="The event's name" hint="Letters, digits, dots, dashes and underscores.">
            <Input value={m.name} placeholder="demo_booked" maxLength={60} onValueChange={(name) => onChange({ ...m, name })} />
          </Field>
          <TextTestFields label="Its value" optional value={m.value} placeholder="gold" onChange={(v) => onChange({ ...m, value: v })} />
        </>
      ) : null}
      {m.kind === "outreach_reply" ? (
        <>
          <Pick label="Sequence" any="Any sequence" value={m.sequence_id} options={lists.sequences} onChange={(sequence_id) => onChange({ ...m, sequence_id })} />
          <Pick label="Labelled" any="Any reply" value={m.label} options={REPLY_LABEL_OPTIONS} onChange={(label) => onChange({ ...m, label: label as ReplyLabel | null })} />
        </>
      ) : null}
      {m.kind === "outreach_click" ? (
        <>
          <Pick label="Sequence" any="Any sequence" value={m.sequence_id} options={lists.sequences} onChange={(sequence_id) => onChange({ ...m, sequence_id })} />
          <TextTestFields label="The link's address" optional value={m.link} placeholder="/case-studies" onChange={(link) => onChange({ ...m, link })} />
        </>
      ) : null}
    </div>
  );
}

function AnswerFields({ m, lists, onChange }: { m: Extract<ActivityMatch, { kind: "form_answer" }>; lists: ActivityLists; onChange: (m: ActivityMatch) => void }) {
  const form = lists.forms.find((f) => f.id === m.form_id);
  const a = m.answer;
  const text = a.op === "any" ? "" : a.op === "one_of" ? a.texts.join(", ") : a.text;
  const setAnswer = (op: string, t: string) => {
    const answer: AnswerTest = op === "any" ? { op: "any" } : { op: op as "is" | "is_not" | "contains", text: t };
    onChange({ ...m, answer });
  };
  return (
    <>
      <Pick label="Form" any="Any form" value={m.form_id} options={lists.forms} onChange={(form_id) => onChange({ ...m, form_id, guide_id: null })} />
      <Field label="Question" hint={form ? undefined : "The field's key, as the form asks it: company_size, for example."}>
        {form?.fields.length ? (
          <Select value={m.field} onChange={(e) => onChange({ ...m, field: e.currentTarget.value })} search={false}>
            <option value="">Choose a question</option>
            {form.fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
        ) : (
          <Input value={m.field} maxLength={300} onValueChange={(field) => onChange({ ...m, field })} />
        )}
      </Field>
      <Field label="Their answer">
        <div className="growth-stack-tight">
          <Segmented label="Their answer: how to compare" value={a.op === "one_of" ? "is" : a.op} options={[...ANSWER_OPS]} onValueChange={(op) => setAnswer(op, text)} />
          {a.op === "any" ? null : <Input value={text} maxLength={300} onValueChange={(t) => setAnswer(a.op === "one_of" ? "is" : a.op, t)} />}
        </div>
      </Field>
    </>
  );
}
