"use client";

import type { FormDefinition, Rule } from "@codefoxai/pampas-core";
import { updateRule } from "@/lib/builder/commands";
import type { Command } from "@/lib/builder/types";
import { ActionsEditor } from "./ActionsEditor";
import { ConditionGroupEditor } from "./ConditionGroupEditor";

/**
 * Edits one rule as the §7 sentence — When [conditions] then [actions].
 * Every change commits the whole `when` or `then` subtree via updateRule.
 */
export function RuleEditor({
  rule,
  def,
  dispatch,
}: {
  rule: Rule;
  def: FormDefinition;
  dispatch: (command: Command | null) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">When</p>
      <ConditionGroupEditor
        group={rule.when}
        def={def}
        depth={1}
        onCommit={(when) => dispatch(updateRule(rule.id, { when }))}
      />
      <p className="text-xs font-medium uppercase tracking-wide text-muted">then</p>
      <ActionsEditor
        actions={rule.then}
        def={def}
        onCommit={(then) => dispatch(updateRule(rule.id, { then }))}
      />
    </div>
  );
}
