"use client";

import { Plus, X } from "lucide-react";
import {
  ARRAY_OPERATORS,
  LIMITS,
  NO_VALUE_OPERATORS,
  OPERATOR_LABELS,
  OPERATORS_BY_FAMILY,
  sourceFamily,
  type Condition,
  type ConditionFamily,
  type ConditionGroup,
  type FormDefinition,
  type Operator,
} from "@codefoxai/pampas-core";
import { Button, IconButton, Select } from "@/packages/brand/react/controls";
import { Segmented as LibrarySegmented } from "@/packages/brand/react/Filter";
import { Tooltip } from "@/packages/brand/react/Popover";
import { cn } from "@/lib/cn";
import { ValueInput } from "./ValueInput";

function isConditionGroup(member: Condition | ConditionGroup): member is ConditionGroup {
  return "all" in member || "any" in member;
}

function familyOf(def: FormDefinition, source: string): ConditionFamily {
  return sourceFamily(def, source) ?? "other";
}

function buildCondition(source: string, operator: Operator, value: unknown): Condition {
  return NO_VALUE_OPERATORS.has(operator) || value === undefined
    ? { source, operator }
    : { source, operator, value };
}

function defaultCondition(def: FormDefinition): Condition {
  // `is_not_empty` is valid for every family, so a fresh row is never invalid.
  return { source: `field:${def.fields[0]?.id ?? ""}`, operator: "is_not_empty" };
}

/** The library's segmented choice (all of / any of, operand kinds), committing at once. */
export function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <LibrarySegmented
      label={label}
      size="sm"
      options={options}
      value={value}
      onValueChange={(next) => {
        if (next !== value) onChange(next);
      }}
      className="w-fit shrink-0"
    />
  );
}

/** Icon remove button; disabled state keeps a focusable tooltip explaining why. */
export function RemoveButton({
  label,
  disabled,
  disabledHint,
  onClick,
}: {
  label: string;
  disabled: boolean;
  disabledHint: string;
  onClick: () => void;
}) {
  const button = (
    <IconButton
      type="button"
      variant="ghost"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <X aria-hidden="true" className="size-4" />
    </IconButton>
  );
  if (!disabled) return button;
  return (
    <Tooltip content={disabledHint}>
      <span
        tabIndex={0}
        className="inline-flex rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {button}
      </span>
    </Tooltip>
  );
}

function ConditionRow({
  condition,
  def,
  onlyMember,
  onCommit,
  onRemove,
}: {
  condition: Condition;
  def: FormDefinition;
  onlyMember: boolean;
  onCommit: (condition: Condition) => void;
  onRemove: () => void;
}) {
  const operators = OPERATORS_BY_FAMILY[familyOf(def, condition.source)];

  function changeSource(source: string) {
    const nextOperators = OPERATORS_BY_FAMILY[familyOf(def, source)];
    // An operator no longer valid resets to the family's first; the old
    // value is typed for the old source, so a source change always drops it.
    const operator = nextOperators.includes(condition.operator)
      ? condition.operator
      : nextOperators[0];
    onCommit(buildCondition(source, operator, undefined));
  }

  function changeOperator(operator: Operator) {
    const sameShape =
      ARRAY_OPERATORS.has(operator) === ARRAY_OPERATORS.has(condition.operator);
    onCommit(buildCondition(condition.source, operator, sameShape ? condition.value : undefined));
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Condition source"
        value={condition.source}
        className="h-8 w-auto min-w-32 flex-1 basis-44"
        onChange={(event) => changeSource(event.currentTarget.value)}
      >
        <optgroup label="Fields">
          {def.fields.map((field) => (
            <option key={field.id} value={`field:${field.id}`}>
              {`${field.label} (${field.key})`}
            </option>
          ))}
        </optgroup>
        {def.variables.length ? (
          <optgroup label="Variables">
            {def.variables.map((variable) => (
              <option key={variable.name} value={`variable:${variable.name}`}>
                {variable.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {def.hiddenFields.length ? (
          <optgroup label="Hidden">
            {def.hiddenFields.map((key) => (
              <option key={key} value={`hidden:${key}`}>{key}</option>
            ))}
          </optgroup>
        ) : null}
      </Select>
      <Select
        aria-label="Condition operator"
        value={condition.operator}
        className="h-8 w-auto min-w-32 flex-1 basis-36"
        onChange={(event) => changeOperator(event.currentTarget.value as Operator)}
      >
        {operators.map((operator) => (
          <option key={operator} value={operator}>{OPERATOR_LABELS[operator]}</option>
        ))}
      </Select>
      {NO_VALUE_OPERATORS.has(condition.operator) ? null : (
        <div className="min-w-32 flex-1 basis-40">
          <ValueInput
            def={def}
            source={condition.source}
            operator={condition.operator}
            value={condition.value}
            onCommit={(value) =>
              onCommit(buildCondition(condition.source, condition.operator, value))
            }
          />
        </div>
      )}
      <RemoveButton
        label="Remove condition"
        disabled={onlyMember}
        disabledHint="A group needs at least one condition"
        onClick={onRemove}
      />
    </div>
  );
}

export function ConditionGroupEditor({
  group,
  def,
  depth,
  onCommit,
  onRemove,
}: {
  group: ConditionGroup;
  def: FormDefinition;
  /** Validator walk depth of this group — the root `when` group is 1. */
  depth: number;
  onCommit: (group: ConditionGroup) => void;
  onRemove?: () => void;
}) {
  const isAll = "all" in group;
  const members = isAll ? group.all : group.any;
  const rebuild = (list: Array<Condition | ConditionGroup>): ConditionGroup =>
    isAll ? { all: list } : { any: list };
  const replaceAt = (index: number, member: Condition | ConditionGroup) =>
    onCommit(rebuild(members.map((item, i) => (i === index ? member : item))));
  const removeAt = (index: number) =>
    onCommit(rebuild(members.filter((_, i) => i !== index)));
  // A group added here sits at depth + 1 and must still hold a condition at
  // depth + 2 — the validator rejects any node past LIMITS.conditionDepth.
  const canAddGroup = depth + 2 <= LIMITS.conditionDepth;
  // `onRemove` is absent for the root group and for a nested group that is
  // its parent's only member (the schema keeps every group at >= 1 member).
  const removeGroupButton = onRemove ? (
    <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
      Remove group
    </Button>
  ) : null;

  return (
    <div className={cn("flex flex-col gap-2", depth > 1 && "border-l-2 border-border pl-3")}>
      <div className="flex items-center gap-2">
        <Segmented
          label="Match"
          value={isAll ? "all" : "any"}
          options={[
            { value: "all", label: "all of" },
            { value: "any", label: "any of" },
          ]}
          onChange={(next) => onCommit(next === "all" ? { all: members } : { any: members })}
        />
        {removeGroupButton}
      </div>
      <ul className="flex list-none flex-col gap-2">
        {members.map((member, index) => (
          <li key={index}>
            {isConditionGroup(member) ? (
              <ConditionGroupEditor
                group={member}
                def={def}
                depth={depth + 1}
                onCommit={(next) => replaceAt(index, next)}
                onRemove={members.length > 1 ? () => removeAt(index) : undefined}
              />
            ) : (
              <ConditionRow
                condition={member}
                def={def}
                onlyMember={members.length === 1}
                onCommit={(next) => replaceAt(index, next)}
                onRemove={() => removeAt(index)}
              />
            )}
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onCommit(rebuild([...members, defaultCondition(def)]))}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          Add condition
        </Button>
        {canAddGroup ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onCommit(rebuild([...members, { all: [defaultCondition(def)] }]))}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            Add group
          </Button>
        ) : null}
      </div>
    </div>
  );
}
