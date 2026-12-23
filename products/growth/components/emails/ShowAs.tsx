"use client";

import { useState, type ReactNode } from "react";
import { answerOf } from "@/components/shell/answers";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { toastError } from "@/packages/brand/react/Toaster";
import type { EmailCondition, ShowAs } from "@/lib/design/conditions";
import type { EmailDocument } from "@/lib/design/document";
import type { MergeValues } from "@/lib/design/render";
import { findContactsAction, previewPersonAction } from "./actions";
import "./emails.css";

export type ShowAsState =
  | { kind: "none" }
  | { kind: "condition"; id: string }
  | { kind: "every" }
  | { kind: "person"; id: string; name: string; values: MergeValues; met: string[] };

const conditionsOf = (doc: EmailDocument): EmailCondition[] => (doc.settings.conditions ?? []) as EmailCondition[];

export function showAsRender(s: ShowAsState): { show?: ShowAs; values?: MergeValues } {
  if (s.kind === "every") return { show: "every" };
  if (s.kind === "condition") return { show: { met: new Set([s.id]) } };
  if (s.kind === "person") return { show: { met: new Set(s.met) }, values: s.values };
  return {};
}

export function showAsSend(s: ShowAsState): { show?: string[] | "every"; asContactId?: string } {
  if (s.kind === "every") return { show: "every" };
  if (s.kind === "condition") return { show: [s.id] };
  if (s.kind === "person") return { asContactId: s.id };
  return {};
}

/** "No condition (everyone else)", "Customers", "Every block", "As Hana Sato, now: Customers". */
export function showAsWords(s: ShowAsState, doc: EmailDocument): string {
  const name = (id: string) => conditionsOf(doc).find((c) => c.id === id)?.name ?? id;
  if (s.kind === "every") return "Every block";
  if (s.kind === "condition") return `As someone who matches ${name(s.id)}`;
  if (s.kind === "person") return `As ${s.name}, now: ${s.met.length ? s.met.map(name).join(", ") : "none of its conditions"}`;
  return "No condition (everyone else)";
}

/** False when a condition it names was deleted: back to no condition. */
export function showAsKept(s: ShowAsState, doc: EmailDocument): ShowAsState {
  if (s.kind === "condition" && !conditionsOf(doc).some((c) => c.id === s.id)) return { kind: "none" };
  if (!conditionsOf(doc).length && s.kind !== "person") return { kind: "none" };
  return s;
}

export function ShowAsPicker({ doc, value, onChange, size = "sm", compact = false }: { doc: EmailDocument; value: ShowAsState; onChange: (next: ShowAsState) => void; size?: "sm" | "default"; /** In a toolbar: the controls named, with no visible labels. */ compact?: boolean }) {
  const [person, setPerson] = useState(value.kind === "person");
  const conditions = conditionsOf(doc);
  const selected = person ? "person" : value.kind === "condition" ? `c:${value.id}` : value.kind;
  const pickPerson = async (id: string) => {
    if (!id) return;
    const done = await answerOf(previewPersonAction(id, doc));
    if ("error" in done) toastError("Not drawn as them", done.error);
    else onChange({ kind: "person", id, name: done.name, values: done.values, met: done.met });
  };
  const field = (label: string, control: ReactNode) => (compact ? control : <Field label={label}>{control}</Field>);
  return (
    <div className="growth-inline growth-show-as">
      {field(
        "Show as",
        <Select
          aria-label={compact ? "Show as" : undefined}
          value={selected}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setPerson(v === "person");
            if (v === "none" || v === "every") onChange({ kind: v });
            else if (v.startsWith("c:")) onChange({ kind: "condition", id: v.slice(2) });
          }}
        >
          <option value="none">No condition (everyone else)</option>
          {conditions.map((c) => (
            <option key={c.id} value={`c:${c.id}`}>
              {c.name}
            </option>
          ))}
          <option value="every">Every block</option>
          <option value="person">A person…</option>
        </Select>,
      )}
      {person
        ? field(
            "Person",
            <Combobox
              size={size}
              label={compact ? "Person" : undefined}
              value={value.kind === "person" ? value.id : ""}
              onValueChange={(id) => void pickPerson(id)}
              loadOptions={async (q) => (await findContactsAction(q)).map((c) => ({ value: c.id, label: c.name, detail: c.email }))}
              emptyText="No contact has that name or address."
            />,
          )
        : null}
    </div>
  );
}
