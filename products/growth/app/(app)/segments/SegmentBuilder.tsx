"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { useRouter } from "next/navigation";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Avatar } from "@/packages/brand/react/Avatar";
import { SectionHead } from "@/packages/brand/react/Frame";
import "@/components/audience/audience.css";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Button, Card, IconButton, Select, buttonClass } from "@/packages/brand/react/controls";
import { DateInput } from "@/packages/brand/react/DateField";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { Alert } from "@/packages/brand/react/Notice";
import { Spinner } from "@/packages/brand/react/Spinner";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import type { FieldCatalogue, RuleGroup, RuleLine, RuleNode } from "@/lib/audience/rules/tree";
import { FIELD_WORDS, LIFECYCLES, LIFECYCLE_WORDS, MATCH_WORDS, RULE_LIMITS, SEGMENT_LIMITS } from "@/lib/audience/rules/words";
import { CONTACT_SOURCES, count as counted, faceName, REASON_COPY, SOURCE_COPY, SUPPRESSION_REASONS } from "@/lib/audience/words";
import type { StageChoices } from "@/lib/journeys/stages";
import type { PreviewState, SegmentFormState } from "./actions";
import { ActivityBuilder, freshMatch } from "@/components/scoring/ActivityBuilder";
import type { ActivityLists } from "@/lib/scoring/activity/kinds";
import type { ActivityMatch } from "@/lib/scoring/activity/match";

/** A number is only ever the count of the rules on screen. Save posts the tree as JSON. */

type Value = string | string[] | { from: string; to: string } | Record<string, unknown>;
interface DraftCondition {
  id: number;
  kind: "condition";
  field: string;
  key: string;
  op: string;
  value: Value;
  /** The condition as it was read, kept for one whose field this person is not offered. */
  kept?: RuleNode;
}
interface DraftGroup {
  id: number;
  kind: "group";
  match: "all" | "any";
  rules: Draft[];
}
type Draft = DraftCondition | DraftGroup;
type Field = FieldCatalogue[number];
type ValueKind = Field["ops"][number]["value"];

const blank = (kind: ValueKind | undefined): Value =>
  kind === "texts"
    ? []
    : kind === "range"
      ? { from: "", to: "" }
      :
        kind === "activity"
        ? { match: freshMatch("page_view"), days: "30", times: "1" }
        : kind === "numbers"
          ? { from: "0", to: "100" }
          : kind === "points_days"
            ? { points: "20", days: "7" }
            : kind === "people_score"
              ? { people: "2", score: "30" }
              :
                kind === "times"
                ? { times: "", days: "" }
                : "";

/** Left as typed when they do not read as a number, for the schema to name. */
const numbered = (v: Value, names: string[]): Record<string, unknown> => {
  const o = { ...(v as Record<string, unknown>) };
  for (const n of names) {
    const raw = o[n];
    if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) o[n] = Number(raw);
  }
  return o;
};

/** The id comes from the builder's own counter (`fresh`), never one the module shares. */
function draftOf(node: RuleNode, fresh: () => number): Draft {
  if ("rules" in node) return { id: fresh(), kind: "group", match: node.match, rules: node.rules.map((n) => draftOf(n, fresh)) };
  const v = node.value;
  const value: Value = Array.isArray(v) ? v.map(String) : v && typeof v === "object" ? (v as Record<string, unknown>) : v === undefined || v === null ? "" : String(v);
  // The condition as read, for one this person is not offered: sent back exactly as it came.
  return { id: fresh(), kind: "condition", field: node.field, key: node.key ?? "", op: node.op, value, kept: node };
}

/** What is not filled in is left out, for the schema to name. */
function wireOf(group: DraftGroup, fields: Map<string, Field>): RuleGroup {
  return {
    match: group.match,
    rules: group.rules.map((n): RuleNode => {
      if (n.kind === "group") return wireOf(n, fields);
      if (!fields.has(n.field) && n.kept) return n.kept;
      const kind = fields.get(n.field)?.ops.find((o) => o.op === n.op)?.value;
      const out: { field: string; key?: string; op: string; value?: unknown } = { field: n.field, op: n.op };
      if (fields.get(n.field)?.key !== "none") out.key = n.key;
      const v = n.value;
      if (kind === "number" || kind === "days") {
        const num = Number(v);
        if (typeof v === "string" && v.trim() !== "") out.value = Number.isFinite(num) ? num : v;
      } else if (kind === "texts") out.value = v;
      else if (kind === "range") out.value = v;
      else if (kind === "activity") out.value = numbered(v, ["days", "times"]);
      else if (kind === "numbers") out.value = numbered(v, ["from", "to"]);
      else if (kind === "points_days") out.value = numbered(v, ["points", "days"]);
      else if (kind === "people_score") out.value = numbered(v, ["people", "score"]);
      else if (kind === "times") out.value = numbered(v, ["times", "days"]);
      else if (kind !== "none" && typeof v === "string" && v !== "") out.value = v;
      return out;
    }),
  };
}

function update(group: DraftGroup, id: number, change: (d: Draft) => Draft | null): DraftGroup {
  return {
    ...group,
    rules: group.rules.flatMap((n) => {
      if (n.id === id) {
        const next = change(n);
        return next ? [next] : [];
      }
      return n.kind === "group" ? [update(n, id, change)] : [n];
    }),
  };
}

export interface BuilderProps {
  initial: { name: string; description: string; rules: RuleGroup };
  /** A frozen segment's rules: the builder is then not drawn. */
  rulesLocked?: boolean;
  /**
   * Rules the person reads but may not change (they hold a condition on Fennec's deals and the person may not see
   * revenue): counted as saved, and not sent back.
   */
  rulesKept?: { why: string; lines: RuleLine } | null;
  fields: FieldCatalogue;
  topics: Array<{ id: string; name: string }>;
  campaigns?: Array<{ id: string; name: string }>;
  forms?: Array<{ id: string; name: string }>;
  surveys?: Array<{ id: string; name: string }>;
  stages?: StageChoices;
  goals?: Array<{ id: string; name: string }>;
  actions?: string[];
  tags: string[];
  keys: string[];
  save: (prev: SegmentFormState, form: FormData) => Promise<SegmentFormState>;
  preview: (rules: unknown) => Promise<PreviewState>;
  cancelHref: string;
  saveLabel: string;
  note?: string;
  scoring?: ScoringChoices;
}

export interface ScoringChoices {
  lists: ActivityLists;
  thresholds: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
}

const NO_SCORING: ScoringChoices = { lists: { campaigns: [], forms: [], guides: [], surveys: [], topics: [], sites: [], sequences: [], unavailable: {} }, thresholds: [], groups: [] };

export function SegmentBuilder({ initial, rulesLocked, rulesKept, fields, topics, campaigns = [], forms = [], surveys = [], stages = { stages: [], leadStages: [] }, goals = [], actions = [], tags, keys, save, preview, cancelHref, saveLabel, note, scoring = NO_SCORING }: BuilderProps) {
  const router = useRouter();
  const byName = useMemo(() => new Map<string, Field>(fields.map((f) => [f.field, f])), [fields]);
  // Ids count from 1 on the server and in the browser alike, so they match when the page wakes; the counter is
  // this builder's own, so two builders (or two requests on the server) never share one.
  const [tree, setTree] = useState<DraftGroup>(() => {
    let n = 1;
    return { id: 0, kind: "group", match: initial.rules.match, rules: initial.rules.rules.map((r) => draftOf(r, () => n++)) };
  });
  // The next id past every one drawn; read and moved only in a press, never while drawing.
  const nextId = useRef<number | null>(null);
  const fresh = () => {
    const top = (g: Draft): number => (g.kind === "group" ? Math.max(g.id, ...g.rules.map(top)) : g.id);
    nextId.current = Math.max(nextId.current ?? 0, top(tree) + 1);
    return nextId.current++;
  };
  const [focus, setFocus] = useState<string | null>(null);
  const wire = useMemo(() => wireOf(tree, byName), [tree, byName]);
  const json = useMemo(() => JSON.stringify(rulesKept ? initial.rules : wire), [wire, rulesKept, initial.rules]);

  // Shown only for the rules on screen.
  const settled = useDebounced(json, 400);
  const [result, setResult] = useState<{ for: string; state: PreviewState } | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    const ask = ++asked.current;
    void preview(JSON.parse(settled)).then(
      (state) => ask === asked.current && setResult({ for: settled, state }),
      () => ask === asked.current && setResult({ for: settled, state: { error: "The contacts could not be counted. Try again." } }),
    );
  }, [settled, preview]);
  const current = result?.for === json ? result.state : null;

  // The library's select draws its trigger a moment after it mounts and moves the id onto it, so wait for that (a
  // phone keeps the native select, which is focused after a few frames).
  useEffect(() => {
    if (!focus) return;
    let tries = 0;
    let frame = 0;
    const go = () => {
      const el = document.getElementById(focus);
      if (el && (el.tagName !== "SELECT" || tries > 10)) {
        el.focus();
        setFocus(null);
        return;
      }
      tries++;
      frame = requestAnimationFrame(go);
    };
    frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  const condition = (): DraftCondition => {
    const field = byName.get("tag") ?? fields[0]!;
    const op = field.ops[0]!;
    return { id: fresh(), kind: "condition", field: field.field, key: "", op: op.op, value: blank(op.value) };
  };
  const add = (groupId: number, what: "condition" | "group") => {
    const node: Draft = what === "condition" ? condition() : { id: fresh(), kind: "group", match: "any", rules: [condition()] };
    const target = node.kind === "group" ? node.rules[0]! : node;
    const push = (g: DraftGroup): DraftGroup => (g.id === groupId ? { ...g, rules: [...g.rules, node] } : { ...g, rules: g.rules.map((n) => (n.kind === "group" ? push(n) : n)) });
    setTree((t) => push(t));
    setFocus(`rule-${target.id}-field`);
  };
  const change = (id: number, next: (d: Draft) => Draft | null) => setTree((t) => update(t, id, next));

  const changeField = (c: DraftCondition, name: string) => {
    const field = byName.get(name);
    if (!field) return;
    const op = field.ops.find((o) => o.op === c.op) ?? field.ops[0]!;
    const sameKind = byName.get(c.field)?.ops.find((o) => o.op === c.op)?.value === op.value;
    change(c.id, () => ({ ...c, field: name, key: field.key === "topic" ? (topics[0]?.id ?? "") : field.key === "campaign" ? (campaigns[0]?.id ?? "") : field.key === "form" ? (forms[0]?.id ?? "") : field.key === "survey" ? (surveys[0]?.id ?? "") : field.key === "stage" ? (stages.stages[0]?.id ?? "") : field.key === "goal" ? (goals[0]?.id ?? "") : "", op: op.op, value: sameKind && field.key === byName.get(c.field)?.key ? c.value : blank(op.value) }));
  };
  const changeOp = (c: DraftCondition, op: string) => {
    const before = byName.get(c.field)?.ops.find((o) => o.op === c.op)?.value;
    const after = byName.get(c.field)?.ops.find((o) => o.op === op)?.value;
    change(c.id, () => ({ ...c, op, value: before === after ? c.value : blank(after) }));
  };

  // Enter in a rule's field is the field's own (a list's choice), never the form's submit.
  const holdEnter = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.key === "Enter" && !event.defaultPrevented && target.tagName === "INPUT") event.preventDefault();
  };

  const remove = (id: number, parent: number) => {
    change(id, () => null);
    setFocus(`group-${parent}-add`);
  };

  const row = (c: DraftCondition, place: string, parent: number) => {
    const field = byName.get(c.field);
    // A condition on a field this person is not offered: kept as it is, shown, never changed here.
    if (!field) {
      const words = FIELD_WORDS[c.field as keyof typeof FIELD_WORDS];
      return (
        <div className="growth-rule" role="group" aria-label={`Rule ${place}`} key={c.id}>
          <p className="growth-muted">
            {words ? `${words.label}: ` : ""}kept as it was set. Only people who can see revenue change a condition on the deals in Customers.
          </p>
        </div>
      );
    }
    const op = field.ops.find((o) => o.op === c.op) ?? field.ops[0]!;
    const groups = [...new Set(fields.map((f) => f.group))];
    const label = (what: string) => `Rule ${place}: ${what}`;
    const setValue = (value: Value) => change(c.id, () => ({ ...c, value }));
    return (
      <div className="growth-rule" role="group" aria-label={`Rule ${place}`} key={c.id}>
        <div className="growth-rule-parts">
        <Select id={`rule-${c.id}-field`} aria-label={label("what it reads")} value={c.field} onChange={(e) => changeField(c, e.currentTarget.value)}>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {fields
                .filter((f) => f.group === g)
                .map((f) => (
                  <option key={f.field} value={f.field}>
                    {f.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
        {field.key === "topic" ? (
          <Select aria-label={label("topic")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {topics.length === 0 ? <option value="">No topics yet</option> : null}
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        ) : field.key === "campaign" ? (
          <Select aria-label={label("campaign")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {campaigns.length === 0 ? <option value="">No email has gone yet</option> : null}
            {campaigns.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        ) : field.key === "form" ? (
          <Select aria-label={label("form")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {forms.length === 0 ? <option value="">No forms yet</option> : null}
            {forms.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        ) : field.key === "survey" ? (
          <Select aria-label={label("survey")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {surveys.length === 0 ? <option value="">No surveys yet</option> : null}
            {surveys.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        ) : field.key === "score_key" ? (
          <Select aria-label={label("score")} value={c.key || "main"} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            <option value="main">The score</option>
            {scoring.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        ) : field.key === "stage" ? (
          <Select aria-label={label("stage")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {stages.stages.length === 0 ? <option value="">No stages read from Customers yet</option> : null}
            {[...new Set(stages.stages.map((t) => t.pipeline))].map((pipeline) => (
              <optgroup key={pipeline} label={pipeline}>
                {stages.stages
                  .filter((t) => t.pipeline === pipeline)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        ) : field.key === "attribute" ? (
          <Combobox
            aria-label={label("attribute")}
            options={keys.map((k) => ({ value: k, label: k }))}
            allowCustom
            value={c.key}
            onValueChange={(key) => change(c.id, () => ({ ...c, key }))}
            emptyText="Type the attribute's name"
          />
        ) : field.key === "goal" ? (
          <Select aria-label={label("goal")} value={c.key} onChange={(e) => change(c.id, () => ({ ...c, key: e.currentTarget.value }))}>
            {goals.length === 0 ? <option value="">No goals yet</option> : null}
            {goals.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        ) : field.key === "action" ? (
          <Combobox
            aria-label={label("action")}
            options={actions.map((k) => ({ value: k, label: k }))}
            allowCustom
            value={c.key}
            onValueChange={(key) => change(c.id, () => ({ ...c, key }))}
            emptyText="Type the action's name, as the site sends it"
          />
        ) : null}
        <Select aria-label={label("how it compares")} value={op.op} onChange={(e) => changeOp(c, e.currentTarget.value)}>
          {field.ops.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </Select>
        <ValueInput
          kind={op.value}
          op={op.op}
          value={c.value}
          onChange={setValue}
          label={label("value")}
          suggestions={c.field === "tag" ? tags : []}
          choices={c.field === "fennec_lead_stage" ? stages.leadStages.map((l) => ({ value: l.key, label: l.name })) : undefined}
          fennec={byName.has("managed_in_fennec")}
          scoring={scoring}
        />
        </div>
        <IconButton type="button" aria-label={`Remove rule ${place}`} onClick={() => remove(c.id, parent)}>
          <Icon name="x" />
        </IconButton>
      </div>
    );
  };

  const group = (g: DraftGroup, place: string, depth: number, parent: number): ReactElement => (
    <div className={depth === 1 ? "growth-rules" : "growth-rules growth-rule-group"} role="group" aria-label={depth === 1 ? "Rules" : `Group ${place}`} key={g.id}>
      <div className="growth-rule-head">
        <Segmented
          size="sm"
          label={depth === 1 ? "Contacts who match" : `Group ${place}: contacts who match`}
          value={g.match}
          onValueChange={(match) => (depth === 1 ? setTree((t) => ({ ...t, match: match as "all" | "any" })) : change(g.id, (d) => ({ ...(d as DraftGroup), match: match as "all" | "any" })))}
          options={[
            { value: "all", label: MATCH_WORDS.all.label },
            { value: "any", label: MATCH_WORDS.any.label },
          ]}
        />
        {depth > 1 ? (
          <IconButton type="button" aria-label={`Remove group ${place}`} onClick={() => remove(g.id, parent)}>
            <Icon name="x" />
          </IconButton>
        ) : null}
      </div>
      {g.rules.length === 0 ? <p className="growth-muted">No rules yet: the segment holds every contact who is not archived.</p> : null}
      {g.rules.map((n, i) => {
        const at = place ? `${place}.${i + 1}` : String(i + 1);
        return n.kind === "group" ? group(n, at, depth + 1, g.id) : row(n, at, g.id);
      })}
      <div className="growth-actions">
        <Button type="button" id={`group-${g.id}-add`} size="sm" onClick={() => add(g.id, "condition")} leading={<Icon name="plus" />}>
          {depth === 1 ? "Add a rule" : "Add a rule to this group"}
        </Button>
        {depth < RULE_LIMITS.depth ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => add(g.id, "group")} leading={<Icon name="layers" />}>
            Add a group
          </Button>
        ) : null}
      </div>
    </div>
  );

  return (
    <ActionForm
      action={save}
      className="growth-stack"
      onSuccess={(state) => {
        toast(state.notice ?? "Saved", { tone: "success" });
        if (state.id) router.push(`/segments/${state.id}`);
      }}
    >
      <div className="growth-builder">
      <div className="growth-stack">
        <Card>
          <CardBody>
            <div className="growth-stack">
              <Field label="Name" required>
                <Input name="name" defaultValue={initial.name} maxLength={SEGMENT_LIMITS.name} autoComplete="off" required />
              </Field>
              <Field label="What it is for" hint="Optional, a line for whoever uses it next.">
                <Textarea name="description" defaultValue={initial.description} maxLength={SEGMENT_LIMITS.description} rows={2} />
              </Field>
            </div>
          </CardBody>
          {rulesLocked ? null : rulesKept ? (
            <>
              <CardHeader title="Who is in it" subtitle={rulesKept.why} ruled />
              <CardBody>
                <KeptLines line={rulesKept.lines} />
              </CardBody>
            </>
          ) : (
            <>
              <CardHeader className="growth-card-rule" title="Who is in it" subtitle={note ?? "Contacts who are archived are left out unless a rule names them."} ruled />
              <CardBody>
                <div onKeyDown={holdEnter}>{group(tree, "", 1, 0)}</div>
                <input type="hidden" name="rules" value={json} />
              </CardBody>
            </>
          )}
        </Card>
        <FormActions>
          <a className={buttonClass({ variant: "secondary" })} href={cancelHref}>
            Cancel
          </a>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            {saveLabel}
          </SubmitButton>
        </FormActions>
      </div>
      {rulesLocked ? null : (
        <aside className="growth-builder-aside growth-stack growth-flush-list" aria-label="Who this holds now">
          <SectionHead title="Who this holds now" />
          <div className="growth-stack" aria-live="polite" aria-busy={current === null}>
            {current === null ? (
              <p className="growth-counting">
                <Spinner label="Counting" /> Counting the contacts these rules hold…
              </p>
            ) : current.error ? (
              <Alert tone="warning" title="Not counted yet">
                {current.error}
              </Alert>
            ) : (
              <>
                <p className="growth-holds">
                  <strong>{counted(current.count ?? 0, "contact", "contacts")}</strong>
                  <span className="growth-muted">{current.sentence}</span>
                </p>
                {current.sample && current.sample.length > 0 ? (
                  <List label="The first who match">
                    {current.sample.map((c) => {
                      const bare = c.name === c.email;
                      return <ListItem key={c.id} lead={<Avatar name={faceName(c.name)} person={c.id} size="sm" />} title={c.name} sub={bare ? undefined : c.email} href={`/contacts/${c.id}`} />;
                    })}
                  </List>
                ) : (
                  <p className="growth-muted">Nobody matches these rules yet.</p>
                )}
              </>
            )}
          </div>
        </aside>
      )}
      </div>
    </ActionForm>
  );
}

function KeptLines({ line }: { line: RuleLine }) {
  return (
    <div className="growth-rule" role="group" aria-label={line.text}>
      <p className="growth-muted">{line.rules ? `${line.text}:` : line.text}</p>
      {line.rules?.length ? (
        <div className="growth-stack">
          {line.rules.map((r, i) => (
            <KeptLines key={i} line={r} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ValueInput({
  kind,
  op,
  value,
  onChange,
  label,
  suggestions,
  choices,
  fennec,
  scoring,
}: {
  kind: ValueKind;
  op: string;
  value: Value;
  onChange: (v: Value) => void;
  label: string;
  suggestions: string[];
  choices?: Array<{ value: string; label: string }>;
  /** Fennec's source and reason are offered only while the link to it is on. */
  fennec: boolean;
  scoring: ScoringChoices;
}) {
  const text = typeof value === "string" ? value : "";
  const obj = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const num = (name: string) => (obj[name] === undefined || obj[name] === null ? "" : String(obj[name]));
  switch (kind) {
    case "activity":
      return (
        <span className="growth-stack-tight">
          <ActivityBuilder value={(obj.match as ActivityMatch | undefined) ?? freshMatch("page_view")} lists={scoring.lists} onChange={(match) => onChange({ ...obj, match })} />
          {op === "did_ever" ? null : (
            <span className="growth-range">
              <NumberInput aria-label={`${label}: at least how many times`} value={num("times")} onValueChange={(times) => onChange({ ...obj, times })} min={1} max={100} unit="times" />
              <NumberInput aria-label={`${label}: in the last how many days`} value={num("days")} onValueChange={(days) => onChange({ ...obj, days })} min={1} max={730} unit="days" />
            </span>
          )}
        </span>
      );
    case "numbers":
      return (
        <span className="growth-range">
          <NumberInput aria-label={`${label}: from`} value={num("from")} onValueChange={(from) => onChange({ ...obj, from })} />
          <NumberInput aria-label={`${label}: to`} value={num("to")} onValueChange={(to) => onChange({ ...obj, to })} />
        </span>
      );
    case "points_days":
      return (
        <span className="growth-range">
          <NumberInput aria-label={`${label}: points`} value={num("points")} onValueChange={(points) => onChange({ ...obj, points })} min={1} unit="points" />
          <NumberInput aria-label={`${label}: in the last how many days`} value={num("days")} onValueChange={(days) => onChange({ ...obj, days })} min={1} max={365} unit="days" />
        </span>
      );
    case "people_score":
      return (
        <span className="growth-range">
          <NumberInput aria-label={`${label}: how many people`} value={num("people")} onValueChange={(people) => onChange({ ...obj, people })} min={1} unit="people" />
          <NumberInput aria-label={`${label}: scoring at least`} value={num("score")} onValueChange={(score) => onChange({ ...obj, score })} unit="points" />
        </span>
      );
    case "threshold":
    case "group": {
      const options = kind === "threshold" ? scoring.thresholds : scoring.groups;
      return (
        <Select aria-label={label} value={text} onChange={(e) => onChange(e.currentTarget.value)}>
          <option value="">{options.length ? "Choose…" : kind === "threshold" ? "No thresholds published yet" : "No interest groups published yet"}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      );
    }
    case "none":
      return null;
    case "text":
      if (choices) {
        return (
          <Select aria-label={label} value={text} onChange={(e) => onChange(e.currentTarget.value)}>
            <option value="">Choose…</option>
            {choices.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        );
      }
      return suggestions.length ? (
        <Combobox aria-label={label} options={suggestions.map((t) => ({ value: t, label: t }))} allowCustom value={text} onValueChange={onChange} />
      ) : (
        <Input aria-label={label} value={text} onValueChange={onChange} maxLength={RULE_LIMITS.value} autoComplete="off" />
      );
    case "texts":
      return <TagInput aria-label={label} options={suggestions.map((t) => ({ value: t, label: t }))} value={Array.isArray(value) ? value : []} onValueChange={onChange} max={RULE_LIMITS.values} />;
    case "number":
      return <NumberInput aria-label={label} value={text} onValueChange={onChange} />;
    case "days":
      return <NumberInput aria-label={label} value={text} onValueChange={onChange} min={1} max={RULE_LIMITS.days} unit="days" />;
    case "day":
      return <DateInput aria-label={label} value={text} onValueChange={onChange} />;
    case "since":
      return <DateInput aria-label={`${label}: since, optional`} placeholder="Since (optional)" value={text} onValueChange={onChange} clearable />;
    case "times":
      return (
        <span className="growth-range">
          <NumberInput aria-label={`${label}: times`} value={num("times")} onValueChange={(times) => onChange({ ...obj, times })} min={1} max={100} unit="times" />
          <NumberInput aria-label={`${label}: days`} value={num("days")} onValueChange={(days) => onChange({ ...obj, days })} min={1} max={365} unit="days" />
        </span>
      );
    case "range": {
      const range = typeof value === "object" && !Array.isArray(value) ? (value as { from: string; to: string }) : { from: "", to: "" };
      return (
        <span className="growth-range">
          <DateInput aria-label={`${label}: from`} value={range.from} onValueChange={(from) => onChange({ ...range, from })} />
          <DateInput aria-label={`${label}: to`} value={range.to} onValueChange={(to) => onChange({ ...range, to })} />
        </span>
      );
    }
    case "source":
      return (
        <Select aria-label={label} value={text} onChange={(e) => onChange(e.currentTarget.value)}>
          <option value="">Choose…</option>
          {CONTACT_SOURCES.filter((s) => fennec || s !== "fennec" || text === s).map((s) => (
            <option key={s} value={s}>
              {SOURCE_COPY[s]}
            </option>
          ))}
        </Select>
      );
    case "lifecycle":
      return (
        <Select aria-label={label} value={text} onChange={(e) => onChange(e.currentTarget.value)}>
          <option value="">Choose…</option>
          {LIFECYCLES.map((l) => (
            <option key={l} value={l}>
              {LIFECYCLE_WORDS[l]}
            </option>
          ))}
        </Select>
      );
    case "reason":
      return (
        <Select aria-label={label} value={text} onChange={(e) => onChange(e.currentTarget.value)}>
          <option value="">Choose…</option>
          {SUPPRESSION_REASONS.filter((r) => fennec || r !== "fennec" || text === r).map((r) => (
            <option key={r} value={r}>
              {REASON_COPY[r]}
            </option>
          ))}
        </Select>
      );
  }
}
