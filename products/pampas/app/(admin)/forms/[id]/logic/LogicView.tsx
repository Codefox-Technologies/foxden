"use client";

import { useState } from "react";
import { GitBranch } from "lucide-react";
import type { FormDefinition, Issue, Rule } from "@codefoxai/pampas-core";
import { Button } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import type { Command } from "@/lib/builder/types";
import { RuleCard } from "./RuleCard";
import { newId } from "../build/Palette";
import { PageBody } from "../page-frame";

/** §7/§14 mandatory visibility notice, in plain words. */
const VISIBILITY_COPY =
  "Anyone who can open this form can see its rules, variables and hidden field names. " +
  "Rules change what people see as they answer. They do not keep anything private, " +
  "so do not use them to protect confidential information.";

function addStarterRule(id: string): Command {
  return {
    label: "Add rule",
    apply: (def) => {
      const source = def.fields.find((field) => field.type !== "statement" && field.type !== "section")
        ?? def.fields[0];
      if (!source) return def;
      const others = def.fields.filter((field) => field.id !== source.id);
      const target = others.find((field) => "hiddenByDefault" in field && field.hiddenByDefault)
        ?? def.fields[def.fields.indexOf(source) + 1]
        ?? others[0]
        ?? source;
      const rule: Rule = {
        id,
        when: { all: [{ source: `field:${source.id}`, operator: "is_not_empty" }] },
        then: [{ action: "show", fieldId: target.id }],
      };
      return { ...def, logic: [...def.logic, rule] };
    },
  };
}

const EVALUATION_ORDER_COPY =
  "Rules run top to bottom; later rules win for show/hide/require, first match wins for jumps";

export function LogicView({
  def,
  issuesByPath,
  dispatch,
}: {
  def: FormDefinition;
  issuesByPath: Record<string, Issue[]>;
  dispatch: (command: Command | null) => void;
}) {
  const [newRuleId, setNewRuleId] = useState<string | null>(null);
  const noFields = def.fields.length === 0;
  const rules = def.logic;

  function issuesFor(index: number): Issue[] {
    const exact = `logic.${index}`;
    const prefix = `logic.${index}.`;
    return Object.entries(issuesByPath)
      .filter(([path]) => path === exact || path.startsWith(prefix))
      .flatMap(([, list]) => list);
  }

  const addRuleButton = noFields ? (
    <Tooltip content="Add a field first">
      <span tabIndex={0} className="inline-flex rounded-md fx-focusable">
        <Button type="button" variant="primary" disabled>
          <Icon name="plus" />
          Add rule
        </Button>
      </span>
    </Tooltip>
  ) : (
    <Button
      type="button"
      variant="primary"
      onClick={() => {
        const id = newId();
        dispatch(addStarterRule(id));
        setNewRuleId(id);
        toast("Rule added", { tone: "success" });
      }}
    >
      <Icon name="plus" />
      Add rule
    </Button>
  );

  return (
    <PageBody>
      <div className="flex flex-col gap-4">
        <Alert tone="info" size="sm" role="note" live="off">{VISIBILITY_COPY}</Alert>

        <SectionHead
          title="Rules"
          count={rules.length}
          aside={rules.length > 0 ? EVALUATION_ORDER_COPY : undefined}
          actions={addRuleButton}
        />

        {rules.length === 0 ? (
          <EmptyState fox="tap"
            icon={GitBranch}
            title="No rules yet"
            hint="Rules show, hide, or require fields, jump between pages, and calculate variables."
          />
        ) : (
          <ol aria-label="Rules" className="flex list-none flex-col gap-2">
            {rules.map((rule, index) => (
              <RuleCard
                key={rule.id}
                rule={rule}
                index={index}
                count={rules.length}
                def={def}
                issues={issuesFor(index)}
                dispatch={dispatch}
                defaultExpanded={rule.id === newRuleId}
              />
            ))}
          </ol>
        )}
      </div>
    </PageBody>
  );
}
