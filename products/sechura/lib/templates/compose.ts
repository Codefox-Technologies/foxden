import { FORM_FIELD_TYPES } from "@/lib/core/views/types";
import { BOARD_COLOURS, boardIcon } from "@/lib/ui/board-look";
import { GUIDED_COLUMNS, GuidedAnswersSchema, TemplateSpecSchema, type GuidedAnswers, type SPEC_COLOURS, type TemplateSpec } from "./spec";

export * from "./spec";
import type { Fixtures } from "@/templates/sample";
import { parseTemplateFile } from "./package";

/**
 * Deterministic. The model never writes configuration: it fills this small, closed shape, and the package
 * is built and validated here.
 */

const RESERVED = new Set(["title", "number", "board", "status", "created_at", "updated_at", "created_by", "updated_by", "parent", "archived", "client_account", "id"]);
const STAGE_COLOURS = ["grey", "sky", "indigo", "plum", "sand", "clay", "teal", "rose"] as const;
const CHOICE_COLOURS = ["sky", "moss", "clay", "plum", "indigo", "teal", "sand", "rose"] as const;

/** "Next MOT" is "next_mot"; unique among `taken`. */
function keyOf(words: string, taken: Set<string>, fallback: string, max = 40): string {
  const base = (words.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "") || fallback).slice(0, max);
  let key = base;
  for (let n = 2; taken.has(key) || RESERVED.has(key); n++) key = `${base.slice(0, max - String(n).length - 1)}_${n}`;
  taken.add(key);
  return key;
}

const prefixOf = (record: string) => (record.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || "REC");
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0), 2166136261);
const firstSentence = (s: string) => (/^.*?[.!?](\s|$)/.exec(s)?.[0] ?? s).trim();
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

interface Built { key: string; name: string; type: string; choices: Array<{ label: string; colour: string }> }

/** Throws a validation error only on a spec no template can come from. */
export function composeTemplate(input: TemplateSpec): { file: Record<string, unknown>; fixtures: Fixtures | null } {
  const spec = TemplateSpecSchema.parse(input);
  const typeKey = keyOf(spec.record, new Set(), "item", 30);
  const boardKey = keyOf(spec.name, new Set([typeKey]), "board", 30);

  // The first stage is where a new record starts (open); at least one finishes the work.
  const stageKeys = new Set<string>();
  const stages = spec.stages.map((s, i) => ({
    key: keyOf(s.label, stageKeys, `stage_${i + 1}`), label: s.label, colour: s.colour ?? STAGE_COLOURS[i % STAGE_COLOURS.length]!,
    category: i > 0 && s.done ? "done" : "open",
  }));
  if (!stages.some((s) => s.category === "done")) {
    const last = stages[stages.length - 1]!;
    last.category = "done";
    if (!spec.stages[stages.length - 1]!.colour) last.colour = "moss";
  }

  const fieldKeys = new Set<string>(["status"]);
  const built: Built[] = spec.fields.map((f, i) => ({
    key: keyOf(f.name, fieldKeys, `field_${i + 1}`), name: f.name, type: f.type,
    choices: f.choices.map((c, j) => ({ label: c.label, colour: c.colour ?? CHOICE_COLOURS[(i + j) % CHOICE_COLOURS.length]! })),
  })).filter((f) => !((f.type === "select" || f.type === "tags") && !f.choices.length));
  const fields: Array<Record<string, unknown>> = [
    { key: "status", name: "Status", type: "status", stages: stages.map((s, i) => ({ ...s, position: i })), position: 0 },
    ...built.map((f, i) => ({
      key: f.key, name: f.name, type: f.type, position: i + 1,
      ...(f.choices.length ? { options: { choices: f.choices } } : f.type === "currency" ? { options: { currency: "GBP" } } : f.type === "rating" ? { options: { max: 5 } } : {}),
    })),
  ];

  const byType = (...t: string[]) => built.find((f) => t.includes(f.type));
  const dates = built.filter((f) => f.type === "date" || f.type === "datetime");
  const range = byType("date_range");
  const person = byType("person", "people");
  const groupField = spec.groupBy && spec.groupBy.toLowerCase() !== "stage"
    ? built.find((f) => f.type === "select" && f.name.toLowerCase() === spec.groupBy!.toLowerCase()) : null;
  const group = spec.groupBy === null ? null : { field: groupField?.key ?? "status" };
  const shown = built.filter((f) => f.type !== "long_text" && f.type !== "file").map((f) => f.key);
  const summaries: Record<string, string> = { status: "distribution" };
  for (const f of built) if (f.type === "currency" || f.type === "number") summaries[f.key] = "sum";

  const views: Array<Record<string, unknown>> = [{
    key: "main", name: "Main table", kind: "table",
    definition: { filter: null, sort: [], groupBy: group, columns: ["title", "status", ...shown].slice(0, 10), summaries },
  }];
  const wants = [...new Set(spec.views)];
  for (const v of wants) {
    if (views.length >= 4) break;
    const d = { filter: null, sort: [], groupBy: null, columns: [] as string[] };
    if (v === "kanban") views.push({ key: "kanban", name: "Kanban", kind: "kanban", definition: { ...d, columns: ["title", ...shown.slice(0, 3)], kanban: { statusField: "status" } } });
    if (v === "calendar" && (dates[0] || range)) views.push({ key: "calendar", name: "Calendar", kind: "calendar", definition: { ...d, columns: ["title"], calendar: { startField: (dates[0] ?? range)!.key, endField: null } } });
    if (v === "timeline" && (range || dates[0])) {
      const timeline = range ? { startField: range.key, endField: null, dependencyField: null } : { startField: dates[0]!.key, endField: dates[1]?.key ?? null, dependencyField: null };
      views.push({ key: "timeline", name: "Timeline", kind: "timeline", definition: { ...d, columns: ["title"], timeline } });
    }
    if (v === "chart") views.push({ key: "chart", name: "Chart", kind: "chart", definition: { ...d, groupBy: { field: groupField?.key ?? "status" }, chart: { type: "bar", measure: { agg: "count" } } } });
    if (v === "gallery") views.push({ key: "gallery", name: "Gallery", kind: "gallery", definition: { ...d, columns: shown.slice(0, 4), gallery: { coverField: byType("file")?.key ?? null, size: "m", fit: "crop" } } });
    if (v === "form") {
      const asked = built.filter((f) => (FORM_FIELD_TYPES as readonly string[]).includes(f.type)).map((f) => f.key).slice(0, 8);
      views.push({ key: "form", name: `New ${spec.record.toLowerCase()}`, kind: "form", definition: { ...d, form: {
        fields: asked, heading: `New ${spec.record.toLowerCase()}`, intro: `Tell us about the ${spec.record.toLowerCase()}.`, titleLabel: spec.record,
        submitLabel: "Send", thanks: "Thanks: it's on the board.",
      } } });
    }
  }

  // Only where it has someone to tell and a date to tell them about.
  const due = dates[0];
  const doneKeys = stages.filter((s) => s.category === "done").map((s) => s.key);
  const automations = person && due && person.type === "person" ? [{
    key: "reminder", name: `${due.name} tomorrow → ${person.name.toLowerCase()} reminded`, objectType: typeKey, boards: [boardKey],
    definition: {
      trigger: { kind: "date.reached", field: due.key, offset: "-1d" },
      conditions: { op: "not_in", left: { field: "status" }, right: doneKeys },
      actions: [{ kind: "notify", channel: "in_app", to: [{ by: "person_field", field: person.key }], message: `{{record.title}}: ${due.name.toLowerCase()} is tomorrow` }],
    },
  }] : [];

  const colour = BOARD_COLOURS[hash(spec.name) % BOARD_COLOURS.length]!;
  const description = spec.description || `${spec.name}: each ${spec.record.toLowerCase()} from ${stages[0]!.label.toLowerCase()} to ${stages.find((s) => s.category === "done")!.label.toLowerCase()}.`;
  const file = {
    $schema: "/api/schemas/workspace.config.v1.json", format: "workspace.config.v1",
    template: {
      key: keyOf(spec.name, new Set(), "template", 24), name: spec.name, version: "1.0.0", description,
      summary: firstSentence(description).slice(0, 160), category: spec.category, icon: boardIcon(spec.record, spec.name), colour,
    },
    types: [{ key: typeKey, name: spec.record, numberPrefix: prefixOf(spec.record), fields }],
    boards: [{ key: boardKey, name: spec.name, objectType: typeKey, visibility: "org", editPreset: "edit_all", description, views: views.map((v, i) => ({ ...v, position: i })) }],
    ...(automations.length ? { automations } : {}),
  };
  parseTemplateFile(file);
  return { file, fixtures: samplesOf(spec, typeKey, boardKey, stages, built) };
}

/** Anything a field's type can't read is left out. */
function samplesOf(spec: TemplateSpec, _type: string, board: string, stages: Array<{ key: string; label: string }>, built: Built[]): Fixtures | null {
  if (!spec.samples.length) return null;
  const people: Record<string, { name: string }> = {};
  const who = (name: string) => {
    const key = keyOf(name, new Set(Object.keys(people)), "person", 30);
    const found = Object.entries(people).find(([, p]) => p.name.toLowerCase() === name.trim().toLowerCase());
    if (found) return { $who: found[0] };
    people[key] = { name: name.trim() };
    return { $who: key };
  };
  const days = (v: string) => (/^[+-]?\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : null);
  const records = spec.samples.map((s, i) => {
    const values: Record<string, unknown> = {};
    const stage = s.stage ? stages.find((x) => x.label.toLowerCase() === s.stage!.toLowerCase()) : null;
    if (stage) values.status = stage.key;
    for (const { field, value } of s.values) {
      const f = built.find((x) => x.name.toLowerCase() === field.toLowerCase());
      const v = value.trim();
      if (!f || !v) continue;
      const num = Number(v.replace(/[£,%\s]/g, ""));
      switch (f.type) {
        case "number": case "percent": if (Number.isFinite(num)) values[f.key] = num; break;
        case "currency": if (Number.isFinite(num)) values[f.key] = Math.round(num * 100); break;
        case "rating": if (Number.isInteger(num) && num >= 0 && num <= 5) values[f.key] = num; break;
        case "date": { const d = days(v); if (d !== null) values[f.key] = { $date: d }; break; }
        case "datetime": { const d = days(v); if (d !== null) values[f.key] = { $at: [d, "09:00"] }; break; }
        case "date_range": {
          const [a, b] = v.split(/\s*(?:to|\.\.|,)\s*/).map(days);
          if (a !== null && a !== undefined) values[f.key] = { $range: [a, b ?? a] };
          break;
        }
        case "checkbox": values[f.key] = /^(true|yes|y|1)$/i.test(v); break;
        case "person": values[f.key] = who(v); break;
        case "people": values[f.key] = v.split(/\s*,\s*/).filter(Boolean).map(who); break;
        case "select": { const c = f.choices.find((x) => x.label.toLowerCase() === v.toLowerCase()); if (c) values[f.key] = c.label; break; }
        case "tags": {
          const list = v.split(/\s*,\s*/).map((x) => f.choices.find((c) => c.label.toLowerCase() === x.toLowerCase())?.label).filter(Boolean);
          if (list.length) values[f.key] = list;
          break;
        }
        case "email": if (/^[^\s@]+@[^\s@]+\.example$/i.test(v)) values[f.key] = v.toLowerCase(); break;
        case "url": if (/^https:\/\/[a-z0-9.-]+\.example(\/|$)/i.test(v)) values[f.key] = v; break;
        case "file": break;
        default: values[f.key] = v.slice(0, 400);
      }
    }
    return { ref: `s${i + 1}`, board, title: s.title, values };
  });
  return { people, records };
}

const PRIORITY_COLOURS: Record<string, (typeof SPEC_COLOURS)[number]> = { High: "rose", Medium: "sand", Low: "sky" };

/** Nothing guessed, nothing sent anywhere. */
export function specFromAnswers(input: GuidedAnswers): TemplateSpec {
  const a = GuidedAnswersSchema.parse(input);
  const common = GUIDED_COLUMNS.filter((c) => a.columns.includes(c.id) || (c.id === "priority" && a.groupBy === "priority"));
  const fields = [
    ...common.map((c) => ({ name: c.name, type: c.type, choices: (c.choices ?? []).map((l) => ({ label: l, colour: PRIORITY_COLOURS[l] ?? null })) })),
    ...a.custom.map((c) => ({ name: c.name, type: c.type, choices: c.type === "select" || c.type === "tags" ? [{ label: "Yes", colour: "moss" as const }, { label: "No", colour: "grey" as const }] : [] })),
  ];
  const n = a.stages.length;
  return {
    name: a.name, record: a.record, category: a.category,
    description: `${a.name}: every ${a.record.toLowerCase()} from ${a.stages[0]!.toLowerCase()} to ${a.stages[n - 1]!.toLowerCase()}, with ${plural(fields.length, "column")} you can change in place.`,
    stages: a.stages.map((l, i) => ({ label: l, colour: i === n - 1 ? "moss" as const : null, done: i === n - 1 })),
    fields, groupBy: a.groupBy === "none" ? null : a.groupBy === "priority" ? "Priority" : "stage",
    views: a.views, samples: [],
  };
}
