"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  evaluate,
  fieldFamily,
  type Answers,
  type AnswerValue,
  type Field,
  type FormDefinition,
} from "@codefoxai/pampas-core";
import { SubHead } from "@/packages/brand/react/Card";
import { Chip, IconButton, Label, Select } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/components/ui/input";

function pageName(def: FormDefinition, pageId: string): string {
  const index = def.pages.findIndex((page) => page.id === pageId);
  if (index === -1) return pageId;
  return def.pages[index].title?.trim() || `Page ${index + 1}`;
}

/**
 * ValueInput-style answer entry for one field, keyed by FIELD ID and committing
 * the engine's answer shapes: text→string, number→number, select→optionId,
 * multi_select→optionId[], yes_no→boolean, date→YYYY-MM-DD. Controlled, so the
 * evaluation below updates live; `undefined` clears the answer (unanswered).
 */
function AnswerRow({
  field,
  value,
  onChange,
}: {
  field: Field;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue | undefined) => void;
}) {
  const family = fieldFamily(field.type);
  const inputId = `test-answer-${field.id}`;
  const options = field.options ?? [];

  if (family === "multi") {
    const current = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
    return (
      <div className="flex flex-col gap-1">
        <span aria-hidden="true" className="text-sm font-medium text-fg">
          {field.label}
        </span>
        <div role="group" aria-label={field.label} className="flex flex-wrap gap-x-3 gap-y-1.5">
          {options.map((option) => (
            <Label key={option.id} className="flex items-center gap-1.5 font-normal">
              <input
                type="checkbox"
                checked={current.includes(option.id)}
                className="size-4 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                onChange={(event) =>
                  onChange(
                    event.currentTarget.checked
                      ? [...current, option.id]
                      : current.filter((id) => id !== option.id),
                  )
                }
              />
              {option.label}
            </Label>
          ))}
        </div>
      </div>
    );
  }

  let control: React.ReactNode;
  if (family === "text") {
    control = (
      <Input
        id={inputId}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    );
  } else if (family === "numeric") {
    control = (
      <Input
        id={inputId}
        type="number"
        inputMode="decimal"
        value={typeof value === "number" ? value : ""}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          if (raw === "") return onChange(undefined);
          const next = Number(raw);
          onChange(Number.isNaN(next) ? undefined : next);
        }}
      />
    );
  } else if (family === "date") {
    control = (
      <Input
        id={inputId}
        type="date"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.currentTarget.value || undefined)}
      />
    );
  } else if (family === "bool") {
    control = (
      <Select
        id={inputId}
        value={value === true ? "yes" : value === false ? "no" : ""}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          onChange(raw === "" ? undefined : raw === "yes");
        }}
      >
        <option value="">Unanswered</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    );
  } else if (family === "single") {
    control = (
      <Select
        id={inputId}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.currentTarget.value || undefined)}
      >
        <option value="">Unanswered</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </Select>
    );
  } else {
    // matrix / address / signature / file_upload — no scratchpad input; stays unanswered.
    return (
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-fg">{field.label}</span>
        <p className="text-sm text-muted">No test input for this field type</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={inputId}>{field.label}</Label>
      {control}
    </div>
  );
}

/**
 * "Test logic" scratchpad: a non-modal right-side panel running core's
 * `evaluate` live over operator-entered answers. Read-only over the
 * definition — dispatches nothing, saves nothing; the parent unmounts it on
 * close, so all state resets.
 */
export function TestLogicDrawer({
  def,
  onClose,
}: {
  def: FormDefinition;
  onClose: () => void;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const [currentPageId, setCurrentPageId] = useState(def.pages[0]?.id ?? "");
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  const result = useMemo(
    () => evaluate(def, answers, { now: new Date().toISOString(), currentPageId, hidden }),
    [def, answers, currentPageId, hidden],
  );

  function setAnswer(fieldId: string, value: AnswerValue | undefined) {
    setAnswers((current) => {
      const next = { ...current };
      if (value === undefined) delete next[fieldId];
      else next[fieldId] = value;
      return next;
    });
  }

  const answerGroups = def.pages
    .map((page) => ({
      page,
      fields: def.fields.filter(
        (field) =>
          field.pageId === page.id && field.type !== "statement" && field.type !== "section",
      ),
    }))
    .filter((group) => group.fields.length > 0);

  const pageIndex = def.pages.findIndex((page) => page.id === currentPageId);
  const sequentialNextId =
    pageIndex >= 0 && pageIndex + 1 < def.pages.length ? def.pages[pageIndex + 1].id : null;
  const jumped = result.nextPageId !== null && result.nextPageId !== sequentialNextId;

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="Test logic"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col gap-5 overflow-y-auto overscroll-contain transition-[opacity,translate] duration-(--fx-motion) ease-(--fx-ease) starting:translate-x-6 starting:opacity-0 border-l border-border bg-card p-4 shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <header className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-heading text-lg font-semibold text-fg">Test logic</h2>
          <p className="text-sm text-muted">Try answers here. Nothing you enter is saved.</p>
        </div>
        <IconButton
          type="button"
          variant="ghost"
          aria-label="Close test logic"
          onClick={onClose}
        >
          <Icon name="x" />
        </IconButton>
      </header>

      <section aria-label="Answers" className="flex flex-col gap-3">
        <SubHead>Answers</SubHead>
        {answerGroups.map((group) => (
          <div key={group.page.id} className="flex flex-col gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">
              {pageName(def, group.page.id)}
            </p>
            {group.fields.map((field) => (
              <AnswerRow
                key={field.id}
                field={field}
                value={answers[field.id]}
                onChange={(value) => setAnswer(field.id, value)}
              />
            ))}
          </div>
        ))}
      </section>

      {def.hiddenFields.length ? (
        <section aria-label="Hidden values" className="flex flex-col gap-2">
          <SubHead>Hidden values</SubHead>
          {def.hiddenFields.map((key) => (
            <div key={key} className="flex flex-col gap-1">
              <Label htmlFor={`test-hidden-${key}`}>{key}</Label>
              <Input
                id={`test-hidden-${key}`}
                value={hidden[key] ?? ""}
                onChange={(event) => {
                  const raw = event.currentTarget.value;
                  setHidden((current) => ({ ...current, [key]: raw }));
                }}
              />
            </div>
          ))}
        </section>
      ) : null}

      <div className="flex flex-col gap-1">
        <Label htmlFor="test-current-page">Current page</Label>
        <Select
          id="test-current-page"
          value={currentPageId}
          onChange={(event) => setCurrentPageId(event.currentTarget.value)}
        >
          {def.pages.map((page) => (
            <option key={page.id} value={page.id}>{pageName(def, page.id)}</option>
          ))}
        </Select>
      </div>

      <section aria-label="Visibility" className="flex flex-col gap-2 border-t border-border pt-4">
        <SubHead>Visible</SubHead>
        <ul aria-label="Field visibility" className="flex list-none flex-wrap gap-1.5">
          {def.fields.map((field) => {
            const visible = result.visible.has(field.id);
            return (
              <li key={field.id}>
                <Chip
                  size="sm"
                  tone={visible ? "neutral" : "quiet"}
                  icon={<Icon name={visible ? "eye" : "eye-off"} size={12} />}
                  className={visible ? undefined : "line-through"}
                >
                  {field.label}
                  {visible ? null : <span className="fx-sr-only"> (hidden)</span>}
                  {result.required.has(field.id) ? <span className="no-underline">, required</span> : null}
                </Chip>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Variables" className="flex flex-col gap-2">
        <SubHead>Variables</SubHead>
        {def.variables.length ? (
          <table aria-label="Variables" className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-1 font-medium">Name</th>
                <th className="py-1 font-medium">Value</th>
              </tr>
            </thead>
            <tbody>
              {def.variables.map((variable) => {
                const value = result.variables[variable.name];
                return (
                  <tr key={variable.name} className="border-b border-border last:border-b-0">
                    <th scope="row" className="py-1 text-left font-normal text-fg">
                      {variable.name}
                    </th>
                    <td className="py-1 text-fg">{value === null || value === undefined ? "—" : String(value)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-muted">No variables</p>
        )}
      </section>

      <section aria-label="Next page" className="flex flex-col gap-1">
        <SubHead>Next page</SubHead>
        <p className="text-sm text-fg">
          {result.nextPageId === null
            ? "End of form"
            : `${pageName(def, result.nextPageId)}${jumped ? " (jump)" : ""}`}
        </p>
      </section>
    </aside>
  );
}
