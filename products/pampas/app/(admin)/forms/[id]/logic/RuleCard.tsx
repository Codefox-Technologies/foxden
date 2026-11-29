"use client";

import { useEffect, useRef, useState } from "react";
import type { FormDefinition, Issue, Rule } from "@codefoxai/pampas-core";
import { CardBody, CardSep } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { moveRule, removeRule } from "@/lib/builder/commands";
import { describeRule, ruleTrustsHidden } from "@/lib/builder/refs";
import type { Command } from "@/lib/builder/types";
import { issueText } from "../build/inspector/issues";
import { RuleEditor } from "./RuleEditor";

export function RuleCard({
  rule,
  index,
  count,
  def,
  issues,
  dispatch,
  defaultExpanded = false,
}: {
  rule: Rule;
  index: number;
  count: number;
  def: FormDefinition;
  issues: Issue[];
  dispatch: (command: Command | null) => void;
  /** A rule just added opens and scrolls into view, ready to finish. */
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const itemRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (defaultExpanded) itemRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [defaultExpanded]);
  const sentence = describeRule(rule, def);

  return (
    <li ref={itemRef}>
      <Card>
        <div className="flex items-center gap-2 px-3 py-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
            className="fx-focusable flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md text-left"
          >
            <span aria-hidden="true" className="inline-flex shrink-0 text-muted">
              <Icon name={expanded ? "chevron-down" : "chevron-right"} />
            </span>
            <span className="min-w-0 flex-1 text-sm text-fg">{sentence}</span>
          </button>
          {/* Delete is a draft edit the builder's undo takes back, so it
              does not ask first. */}
          <RowActions
            label={`Actions for rule ${index + 1}`}
            actions={[
              {
                label: "Move up",
                icon: <Icon name="arrow-up" />,
                disabled: index === 0,
                run: () => {
                  dispatch(moveRule(rule.id, index - 1));
                  toast("Rule moved up", { tone: "success" });
                },
              },
              {
                label: "Move down",
                icon: <Icon name="arrow-down" />,
                disabled: index === count - 1,
                run: () => {
                  dispatch(moveRule(rule.id, index + 1));
                  toast("Rule moved down", { tone: "success" });
                },
              },
              {
                label: "Delete",
                tone: "danger",
                icon: <Icon name="trash-2" />,
                run: () => {
                  dispatch(removeRule(rule.id));
                  toast("Rule deleted", { tone: "success", description: "Undo in the toolbar brings it back." });
                },
              },
            ]}
          />
        </div>
        {issues.length ? (
          <CardBody size="sm">
            <Alert tone="danger" size="sm" live="off">
              {issues.map((issue) => (
                <p key={`${issue.path}:${issue.code}`}>{issueText(issue)}</p>
              ))}
            </Alert>
          </CardBody>
        ) : null}
        {ruleTrustsHidden(rule) ? (
          /* Spec §5: hidden values are client-supplied. */
          <CardBody size="sm">
            <Alert tone="warning" size="sm" live="off">
              This rule requires or jumps based on a hidden value, which respondents can set
              themselves.
            </Alert>
          </CardBody>
        ) : null}
        {expanded ? (
          <>
            <CardSep />
            <CardBody size="sm">
              <RuleEditor rule={rule} def={def} dispatch={dispatch} />
            </CardBody>
          </>
        ) : null}
      </Card>
    </li>
  );
}
