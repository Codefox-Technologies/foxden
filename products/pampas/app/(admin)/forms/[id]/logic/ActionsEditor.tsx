"use client";

import { Plus } from "lucide-react";
import type { Action, FormDefinition } from "@codefoxai/pampas-core";
import { Button, Select } from "@/packages/brand/react/controls";
import { Input } from "@/components/ui/input";
import { RemoveButton, Segmented } from "./ConditionGroupEditor";

type Calculate = Extract<Action, { action: "calculate" }>;
type Operand = Calculate["operand"];

const ACTION_LABELS: ReadonlyArray<{ value: Action["action"]; label: string }> = [
  { value: "show", label: "show" },
  { value: "hide", label: "hide" },
  { value: "require", label: "require" },
  { value: "jump", label: "jump to" },
  { value: "calculate", label: "calculate" },
];

const CALCULATE_OPS: ReadonlyArray<Calculate["op"]> = [
  "set", "add", "subtract", "multiply", "divide",
];

/** statement and section take no answer, so a require action never offers them. */
function answerable(field: FormDefinition["fields"][number]): boolean {
  return field.type !== "statement" && field.type !== "section";
}

function variableType(def: FormDefinition, name: string): "number" | "text" {
  return def.variables.find((variable) => variable.name === name)?.type ?? "text";
}

/** Rebuild an action as the newly chosen kind, keeping the field target when it carries over. */
function retarget(previous: Action, kind: Action["action"], def: FormDefinition): Action {
  switch (kind) {
    case "show":
    case "hide":
    case "require": {
      const kept = "fieldId" in previous ? previous.fieldId : undefined;
      const targets = kind === "require" ? def.fields.filter(answerable) : def.fields;
      const fieldId = targets.some((field) => field.id === kept) ? kept! : targets[0]?.id ?? "";
      return { action: kind, fieldId };
    }
    case "jump":
      return { action: "jump", pageId: def.pages[0].id };
    case "calculate": {
      const variable = def.variables[0];
      return {
        action: "calculate",
        variable: variable.name,
        op: "set",
        operand: { literal: variable.type === "number" ? 0 : "" },
      };
    }
  }
}

function defaultOperand(kind: string, action: Calculate, def: FormDefinition): Operand {
  if (kind === "field") return { field: def.fields[0]?.id ?? "" };
  if (kind === "variable") return { variable: def.variables[0]?.name ?? "" };
  return { literal: variableType(def, action.variable) === "number" ? 0 : "" };
}

function FieldSelect({
  label,
  value,
  def,
  answerOnly = false,
  onCommit,
}: {
  label: string;
  value: string;
  def: FormDefinition;
  answerOnly?: boolean;
  onCommit: (fieldId: string) => void;
}) {
  // the current target stays listed so the select shows what the rule holds, even when it is refused
  const fields = answerOnly
    ? def.fields.filter((field) => answerable(field) || field.id === value)
    : def.fields;
  return (
    <Select
      aria-label={label}
      value={value}
      className="h-8 w-auto min-w-32 flex-1 basis-40"
      onChange={(event) => onCommit(event.currentTarget.value)}
    >
      {fields.map((field) => (
        <option key={field.id} value={field.id}>{field.label}</option>
      ))}
    </Select>
  );
}

function CalculateControls({
  action,
  def,
  onCommit,
}: {
  action: Calculate;
  def: FormDefinition;
  onCommit: (action: Action) => void;
}) {
  const operand = action.operand;
  const operandKind = "literal" in operand ? "literal" : "field" in operand ? "field" : "variable";
  const literalIsNumber = variableType(def, action.variable) === "number";

  return (
    <>
      <Select
        aria-label="Variable"
        value={action.variable}
        className="h-8 w-auto min-w-24 flex-1 basis-28"
        onChange={(event) => onCommit({ ...action, variable: event.currentTarget.value })}
      >
        {def.variables.map((variable) => (
          <option key={variable.name} value={variable.name}>{variable.name}</option>
        ))}
      </Select>
      <Select
        aria-label="Operation"
        value={action.op}
        className="h-8 w-auto min-w-24 flex-1 basis-28"
        onChange={(event) =>
          onCommit({ ...action, op: event.currentTarget.value as Calculate["op"] })
        }
      >
        {CALCULATE_OPS.map((op) => (
          <option key={op} value={op}>{op}</option>
        ))}
      </Select>
      <Segmented
        label="Operand kind"
        value={operandKind}
        options={[
          { value: "literal", label: "Value" },
          { value: "field", label: "Field" },
          { value: "variable", label: "Variable" },
        ]}
        onChange={(kind) => onCommit({ ...action, operand: defaultOperand(kind, action, def) })}
      />
      {"literal" in operand ? (
        <Input
          key={`literal:${operand.literal}`}
          type={literalIsNumber ? "number" : "text"}
          inputMode={literalIsNumber ? "decimal" : undefined}
          aria-label="Operand value"
          defaultValue={String(operand.literal)}
          className="h-8 w-auto min-w-24 flex-1 basis-28"
          onBlur={(event) => {
            const raw = event.currentTarget.value;
            if (literalIsNumber) {
              const next = Number(raw.trim());
              if (raw.trim() === "" || Number.isNaN(next) || next === operand.literal) return;
              onCommit({ ...action, operand: { literal: next } });
              return;
            }
            if (raw === operand.literal) return;
            onCommit({ ...action, operand: { literal: raw } });
          }}
        />
      ) : "field" in operand ? (
        <FieldSelect
          label="Operand field"
          value={operand.field}
          def={def}
          onCommit={(field) => onCommit({ ...action, operand: { field } })}
        />
      ) : (
        <Select
          aria-label="Operand variable"
          value={operand.variable}
          className="h-8 w-auto min-w-24 flex-1 basis-28"
          onChange={(event) =>
            onCommit({ ...action, operand: { variable: event.currentTarget.value } })
          }
        >
          {def.variables.map((variable) => (
            <option key={variable.name} value={variable.name}>{variable.name}</option>
          ))}
        </Select>
      )}
    </>
  );
}

function ActionRow({
  action,
  def,
  onlyAction,
  onCommit,
  onRemove,
}: {
  action: Action;
  def: FormDefinition;
  onlyAction: boolean;
  onCommit: (action: Action) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Action"
        value={action.action}
        className="h-8 w-auto min-w-28 flex-1 basis-32"
        onChange={(event) => {
          const kind = event.currentTarget.value as Action["action"];
          if (kind !== action.action) onCommit(retarget(action, kind, def));
        }}
      >
        {ACTION_LABELS.map((option) => (
          <option
            key={option.value}
            value={option.value}
            disabled={option.value === "calculate" && def.variables.length === 0}
          >
            {option.label}
          </option>
        ))}
      </Select>
      {action.action === "show" || action.action === "hide" || action.action === "require" ? (
        <FieldSelect
          label="Target field"
          value={action.fieldId}
          def={def}
          answerOnly={action.action === "require"}
          onCommit={(fieldId) => onCommit({ action: action.action, fieldId })}
        />
      ) : action.action === "jump" ? (
        <Select
          aria-label="Target page"
          value={action.pageId}
          className="h-8 w-auto min-w-32 flex-1 basis-40"
          onChange={(event) => onCommit({ action: "jump", pageId: event.currentTarget.value })}
        >
          {def.pages.map((page, index) => (
            <option key={page.id} value={page.id}>
              {page.title?.trim() || `Page ${index + 1}`}
            </option>
          ))}
        </Select>
      ) : (
        <CalculateControls action={action} def={def} onCommit={onCommit} />
      )}
      <RemoveButton
        label="Remove action"
        disabled={onlyAction}
        disabledHint="A rule needs at least one action"
        onClick={onRemove}
      />
    </div>
  );
}

export function ActionsEditor({
  actions,
  def,
  onCommit,
}: {
  actions: Action[];
  def: FormDefinition;
  onCommit: (then: Action[]) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex list-none flex-col gap-2">
        {actions.map((action, index) => (
          <li key={index}>
            <ActionRow
              action={action}
              def={def}
              onlyAction={actions.length === 1}
              onCommit={(next) => onCommit(actions.map((item, i) => (i === index ? next : item)))}
              onRemove={() => onCommit(actions.filter((_, i) => i !== index))}
            />
          </li>
        ))}
      </ul>
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onCommit([...actions, { action: "show", fieldId: def.fields[0]?.id ?? "" }])}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          Add action
        </Button>
      </div>
    </div>
  );
}
